import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import type { ArticlesResponse } from '../../shared/protocol.ts'
import type { Op } from '../../shared/records.ts'
import { applyOps, changesSince, currentRev } from '../records.ts'
import { fakeNet, testServer } from '../testing.ts'
import { FeedProblem } from './service.ts'

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.UTC(2026, 11, 28, 12)
const stamp = (ms: number) => `${String(ms).padStart(13, '0')}-0000-test`

type Item = { id: string; title?: string; body?: string; date?: number; extra?: string; link?: string | null }

function rss(items: Item[], title = 'Kernel Notes'): string {
  const xml = items.map((item) => {
    const link = item.link === null ? '' : `<link>${item.link ?? `https://kernel.example/posts/${item.id}`}</link>`
    return `<item><guid isPermaLink="false">${item.id}</guid><title>${item.title ?? `Post ${item.id}`}</title>${link}
      <pubDate>${new Date(item.date ?? T0 - DAY).toUTCString()}</pubDate>
      <description><![CDATA[${item.body ?? `<p>Body of ${item.id}</p>`}]]></description>${item.extra ?? ''}</item>`
  })
  return `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
    <title>${title}</title><link>https://kernel.example/</link>${xml.join('\n')}</channel></rss>`
}

const xml = (body: string, headers: Record<string, string> = {}) => () =>
  new Response(body, { headers: { 'content-type': 'application/rss+xml', ...headers } })

let cachedPhoto: Buffer | undefined
async function photo(): Promise<Buffer> {
  cachedPhoto ??= await sharp({ create: { width: 640, height: 400, channels: 3, background: '#1f3a5f' } }).jpeg().toBuffer()
  return cachedPhoto
}
const jpeg = (bytes: Buffer) => () => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg' } })

test('subscribing by feed address stores its articles, cleaned, with thumbnails from the feed', async (t) => {
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': xml(
      rss([
        { id: 'a', date: T0 - 2 * DAY, body: '<p>Hello <script>alert(1)</script>world</p>', extra: '<media:thumbnail url="https://cdn.example/a.jpg"/>' },
        { id: 'b', date: T0 - DAY, body: '<p>Second</p><img src="https://cdn.example/b.jpg" width="640" height="400">' },
      ]),
    ),
    'https://cdn.example/a.jpg': jpeg(await photo()),
    'https://cdn.example/b.jpg': jpeg(await photo()),
  })
  const { feeds, dir } = testServer(t, { net, now: () => T0 })
  const { feed, added } = await feeds.addFeed('kernel.example/feed.xml')
  assert.equal(added, true)
  assert.deepEqual({ title: feed.title, url: feed.url, siteUrl: feed.siteUrl, error: feed.error }, {
    title: 'Kernel Notes',
    url: 'https://kernel.example/feed.xml',
    siteUrl: 'https://kernel.example/',
    error: null,
  })
  await feeds.idle()

  const { articles, more } = feeds.page(0)
  assert.equal(more, false)
  const [a, b] = [...articles].sort((x, y) => x.id - y.id)
  assert.equal(a!.title, 'Post a')
  assert.equal(a!.html, '<p>Hello world</p>')
  assert.equal(a!.excerpt, 'Hello world')
  assert.equal(a!.publishedAt, T0 - 2 * DAY)
  assert.equal(a!.thumb, true)
  assert.match(a!.lead ?? '', /^\/api\/img\//, 'a body without pictures gets the feed picture as its lead')
  assert.equal(b!.thumb, true, 'the first picture in the body serves as the thumbnail')
  assert.equal(b!.lead, null, 'a body with its own picture needs no lead')
  assert.ok(a!.id < b!.id, 'ids rise with time')

  const thumb = feeds.thumb(a!.id)!
  assert.equal(thumb.type, 'image/webp')
  const meta = await sharp(thumb.data).metadata()
  assert.deepEqual([meta.width, meta.height], [192, 192])
  assert.ok(existsSync(join(dir, 'thumbs', String(a!.id))))

  // The card layout's wide picture is made alongside.
  const card = (await feeds.card(a!.id))!
  assert.equal(card.type, 'image/webp')
  const cardMeta = await sharp(card.data).metadata()
  assert.deepEqual([cardMeta.width, cardMeta.height], [640, 400])
  // An article from before cards existed gets its card the first time it is asked for.
  rmSync(join(dir, 'cards', String(a!.id)))
  const [first, second] = await Promise.all([feeds.card(a!.id), feeds.card(a!.id)])
  assert.equal(first, second, 'two requests at once share one download')
  assert.ok(existsSync(join(dir, 'cards', String(a!.id))))
  assert.equal(await feeds.card(999), null, 'an unknown article has no card')

  const again = await feeds.addFeed('https://kernel.example/feed.xml')
  assert.equal(again.added, false)
  assert.equal(again.feed.id, feed.id)
})

test('subscribing by website address finds the feed the page advertises', async (t) => {
  const { net } = fakeNet({
    'https://blog.example/': () =>
      new Response('<html><head><link rel="alternate" type="application/rss+xml" href="/rss"></head><body>Hi</body></html>', {
        headers: { 'content-type': 'text/html' },
      }),
    'https://blog.example/rss': xml(rss([{ id: 'x' }], 'The Blog')),
  })
  const { feeds } = testServer(t, { net, now: () => T0 })
  const { feed } = await feeds.addFeed(' blog.example ')
  assert.equal(feed.url, 'https://blog.example/rss')
  assert.equal(feed.title, 'The Blog')
  assert.equal((await feeds.addFeed('https://blog.example/')).added, false, 'the same site again is recognised')
})

