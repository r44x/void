import type { VisionLink } from '../../shared/protocol.ts'
import { onStoreChange } from '../sync/store.ts'
import { applyLink, currentItems, linksAddedHere, setFields } from './items.ts'

/**
 * A link is added as its bare address, which works offline. Whichever device is next in reach of the
 * server asks it to read the address, and writes what it found into the item: a page's title,
 * description and picture, or the file the address turned out to be, which the item then becomes.
 *
 * The device that added a link asks at once. Another device waits half a minute first, so that two of
 * them open at the same time do not both have the server fetch the same page or download the same file.
 */

const AT_ONCE = 2
const OTHERS_WAIT_MS = 30_000
const RETRY_AFTER_MS = [20_000, 60_000, 5 * 60_000]
/** After the server has tried this often and the site has not answered, the link is left as its address. "read it again" tries afresh. */
const MAX_TRIES = 5
const busy = new Set<string>()
/** Links the server could not read for now, with when to ask again and how often that has happened. */
const later = new Map<string, { at: number; tries: number }>()
let timer: ReturnType<typeof setTimeout> | undefined

async function read(id: string, url: string, typed: boolean): Promise<void> {
  busy.add(id)
  let answered = false
  try {
    const res = await fetch('/api/vision/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, typed }) })
    answered = true
    if (res.ok) {
      applyLink(id, (await res.json()) as VisionLink)
      later.delete(id)
    } else if (res.status === 422 || res.status === 400) {
      // The address is wrong or its site says no. The card keeps showing the address, which still opens.
      setFields(id, { fetched: 'failed' })
      later.delete(id)
    } else {
      throw new Error(`status ${res.status}`)
    }
  } catch {
    // Only the server's own failures count towards giving up: while it is out of reach there is nothing to conclude.
    const before = later.get(id)?.tries ?? 0
    const tries = answered ? before + 1 : before
    if (tries >= MAX_TRIES) {
      setFields(id, { fetched: 'failed' })
      later.delete(id)
    } else {
      later.set(id, { at: Date.now() + RETRY_AFTER_MS[Math.min(Math.max(tries, 1) - 1, RETRY_AFTER_MS.length - 1)]!, tries })
    }
  } finally {
    busy.delete(id)
    look()
  }
}

function look(): void {
  clearTimeout(timer)
  if (!navigator.onLine) return
  let next = Infinity
  for (const item of currentItems()) {
    if (item.kind !== 'link' || item.fetched || !item.url || busy.has(item.id)) continue
    const wait = later.get(item.id)
    // A clock that is wrong by hours must not hold a link back for hours: the wait counts only when it is plausible.
    const theirs = !linksAddedHere.has(item.id) && item.addedAt > Date.now() - OTHERS_WAIT_MS && item.addedAt < Date.now() + OTHERS_WAIT_MS
    const notBefore = Math.max(wait?.at ?? 0, theirs ? item.addedAt + OTHERS_WAIT_MS : 0)
    if (notBefore > Date.now()) {
      next = Math.min(next, notBefore)
      continue
    }
    if (busy.size >= AT_ONCE) return
    void read(item.id, item.url, item.via !== 'share')
  }
  if (next !== Infinity) timer = setTimeout(look, next - Date.now() + 50)
}

/** Asks for a link to be read afresh: its page may have changed, or its site may answer now. */
export function readAgain(id: string): void {
  later.delete(id)
  linksAddedHere.add(id)
  setFields(id, { fetched: '' })
}

/** Call once at start. */
export function startLinks(): void {
  let soon: ReturnType<typeof setTimeout> | undefined
  onStoreChange(() => {
    clearTimeout(soon)
    soon = setTimeout(look, 300)
  })
  addEventListener('online', look)
  look()
}
