import assert from 'node:assert/strict'
import { test } from 'node:test'
import { columnsFor, inSlot, layOut, slotAt } from './layout.ts'

test('a phone gets two columns, a wider wall as many as fit', () => {
  assert.deepEqual(columnsFor(353, 8), { count: 2, width: 172.5 })
  assert.equal(columnsFor(200, 8).count, 2)
  assert.equal(columnsFor(532, 12).count, 2)
  assert.equal(columnsFor(804, 12).count, 3)
  assert.deepEqual(columnsFor(1400, 12), { count: 5, width: 270.4 })
  assert.equal(columnsFor(0, 12).width, 0)
})

test('each card goes into the shortest column, so the first is top left and the order reads across', () => {
  const { slots, height } = layOut([100, 50, 80, 40, 10], 3, 200, 10)
  assert.deepEqual(slots.map((slot) => [slot.column, slot.x, slot.y]), [
    [0, 0, 0],
    [1, 210, 0],
    [2, 420, 0],
    [1, 210, 60], // the middle column ends first
    [2, 420, 90],
  ])
  assert.equal(height, 100)
  assert.deepEqual(layOut([], 3, 200, 10), { slots: [], height: 0 })
  // Columns that are level fill from the left.
  assert.deepEqual(layOut([50, 50, 50, 50], 2, 100, 0).slots.map((slot) => slot.column), [0, 1, 0, 1])
  assert.deepEqual(layOut([10, 20], 1, 100, 5).slots.map((slot) => slot.y), [0, 15])
})

test('a point finds the card it is on, or else the nearest one', () => {
  const { slots } = layOut([100, 50, 80, 40], 2, 200, 10)
  // column 0: card 0 (0-100), card 3 (110-150); column 1: card 1 (0-50), card 2 (60-140)
  assert.equal(slotAt(slots, 200, 20, 20), 0)
  assert.equal(slotAt(slots, 200, 300, 70), 2)
  assert.equal(slotAt(slots, 200, 300, 400), 2, 'under the end of a column is its last card')
  assert.equal(slotAt(slots, 200, 100, 400), 3)
  assert.equal(slotAt(slots, 200, 205, 30), 0, 'in the gap, the nearer card')
  assert.equal(slotAt(slots, 200, 20, 20, 0), 3, 'a card can be left out')
  assert.equal(slotAt([], 200, 0, 0), -1)
  assert.equal(inSlot(slots[0], 200, 20, 20), true)
  assert.equal(inSlot(slots[0], 200, 205, 20), false)
  assert.equal(inSlot(undefined, 200, 0, 0), false)
})