test('a Steam developer page is followed through its own news feed, and keeps the developer\'s name', async (t) => {
  let now = T0
  let items: Item[] = [{ id: 'a' }]
  const { net } = fakeNet({
    'https://store.steampowered.com/developer/valve': () =>
      new Response('<html><head><title>Steam Developer: Valve</title></head><body><div data-props="{&quot;clanAccountID&quot;:4}"></div></body></html>', {
        headers: { 'content-type': 'text/html' },
      }),
    'https://store.steampowered.com/feeds/news/group/4/': () => xml(rss(items, '4 RSS Feed'))(),
  })
  const { feeds } = testServer(t, { net, now: () => now })
  const { feed, added } = await feeds.addFeed('store.steampowered.com/developer/valve')
  assert.equal(added, true)
  assert.equal(feed.url, 'https://store.steampowered.com/feeds/news/group/4/')
  assert.equal(feed.title, 'Valve')
  assert.equal((await feeds.addFeed('https://store.steampowered.com/developer/valve')).added, false, 'the same developer again is recognised')

  items = [{ id: 'a' }, { id: 'b', date: T0 }]
  now += 31 * 60 * 1000
  await feeds.refreshAll()
  await feeds.idle()
  assert.equal(feeds.page(0).articles.length, 2)
  assert.equal(feeds.listFeeds()[0].title, 'Valve', 'the feed\'s own numbered title does not replace the name')
})

test('a page with no advertised feed is tried at the usual addresses, and problems are explained', async (t) => {
  const { net } = fakeNet({
    'https://plain.example/': () => new Response('<html><head></head></html>', { headers: { 'content-type': 'text/html' } }),
    'https://plain.example/feed.xml': xml(rss([{ id: 'x' }], 'Plain')),
    'https://nofeed.example/': () => new Response('<html></html>'),
    'https://broken.example/': () => new Response('nope', { status: 404 }),
  })
  const { feeds } = testServer(t, { net, now: () => T0 })
  assert.equal((await feeds.addFeed('https://plain.example/')).feed.url, 'https://plain.example/feed.xml')
  await assert.rejects(feeds.addFeed('https://nofeed.example/'), (e) => e instanceof FeedProblem && /No feed found/.test(e.message))
  await assert.rejects(feeds.addFeed('https://broken.example/'), /answered with error 404/)
  await assert.rejects(feeds.addFeed('https://offline.example/'), /could not reach offline\.example/)
  await assert.rejects(feeds.addFeed(''), /Type the address/)
  await assert.rejects(feeds.addFeed('not a url at all'), /does not look like a web address/)
  await assert.rejects(feeds.addFeed('javascript:alert(1)'), /does not look like a web address/)
  assert.equal(feeds.listFeeds().length, 1)
})

test('polling adds only what is new, sends cache headers, and records then clears errors', async (t) => {
  let now = T0
  let items: Item[] = [{ id: 'a' }]
  let mode: 'ok' | 'down' | 'garbage' = 'ok'
  const seen: (string | null)[] = []
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': (init) => {
      const headers = new Headers(init.headers)
      seen.push(headers.get('if-none-match'))
      if (mode === 'down') return new Response('oops', { status: 503 })
      if (mode === 'garbage') return new Response('<html>parked domain</html>')
      if (headers.get('if-none-match') === '"v1"' && items.length === 1) return new Response(null, { status: 304 })
      return new Response(rss(items), { headers: { etag: '"v1"' } })
    },
  })
  const { feeds } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://kernel.example/feed.xml')
  const titles = () => feeds.page(0).articles.map((a) => a.title).sort()
  const refresh = async () => {
    now += 31 * 60_000
    feeds.refreshAll()
    await feeds.idle()
  }

  await refresh()
  await refresh()
  assert.deepEqual(seen, [null, null, '"v1"'], 'the second poll is conditional')
  assert.deepEqual(titles(), ['Post a'])

  items = [{ id: 'a', title: 'Post a, retitled' }, { id: 'b' }]
  await refresh()
  assert.deepEqual(titles(), ['Post a', 'Post b'], 'a known article is not duplicated or rewritten')

  mode = 'down'
  await refresh()
  assert.equal(feeds.listFeeds()[0]!.error, 'the site answered with error 503')
  mode = 'garbage'
  await refresh()
  assert.equal(feeds.listFeeds()[0]!.error, 'the address no longer returns a feed')
  mode = 'ok'
  await refresh()
  assert.equal(feeds.listFeeds()[0]!.error, null)
  assert.deepEqual(titles(), ['Post a', 'Post b'])
})

test('a long back catalogue: only the newest are taken on subscribing, and the rest never show up as news', async (t) => {
  let now = T0
  const items: Item[] = Array.from({ length: 70 }, (_, i) => ({ id: `old-${i}`, date: T0 - (i + 1) * DAY }))
  const { net } = fakeNet({ 'https://kernel.example/feed.xml': () => new Response(rss(items)) })
  const { feeds } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://kernel.example/feed.xml')
  const first = feeds.page(0).articles
  assert.equal(first.length, 40)
  assert.ok(first.some((a) => a.title === 'Post old-0') && !first.some((a) => a.title === 'Post old-40'))

  items.unshift({ id: 'fresh', date: T0 })
  now += 31 * 60_000
  feeds.refreshAll()
  await feeds.idle()
  const all = [...first, ...feeds.page(first.at(-1)!.id).articles]
  assert.equal(feeds.page(0).articles.length, 41, 'exactly one article is new')
  assert.ok(all.some((a) => a.title === 'Post fresh'))
})

