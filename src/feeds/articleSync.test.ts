import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fakeNet, testServer } from '../../server/testing.ts'
import type { Fetch } from '../sync/engine.ts'
import { openLocalDb, type ArticleMeta } from '../sync/localDb.ts'
import { chooseDoomed, dropArticles, readFeeds, staleMarks, syncArticles, type Mark } from './articleSync.ts'

const T0 = Date.UTC(2026, 11, 28, 12)
const DAY = 24 * 60 * 60 * 1000
let seq = 0

const rss = (title: string, ids: string[]) =>
  `<rss version="2.0"><channel><title>${title}</title><link>https://${title}.example/</link>${ids
    .map((id) => `<item><guid>${id}</guid><title>${id}</title><description><![CDATA[<p>Body of ${id}</p>]]></description></item>`)
    .join('')}</channel></rss>`

function setup(t: TestContext) {
  const items = { one: ['a1', 'a2'], two: ['b1'] }
  const { net } = fakeNet({
    'https://one.example/feed': () => new Response(rss('one', items.one)),
    'https://two.example/feed': () => new Response(rss('two', items.two)),
  })
  let now = T0
  const server = testServer(t, { net, now: () => now })
  const fetchFn: Fetch = (url, init) => Promise.resolve(server.app.request(url, init))
  const refresh = async () => {
    now += 31 * 60_000
    server.feeds.refreshAll()
    await server.feeds.idle()
  }
  return { ...server, items, fetchFn, refresh }
}

test('a device downloads articles once, keeps bodies apart, and afterwards only what is new', async (t) => {
  const { feeds, items, fetchFn, refresh } = setup(t)
  await feeds.addFeed('https://one.example/feed')
  await feeds.idle()
  const db = await openLocalDb(`articles-${seq++}`)

  assert.equal((await syncArticles(db, fetchFn)).changed, true)
  const held = await db.getAll('articles')
  assert.deepEqual(held.map((a) => a.title).sort(), ['a1', 'a2'])
  assert.ok(!('html' in held[0]!), 'the list copy carries no body')
  assert.equal(await db.get('bodies', held[0]!.id), `<p>Body of ${held[0]!.title}</p>`)
  assert.deepEqual((await readFeeds(db)).map((f) => f.title), ['one'])

  assert.equal((await syncArticles(db, fetchFn)).changed, false, 'nothing new, nothing changes')

  items.one.push('a3')
  await refresh()
  assert.equal((await syncArticles(db, fetchFn)).changed, true)
  assert.deepEqual((await db.getAll('articles')).map((a) => a.title).sort(), ['a1', 'a2', 'a3'])
})

test('removing a feed removes its articles from the device; an unreachable server changes nothing', async (t) => {
  const { feeds, fetchFn } = setup(t)
  const one = await feeds.addFeed('https://one.example/feed')
  await feeds.addFeed('https://two.example/feed')
  await feeds.idle()
  const db = await openLocalDb(`articles-${seq++}`)
  await syncArticles(db, fetchFn)
  assert.equal((await db.getAll('articles')).length, 3)

  await assert.rejects(syncArticles(db, () => Promise.reject(new TypeError('offline'))))
  assert.equal((await db.getAll('articles')).length, 3)

  feeds.removeFeed(one.feed.id)
  assert.equal((await syncArticles(db, fetchFn)).changed, true)
  assert.deepEqual((await db.getAll('articles')).map((a) => a.title), ['b1'])
  assert.equal((await db.getAllKeys('bodies')).length, 1)
  assert.deepEqual((await readFeeds(db)).map((f) => f.title), ['two'])
})

test('if the server database is replaced, the device throws its articles away and starts again', async (t) => {
  const first = setup(t)
  await first.feeds.addFeed('https://one.example/feed')
  const db = await openLocalDb(`articles-${seq++}`)
  await syncArticles(db, first.fetchFn)

  const second = setup(t)
  await second.feeds.addFeed('https://two.example/feed')
  await syncArticles(db, second.fetchFn)
  assert.deepEqual((await db.getAll('articles')).map((a) => a.title), ['b1'])
  assert.equal((await db.getAllKeys('bodies')).length, 1)
  assert.equal((await syncArticles(db, second.fetchFn)).changed, false)
})

