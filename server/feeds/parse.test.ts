import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeText, get, isPrivateAddress, FetchError, type Net } from '../net.ts'
import { cleanArticle, findFeedLinks, findPageImage } from './html.ts'
import { buildOpml, parseOpml } from './opml.ts'
import { parseFeed } from './parse.ts'

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>Kernel &amp; Notes</title>
  <atom:link href="https://kernel.example/feed.xml" rel="self" type="application/rss+xml"/>
  <link>https://kernel.example/</link>
  <description>Notes</description>
  <item>
    <title>SQLite &amp;amp; friends, &lt;em&gt;ten&lt;/em&gt; years on</title>
    <link>/posts/sqlite</link>
    <guid isPermaLink="false">kernel-1</guid>
    <pubDate>Mon, 28 Dec 2026 13:48:00 +0100</pubDate>
    <dc:creator><![CDATA[Ada Writer]]></dc:creator>
    <description>Short summary.</description>
    <content:encoded><![CDATA[<p>Ten years ago <a href="/why">this project</a> changed.</p><img src="/img/lead.jpg" width="800" height="400">]]></content:encoded>
    <media:content url="https://cdn.example/sqlite.jpg" medium="image"/>
  </item>
  <item>
    <title>Only a summary</title>
    <link>https://kernel.example/posts/summary</link>
    <description>&lt;p&gt;Escaped &lt;b&gt;markup&lt;/b&gt;.&lt;/p&gt;</description>
    <enclosure url="https://cdn.example/episode.mp3" type="audio/mpeg" length="1"/>
    <enclosure url="https://cdn.example/cover.png" type="image/png" length="1"/>
  </item>
  <item>
    <title>No date, guid is the link</title>
    <guid>https://kernel.example/posts/guid-link</guid>
    <pubDate>not a date</pubDate>
    <media:group><media:thumbnail url="https://cdn.example/thumb.jpg"/></media:group>
  </item>
  <item></item>
</channel>
</rss>`

test('RSS 2.0: titles, links, dates, authors, bodies and attached pictures', () => {
  const feed = parseFeed(RSS, 'https://kernel.example/feed.xml')!
  assert.equal(feed.title, 'Kernel & Notes')
  assert.equal(feed.siteUrl, 'https://kernel.example/')
  assert.equal(feed.items.length, 3, 'the empty item is dropped')

  const [first, second, third] = feed.items
  assert.equal(first!.guid, 'kernel-1')
  assert.equal(first!.title, 'SQLite & friends, ten years on')
  assert.equal(first!.url, 'https://kernel.example/posts/sqlite')
  assert.equal(first!.author, 'Ada Writer')
  assert.equal(first!.publishedAt, Date.UTC(2026, 11, 28, 12, 48))
  assert.match(first!.html, /^<p>Ten years ago/)
  assert.equal(first!.image, 'https://cdn.example/sqlite.jpg')

  assert.equal(second!.guid, 'https://kernel.example/posts/summary', 'without a guid the link identifies it')
  assert.equal(second!.html, '<p>Escaped <b>markup</b>.</p>')
  assert.equal(second!.image, 'https://cdn.example/cover.png', 'the audio enclosure is not a picture')

  assert.equal(third!.url, 'https://kernel.example/posts/guid-link')
  assert.equal(third!.publishedAt, null)
  assert.equal(third!.image, 'https://cdn.example/thumb.jpg')
})

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <title type="html">Slow &lt;i&gt;Web&lt;/i&gt;</title>
  <link rel="self" href="https://slow.example/atom.xml"/>
  <link rel="alternate" type="text/html" href="https://slow.example/"/>
  <entry>
    <id>tag:slow.example,2026:1</id>
    <title>Local-first apps</title>
    <link rel="alternate" href="https://slow.example/local-first"/>
    <link rel="enclosure" type="image/jpeg" href="https://slow.example/lf.jpg"/>
    <published>2026-12-28T10:00:00Z</published>
    <updated>2026-12-29T10:00:00Z</updated>
    <author><name>Sam Slow</name><email>sam@slow.example</email></author>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Real <em>markup</em> &amp; entities.</p></div></content>
  </entry>
  <entry>
    <id>tag:slow.example,2026:2</id>
    <title>Escaped body</title>
    <link href="/escaped"/>
    <updated>2026-12-27T10:00:00Z</updated>
    <content type="html">&lt;p&gt;Hello&lt;/p&gt;</content>
  </entry>
  <entry>
    <id>tag:slow.example,2026:3</id>
    <title>Plain text summary</title>
    <updated>2026-12-26T10:00:00Z</updated>
    <summary>1 &lt; 2 and that is fine</summary>
  </entry>
</feed>`