test('without a picture in the feed, the article page is asked for one; private addresses are never contacted', async (t) => {
  const { net, asked } = fakeNet(
    {
      'https://kernel.example/feed.xml': xml(
        rss([
          { id: 'og' },
          { id: 'lan', body: '<p>x</p><img src="http://nas.lan/secret.jpg" width="640" height="400">' },
          { id: 'nolink', link: null },
          { id: 'tiny', extra: '<media:thumbnail url="https://cdn.example/icon.png"/>' },
        ]),
      ),
      'https://kernel.example/posts/og': () => new Response('<html><head><meta property="og:image" content="/og.jpg"></head></html>'),
      'https://kernel.example/og.jpg': jpeg(await photo()),
      'http://nas.lan/secret.jpg': jpeg(await photo()),
      'https://cdn.example/icon.png': jpeg(await sharp({ create: { width: 32, height: 32, channels: 3, background: '#fff' } }).png().toBuffer()),
    },
    { 'nas.lan': '192.168.1.20' },
  )
  const { feeds } = testServer(t, { net, now: () => T0 })
  await feeds.addFeed('https://kernel.example/feed.xml')
  await feeds.idle()
  const byTitle = Object.fromEntries(feeds.page(0).articles.map((a) => [a.title, a]))
  assert.equal(byTitle['Post og']!.thumb, true)
  assert.equal(byTitle['Post lan']!.thumb, false)
  assert.equal(byTitle['Post nolink']!.thumb, false)
  assert.equal(byTitle['Post tiny']!.thumb, false, 'icons are too small to be thumbnails')
  assert.ok(!asked.includes('http://nas.lan/secret.jpg'))
})

test('old articles are cleared out: read after 30 days, unread after 90, saved never; cleared ones do not come back', async (t) => {
  let now = T0
  const items: Item[] = ['read-old', 'read-recent', 'saved-old', 'unread'].map((id) => ({ id }))
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': () => new Response(rss(items)),
    'https://kernel.example/posts/read-old': () => new Response('<html></html>'),
  })
  const { feeds, db } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://kernel.example/feed.xml')
  await feeds.idle()
  const id = (title: string) => String(feeds.page(0).articles.find((a) => a.title === `Post ${title}`)!.id)
  const mark = (title: string, at: number, fields: Op['fields']): Op => ({ collection: 'articleState', id: id(title), ts: stamp(at), fields })
  applyOps(db, [
    mark('read-old', T0, { read: true }),
    mark('saved-old', T0, { read: true, saved: true }),
    mark('read-recent', T0 + 20 * DAY, { read: true }),
  ])
  const titles = () => feeds.page(0).articles.map((a) => a.title.replace('Post ', '')).sort()

  now = T0 + 31 * DAY
  feeds.purge()
  assert.deepEqual(titles(), ['read-recent', 'saved-old', 'unread'])
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM records WHERE collection = 'articleState'`).get()!.n, 2, 'the mark goes with the article')

  feeds.refreshAll()
  await feeds.idle()
  assert.deepEqual(titles(), ['read-recent', 'saved-old', 'unread'], 'still listed by the feed, but not taken again')

  now = T0 + 91 * DAY
  feeds.purge()
  assert.deepEqual(titles(), ['saved-old'])

  items.splice(0, items.length, { id: 'saved-old' }, { id: 'brand-new' })
  feeds.refreshAll()
  await feeds.idle()
  assert.deepEqual(titles(), ['brand-new', 'saved-old'])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM articles').get()!.n, 2, 'rows the feed dropped are forgotten for good')
})

test('devices are sent the newest 500 articles plus anything saved, in pages', async (t) => {
  let now = T0
  let batch = 0
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': () => new Response(rss(Array.from({ length: 180 }, (_, i) => ({ id: `${batch}-${i}`, link: null })))),
  })
  const { feeds, db, app } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://kernel.example/feed.xml')
  const oldest = feeds.page(0).articles[0]!
  for (batch = 1; batch <= 3; batch++) {
    now += 31 * 60_000
    feeds.refreshAll()
    await feeds.idle()
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM articles').get()!.n, 40 + 3 * 180)

  const download = async (since: number, epoch = '') => {
    const got: ArticlesResponse['articles'] = []
    let cursor = since
    let pages = 0
    let reset = false
    for (;;) {
      const res = (await (await app.request(`/api/articles?since=${cursor}&epoch=${epoch}`)).json()) as ArticlesResponse
      // As a device does: after a reset, carry on under the database's real name.
      reset ||= res.reset
      epoch = res.epoch
      got.push(...res.articles)
      cursor = res.next
      pages++
      if (!res.more) return { got, cursor, pages, epoch, reset }
    }
  }
  const first = await download(0)
  assert.equal(first.got.length, 500)
  assert.ok(first.pages > 1)
  assert.ok(!first.got.some((a) => a.id === oldest.id), 'the oldest article is outside the window')
  assert.equal(new Set(first.got.map((a) => a.id)).size, 500)

  assert.deepEqual((await download(first.cursor, first.epoch)).got, [], 'nothing new, nothing sent')

  // Saving the old article on one device makes it reach the others.
  const save = await app.request('/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ epoch: null, since: 0, ops: [{ collection: 'articleState', id: String(oldest.id), ts: stamp(now), fields: { saved: true } }] }),
  })
  assert.equal(save.status, 200)
  const after = await download(first.cursor, first.epoch)
  assert.deepEqual(after.got.map((a) => a.id), [oldest.id])

  const stale = await download(first.cursor, 'another-database')
  assert.equal(stale.reset, true)
  assert.equal(stale.got.length, 501, 'a device from another database starts again from nothing')
})

test('pictures in article bodies are fetched only through addresses this server signed', async (t) => {
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': xml(rss([{ id: 'a', body: '<p>x</p><img src="https://cdn.example/big.jpg">' }])),
    'https://cdn.example/big.jpg': jpeg(await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#333' } }).jpeg().toBuffer()),
    'https://cdn.example/page.html': () => new Response('<html><script>alert(1)</script></html>', { headers: { 'content-type': 'image/jpeg' } }),
  })
  const { feeds, app } = testServer(t, { net, now: () => T0 })
  await feeds.addFeed('https://kernel.example/feed.xml')
  const src = /src="([^"]+)"/.exec(feeds.page(0).articles[0]!.html)![1]!
  const res = await app.request(src)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/webp')
  assert.match(res.headers.get('cache-control') ?? '', /immutable/)
  assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.equal((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width, 1400, 'large pictures are shrunk')

  const [, , , signature] = src.split('/')
  const other = Buffer.from('https://cdn.example/page.html').toString('base64url')
  assert.equal((await app.request(`/api/img/${signature}/${other}`)).status, 404, 'a signature does not carry over to another address')
  assert.equal((await app.request(`/api/img/xxxx/${other}`)).status, 404)
  assert.equal((await app.request('/api/thumb/999')).status, 404)
  assert.equal((await app.request('/api/thumb/abc')).status, 404)
})

test('feeds can be renamed and removed over the API, and removal takes articles, marks and thumbnails along', async (t) => {
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': xml(rss([{ id: 'a', extra: '<media:thumbnail url="https://cdn.example/a.jpg"/>' }])),
    'https://cdn.example/a.jpg': jpeg(await photo()),
  })
  const { feeds, app, db, dir } = testServer(t, { net, now: () => T0 })
  const json = (method: string, path: string, body?: unknown) =>
    app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

  const bad = await json('POST', '/api/feeds', { url: 'https://missing.example/' })
  assert.equal(bad.status, 400)
  assert.match(((await bad.json()) as { error: string }).error, /could not reach missing\.example/)

  const added = (await (await json('POST', '/api/feeds', { url: 'https://kernel.example/feed.xml' })).json()) as { feed: { id: number } }
  await feeds.idle()
  const articleId = feeds.page(0).articles[0]!.id
  applyOps(db, [{ collection: 'articleState', id: String(articleId), ts: stamp(T0), fields: { read: true } }])
  assert.equal((await app.request(`/api/thumb/${articleId}`)).status, 200)
  const card = await app.request(`/api/card/${articleId}`)
  assert.deepEqual([card.status, card.headers.get('content-type')], [200, 'image/webp'])

  assert.equal((await json('PATCH', `/api/feeds/${added.feed.id}`, { title: '  My name  ' })).status, 200)
  assert.equal(feeds.listFeeds()[0]!.title, 'My name')
  assert.equal((await json('PATCH', `/api/feeds/${added.feed.id}`, { title: null })).status, 200)
  assert.equal(feeds.listFeeds()[0]!.title, 'Kernel Notes')
  assert.equal((await json('PATCH', '/api/feeds/999', { title: 'x' })).status, 404)

  assert.equal((await json('DELETE', `/api/feeds/${added.feed.id}`)).status, 200)
  assert.equal((await json('DELETE', `/api/feeds/${added.feed.id}`)).status, 404)
  assert.deepEqual(feeds.page(0).articles, [])
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM records WHERE collection = 'articleState'`).get()!.n, 0)
  assert.equal(existsSync(join(dir, 'thumbs', String(articleId))), false)
  assert.equal((await app.request(`/api/thumb/${articleId}`)).status, 404)
  assert.equal(existsSync(join(dir, 'cards', String(articleId))), false)
  const noCard = await app.request(`/api/card/${articleId}`)
  assert.deepEqual([noCard.status, noCard.headers.get('cache-control')], [404, 'no-store'])
})

