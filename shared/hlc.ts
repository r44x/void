/**
 * Stamps that order writes made on different devices, even with slightly wrong clocks.
 *
 * A stamp is a string, "<milliseconds, 13 digits>-<counter, 4 hex digits>-<device id>",
 * built so that plain string comparison orders them. A device's next stamp is always
 * later than every stamp it has made or seen, so "the last write wins" also means
 * "a write made after seeing another one beats it".
 */
export type Stamp = string

const STAMP = /^(\d{13})-([0-9a-f]{4})-([A-Za-z0-9]{4,32})$/
const MAX_COUNTER = 0xffff

export function isStamp(value: unknown): value is Stamp {
  return typeof value === 'string' && STAMP.test(value)
}

function format(ms: number, counter: number, node: string): Stamp {
  return `${String(ms).padStart(13, '0')}-${counter.toString(16).padStart(4, '0')}-${node}`
}

export class Clock {
  #node: string
  #now: () => number
  #ms = 0
  #counter = 0

  constructor(node: string, now: () => number = Date.now, last?: Stamp) {
    if (!/^[A-Za-z0-9]{4,32}$/.test(node)) throw new Error(`bad device id: ${node}`)
    this.#node = node
    this.#now = now
    if (last) this.observe(last)
  }

  /** A stamp for a write made now on this device. */
  next(): Stamp {
    const wall = this.#now()
    if (wall > this.#ms) {
      this.#ms = wall
      this.#counter = 0
    } else if (this.#counter < MAX_COUNTER) {
      this.#counter++
    } else {
      this.#ms++
      this.#counter = 0
    }
    return format(this.#ms, this.#counter, this.#node)
  }

  /** Takes note of a stamp from elsewhere, so later local writes sort after it. */
  observe(stamp: Stamp): void {
    const match = STAMP.exec(stamp)
    if (!match) return
    const ms = Number(match[1])
    const counter = parseInt(match[2]!, 16)
    if (ms > this.#ms || (ms === this.#ms && counter > this.#counter)) {
      this.#ms = ms
      this.#counter = counter
    }
  }

  /** The latest time this clock knows of, to save and hand back to the next Clock. */
  get last(): Stamp {
    return format(this.#ms, this.#counter, this.#node)
  }
}

/** The wall-clock time a stamp was issued at, in milliseconds since 1970. */
export function stampTime(stamp: Stamp): number {
  return Number(stamp.slice(0, 13))
}
