import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { SyncResponse } from '../shared/protocol.ts'
import type { Op } from '../shared/records.ts'
import { createApp } from './app.ts'
import { openDb, recordBoot } from './db.ts'
import { testInfo as info, testServer } from './testing.ts'

const stamp = (ms: number, node = 'devA') => `${String(ms).padStart(13, '0')}-0000-${node}`

function tempDir(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setup(t: TestContext) {
  const { app, db, dir, feeds } = testServer(t)
  const sync = async (since: number, ops: Op[] = [], epoch: string | null = null) => {
    const res = await app.request('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ epoch, since, ops }),
    })
    return { status: res.status, body: (await res.json()) as SyncResponse & { error?: string } }
  }
  return { app, db, dir, feeds, sync }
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
  const { db, feeds } = setup(t)
  const dir = tempDir(t, 'void-static-')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>VOID</title>')
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)')
  const app = createApp({ info, db, feeds, staticRoot: dir })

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

test('sync: refuses bad writes without applying any of the batch', async (t) => {
  const { sync } = setup(t)
  const good: Op = { collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'milk' } }
  const bad = { collection: 'todos', id: 't2', ts: stamp(2), fields: { admin: true } } as unknown as Op
  const res = await sync(0, [good, bad])
  assert.equal(res.status, 400)
  assert.equal(res.body.error, 'bad_op')
  assert.deepEqual((await sync(0)).body.records, [])
})

test('sync: a device that knew another database, or is ahead of this one, is told to start over', async (t) => {
  const { sync } = setup(t)
  const stale = await sync(0, [{ collection: 'todos', id: 't1', ts: stamp(1), fields: { text: 'x' } }], 'some-other-database')
  assert.equal(stale.body.reset, true)
  assert.deepEqual((await sync(0)).body.records, [], 'nothing is applied on a reset')

  const { body } = await sync(0)
  const ahead = await sync(40, [], body.epoch)
  assert.equal(ahead.body.reset, true)
  assert.equal(ahead.body.epoch, body.epoch)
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