test('OPML import subscribes to what is new and fetches in the background; export lists every feed', async (t) => {
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': xml(rss([{ id: 'a' }])),
    'https://slow.example/atom.xml': xml(rss([{ id: 's' }], 'Slow Web (real title)')),
  })
  const { feeds, app } = testServer(t, { net, now: () => T0 })
  await feeds.addFeed('https://kernel.example/feed.xml')
  const opml = `<opml><body><outline text="Folder">
    <outline text="Kernel" xmlUrl="https://kernel.example/feed.xml"/>
    <outline text="Slow" xmlUrl="https://slow.example/atom.xml"/>
    <outline text="Dead" xmlUrl="https://dead.example/rss"/></outline></body></opml>`
  const asXml = { 'content-type': 'text/xml' }
  const res = await app.request('/api/opml', { method: 'POST', headers: asXml, body: opml })
  assert.deepEqual(await res.json(), { added: 2, existing: 1 })
  await feeds.idle()
  const list = feeds.listFeeds()
  assert.deepEqual(list.map((f) => f.title), ['Dead', 'Kernel Notes', 'Slow'], 'imported feeds keep the names from the file')
  assert.equal(list[0]!.error, 'could not reach dead.example')
  assert.equal(feeds.page(0).articles.length, 2)

  const empty = await app.request('/api/opml', { method: 'POST', headers: asXml, body: '<opml><body/></opml>' })
  assert.equal(empty.status, 400)
  assert.deepEqual(await empty.json(), { error: 'No feeds found in that file.' })

  const exported = await app.request('/api/opml')
  assert.match(exported.headers.get('content-disposition') ?? '', /void-feeds\.opml/)
  const text = await exported.text()
  for (const url of ['https://kernel.example/feed.xml', 'https://slow.example/atom.xml', 'https://dead.example/rss']) assert.ok(text.includes(url))
})

