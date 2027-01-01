import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'

/**
 * Ordering by "position" strings. An item is moved by giving it a position that sorts
 * between its new neighbours, so a move is one small write and never renumbers the list.
 */
export type Positioned = { id: string; position: string }

/** Plain code-unit order, with the id as tie-break so every device sorts the same way. */
export function byPosition(a: Positioned, b: Positioned): number {
  if (a.position !== b.position) return a.position < b.position ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * A position after the last item. Positions arrive from other devices as plain text, so the
 * last one may not be a key this scheme can count on from; anything longer still sorts after it.
 */
export function positionAtEnd(sorted: Positioned[]): string {
  const last = sorted.at(-1)?.position ?? null
  try {
    return generateKeyBetween(last, null)
  } catch {
    return `${last}V`
  }
}

/**
 * The position for a new item that goes before all the others, and any writes the others need first.
 * Usually there are none. If the first item's position is not a key this scheme can place something
 * before, every item is given a fresh position, in the same order, behind the new one.
 */
export function planFirst(sorted: Positioned[]): { position: string; moves: Positioned[] } {
  try {
    return { position: generateKeyBetween(null, sorted[0]?.position ?? null), moves: [] }
  } catch {
    const fresh = generateNKeysBetween(null, null, sorted.length + 1)
    return { position: fresh[0]!, moves: sorted.map((item, i) => ({ id: item.id, position: fresh[i + 1]! })) }
  }
}

/**
 * The position writes needed to move `id` to `toIndex` in the sorted list.
 * Usually one write. If two neighbours share a position (two devices added items
 * at the same spot while offline) there is no room between them, and the whole
 * list is given fresh positions in the new order. The same happens when a
 * neighbour's position is not a key this scheme can place something next to.
 */
export function planMove(sorted: Positioned[], id: string, toIndex: number): Positioned[] {
  const others = sorted.filter((item) => item.id !== id)
  if (others.length === sorted.length) return []
  const index = Math.max(0, Math.min(toIndex, others.length))
  if (sorted.findIndex((item) => item.id === id) === index) return []
  const before = others[index - 1]?.position ?? null
  const after = others[index]?.position ?? null
  if (before === null || after === null || before < after) {
    try {
      return [{ id, position: generateKeyBetween(before, after) }]
    } catch {
      // Fall through and give every item a fresh position.
    }
  }
  const order = [...others.slice(0, index).map((item) => item.id), id, ...others.slice(index).map((item) => item.id)]
  const fresh = generateNKeysBetween(null, null, order.length)
  return order.map((itemId, i) => ({ id: itemId, position: fresh[i]! }))
}
