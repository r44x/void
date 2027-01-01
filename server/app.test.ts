import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { SyncResponse } from '../shared/protocol.ts'
import type { Op } from '../shared/records.ts'
import { createApp } from './app.ts'
import { openDb, recordBoot } from './db.ts'
import { renewEpoch } from './records.ts'
import { testInfo as info, testServer } from './testing.ts'

const stamp = (ms: number, node = 'devA') => `${String(ms).padStart(13, '0')}-0000-${node}`

function tempDir(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setup(t: TestContext) {
  const { app, db, dir, feeds, vision } = testServer(t)
  // `v` is the version of the exchange the device speaks; an app from before versions sends none.
  const sync = async (since: number, ops: Op[] = [], epoch: string | null = null, v?: number) => {
    const res = await app.request('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v, epoch, since, ops }),
    })
    return { status: res.status, body: (await res.json()) as SyncResponse & { error?: string } }
  }
  return { app, db, dir, feeds, vision, sync }
}

test('boot count survives closing and reopening the data folder', (t) => {
  const dir = tempDir(t, 'void-db-')
  let db = openDb(dir)
  assert.equal(recordBoot(db), 1)
  assert.equal(recordBoot(db), 2)
  db.close()
  db = openDb(dir)
  assert.equal(recordBoot(db), 3)
  db.close()
})