test('the app is told when articles change', async (t) => {
  const { net } = fakeNet({ 'https://kernel.example/feed.xml': xml(rss([{ id: 'a' }])) })
  const { feeds } = testServer(t, { net, now: () => T0 })
  const heard: number[] = []
  feeds.subscribe((rev) => heard.push(rev))
  await feeds.addFeed('https://kernel.example/feed.xml')
  await feeds.idle()
  assert.ok(heard.length >= 1)
  assert.equal(heard.at(-1), feeds.rev())
})

test('a feed whose first fetches fail still takes only the newest once it answers', async (t) => {
  let now = T0
  let up = false
  const items: Item[] = Array.from({ length: 70 }, (_, i) => ({ id: `old-${i}`, date: T0 - (i + 1) * DAY, link: null }))
  const { net } = fakeNet({ 'https://kernel.example/feed.xml': () => (up ? new Response(rss(items)) : new Response('busy', { status: 503 })) })
  const { feeds } = testServer(t, { net, now: () => now })
  feeds.importOpml('<opml><body><outline text="Kernel" xmlUrl="https://kernel.example/feed.xml"/></body></opml>')
  await feeds.idle()
  assert.equal(feeds.listFeeds()[0]!.error, 'the site answered with error 503')

  up = true
  now += 31 * 60_000
  feeds.refreshAll()
  await feeds.idle()
  assert.equal(feeds.page(0).articles.length, 40)
})

test('feed:// addresses work, and a feed is never queued twice', async (t) => {
  let now = T0
  const { net, asked } = fakeNet({ 'https://kernel.example/feed.xml': xml(rss([{ id: 'a', link: null }])) })
  const { feeds } = testServer(t, { net, now: () => now })
  assert.equal((await feeds.addFeed('feed://kernel.example/feed.xml')).feed.url, 'https://kernel.example/feed.xml')
  assert.equal((await feeds.addFeed('feed:https://kernel.example/feed.xml')).added, false)
  asked.length = 0
  assert.equal(feeds.refreshAll(), 0, 'fetched a moment ago, so left alone')
  now += 6 * 60_000
  assert.equal(feeds.refreshAll(), 1)
  assert.equal(feeds.refreshAll(), 0, 'already waiting to be fetched')
  await feeds.idle()
  assert.equal(asked.length, 1)
})

test('only an address the user gave may be on the home network, and only directly', async (t) => {
  const addresses: Record<string, string> = { 'nas.lan': '192.168.1.20' }
  const moved = (to: string) => () => new Response(null, { status: 302, headers: { location: to } })
  const page = (href: string) => () =>
    new Response(`<html><head><link rel="alternate" type="application/rss+xml" href="${href}"></head></html>`, { headers: { 'content-type': 'text/html' } })
  const { net, asked } = fakeNet(
    {
      'http://nas.lan/feed.xml': xml(rss([{ id: 'n', link: null }], 'Home Server')),
      'http://nas.lan/': page('/feed.xml'),
      'https://sneaky.example/feed': moved('http://nas.lan/feed.xml'),
      'https://pointer.example/': page('http://nas.lan/feed.xml'),
      'https://kernel.example/feed.xml': xml(rss([{ id: 'a', link: null }])),
    },
    addresses,
  )
  let now = T0
  const { feeds } = testServer(t, { net, now: () => now })

  await assert.rejects(feeds.addFeed('https://sneaky.example/feed'), /nas\.lan is on a private network/, 'a public address may not redirect inwards')
  await assert.rejects(feeds.addFeed('https://pointer.example/'), /No feed found/, 'nor may a public page point inwards')
  assert.ok(!asked.some((url) => url.startsWith('http://nas.lan/')))

  assert.equal((await feeds.addFeed('http://nas.lan/')).feed.title, 'Home Server', 'typed by the user, with its own feed link')
  await feeds.addFeed('https://kernel.example/feed.xml')

  // Later the public feed's name starts pointing at the home network.
  addresses['kernel.example'] = '10.0.0.5'
  asked.length = 0
  now += 31 * 60_000
  feeds.refreshAll()
  await feeds.idle()
  const byTitle = Object.fromEntries(feeds.listFeeds().map((feed) => [feed.title, feed.error]))
  assert.deepEqual(byTitle, { 'Home Server': null, 'Kernel Notes': 'kernel.example is on a private network' })
  assert.deepEqual(asked, ['http://nas.lan/feed.xml'])
})

test('the newest 500 are the newest by date, whatever order the feeds were added in', async (t) => {
  // One feed with today's news, added first, then thirteen with only old posts: 560 articles in all.
  const pages: Record<string, () => Response> = {}
  const feedItems = (feed: number): Item[] =>
    Array.from({ length: 40 }, (_, i) => ({ id: `${feed}-${i}`, link: null, date: feed === 0 ? T0 - i * 60_000 : T0 - (100 + feed) * DAY - i * 60_000 }))
  for (let feed = 0; feed <= 13; feed++) pages[`https://f${feed}.example/rss`] = () => new Response(rss(feedItems(feed), `Feed ${feed}`))
  const { feeds } = testServer(t, { net: fakeNet(pages).net, now: () => T0 })
  const ids: number[] = []
  for (let feed = 0; feed <= 13; feed++) ids.push((await feeds.addFeed(`https://f${feed}.example/rss`)).feed.id)

  const download = (since: number) => {
    const got = []
    for (;;) {
      const page = feeds.page(since)
      got.push(...page.articles)
      since = page.next
      if (!page.more) return { got, cursor: since }
    }
  }
  const first = download(0)
  const perFeed = (feed: number) => first.got.filter((a) => a.feedId === ids[feed]).length
  assert.equal(first.got.length, 500)
  assert.equal(perFeed(0), 40, 'today’s articles arrived first and are all there')
  assert.deepEqual([perFeed(11), perFeed(12), perFeed(13)], [40, 20, 0], 'what is left out is what was published earliest')

  // Removing a feed lets 40 older articles move up. A device already level must still get them.
  feeds.removeFeed(ids[1]!)
  const moved = download(first.cursor).got
  assert.equal(moved.length, 40)
  assert.deepEqual([moved.filter((a) => a.feedId === ids[12]).length, moved.filter((a) => a.feedId === ids[13]).length], [20, 20])
  assert.equal(download(0).got.length, 500)
})