test('Atom: the three kinds of content, alternate links and updated-only dates', () => {
  const feed = parseFeed(ATOM, 'https://slow.example/atom.xml')!
  assert.equal(feed.title, 'Slow Web')
  assert.equal(feed.siteUrl, 'https://slow.example/')
  const [xhtml, html, plain] = feed.items
  assert.equal(xhtml!.url, 'https://slow.example/local-first')
  assert.equal(xhtml!.author, 'Sam Slow')
  assert.equal(xhtml!.publishedAt, Date.UTC(2026, 11, 28, 10))
  assert.match(xhtml!.html, /<p>Real <em>markup<\/em> &amp; entities\.<\/p>/)
  assert.equal(xhtml!.image, 'https://slow.example/lf.jpg')
  assert.equal(html!.url, 'https://slow.example/escaped')
  assert.equal(html!.html, '<p>Hello</p>')
  assert.equal(html!.publishedAt, Date.UTC(2026, 11, 27, 10))
  assert.equal(plain!.html, '1 &lt; 2 and that is fine', 'plain text is escaped, not read as markup')
  assert.equal(plain!.url, null)
})

const RDF = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://old.example/"><title>Old School</title><link>https://old.example/</link></channel>
  <item rdf:about="https://old.example/a"><title>RDF item</title><link>https://old.example/a</link><dc:date>2026-12-01T08:00:00+00:00</dc:date><description>Body</description></item>
