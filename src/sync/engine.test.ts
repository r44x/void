import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createBackups, renewIfRestored } from '../../server/backup.ts'
import { testServer } from '../../server/testing.ts'
import { Clock } from '../../shared/hlc.ts'
import { applyOp, emptyRecord, type Fields, type Op, type SyncRecord } from '../../shared/records.ts'
import { MAX_REQUEST_BYTES, MAX_TEXT } from '../../shared/schema.ts'
import { dropRefused, syncAll, syncOnce, type Fetch } from './engine.ts'
import { countOutbox, openLocalDb, persistWrite, readAllRecords, type LocalDb } from './localDb.ts'

let seq = 0

/** A real server on a temp folder, reached without a network. */
function server(t: TestContext) {
  const { app } = testServer(t)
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

test('what Culture left on a device is cleared when its data is opened, waiting writes included', async () => {
  const name = `test-retired-${seq++}`
  const clock = new Clock('phone', () => 1_000)
  let db = await openLocalDb(name)
  const write = async (collection: string, id: string, fields: Fields) => {
    const op: Op = { collection, id, ts: clock.next(), fields }
    await persistWrite(db, applyOp(emptyRecord(collection, id), op).record, op, clock.last)
  }
  await write('culture', 'a', { title: 'Dune' })
  await write('settings', 'cultureLayout', { value: 'cards' })
  await write('settings', 'feedLayout', { value: 'cards' })
  await write('todos', 'culture', { text: 'a task that happens to be called culture' })
  db.close()

  db = await openLocalDb(name)
  assert.deepEqual((await readAllRecords(db)).map((record) => `${record.collection}/${record.id}`).sort(), ['settings/feedLayout', 'todos/culture'])
  assert.deepEqual((await db.getAll('outbox')).map((op) => `${op.collection}/${op.id}`).sort(), ['settings/feedLayout', 'todos/culture'])
  db.close()
})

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
  await phone.write('articleState', '41', { fields: { read: true, saved: true } })
  await syncAll(phone.db, first.fetchFn)

  const replacement = server(t)
  await phone.write('todos', 't3', { fields: { text: 'written before noticing' } })
  assert.equal((await syncAll(phone.db, replacement.fetchFn)).pending, 0)

  const desk = await device('desk', () => 1_000)
  const { remote } = await syncAll(desk.db, replacement.fetchFn)
  assert.deepEqual(Object.keys(await desk.visible()).sort(), ['l1', 't1', 't3'])
  assert.equal(remote.find((r: SyncRecord) => r.id === 't2')?.deleted, true, 'the delete is carried over too')
  assert.ok(!remote.some((r: SyncRecord) => r.collection === 'articleState'), 'marks for the old database\'s articles are dropped, not re-sent')
  assert.equal(await phone.db.get('records', ['articleState', '41']), undefined)
})

// --- backups put back --------------------------------------------------------

const DAY_ONE = Date.UTC(2027, 0, 1, 3)

/** A server with some history, a backup of it, and then changes made after the backup, all synced by two devices. */
async function afterABackup(t: TestContext) {
  const first = testServer(t)
  renewIfRestored(first.db, first.dir) // as at every start
  const firstFetch: Fetch = (url, init) => Promise.resolve(first.app.request(url, init))
  let time = 1_000
  const phone = await device('phone', () => time)
  const desk = await device('desk', () => time)
  await phone.write('lists', 'l1', { fields: { name: 'Groceries', position: 'a0' } })
  await phone.write('todos', 't1', { fields: { listId: 'l1', text: 'milk', done: false, position: 'a0' } })
  await phone.write('todos', 't2', { fields: { listId: 'l1', text: 'bread', done: false, position: 'a1' } })
  await syncAll(phone.db, firstFetch)
  createBackups({ db: first.db, dataDir: first.dir, now: () => DAY_ONE }).runIfDue()

  // After the backup: the list is deleted by mistake, a task is reworded and another is added.
  time = 2_000
  await phone.write('lists', 'l1', { deleted: true })
  await phone.write('todos', 't1', { fields: { text: 'oat milk' } })
  await phone.write('todos', 't3', { fields: { listId: 'l1', text: 'added after the backup', done: false, position: 'a2' } })
  await syncAll(phone.db, firstFetch)
  await syncAll(desk.db, firstFetch)
  assert.deepEqual(Object.keys(await desk.visible()).sort(), ['t1', 't2', 't3'])

  // Then, with the server out of reach, the phone ticks a task and writes a new one.
  time = 3_000
  await phone.write('todos', 't2', { fields: { done: true } })
  await phone.write('todos', 't4', { fields: { listId: 'l1', text: 'written offline', done: false, position: 'a3' } })

  /** Starts a server on the backup, in the old folder's place (with its token file) or in an empty folder. */
  const startBackup = (inPlace: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), 'void-restored-'))
    copyFileSync(join(first.dir, 'backups', 'void-2027-01-01.db'), join(dir, 'void.db'))
    if (inPlace) copyFileSync(join(first.dir, 'void.token'), join(dir, 'void.token'))
    const second = testServer(t, { dir })
    const restored = renewIfRestored(second.db, dir)
    const fetchFn: Fetch = (url, init) => Promise.resolve(second.app.request(url, init))
    return { restored, fetchFn }
  }
  return { phone, desk, startBackup }
}

