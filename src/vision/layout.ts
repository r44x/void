/**
 * Where each card of the Vision wall goes. The wall is columns of equal width; cards keep their own
 * height. Each card, in order, goes into the column that is shortest so far, the leftmost of them
 * when several are level. So the first card is always top left, the order reads across, and no
 * column runs far ahead of the others.
 */

/** A column is never narrower than this, except on a screen too narrow for two of them. */
export const MIN_COLUMN = 260

export function columnsFor(width: number, gap: number): { count: number; width: number } {
  const count = Math.max(2, Math.floor((width + gap) / (MIN_COLUMN + gap)))
  return { count, width: Math.max(0, (width - gap * (count - 1)) / count) }
}

export type Slot = { x: number; y: number; column: number; height: number }

export function layOut(heights: number[], count: number, columnWidth: number, gap: number): { slots: Slot[]; height: number } {
  const ends = new Array<number>(Math.max(1, count)).fill(0)
  const slots = heights.map((height) => {
    let column = 0
    // A column must be shorter by more than a hair to be chosen over one further left.
    for (let i = 1; i < ends.length; i++) if (ends[i]! < ends[column]! - 0.5) column = i
    const slot = { x: column * (columnWidth + gap), y: ends[column]!, column, height }
    ends[column] = slot.y + height + gap
    return slot
  })
  return { slots, height: Math.max(0, Math.max(...ends) - gap) }
}

/** The card a point is on, or else the one nearest to it. -1 when there are none, or only `skip`. */
export function slotAt(slots: Slot[], columnWidth: number, x: number, y: number, skip = -1): number {
  let best = -1
  let bestDistance = Infinity
  for (const [index, slot] of slots.entries()) {
    if (index === skip) continue
    const dx = Math.max(slot.x - x, 0, x - (slot.x + columnWidth))
    const dy = Math.max(slot.y - y, 0, y - (slot.y + slot.height))
    const distance = Math.hypot(dx, dy)
    if (distance < bestDistance) [best, bestDistance] = [index, distance]
  }
  return best
}

/** Whether a point is on a card. */
export function inSlot(slot: Slot | undefined, columnWidth: number, x: number, y: number): boolean {
  return slot !== undefined && x >= slot.x && x <= slot.x + columnWidth && y >= slot.y && y <= slot.y + slot.height
}