test('an old article un-saved by a slip stays for 30 days, on the server and for other devices', async (t) => {
  let now = T0
  const { net } = fakeNet({ 'https://kernel.example/feed.xml': () => new Response(rss([{ id: 'keeper', link: null }])) })
  const { feeds, db } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://kernel.example/feed.xml')
  const id = String(feeds.page(0).articles[0]!.id)
  const mark = (at: number, fields: Op['fields']): Op => ({ collection: 'articleState', id, ts: stamp(at), fields })
  applyOps(db, [mark(T0, { read: true, saved: true })])

  now = T0 + 200 * DAY
  feeds.purge()
  assert.equal(feeds.page(0).articles.length, 1, 'saved: kept however old')

  applyOps(db, [mark(now, { saved: false })])
  now += DAY
  feeds.purge()
  assert.equal(feeds.page(0).articles.length, 1, 'un-saved yesterday: still here')
  applyOps(db, [mark(now, { saved: true })])

  applyOps(db, [mark(now + 1, { saved: false })])
  now += 31 * DAY
  feeds.purge()
  assert.equal(feeds.page(0).articles.length, 0, 'un-saved for good: cleared out after 30 days')
})

test('a thumbnail that cannot be stored costs the picture, not the server', async (t) => {
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': xml(rss([{ id: 'a', link: null, extra: '<media:thumbnail url="https://cdn.example/a.jpg"/>' }])),
    'https://cdn.example/a.jpg': jpeg(await photo()),
  })
  const { feeds, dir } = testServer(t, { net, now: () => T0 })
  // A file where the thumbnail folder should be makes every write there fail.
  rmSync(join(dir, 'thumbs'), { recursive: true })
  writeFileSync(join(dir, 'thumbs'), '')
  await feeds.addFeed('https://kernel.example/feed.xml')
  await feeds.idle()
  assert.equal(feeds.page(0).articles[0]!.thumb, false)
})

test('checking every feed on request waits for the answers and says what came of it', async (t) => {
  let items: Item[] = [{ id: 'a' }]
  let slow: (() => void) | null = null
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': () => new Response(rss(items)),
    'https://down.example/feed.xml': () => new Response('oops', { status: 503 }),
    'https://slow.example/feed.xml': () => new Promise<Response>((resolve) => (slow = () => resolve(new Response(rss([{ id: 's' }], 'Slow'))))),
  })
  let now = T0
  const later = () => (now += 6 * 60_000)
  const { feeds } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://kernel.example/feed.xml')
  feeds.importOpml('<opml><body><outline text="Down" xmlUrl="https://down.example/feed.xml"/></body></opml>')
  await feeds.idle()

  assert.deepEqual(await feeds.refreshAllAndWait(), { checked: 0, added: 0, failed: 0, pending: 0, skipped: 2 }, 'feeds fetched moments ago are left alone')
  later()
  assert.deepEqual(await feeds.refreshAllAndWait(), { checked: 2, added: 0, failed: 1, pending: 0, skipped: 0 }, 'nothing new, and one feed is down')
  items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  later()
  assert.deepEqual(await feeds.refreshAllAndWait(), { checked: 2, added: 2, failed: 1, pending: 0, skipped: 0 })

  // A feed that does not answer in time is reported as pending, and a fetch already under way is waited for, not started twice.
  feeds.importOpml('<opml><body><outline text="Slow" xmlUrl="https://slow.example/feed.xml"/></body></opml>')
  later()
  assert.deepEqual(await feeds.refreshAllAndWait(20), { checked: 3, added: 0, failed: 1, pending: 1, skipped: 0 })
  const waited = feeds.refreshAllAndWait()
  slow!()
  assert.deepEqual(await waited, { checked: 1, added: 1, failed: 0, pending: 0, skipped: 2 }, 'the two that answered a moment ago are not asked again')
  await feeds.idle()
})

test('an article that comes back into the newest 500 brings its read mark with it', async (t) => {
  let now = T0
  let batch = 0
  const { net } = fakeNet({
    'https://old.example/feed.xml': () => new Response(rss([{ id: 'old', link: null, date: T0 - 20 * DAY }], 'Old')),
    'https://busy.example/feed.xml': () => new Response(rss(Array.from({ length: 180 }, (_, i) => ({ id: `${batch}-${i}`, link: null })), 'Busy')),
  })
  const { feeds, db } = testServer(t, { net, now: () => now })
  await feeds.addFeed('https://old.example/feed.xml')
  const old = feeds.page(0).articles[0]!
  applyOps(db, [{ collection: 'articleState', id: String(old.id), ts: stamp(now), fields: { read: true } } satisfies Op])
  const busy = (await feeds.addFeed('https://busy.example/feed.xml')).feed
  for (batch = 1; batch <= 3; batch++) {
    now += 31 * 60_000
    feeds.refreshAll()
    await feeds.idle()
  }
  // A device that is level with the server: it has let the old article go, and its mark with it.
  const articlesAt = feeds.rev()
  const marksAt = currentRev(db)
  assert.ok(!feeds.page(0).articles.some((a) => a.id === old.id) && feeds.page(0).more, 'the old article is outside the newest 500')

  feeds.removeFeed(busy.id)
  assert.deepEqual(feeds.page(articlesAt).articles.map((a) => a.id), [old.id], 'the article is sent again')
  assert.deepEqual(changesSince(db, marksAt).map((record) => [record.id, record.data.read]), [[String(old.id), true]], 'and so is its mark')
})