</rdf:RDF>`

test('RSS 1.0 (RDF): items sit beside the channel', () => {
  const feed = parseFeed(RDF, 'https://old.example/rss')!
  assert.equal(feed.title, 'Old School')
  assert.equal(feed.items.length, 1)
  assert.equal(feed.items[0]!.guid, 'https://old.example/a')
  assert.equal(feed.items[0]!.publishedAt, Date.UTC(2026, 11, 1, 8))
})

test('things that are not feeds are refused', () => {
  assert.equal(parseFeed('<!doctype html><html><head><title>x</title></head><body></body></html>', 'https://x.example/'), null)
  assert.equal(parseFeed('', 'https://x.example/'), null)
  assert.equal(parseFeed('{"version":"https://jsonfeed.org/version/1"}', 'https://x.example/'), null)
})

test('bytes are decoded with the charset the feed declares', () => {
  const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><title>Café déjà</title></channel></rss>', 'latin1')
  assert.match(decodeText(latin, 'application/xml'), /Café déjà/)
  assert.match(decodeText(latin, 'text/xml; charset=iso-8859-1'), /Café déjà/)
  assert.match(decodeText(Buffer.from('<rss>Ünï</rss>', 'utf8'), null), /Ünï/)
  assert.match(decodeText(Buffer.from('<rss>ok</rss>'), 'text/xml; charset=no-such-charset'), /ok/)
})

const proxy = (url: string) => `/api/img/sig/${Buffer.from(url).toString('base64url')}`

test('article cleaning removes anything active and keeps plain formatting', () => {
  const { html } = cleanArticle(
    `<h1>Title</h1><p onclick="steal()">Hello <b>there</b><script>alert(1)</script></p>
     <style>p{color:red}</style><a href="javascript:alert(1)">bad</a>
     <a href="/relative" onmouseover="x()">good</a><form><input name="q"></form>
     <iframe src="https://video.example/embed/1"></iframe><svg><circle/></svg><p>   </p>`,
    'https://site.example/post/1',
    proxy,
  )
  assert.doesNotMatch(html, /script|onclick|onmouseover|javascript:|style|form|input|iframe|svg/i)
  assert.match(html, /<h2>Title<\/h2>/)
  assert.match(html, /<p>Hello <b>there<\/b><\/p>/)
  assert.match(html, /<a href="https:\/\/site\.example\/relative" target="_blank" rel="noopener noreferrer">good<\/a>/)
  assert.match(html, /<a href="https:\/\/video\.example\/embed\/1"[^>]*>Embedded content from video\.example<\/a>/)
  assert.doesNotMatch(html, /<p>\s*<\/p>/)
})

test('article cleaning re-points pictures at the proxy and finds the first real one', () => {
  const { html, firstImage, excerpt } = cleanArticle(
    `<p>Intro text here.</p>
     <img src="https://stats.example/pixel.gif" width="1" height="1">
     <img src="https://s.w.org/images/core/emoji/14/72x72/1f600.png" width="16" height="16">
     <img data-src="/img/lazy.jpg" src="data:image/gif;base64,R0lGOD" alt="A &quot;lazy&quot; one" width="800" height="400">
     <img srcset="/img/a-480.jpg 480w, /img/a-960.jpg 960w">`,
    'https://site.example/post/1',
    proxy,
  )
  assert.equal(firstImage, 'https://site.example/img/lazy.jpg')
  assert.doesNotMatch(html, /stats\.example|data:image|srcset/)
  assert.match(html, new RegExp(`src="${proxy('https://site.example/img/lazy.jpg')}"`))
  assert.match(html, new RegExp(`src="${proxy('https://site.example/img/a-480.jpg')}"`))
  assert.match(html, /width="800" height="400"/)
  assert.match(html, /loading="lazy"/)
  assert.equal(excerpt, 'Intro text here.')
})

test('excerpts are plain text and cut at a readable length', () => {
  const { excerpt } = cleanArticle(`<p>Tom &amp; Jerry</p><p>${'word '.repeat(200)}</p>`, 'https://x.example/', proxy)
  assert.ok(excerpt.startsWith('Tom & Jerry word'))
  assert.ok(excerpt.length <= 241 && excerpt.endsWith('…'))
})

test('a web page advertises its feed and its preview picture', () => {
  const page = `<html><head>
    <link rel="alternate" type="application/rss+xml" title="Comments" href="/comments/feed/">
    <link rel="alternate" type="application/atom+xml" href="/atom.xml">
    <link rel="alternate" hreflang="fr" href="/fr/">
    <meta name="twitter:image" content="/tw.jpg">
    <meta property="og:image" content="/og.jpg">
  </head><body></body></html>`
  assert.deepEqual(findFeedLinks(page, 'https://blog.example/post'), ['https://blog.example/atom.xml', 'https://blog.example/comments/feed/'])
  assert.equal(findPageImage(page, 'https://blog.example/post'), 'https://blog.example/og.jpg')
  assert.equal(findPageImage('<html><head></head></html>', 'https://blog.example/'), null)
})

test('OPML: folders are flattened, duplicates and non-feeds skipped, and export reads back', () => {
  const opml = `<?xml version="1.0"?><opml version="1.0"><body>
    <outline text="Tech"><outline type="rss" text="Kernel &amp; Notes" xmlUrl="https://kernel.example/feed.xml" htmlUrl="https://kernel.example/"/>
      <outline text="Nested"><outline title="Slow Web" xmlurl="https://slow.example/atom.xml"/></outline></outline>
    <outline text="Again" xmlUrl="https://kernel.example/feed.xml"/>
    <outline text="Broken" xmlUrl="notaurl"/><outline text="Mail" xmlUrl="mailto:a@b.example"/>
  </body></opml>`
  const feeds = parseOpml(opml)
  assert.deepEqual(feeds, [
    { url: 'https://kernel.example/feed.xml', title: 'Kernel & Notes' },
    { url: 'https://slow.example/atom.xml', title: 'Slow Web' },
  ])
  const again = parseOpml(buildOpml(feeds.map((feed) => ({ ...feed, siteUrl: 'https://x.example/?a=1&b="2"' }))))
  assert.deepEqual(again, feeds)
})

function fakeNet(pages: Record<string, () => Response>, addresses: Record<string, string> = {}): Net & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    fetch: async (url) => {
      asked.push(url)
      const page = pages[url]
      if (!page) throw new TypeError('fetch failed')
      return page()
    },
    lookup: async (host) => [addresses[host] ?? '93.184.216.34'],
  }
}

test('downloads: private addresses are refused unless the user typed them, on every redirect hop', async () => {
  for (const address of ['127.0.0.1', '10.0.0.5', '192.168.1.10', '172.20.0.1', '169.254.169.254', '100.100.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address)
  }
  for (const address of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isPrivateAddress(address), false, address)

  const net = fakeNet(
    {
      'https://good.example/a': () => new Response(null, { status: 302, headers: { location: 'http://router.lan/admin' } }),
      'http://router.lan/admin': () => new Response('secret'),
      'http://192.168.1.1/': () => new Response('secret'),
    },
    { 'router.lan': '192.168.1.1' },
  )
  await assert.rejects(get(net, 'https://good.example/a', { maxBytes: 1000 }), /private network/)
  await assert.rejects(get(net, 'http://192.168.1.1/', { maxBytes: 1000 }), /private network/)
  assert.ok(!net.asked.includes('http://router.lan/admin') && !net.asked.includes('http://192.168.1.1/'), 'the private address is never contacted')
  const allowed = await get(net, 'http://192.168.1.1/', { maxBytes: 1000, allowPrivate: true })
  assert.equal(new TextDecoder().decode(allowed.body), 'secret')
})

test('downloads: redirects are followed, size is capped, and failures have readable reasons', async () => {
  const net = fakeNet({
    'https://a.example/': () => new Response(null, { status: 301, headers: { location: '/moved' } }),
    'https://a.example/moved': () => new Response('hello'),
    'https://a.example/big': () => new Response('x'.repeat(5000)),
    'https://a.example/loop': () => new Response(null, { status: 302, headers: { location: '/loop' } }),
  })
  const moved = await get(net, 'https://a.example/', { maxBytes: 1000 })
  assert.equal(moved.url, 'https://a.example/moved')
  await assert.rejects(get(net, 'https://a.example/big', { maxBytes: 1000 }), /too large/)
  await assert.rejects(get(net, 'https://a.example/loop', { maxBytes: 1000 }), /too many redirects/)
  await assert.rejects(get(net, 'https://a.example/missing', { maxBytes: 1000 }), (e) => e instanceof FetchError && /could not reach a\.example/.test(e.message))
  await assert.rejects(get(net, 'ftp://a.example/', { maxBytes: 1000 }), /only http and https/)
  await assert.rejects(get(net, 'not an address', { maxBytes: 1000 }), /not a web address/)
})
