import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from './app.ts'
import { openDb, recordBoot } from './db.ts'

const info = { version: '9.9.9', startedAt: '2026-01-01T00:00:00.000Z', boots: 3 }

test('boot count survives closing and reopening the data folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'void-db-'))
  try {
    let db = openDb(dir)
    assert.equal(recordBoot(db), 1)
    assert.equal(recordBoot(db), 2)
    db.close()
    db = openDb(dir)
    assert.equal(recordBoot(db), 3)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('status reports version and boots, and is never cached', async () => {
  const res = await createApp({ info }).request('/api/status')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const body = (await res.json()) as typeof info & { now: string }
  assert.equal(body.version, '9.9.9')
  assert.equal(body.boots, 3)
  assert.ok(!Number.isNaN(Date.parse(body.now)))
})

test('unknown api paths are 404 JSON, not the web app', async () => {
  const res = await createApp({ info }).request('/api/nope')
  assert.equal(res.status, 404)
  assert.match(res.headers.get('content-type') ?? '', /json/)
})

test('static files: hashed assets are immutable, the page and other screens are revalidated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'void-static-'))
  try {
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>VOID</title>')
    writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)')
    const app = createApp({ info, staticRoot: dir })

    const asset = await app.request('/assets/app-abc123.js')
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('cache-control') ?? '', /immutable/)

    for (const path of ['/', '/feeds', '/todos']) {
      const page = await app.request(path)
      assert.equal(page.status, 200, path)
      assert.equal(page.headers.get('cache-control'), 'no-cache', path)
      assert.match(await page.text(), /<title>VOID<\/title>/, path)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