// --- being a good guest on the sites it reads ---------------------------------

const HOUR = 60 * 60_000
/** A feed service whose scheduled round is run by hand: the clock is moved, then the round that a minute's tick would run. */
function paced(t: Parameters<typeof testServer>[0], pages: Parameters<typeof fakeNet>[0]) {
  const clock = { now: T0 }
  const { net, asked } = fakeNet(pages)
  const server = testServer(t, { net, now: () => clock.now })
  /** Moves the clock on and runs the scheduled round. Returns the addresses asked for in it. */
  const after = async (ms: number): Promise<string[]> => {
    clock.now += ms
    asked.length = 0
    server.feeds.poll()
    await server.feeds.idle()
    return [...asked]
  }
  return { ...server, clock, asked, after }
}

test('a feed that fails is left alone for longer each time, up to a day, and comes back to half an hour once it works', async (t) => {
  let down = false
  const FEED = 'https://kernel.example/feed.xml'
  const { feeds, after } = paced(t, { [FEED]: () => (down ? new Response('oops', { status: 500 }) : new Response(rss([{ id: 'a', link: null }]))) })
  await feeds.addFeed(FEED)
  await feeds.idle()
  assert.deepEqual(await after(29 * 60_000), [], 'not due before half an hour')
  assert.deepEqual(await after(60_000), [FEED])

  down = true
  assert.deepEqual(await after(30 * 60_000), [FEED], 'the first failure')
  // After one failure the wait is still half an hour; after that it doubles.
  const waits: number[] = []
  for (let n = 0; n < 9; n++) {
    let waited = 0
    while ((await after(15 * 60_000)).length === 0) waited += 15 * 60_000
    waits.push((waited + 15 * 60_000) / HOUR)
  }
  assert.deepEqual(waits, [0.5, 1, 2, 4, 8, 16, 24, 24, 24])
  assert.equal(feeds.listFeeds()[0]!.error, 'the site answered with error 500')

  down = false
  assert.deepEqual(await after(24 * HOUR), [FEED])
  assert.equal(feeds.listFeeds()[0]!.error, null)
  assert.deepEqual(await after(29 * 60_000), [])
  assert.deepEqual(await after(60_000), [FEED], 'back to every half hour')
})

test('a site that says how long to stay away is obeyed, even when checking by hand; one that says "gone" is not asked again', async (t) => {
  let answer: () => Response = () => new Response(rss([{ id: 'a', link: null }]))
  const FEED = 'https://kernel.example/feed.xml'
  const { feeds, after, clock, asked } = paced(t, { [FEED]: () => answer() })
  await feeds.addFeed(FEED)
  await feeds.idle()

  answer = () => new Response('slow down', { status: 429, headers: { 'retry-after': '7200' } })
  assert.deepEqual(await after(30 * 60_000), [FEED])
  assert.equal(feeds.listFeeds()[0]!.error, 'the site asked for fewer visits; it will be tried again later')
  assert.deepEqual(await after(90 * 60_000), [], 'not before the two hours it asked for')
  asked.length = 0
  assert.deepEqual(await feeds.refreshAllAndWait(), { checked: 0, added: 0, failed: 0, pending: 0, skipped: 1 }, 'nor when someone presses refresh')
  assert.deepEqual(asked, [])
  assert.deepEqual(await after(31 * 60_000), [FEED], 'after the two hours')

  // "Retry-After" may also be a date. A plain failure, with no such request, may be cut short by hand.
  answer = () => new Response('busy', { status: 503, headers: { 'retry-after': new Date(clock.now + 3 * HOUR).toUTCString() } })
  assert.deepEqual(await after(3 * HOUR), [FEED])
  assert.deepEqual(await after(2 * HOUR), [])
  assert.deepEqual(await after(61 * 60_000), [FEED])
  answer = () => new Response('oops', { status: 500 })
  await after(24 * HOUR)
  clock.now += 6 * 60_000
  assert.equal(feeds.refreshAll(), 1, 'a feed that merely failed can be tried again by hand')
  await feeds.idle()

  answer = () => new Response('gone', { status: 410 })
  assert.deepEqual(await after(24 * HOUR), [FEED])
  assert.match(feeds.listFeeds()[0]!.error ?? '', /gone for good/)
  assert.deepEqual(await after(30 * 24 * HOUR), [], 'never asked again')
  assert.equal(feeds.refreshAll(), 0)
})

test('a feed may ask for longer between visits, and is believed up to four hours', async (t) => {
  const feed = (extra: string) => rss([{ id: 'a', link: null }]).replace('<channel>', `<channel>${extra}`)
  const { feeds, after } = paced(t, {
    'https://ttl.example/feed.xml': () => new Response(feed('<ttl>120</ttl>')),
    'https://hourly.example/feed.xml': () => new Response(feed('<sy:updatePeriod>hourly</sy:updatePeriod><sy:updateFrequency>1</sy:updateFrequency>')),
    'https://daily.example/feed.xml': () => new Response(feed('<ttl>1440</ttl>')),
    'https://cached.example/feed.xml': () => new Response(feed(''), { headers: { 'cache-control': 'public, max-age=5400' } }),
    'https://eager.example/feed.xml': () => new Response(feed('<ttl>5</ttl>')),
  })
  for (const host of ['ttl', 'hourly', 'daily', 'cached', 'eager']) await feeds.addFeed(`https://${host}.example/feed.xml`)
  await feeds.idle()
  // The first scheduled visit is half an hour after subscribing; what the feed asked for is known from then on.
  assert.equal((await after(30 * 60_000)).length, 5)
  const seen: Record<string, number[]> = {}
  for (let minute = 15; minute <= 8 * 60; minute += 15) {
    for (const url of await after(15 * 60_000)) (seen[new URL(url).hostname.split('.')[0]!] ??= []).push(minute / 60)
  }
  assert.deepEqual(seen.eager!.slice(0, 3), [0.5, 1, 1.5], 'a feed cannot ask to be read more often than every half hour')
  assert.deepEqual(seen.hourly!.slice(0, 3), [1, 2, 3])
  assert.deepEqual(seen.cached!.slice(0, 3), [1.5, 3, 4.5])
  assert.deepEqual(seen.ttl!.slice(0, 3), [2, 4, 6])
  assert.deepEqual(seen.daily, [4, 8], 'a day is too long to wait for news: four hours at most')
})