test('what Culture left in a data folder is cleared when it is opened', (t) => {
  const dir = tempDir(t, 'void-db-')
  let db = openDb(dir)
  const put = db.prepare('INSERT INTO records (collection, id, data, stamps, deleted, rev) VALUES (?, ?, ?, ?, 0, ?)')
  put.run('culture', 'a', '{"title":"Dune"}', '{}', 1)
  put.run('settings', 'cultureLayout', '{"value":"cards"}', '{}', 2)
  put.run('settings', 'feedLayout', '{"value":"cards"}', '{}', 3)
  put.run('todos', 'culture', '{"text":"a task that happens to be called culture"}', '{}', 4)
  db.exec('CREATE TABLE culture_work (id TEXT PRIMARY KEY, tried_at INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL DEFAULT 0) STRICT')
  db.exec(`INSERT INTO meta (key, value) VALUES ('tmdbKey', 'secret'), ('cultureClock', 'x'), ('imageSecret', 'kept')`)
  mkdirSync(join(dir, 'culture'))
  writeFileSync(join(dir, 'culture', 'a'), 'poster')
  mkdirSync(join(dir, 'thumbs'), { recursive: true })
  db.close()

  db = openDb(dir)
  const left = (db.prepare('SELECT collection, id FROM records ORDER BY rev').all() as { collection: string; id: string }[]).map((row) => `${row.collection}/${row.id}`)
  assert.deepEqual(left, ['settings/feedLayout', 'todos/culture'])
  assert.equal(db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'culture_work'`).get()!.n, 0)
  const meta = (db.prepare(`SELECT key FROM meta WHERE key IN ('tmdbKey', 'cultureClock', 'imageSecret')`).all() as { key: string }[]).map((row) => row.key)
  assert.deepEqual(meta, ['imageSecret'])
  assert.equal(existsSync(join(dir, 'culture')), false)
  assert.equal(existsSync(join(dir, 'thumbs')), true)
  db.close()
})

test('a write to Culture, which is no more, is refused and the rest of the request goes through', async (t) => {
  const { sync } = setup(t)
  const { status, body } = await sync(0, [
    { collection: 'culture', id: 'a', ts: stamp(1), fields: { title: 'Dune' } } as Op,
    { collection: 'lists', id: 'l', ts: stamp(2), fields: { name: 'Home' } },
  ], null, 2)
  assert.equal(status, 200)
  assert.deepEqual(body.refused, [{ index: 0, reason: 'unknown collection' }])
  assert.deepEqual(body.records.map((record) => record.collection), ['lists'])
})

test('status reports version and boots, and is never cached', async (t) => {
  const res = await setup(t).app.request('/api/status')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const body = (await res.json()) as typeof info & { now: string }
  assert.equal(body.version, '9.9.9')
  assert.equal(body.boots, 3)
  assert.ok(!Number.isNaN(Date.parse(body.now)))
})

test('unknown api paths are 404 JSON, not the web app', async (t) => {
  const res = await setup(t).app.request('/api/nope')
  assert.equal(res.status, 404)
  assert.match(res.headers.get('content-type') ?? '', /json/)
})

test('static files: hashed assets are immutable, the page and other screens are revalidated', async (t) => {
  const { db, feeds, vision } = setup(t)
  const dir = tempDir(t, 'void-static-')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>VOID</title>')
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)')
  const app = createApp({ info, db, feeds, vision, staticRoot: dir })

  const asset = await app.request('/assets/app-abc123.js')
  assert.equal(asset.status, 200)
  assert.match(asset.headers.get('cache-control') ?? '', /immutable/)

  for (const path of ['/', '/feeds', '/lists', '/lists/l1', '/todos']) {
    const page = await app.request(path)
    assert.equal(page.status, 200, path)
    assert.equal(page.headers.get('cache-control'), 'no-cache', path)
    assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/, path)
    assert.match(await page.text(), /<title>VOID<\/title>/, path)
  }
})

test('sync: a device gets back what it wrote, and another device gets it too', async (t) => {
  const { sync } = setup(t)
  const add: Op = { collection: 'todos', id: 't1', ts: stamp(1), fields: { listId: 'l1', text: 'milk', done: false, position: 'a0' } }
  const first = await sync(0, [add])
  assert.equal(first.status, 200)
  assert.equal(first.body.rev, 1)
  assert.equal(first.body.records.length, 1)

  const other = await sync(0, [], null)
  assert.deepEqual(other.body.records, first.body.records)

  const nothingNew = await sync(first.body.rev, [], first.body.epoch)
  assert.deepEqual(nothingNew.body.records, [])
  assert.equal(nothingNew.body.rev, 1)
})

test('the export holds the lists with their tasks and the machines of Hardware with their rows, in order', async (t) => {
  const { app, sync } = setup(t)
  const first = await sync(0, [
    { collection: 'lists', id: 'l1', ts: stamp(1), fields: { name: 'Main', position: 'a0' } },
    { collection: 'todos', id: 't1', ts: stamp(2), fields: { listId: 'l1', text: 'Tea', done: true, position: 'a0' } },
    { collection: 'hardware', id: 'h2', ts: stamp(3), fields: { name: 'HIVE FR (Apr 2016)', position: 'a1', note: 'in the loft' } },
    { collection: 'hardware', id: 'h1', ts: stamp(4), fields: { name: 'ELIXR GB (Feb 2021)', position: 'a0' } },
    { collection: 'hardwareParts', id: 'p2', ts: stamp(5), fields: { hardwareId: 'h1', label: 'CPU', model: 'AMD Ryzen 5 5600X', position: 'a1' } },
    { collection: 'hardwareParts', id: 'p1', ts: stamp(6), fields: { hardwareId: 'h1', label: 'Case', model: 'Cooler Master NR200P', position: 'a0' } },
    { collection: 'hardwareParts', id: 'p3', ts: stamp(7), fields: { hardwareId: 'h2', label: 'HDD', model: 'WD Black 1 To', position: 'a0' } },
    { collection: 'hardwareParts', id: 'p4', ts: stamp(8), fields: { hardwareId: 'h2', label: 'gone', model: '', position: 'a1' } },
    { collection: 'hardwareParts', id: 'p4', ts: stamp(9), deleted: true },
    { collection: 'gamePlatforms', id: 'g1', ts: stamp(10), fields: { name: 'Game Boy', position: 'a0' } },
    { collection: 'games', id: 'g2', ts: stamp(11), fields: { parentId: 'g1', label: 'Tetris', detail: 'boxed', position: 'a0' } },
    { collection: 'recipes', id: 'r1', ts: stamp(12), fields: { name: 'Pancakes', note: 'Mix. '.repeat(1000), position: 'a0' } },
    { collection: 'recipeIngredients', id: 'r2', ts: stamp(13), fields: { parentId: 'r1', label: 'flour', detail: '250 g', position: 'a0' } },
    { collection: 'recipeIngredients', id: 'r3', ts: stamp(14), fields: { parentId: 'r1', label: 'milk', detail: '50 cl', position: 'a1' } },
    { collection: 'recipeSteps', id: 's2', ts: stamp(15), fields: { parentId: 'r1', text: 'mix', from: 'r2', to: 'r3', position: 'a1' } },
    { collection: 'recipeSteps', id: 's1', ts: stamp(16), fields: { parentId: 'r1', text: 'Heat the pan', from: '', to: '', position: 'a0' } },
  ])
  assert.equal(first.status, 200)
  assert.equal(first.body.refused, undefined)
  const exported = (await (await app.request('/api/export/todos.json')).json()) as { lists: unknown; hardware: unknown; games: unknown; gym: unknown; recipes: unknown }
  assert.deepEqual(exported.games, [{ name: 'Game Boy', rows: [{ label: 'Tetris', detail: 'boxed' }] }])
  assert.equal(exported.gym, undefined)
  assert.deepEqual(exported.recipes, [
    {
      name: 'Pancakes',
      note: 'Mix. '.repeat(1000),
      rows: [
        { label: 'flour', detail: '250 g' },
        { label: 'milk', detail: '50 cl' },
      ],
      steps: [{ text: 'Heat the pan' }, { text: 'mix', from: 1, to: 2 }],
    },
  ])
  assert.deepEqual(exported.lists, [{ name: 'Main', tasks: [{ text: 'Tea', done: true }] }])
  assert.deepEqual(exported.hardware, [
    { name: 'ELIXR GB (Feb 2021)', parts: [{ label: 'Case', model: 'Cooler Master NR200P' }, { label: 'CPU', model: 'AMD Ryzen 5 5600X' }] },
    { name: 'HIVE FR (Apr 2016)', note: 'in the loft', parts: [{ label: 'HDD', model: 'WD Black 1 To' }] },
  ])
})

test('sync: offline edits from two devices merge by field, and replays change nothing', async (t) => {
  const { sync } = setup(t)
  await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { listId: 'l1', text: 'milk', done: false, position: 'a0' } }])
  const phone: Op = { collection: 'todos', id: 't1', ts: stamp(5, 'phone'), fields: { text: 'oat milk' } }
  const desk: Op = { collection: 'todos', id: 't1', ts: stamp(4, 'desk'), fields: { done: true, text: 'whole milk' } }
  await sync(1, [phone])
  const after = await sync(1, [desk])
  assert.deepEqual(after.body.records[0]!.data, { listId: 'l1', text: 'oat milk', done: true, position: 'a0' })

  const replay = await sync(after.body.rev, [phone, desk], after.body.epoch)
  assert.equal(replay.body.rev, after.body.rev)
  assert.deepEqual(replay.body.records, [])
})

test('sync: a delete wins over an edit that arrives later', async (t) => {
  const { sync } = setup(t)
  await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk' } }])
  await sync(1, [{ collection: 'todos', id: 't1', ts: stamp(2), deleted: true }])
  const late = await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(9, 'phone'), fields: { text: 'edited offline' } }])
  assert.equal(late.body.records[0]!.deleted, true)
})

test('sync: a bad write is refused by name and the rest of the batch is applied', async (t) => {
  const { sync } = setup(t)
  const good: Op = { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk' } }
  const bad = { collection: 'todos', id: 't2', ts: stamp(2), fields: { admin: true } } as unknown as Op
  const also: Op = { collection: 'todos', id: 't3', ts: stamp(3), fields: { text: 'bread' } }
  const res = await sync(0, [good, bad, also], null, 2)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.refused, [{ index: 1, reason: 'unknown field admin' }])
  assert.deepEqual(res.body.records.map((record) => record.id), ['t1', 't3'])
  assert.equal((await sync(0, [good], null, 2)).body.refused, undefined, 'nothing is said when nothing is refused')
})

test('sync: an app from before refusals were named still has its whole batch refused', async (t) => {
  // It drops everything it sent once a request succeeds, so applying part would lose the rest without a word.
  const { sync } = setup(t)
  const good: Op = { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk' } }
  const bad = { collection: 'todos', id: 't2', ts: stamp(2), fields: { admin: true } } as unknown as Op
  const res = await sync(0, [good, bad])
  assert.equal(res.status, 400)
  assert.equal(res.body.error, 'bad_op')
  assert.deepEqual((await sync(0)).body.records, [])
})

test('sync: a device that knew another database is told to start over', async (t) => {
  const { sync } = setup(t)
  const stale = await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'x' } }], 'some-other-database')
  assert.equal(stale.body.reset, true)
  assert.equal(stale.body.discard, false, 'it is to send what it holds')
  assert.deepEqual((await sync(0)).body.records, [], 'nothing is applied on a reset')
})

test('sync: a database that has gone back in time takes a new name, so every device starts over', async (t) => {
  const { sync, app } = setup(t)
  const { body } = await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'x' } }])
  assert.equal(body.rev, 1)
  // This device has seen change 40 of the database by this name, which now holds only one.
  const ahead = await sync(40, [], body.epoch)
  assert.equal(ahead.body.reset, true)
  assert.equal(ahead.body.discard, false, 'devices fill in what the database lost')
  assert.notEqual(ahead.body.epoch, body.epoch)
  // A second device, which had seen nothing the database lacks, starts over as well.
  const level = await sync(1, [], body.epoch)
  assert.equal(level.body.reset, true)
  assert.equal(level.body.epoch, ahead.body.epoch)
  assert.equal((await sync(1, [], ahead.body.epoch)).body.reset, false)

  // The same is noticed from the articles a device holds.
  const articles = (await (await app.request(`/api/articles?since=7&epoch=${ahead.body.epoch}`)).json()) as { reset: boolean; epoch: string }
  assert.equal(articles.reset, true)
  assert.notEqual(articles.epoch, ahead.body.epoch)
})

test('sync: once a backup was put back, a device takes the server\'s copy, and an old app is held off until it updates', async (t) => {
  const { sync, db } = setup(t)
  const before = (await sync(0)).body.epoch
  renewEpoch(db, true)
  const old = await sync(3, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'x' } }], before)
  assert.equal(old.status, 400, 'told to start over, it would send its deletions and undo the backup')
  assert.equal(old.body.error, 'update_needed')
  const modern = await sync(3, [], before, 2)
  assert.equal(modern.body.reset, true)
  assert.equal(modern.body.discard, true)
  assert.equal((await sync(0, [], null)).body.reset, false, 'a device that has never synced has nothing to start over')
})

test('events: a watcher hears the current revision, then each change', async (t) => {
  const { app, sync } = setup(t)
  const res = await app.request('/api/events')
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
  assert.equal(res.headers.get('content-encoding'), null)
  const reader = res.body!.getReader()
  t.after(() => reader.cancel())
  const decoder = new TextDecoder()
  let seen = ''
  const waitFor = async (pattern: RegExp) => {
    while (!pattern.test(seen)) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`stream ended before ${pattern}; saw ${JSON.stringify(seen)}`)
      seen += decoder.decode(value)
    }
  }
  await waitFor(/event: rev\ndata: 0\n/)
  await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk' } }])
  await waitFor(/event: rev\ndata: 1\n/)
  await waitFor(/event: ping/)
})

test('another website cannot change anything: cross-site requests and plain form posts are refused', async (t) => {
  const { app, sync } = setup(t)
  const body = JSON.stringify({ epoch: null, since: 0, ops: [{ collection: 'lists', id: 'x', ts: stamp(1_798_500_000_000), fields: { name: 'Planted', position: 'a0' } }] })
  const post = (path: string, headers: Record<string, string>, sent: string | undefined = body) => app.request(path, { method: 'POST', headers, body: sent })

  assert.equal((await post('/api/sync', { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await post('/api/sync', { 'content-type': 'application/json', 'sec-fetch-site': 'same-site' })).status, 403)
  assert.equal((await post('/api/sync', { 'content-type': 'text/plain' })).status, 415, 'a body another site can send without asking')
  assert.equal((await post('/api/feeds/refresh', {}, undefined)).status, 415)
  assert.equal((await app.request('/api/feeds/1', { method: 'DELETE', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await app.request('/api/feeds/1', { method: 'DELETE' })).status, 404, 'a request with no body needs no content type')
  assert.deepEqual((await sync(0)).body.records, [], 'nothing got through')

  assert.equal((await post('/api/sync', { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' })).status, 200)
  assert.equal((await sync(0)).body.records.length, 1)
  assert.equal((await app.request('/api/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200, 'reading is not affected')
})

test('feeds can be checked on request, with or without waiting for the answer', async (t) => {
  const { app } = setup(t)
  const post = (path: string) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' } })
  assert.deepEqual(await (await post('/api/feeds/refresh')).json(), { queued: 0 })
  assert.deepEqual(await (await post('/api/feeds/refresh?wait=1')).json(), { checked: 0, added: 0, failed: 0, pending: 0, skipped: 0 })
})