test('what a device lets go of: old read, very old, and anything past the newest 500; never saved', async () => {
  const article = (id: number, fetchedAt = T0): ArticleMeta => ({
    id, feedId: 1, url: null, title: String(id), author: null, publishedAt: fetchedAt, fetchedAt, excerpt: '', thumb: false, lead: null,
  })
  const articles = [
    article(1, T0 - 100 * DAY), // very old, unread
    article(2, T0 - 100 * DAY), // very old but saved
    article(3), // read long ago
    article(4), // read long ago but saved
    article(5), // read recently
    ...Array.from({ length: 510 }, (_, i) => article(100 + i)),
  ]
  const marks = new Map<number, Mark>([
    [2, { read: true, saved: true, readAt: T0 - 99 * DAY, savedAt: T0 - 99 * DAY }],
    [3, { read: true, saved: false, readAt: T0 - 31 * DAY, savedAt: 0 }],
    [4, { read: true, saved: true, readAt: T0 - 31 * DAY, savedAt: T0 - 31 * DAY }],
    [5, { read: true, saved: false, readAt: T0 - 29 * DAY, savedAt: 0 }],
  ])
  const doomed = new Set(chooseDoomed(articles, marks, T0))
  assert.ok(doomed.has(1) && doomed.has(3))
  assert.ok(!doomed.has(2) && !doomed.has(4))
  assert.ok(doomed.has(5), 'article 5 is fine by age but falls outside the newest 500')
  const kept = articles.filter((a) => !doomed.has(a.id))
  assert.equal(kept.length, 502)
  assert.equal(Math.min(...kept.filter((a) => a.id >= 100).map((a) => a.id)), 110)

  const db = await openLocalDb(`articles-${seq++}`)
  for (const a of articles.slice(0, 5)) {
    await db.put('articles', a)
    await db.put('bodies', 'x', a.id)
  }
  await dropArticles(db, [1, 3])
  assert.deepEqual(await db.getAllKeys('articles'), [2, 4, 5])
  assert.deepEqual(await db.getAllKeys('bodies'), [2, 4, 5])
})

test('an article un-saved by a slip is kept for 30 days; the newest 500 are the newest by date, not by arrival', () => {
  const article = (id: number, publishedAt: number, fetchedAt = T0): ArticleMeta => ({
    id, feedId: 1, url: null, title: String(id), author: null, publishedAt, fetchedAt, excerpt: '', thumb: false, lead: null,
  })
  const articles = [
    article(1, T0 - 200 * DAY, T0 - 200 * DAY), // old, un-saved yesterday
    article(2, T0 - 200 * DAY, T0 - 200 * DAY), // old, un-saved long ago
    article(3, T0), // published today, although it arrived before everything below
    ...Array.from({ length: 510 }, (_, i) => article(100 + i, T0 - DAY - i)), // arrived later, published earlier
  ]
  const marks = new Map<number, Mark>([
    [1, { read: true, saved: false, readAt: T0 - 150 * DAY, savedAt: T0 - DAY }],
    [2, { read: true, saved: false, readAt: T0 - 150 * DAY, savedAt: T0 - 31 * DAY }],
  ])
  const doomed = new Set(chooseDoomed(articles, marks, T0))
  assert.ok(!doomed.has(1), 'un-saved yesterday: still here, so the slip can be undone')
  assert.ok(doomed.has(2), 'un-saved over 30 days ago: the usual rules apply again')
  assert.ok(!doomed.has(3), 'the lowest id, but the newest article')
  assert.equal(articles.filter((a) => !doomed.has(a.id)).length, 501)
  assert.ok(!doomed.has(100) && doomed.has(609), 'what goes is what was published earliest')
})

test('a read mark outlives its article leaving the device, so the article is still read if it comes back', () => {
  const marks = new Map<number, Mark>([
    [1, { read: true, saved: false, readAt: T0 - 5 * DAY, savedAt: 0 }], // read last week, pushed out of the newest 500
    [2, { read: true, saved: false, readAt: T0 - 32 * DAY, savedAt: 0 }], // read so long ago the server has cleared the article out
    [3, { read: false, saved: false, readAt: T0 - 5 * DAY, savedAt: 0 }], // marked unread again: the same as no mark
    [4, { read: true, saved: false, readAt: T0 - 60 * DAY, savedAt: T0 - DAY }], // un-saved yesterday
    [5, { read: true, saved: false, readAt: T0 - 60 * DAY, savedAt: 0 }], // old, but its article is still here
    [9, { read: true, saved: false, readAt: T0 - 60 * DAY, savedAt: 0 }], // newer than any article here: may have arrived first
  ])
  assert.deepEqual(staleMarks(marks, (id) => id === 5, 8, T0), [2, 3])
})
