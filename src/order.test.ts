import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byPosition, planMove, positionAtEnd, type Positioned } from './order.ts'

function build(n: number): Positioned[] {
  const items: Positioned[] = []
  for (let i = 0; i < n; i++) items.push({ id: `t${i}`, position: positionAtEnd(items) })
  return items
}

function apply(items: Positioned[], changes: Positioned[]): string[] {
  const next = items.map((item) => changes.find((c) => c.id === item.id) ?? item)
  return next.sort(byPosition).map((item) => item.id)
}

test('new items go to the end', () => {
  assert.deepEqual(build(4).sort(byPosition).map((i) => i.id), ['t0', 't1', 't2', 't3'])
})

test('a move is one write and lands at the asked index', () => {
  const items = build(5)
  for (const [id, to, expected] of [
    ['t0', 4, 't1 t2 t3 t4 t0'],
    ['t4', 0, 't4 t0 t1 t2 t3'],
    ['t1', 2, 't0 t2 t1 t3 t4'],
    ['t3', 1, 't0 t3 t1 t2 t4'],
  ] as const) {
    const changes = planMove(items, id, to)
    assert.equal(changes.length, 1, `${id} -> ${to}`)
    assert.equal(apply(items, changes).join(' '), expected, `${id} -> ${to}`)
  }
})

test('dropping an item where it already is writes nothing', () => {
  const items = build(3)
  assert.deepEqual(planMove(items, 't1', 1), [])
  assert.deepEqual(planMove(items, 'missing', 1), [])
})

test('many moves into the same gap keep working', () => {
  let items = build(3)
  for (let i = 0; i < 200; i++) {
    const mover = i % 2 === 0 ? 't2' : 't0'
    const changes = planMove([...items].sort(byPosition), mover, 1)
    items = items.map((item) => changes.find((c) => c.id === item.id) ?? item)
  }
  assert.equal(new Set(items.map((i) => i.position)).size, 3)
})

test('neighbours with the same position get the whole list re-spaced, in the asked order', () => {
  const items: Positioned[] = [
    { id: 'a', position: 'a0' },
    { id: 'b', position: 'a1' },
    { id: 'c', position: 'a1' },
    { id: 'd', position: 'a2' },
  ]
  const sorted = [...items].sort(byPosition)
  const changes = planMove(sorted, 'd', 2)
  assert.deepEqual(apply(items, changes), ['a', 'b', 'd', 'c'])
  assert.equal(new Set(apply(items, changes)).size, 4)
})

test('positions that are not real keys still take moves and new items', () => {
  const items: Positioned[] = [
    { id: 'a', position: 'a0' },
    { id: 'b', position: 'b1' },
    { id: 'c', position: 'b2' },
    { id: 'd', position: 'b3' },
  ]
  const changes = planMove(items, 'a', 2)
  assert.deepEqual(apply(items, changes), ['b', 'c', 'a', 'd'])
  assert.deepEqual(apply(items, planMove(items, 'd', 0)), ['d', 'a', 'b', 'c'])

  const added = [...items, { id: 'e', position: positionAtEnd(items) }]
  assert.deepEqual(apply(added, []), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(apply(added, planMove(added, 'e', 1)), ['a', 'e', 'b', 'c', 'd'])
})
