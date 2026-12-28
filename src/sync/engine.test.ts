import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createApp } from '../../server/app.ts'
import { openDb } from '../../server/db.ts'
import { Clock } from '../../shared/hlc.ts'
import { applyOp, emptyRecord, type Fields, type Op, type SyncRecord } from '../../shared/records.ts'
import { syncAll, syncOnce, type Fetch } from './engine.ts'
import { countOutbox, openLocalDb, persistWrite, readAllRecords, type LocalDb } from './localDb.ts'

const info = { version: 'test', startedAt: '2026-01-01T00:00:00.000Z', boots: 1 }
let seq = 0

/** A real server on a temp folder, reached without a network. */
function server(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'void-engine-'))
  const db = openDb(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const app = createApp({ info, db })
  const fetchFn: Fetch = (url, init) => Promise.resolve(app.request(url, init))
  return { fetchFn }
}

/** A simulated device: its own local database and clock. */
async function device(node: string, now: () => number) {
  const db: LocalDb = await openLocalDb(`test-${node}-${seq++}`)
  const clock = new Clock(node, now)
  const write = async (collection: string, id: string, change: { fields?: Fields; deleted?: true }) => {
    const op: Op = { collection, id, ts: clock.next(), ...change }
    const before = (await db.get('records', [collection, id])) ?? emptyRecord(collection, id)
    await persistWrite(db, applyOp(before, op).record, op, clock.last)
  }
  const visible = async () => {
    const all = (await readAllRecords(db)).filter((r) => !r.deleted)
    return Object.fromEntries(all.map((r) => [r.id, r.data]))
  }
  return { db, write, visible }
}

const offline: Fetch = () => Promise.reject(new TypeError('network down'))

test('writes made offline stay queued, then reach the server and the other device', async (t) => {
  const { fetchFn } = server(t)
  const phone = await device('phone', () => 1_000)
  const desk = await device('desk', () => 1_000)

  await phone.write('todos', 't1', { fields: { listId: 'l1', text: 'milk', done: false, position: 'a0' } })
  await assert.rejects(syncOnce(phone.db, offline))
  assert.equal(await countOutbox(phone.db), 1, 'the write is still waiting')

  assert.equal((await syncAll(phone.db, fetchFn)).pending, 0)
  await syncAll(desk.db, fetchFn)
  assert.deepEqual(await desk.visible(), { t1: { listId: 'l1', text: 'milk', done: false, position: 'a0' } })
})

test('two devices edit the same todo offline: later write wins per field, both end up equal', async (t) => {
  const { fetchFn } = server(t)
  let phoneTime = 1_000
  let deskTime = 1_000
  const phone = await device('phone', () => phoneTime)
  const desk = await device('desk', () => deskTime)
  await phone.write('todos', 't1', { fields: { listId: 'l1', text: 'milk', done: false, position: 'a0' } })
  await syncAll(phone.db, fetchFn)
  await syncAll(desk.db, fetchFn)

  // Both go offline. The desk ticks it and renames it at 2s; the phone renames it at 3s.
  deskTime = 2_000
  await desk.write('todos', 't1', { fields: { done: true, text: 'whole milk' } })
  phoneTime = 3_000
  await phone.write('todos', 't1', { fields: { text: 'oat milk' } })

  // The phone happens to sync first; the order must not matter.
  await syncAll(phone.db, fetchFn)
  await syncAll(desk.db, fetchFn)
  await syncAll(phone.db, fetchFn)

  const expected = { t1: { listId: 'l1', text: 'oat milk', done: true, position: 'a0' } }
  assert.deepEqual(await phone.visible(), expected)
  assert.deepEqual(await desk.visible(), expected)
})

test('a delete on one device beats a later offline edit on the other', async (t) => {
  const { fetchFn } = server(t)
  let phoneTime = 1_000
  const phone = await device('phone', () => phoneTime)
  const desk = await device('desk', () => 2_000)
  await phone.write('todos', 't1', { fields: { text: 'milk' } })
  await syncAll(phone.db, fetchFn)
  await syncAll(desk.db, fetchFn)

  await desk.write('todos', 't1', { deleted: true })
  phoneTime = 9_000
  await phone.write('todos', 't1', { fields: { text: 'edited later, offline' } })
  await syncAll(desk.db, fetchFn)
  await syncAll(phone.db, fetchFn)
  await syncAll(desk.db, fetchFn)

  assert.deepEqual(await phone.visible(), {})
  assert.deepEqual(await desk.visible(), {})
})

test('a write made while a sync is in flight is not lost', async (t) => {
  const { fetchFn } = server(t)
  const phone = await device('phone', () => 1_000)
  await phone.write('todos', 't1', { fields: { text: 'first' } })
  const slow: Fetch = async (url, init) => {
    await phone.write('todos', 't2', { fields: { text: 'written mid-sync' } })
    return fetchFn(url, init)
  }
  assert.equal((await syncOnce(phone.db, slow)).pending, 1)
  assert.equal((await syncAll(phone.db, fetchFn)).pending, 0)
  const desk = await device('desk', () => 1_000)
  await syncAll(desk.db, fetchFn)
  assert.deepEqual(Object.keys(await desk.visible()).sort(), ['t1', 't2'])
})

test('more writes than fit in one request all arrive', async (t) => {
  const { fetchFn } = server(t)
  const phone = await device('phone', () => 1_000)
  for (let i = 0; i < 620; i++) await phone.write('todos', `t${i}`, { fields: { text: `task ${i}` } })
  assert.equal((await syncAll(phone.db, fetchFn)).pending, 0)
  const desk = await device('desk', () => 1_000)
  await syncAll(desk.db, fetchFn)
  assert.equal(Object.keys(await desk.visible()).length, 620)
})

test('if the server database is replaced, the device sends everything again', async (t) => {
  const first = server(t)
  const phone = await device('phone', () => 1_000)
  await phone.write('lists', 'l1', { fields: { name: 'Main', position: 'a0' } })
  await phone.write('todos', 't1', { fields: { listId: 'l1', text: 'milk', done: true, position: 'a0' } })
  await phone.write('todos', 't2', { fields: { text: 'gone' } })
  await phone.write('todos', 't2', { deleted: true })
  await syncAll(phone.db, first.fetchFn)

  const replacement = server(t)
  await phone.write('todos', 't3', { fields: { text: 'written before noticing' } })
  assert.equal((await syncAll(phone.db, replacement.fetchFn)).pending, 0)

  const desk = await device('desk', () => 1_000)
  const { remote } = await syncAll(desk.db, replacement.fetchFn)
  assert.deepEqual(Object.keys(await desk.visible()).sort(), ['l1', 't1', 't3'])
  assert.equal(remote.find((r: SyncRecord) => r.id === 't2')?.deleted, true, 'the delete is carried over too')
})
