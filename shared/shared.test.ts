import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Clock, isStamp } from './hlc.ts'
import { applyOp, emptyRecord, mergeRecord, opsForRecord, type SyncRecord } from './records.ts'
import { parseOp } from './schema.ts'

test('clock: stamps always increase, even when the wall clock stalls or goes back', () => {
  let wall = 1_000
  const clock = new Clock('devA', () => wall)
  const a = clock.next()
  const b = clock.next()
  wall = 500
  const c = clock.next()
  wall = 2_000
  const d = clock.next()
  assert.ok(isStamp(a))
  assert.ok(a < b && b < c && c < d, [a, b, c, d].join(' '))
})

test('clock: a write made after seeing a later stamp sorts after it', () => {
  const ahead = new Clock('fast', () => 9_000).next()
  const behind = new Clock('slow', () => 1_000)
  assert.ok(behind.next() < ahead)
  behind.observe(ahead)
  assert.ok(behind.next() > ahead)
})

test('clock: resumes from a saved stamp', () => {
  const first = new Clock('devA', () => 5_000)
  const saved = (first.next(), first.last)
  const resumed = new Clock('devA', () => 1_000, saved)
  assert.ok(resumed.next() > saved)
})

const base = () => emptyRecord('todos', 't1')
const stamp = (ms: number, node = 'devA') => `${String(ms).padStart(13, '0')}-0000-${node}`

test('applyOp: the later write wins per field, whatever order writes arrive in', () => {
  const early = { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk', done: false } }
  const late = { collection: 'todos', id: 't1', ts: stamp(2), fields: { text: 'oat milk' } }
  const forward = applyOp(applyOp(base(), early).record, late).record
  const backward = applyOp(applyOp(base(), late).record, early).record
  assert.deepEqual(forward, backward)
  assert.deepEqual(forward.data, { text: 'oat milk', done: false })
})

test('applyOp: edits to different fields on two devices both survive', () => {
  const rename = { collection: 'todos', id: 't1', ts: stamp(5, 'phone'), fields: { text: 'call plumber' } }
  const tick = { collection: 'todos', id: 't1', ts: stamp(3, 'desk'), fields: { done: true } }
  const merged = applyOp(applyOp(base(), rename).record, tick).record
  assert.deepEqual(merged.data, { text: 'call plumber', done: true })
})

test('applyOp: replaying a write changes nothing', () => {
  const op = { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk' } }
  const once = applyOp(base(), op)
  const twice = applyOp(once.record, op)
  assert.equal(once.changed, true)
  assert.equal(twice.changed, false)
  assert.equal(twice.record, once.record)
})

test('applyOp: a delete beats a later edit and never comes undone', () => {
  const del = { collection: 'todos', id: 't1', ts: stamp(1), deleted: true as const }
  const edit = { collection: 'todos', id: 't1', ts: stamp(9), fields: { text: 'still here?' } }
  assert.equal(applyOp(applyOp(base(), del).record, edit).record.deleted, true)
  assert.equal(applyOp(applyOp(base(), edit).record, del).record.deleted, true)
})

test('mergeRecord: agrees with applying the same writes, in either direction', () => {
  const a = applyOp(base(), { collection: 'todos', id: 't1', ts: stamp(4, 'phone'), fields: { text: 'a', done: true } }).record
  const b = applyOp(base(), { collection: 'todos', id: 't1', ts: stamp(6, 'desk'), fields: { text: 'b' } }).record
  const ab = mergeRecord(a, b).record
  const ba = mergeRecord(b, a).record
  assert.deepEqual(ab.data, { text: 'b', done: true })
  assert.deepEqual(ab.data, ba.data)
  assert.deepEqual(ab.stamps, ba.stamps)
  assert.equal(mergeRecord(ab, a).changed, false)
})

test('opsForRecord: replaying the writes rebuilds the record', () => {
  let record: SyncRecord = base()
  record = applyOp(record, { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'x', done: false, position: 'a0' } }).record
  record = applyOp(record, { collection: 'todos', id: 't1', ts: stamp(2), fields: { done: true } }).record
  record = applyOp(record, { collection: 'todos', id: 't1', ts: stamp(3), deleted: true }).record
  const rebuilt = opsForRecord(record).reduce((r, op) => applyOp(r, op).record, base())
  assert.deepEqual(rebuilt, record)
})

test('parseOp: accepts good writes and refuses bad ones', () => {
  const good = { collection: 'todos', id: 'abc-123', ts: stamp(1), fields: { text: 'hi', done: false } }
  assert.deepEqual(parseOp(good), good)
  assert.equal(typeof parseOp({ ...good, collection: 'users' }), 'string')
  assert.equal(typeof parseOp({ ...good, id: '../etc' }), 'string')
  assert.equal(typeof parseOp({ ...good, ts: 'yesterday' }), 'string')
  assert.equal(typeof parseOp({ ...good, fields: { done: 'yes' } }), 'string')
  assert.equal(typeof parseOp({ ...good, fields: { admin: true } }), 'string')
  assert.equal(typeof parseOp({ ...good, fields: { text: 'x'.repeat(2001) } }), 'string')
  assert.equal(typeof parseOp({ collection: 'todos', id: 'a', ts: stamp(1) }), 'string')
})

test('a list may say what kind it is, and a list that does not is still accepted', () => {
  const made = { collection: 'lists', id: 'l1', ts: stamp(1), fields: { name: 'Ideas', position: 'a0' } }
  const turned = { collection: 'lists', id: 'l1', ts: stamp(2), fields: { kind: 'notes' } }
  assert.deepEqual(parseOp(made), made)
  assert.deepEqual(parseOp(turned), turned)
  assert.equal(typeof parseOp({ ...turned, fields: { kind: true } }), 'string')
  const list = applyOp(applyOp(emptyRecord('lists', 'l1'), made).record, turned).record
  assert.deepEqual(list.data, { name: 'Ideas', position: 'a0', kind: 'notes' })
})

test('a task\'s note is a field of its own: changing it leaves an edit to the text elsewhere alone', () => {
  const note = { collection: 'todos', id: 't1', ts: stamp(2, 'phone'), fields: { note: 'aisle 4\nthe blue carton' } }
  assert.deepEqual(parseOp(note), note)
  assert.equal(typeof parseOp({ ...note, fields: { note: 7 } }), 'string')
  assert.equal(typeof parseOp({ ...note, fields: { note: 'x'.repeat(2001) } }), 'string')

  const made = applyOp(base(), { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk', done: false } }).record
  const renamed = applyOp(made, { collection: 'todos', id: 't1', ts: stamp(3, 'desk'), fields: { text: 'oat milk' } }).record
  const both = applyOp(renamed, note).record
  assert.deepEqual(both.data, { text: 'oat milk', done: false, note: 'aisle 4\nthe blue carton' })
  const cleared = applyOp(both, { collection: 'todos', id: 't1', ts: stamp(4), fields: { note: '' } }).record
  assert.equal(cleared.data.note, '')
})