test('a backup put back wins: devices take its copy, and keep only what they had not sent yet', async (t) => {
  const { phone, desk, startBackup } = await afterABackup(t)
  const { restored, fetchFn } = startBackup(true)
  assert.equal(restored, 'put-back')

  assert.equal((await syncAll(desk.db, fetchFn)).reset, true)
  assert.equal((await syncAll(phone.db, fetchFn)).pending, 0)
  await syncAll(desk.db, fetchFn)

  const expected = {
    l1: { name: 'Groceries', position: 'a0' }, // deleted after the backup: back again
    t1: { listId: 'l1', text: 'milk', done: false, position: 'a0' }, // reworded after the backup: as it was
    t2: { listId: 'l1', text: 'bread', done: true, position: 'a1' }, // ticked offline, never sent: kept
    t4: { listId: 'l1', text: 'written offline', done: false, position: 'a3' }, // written offline, never sent: kept
  } // and t3, added and synced after the backup, is gone
  assert.deepEqual(await desk.visible(), expected)
  assert.deepEqual(await phone.visible(), expected)
  assert.equal((await readAllRecords(desk.db)).some((record) => record.deleted), false, 'no device still holds the deletion')
})

test('a backup started in an empty folder is filled in by the devices, as when a database is lost', async (t) => {
  const { phone, desk, startBackup } = await afterABackup(t)
  const { restored, fetchFn } = startBackup(false)
  assert.equal(restored, 'new-home')
  await syncAll(desk.db, fetchFn)
  await syncAll(phone.db, fetchFn)
  await syncAll(desk.db, fetchFn)
  // Everything the devices held that was newer than the backup is there again, the deletion included.
  const expected = {
    t1: { listId: 'l1', text: 'oat milk', done: false, position: 'a0' },
    t2: { listId: 'l1', text: 'bread', done: true, position: 'a1' },
    t3: { listId: 'l1', text: 'added after the backup', done: false, position: 'a2' },
    t4: { listId: 'l1', text: 'written offline', done: false, position: 'a3' },
  }
  assert.deepEqual(await desk.visible(), expected)
  assert.deepEqual(await phone.visible(), expected)
})

// --- writes the server will not take, and requests too large for it ---------------

test('a write the server refuses does not hold up the others, is not sent again, and can be given up on', async (t) => {
  const { fetchFn } = server(t)
  const sent: number[] = []
  const counting: Fetch = (url, init) => {
    sent.push((JSON.parse(String(init.body)) as { ops: unknown[] }).ops.length)
    return fetchFn(url, init)
  }
  const phone = await device('phone', () => 1_000)
  await phone.write('todos', 't1', { fields: { text: 'before' } })
  // As an app newer than its server would send: a field the server has not heard of.
  await phone.write('todos', 't2', { fields: { colour: 'red' } as unknown as Fields })
  await phone.write('todos', 't3', { fields: { text: 'after' } })

  const first = await syncAll(phone.db, counting)
  assert.deepEqual([first.pending, first.refused, first.refusedWhy], [1, 1, 'unknown field colour'])
  const desk = await device('desk', () => 1_000)
  await syncAll(desk.db, fetchFn)
  assert.deepEqual(Object.keys(await desk.visible()).sort(), ['t1', 't3'], 'the writes around it arrived')

  await phone.write('todos', 't4', { fields: { text: 'later' } })
  const second = await syncAll(phone.db, counting)
  assert.deepEqual(sent, [3, 1], 'the refused write is left out of later requests')
  assert.deepEqual([second.pending, second.refused], [1, 1], 'but it is still here')

  assert.equal(await dropRefused(phone.db), 1)
  const third = await syncAll(phone.db, counting)
  assert.deepEqual([third.pending, third.refused, third.refusedWhy], [0, 0, null])
})

test('many long notes go in several requests, none too large for the server or a proxy', async (t) => {
  const { fetchFn } = server(t)
  const sizes: number[] = []
  const measuring: Fetch = (url, init) => {
    sizes.push(new TextEncoder().encode(String(init.body)).length)
    return fetchFn(url, init)
  }
  const phone = await device('phone', () => 1_000)
  // Accented text takes two bytes a character: 300 notes of 2000 characters are well over a megabyte.
  const note = 'é'.repeat(MAX_TEXT)
  for (let i = 0; i < 300; i++) await phone.write('todos', `n${i}`, { fields: { text: `note ${i}`, note } })
  assert.equal((await syncAll(phone.db, measuring)).pending, 0)
  assert.ok(sizes.length >= 4, `sent in ${sizes.length} requests`)
  assert.ok(Math.max(...sizes) < MAX_REQUEST_BYTES + 1_000, `the largest was ${Math.max(...sizes)} bytes`)
  const desk = await device('desk', () => 1_000)
  await syncAll(desk.db, fetchFn)
  assert.equal(Object.keys(await desk.visible()).length, 300)
})
