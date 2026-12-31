import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { createApp } from './app.ts'
import { createCultureService } from './culture/service.ts'
import { openDb } from './db.ts'
import { createFeedService } from './feeds/service.ts'
import type { Net } from './net.ts'

/** Helpers shared by the test files. Nothing here runs in the real server. */

export const testInfo = { version: '9.9.9', startedAt: '2026-01-01T00:00:00.000Z', boots: 3 }

type Page = Response | ((init: RequestInit) => Response | Promise<Response>)

/** A pretend internet: the given addresses answer, everything else is unreachable. */
export function fakeNet(pages: Record<string, Page> = {}, addresses: Record<string, string> = {}) {
  const asked: string[] = []
  const net: Net = {
    fetch: async (url, init) => {
      asked.push(url)
      const page = pages[url]
      if (!page) throw new TypeError('fetch failed')
      return typeof page === 'function' ? page(init) : page.clone()
    },
    lookup: async (host) => [addresses[host] ?? '93.184.216.34'],
  }
  return { net, asked, pages }
}

/** A whole server on a temporary folder, reached without a network. */
export function testServer(t: TestContext, options: { net?: Net; now?: () => number; hostGapMs?: number; dir?: string } = {}) {
  // A test may hand over a data folder it has prepared, such as one holding a backup.
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'void-test-'))
  const db = openDb(dir)
  // No pause between requests to one site, and no spreading of feeds in time, unless a test asks: tests must be quick and exact.
  const feeds = createFeedService({ db, dataDir: dir, net: options.net ?? fakeNet().net, now: options.now, hostGapMs: options.hostGapMs ?? 0, random: () => 0 })
  const culture = createCultureService({ db, dataDir: dir, net: options.net ?? fakeNet().net, now: options.now, paced: false })
  const app = createApp({ info: testInfo, db, feeds, culture, pingEveryMs: 20 })
  // The database must be closed before its folder can be removed.
  t.after(() => {
    feeds.stop()
    culture.stop()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, db, feeds, culture, app }
}