test('a feed that has moved for good is asked for at its new address from then on', async (t) => {
  const OLD = 'https://old.example/feed.xml'
  const NEW = 'https://new.example/feed.xml'
  const TEMP = 'https://mirror.example/feed.xml'
  let moved: 0 | 301 | 302 = 0
  const { feeds, after } = paced(t, {
    [OLD]: () => (moved === 0 ? new Response(rss([{ id: 'a', link: null }])) : new Response(null, { status: moved, headers: { location: moved === 301 ? NEW : TEMP } })),
    [NEW]: () => new Response(rss([{ id: 'a', link: null }])),
    [TEMP]: () => new Response(rss([{ id: 'a', link: null }])),
  })
  await feeds.addFeed(OLD)
  await feeds.idle()
  moved = 302
  assert.deepEqual(await after(30 * 60_000), [OLD, TEMP])
  assert.equal(feeds.listFeeds()[0]!.url, OLD, 'a passing redirect changes nothing')
  moved = 301
  assert.deepEqual(await after(30 * 60_000), [OLD, NEW])
  assert.equal(feeds.listFeeds()[0]!.url, NEW)
  assert.deepEqual(await after(30 * 60_000), [NEW], 'one request, not two')
  assert.equal(feeds.page(0).articles.length, 1, 'the same articles are not taken for new ones')
})

test('requests to one site go one at a time with a pause between, while other sites are not kept waiting', async (t) => {
  const times: Record<string, number[]> = {}
  let open = 0
  let mostOpen = 0
  const page = (body: () => Response) => async () => {
    mostOpen = Math.max(mostOpen, ++open)
    await new Promise((resolve) => setTimeout(resolve, 5))
    open--
    return body()
  }
  const noted = (host: string, body: () => Response) => () => {
    ;(times[host] ??= []).push(performance.now())
    return body()
  }
  const items = ['a', 'b', 'c'].map((id) => ({ id, extra: `<media:thumbnail url="https://kernel.example/${id}.jpg"/>` }))
  const picture = jpeg(await photo())
  const { net } = fakeNet({
    'https://kernel.example/feed.xml': noted('kernel', () => new Response(rss(items))),
    'https://kernel.example/a.jpg': page(noted('kernel', picture)),
    'https://kernel.example/b.jpg': page(noted('kernel', picture)),
    'https://kernel.example/c.jpg': page(noted('kernel', picture)),
    'https://other.example/feed.xml': noted('other', () => new Response(rss([{ id: 'x', link: null }], 'Other'))),
  })
  const { feeds } = testServer(t, { net, now: () => T0, hostGapMs: 40 })
  await feeds.addFeed('https://kernel.example/feed.xml')
  await feeds.addFeed('https://other.example/feed.xml')
  await feeds.idle()
  assert.equal(mostOpen, 1, 'never two requests to the same site at once')
  const gaps = times.kernel!.slice(1).map((at, index) => at - times.kernel![index]!)
  assert.equal(gaps.length, 3)
  assert.ok(times.other![0]! < times.kernel![3]!, 'another site does not wait its turn behind this one')
  // Timers may fire a millisecond early.
  assert.ok(gaps.slice(1).every((gap) => gap >= 38), `a pause between each: ${gaps.map(Math.round).join(', ')}`)
  assert.equal(feeds.page(0).articles.filter((article) => article.thumb).length, 3)
})

test('a picture whose site did not answer is asked for again later; the page is read only as far as its head', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let cdnUp = false
  let pageBytes = 0
  const head = '<html><head><meta property="og:image" content="https://cdn.example/og.jpg"></HEAD>'
  const { net, asked } = fakeNet({
    'https://kernel.example/feed.xml': xml(rss([{ id: 'og' }])),
    'https://kernel.example/posts/og': () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            // The head comes first, then a body that never ends.
            const piece = new TextEncoder().encode(pageBytes === 0 ? head : '<p>and on and on</p>'.repeat(500))
            pageBytes += piece.byteLength
            controller.enqueue(piece)
          },
        }),
      ),
    'https://cdn.example/og.jpg': async () => (cdnUp ? jpeg(await photo())() : new Response('busy', { status: 503 })),
  })
  const { feeds } = testServer(t, { net, now: () => T0 })
  await feeds.addFeed('https://kernel.example/feed.xml')
  await feeds.idle()
  assert.ok(pageBytes < 100_000, `the page was left once its head had gone by (${pageBytes} bytes read)`)
  assert.equal(feeds.page(0).articles[0]!.thumb, false)
  assert.equal(asked.filter((url) => url.endsWith('og.jpg')).length, 1)

  cdnUp = true
  t.mock.timers.tick(20 * 60_000)
  await feeds.idle()
  assert.equal(feeds.page(0).articles[0]!.thumb, true, 'the second try brought it')
})
