import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeedCheck } from '../../shared/protocol.ts'
import { getMeta, setMeta, type Db } from '../db.ts'
import { decodeText, FetchError, get, realNet, type Net } from '../net.ts'
import { cleanArticle, findFeedLinks, findPageImage } from './html.ts'
import { makeCard, makeThumb, shrinkPicture, type Picture } from './images.ts'
import { buildOpml, parseOpml } from './opml.ts'
import { parseFeed, type ParsedFeed } from './parse.ts'
import { isSteamPlaceholderTitle, steamCreatorFeed } from './steam.ts'
import {
  articleForThumb,
  articleRev,
  articlesPage,
  deleteFeed,
  feedRow,
  feedRows,
  findFeedByUrl,
  forgetGone,
  getFeed,
  insertArticles,
  insertFeed,
  knownGuids,
  listFeeds,
  pendingThumbIds,
  purgeOld,
  recordFetch,
  renameFeed,
  setFeedLan,
  setThumb,
  thumbSource,
  THUMB_NONE,
  THUMB_READY,
  thumbType,
  touchArticle,
  type ArticleRow,
  type Feed,
  type FeedRow,
  type NewArticle,
} from './store.ts'

/**
 * The feed reader's engine: subscribing, polling every half hour, storing new articles,
 * finding a picture for each, and clearing out old ones.
 */

/** Something went wrong that the user can understand and act on. The message is shown as it is. */
export class FeedProblem extends Error {}

export type ArticleOut = {
  id: number
  feedId: number
  url: string | null
  title: string
  author: string | null
  publishedAt: number
  fetchedAt: number
  excerpt: string
  html: string
  /** True when /api/thumb/<id> has a picture. */
  thumb: boolean
  /** A large picture to show above the body when the body has none of its own. */
  lead: string | null
}

export type FeedServiceOptions = {
  db: Db
  dataDir: string
  net?: Net
  now?: () => number
  log?: (message: string) => void
}

const MINUTE = 60_000
const POLL_EVERY = 30 * MINUTE
const PURGE_EVERY = 6 * 60 * MINUTE
const CARD_RETRY_AFTER = 6 * 60 * MINUTE
const FEED_BYTES = 8_000_000
const PAGE_BYTES = 1_500_000
const IMAGE_BYTES = 15_000_000
/** A feed can list years of history. Only this many of the newest are taken on subscribing. */
const FIRST_FETCH_LIMIT = 40
const PAGE_SIZE = 60
const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.7, */*;q=0.5'
/** What one fetch of one feed brought. */
type Fetched = { added: number; failed: boolean }

const GUESSES = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml']

/** Runs jobs a few at a time. A job that fails is reported and the rest carry on. */
function createQueue(concurrency: number, failed: (error: unknown) => void) {
  const waiting: (() => Promise<void>)[] = []
  let running = 0
  let whenIdle: (() => void)[] = []
  const pump = () => {
    while (running < concurrency && waiting.length > 0) {
      const job = waiting.shift()!
      running++
      void job()
        .catch(failed)
        .finally(() => {
          running--
          pump()
        })
    }
    if (running === 0 && waiting.length === 0) {
      for (const resolve of whenIdle) resolve()
      whenIdle = []
    }
  }
  return {
    add(job: () => Promise<void>) {
      waiting.push(job)
      pump()
    },
    idle: () => (running === 0 && waiting.length === 0 ? Promise.resolve() : new Promise<void>((resolve) => whenIdle.push(resolve))),
  }
}

function normaliseAddress(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) throw new FeedProblem('Type the address of a feed or a website.')
  // Feed links are sometimes written feed://example.com/rss or feed:https://example.com/rss.
  const bare = trimmed.replace(/^feed:(\/\/)?/i, '')
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(bare) ? bare : `https://${bare}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new FeedProblem('That does not look like a web address.')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname.includes('.')) {
    throw new FeedProblem('That does not look like a web address.')
  }
  return url.href
}

export type FeedService = ReturnType<typeof createFeedService>

export function createFeedService(options: FeedServiceOptions) {
  const { db, dataDir } = options
  const net = options.net ?? realNet
  const now = options.now ?? Date.now
  const log = options.log ?? (() => {})
  const thumbDir = join(dataDir, 'thumbs')
  mkdirSync(thumbDir, { recursive: true })
  const cardDir = join(dataDir, 'cards')
  mkdirSync(cardDir, { recursive: true })

  // Picture addresses in stored articles are signed, so the image proxy only fetches what we put there.
  let secret = getMeta(db, 'imageSecret')
  if (!secret) {
    secret = randomBytes(32).toString('hex')
    setMeta(db, 'imageSecret', secret)
  }
  const sign = (url: string) => createHmac('sha256', secret).update(url).digest('base64url').slice(0, 22)
  const proxyPath = (url: string) => `/api/img/${sign(url)}/${Buffer.from(url).toString('base64url')}`

  // --- telling the app that something changed ---------------------------------

  const listeners = new Set<(rev: number) => void>()
  let announced = articleRev(db)
  let announceTimer: ReturnType<typeof setTimeout> | undefined
  const announceNow = () => {
    clearTimeout(announceTimer)
    announceTimer = undefined
    const rev = articleRev(db)
    if (rev === announced) return
    announced = rev
    for (const listener of listeners) listener(rev)
  }
  /** Many small changes arrive together while thumbnails are made; devices hear about them in batches. */
  const announceSoon = () => {
    announceTimer ??= setTimeout(announceNow, 400)
  }

  // --- storing what a fetch brought --------------------------------------------

  // Background work must never take the server down: a full disk fails one job, not the process.
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
  const jobFailed = (error: unknown) => log(`Background job failed: ${reason(error)}`)
  const thumbs = createQueue(3, jobFailed)
  // Cards asked for by someone looking at the page do not wait behind the thumbnails of a whole import.
  const cards = createQueue(3, jobFailed)
  const cardJobs = new Map<number, Promise<Picture | null>>()
  /** Articles whose card could not be made, and when that was found out. */
  const cardFailed = new Map<number, number>()
  const fetches = createQueue(4, jobFailed)
  /** Feeds with a fetch waiting or under way, and what each fetch will have brought. */
  const fetching = new Map<number, Promise<Fetched>>()

  function storeItems(feedId: number, parsed: ParsedFeed): number {
    const at = now()
    const known = knownGuids(db, feedId)
    // Nothing stored yet means this is the feed's first batch, whether or not earlier fetches failed.
    const first = known.size === 0
    const seen = new Set<string>()
    const fresh = parsed.items.filter((item) => {
      if (known.has(item.guid) || seen.has(item.guid)) return false
      seen.add(item.guid)
      return true
    })
    // A date in the future would pin an article to the top of the stream.
    const dated = fresh.map((item) => ({ item, publishedAt: Math.min(item.publishedAt ?? at, at) }))
    dated.sort((a, b) => b.publishedAt - a.publishedAt)
    const keep = first ? dated.slice(0, FIRST_FETCH_LIMIT) : dated
    const remembered = first ? dated.slice(FIRST_FETCH_LIMIT).map(({ item }) => item.guid) : []

    // Oldest first, so that ids rise with time.
    const articles: NewArticle[] = keep.reverse().map(({ item, publishedAt }) => {
      const base = item.url ?? parsed.siteUrl ?? 'https://invalid.invalid/'
      const clean = cleanArticle(item.html, base, proxyPath)
      return {
        guid: item.guid,
        url: item.url,
        title: item.title.slice(0, 500),
        author: item.author?.slice(0, 200) ?? null,
        publishedAt,
        excerpt: clean.excerpt,
        html: clean.html,
        imageUrl: item.image ?? clean.firstImage,
      }
    })
    const ids = insertArticles(db, feedId, articles, remembered, at)
    forgetGone(db, feedId, new Set(parsed.items.map((item) => item.guid)))
    for (const id of ids) thumbs.add(() => findThumb(id))
    return ids.length
  }

  // --- pictures -------------------------------------------------------------------

  async function download(url: string, maxBytes: number, accept: string) {
    const res = await get(net, url, { maxBytes, timeoutMs: 15_000, headers: { accept } })
    if (res.status !== 200) throw new FetchError(`error ${res.status}`)
    return res
  }

  /** Finds a picture for an article: the one its feed names, else the one its web page offers. */
  async function findThumb(id: number): Promise<void> {
    const article = articleForThumb(db, id)
    if (!article) return
    let picture: Picture | null = null
    let card: Picture | null = null
    let imageUrl = article.image_url
    try {
      if (!imageUrl && article.url) {
        const page = await download(article.url, PAGE_BYTES, 'text/html')
        imageUrl = findPageImage(decodeText(page.body, page.headers.get('content-type')), page.url)
      }
      if (imageUrl) {
        const bytes = (await download(imageUrl, IMAGE_BYTES, 'image/*')).body
        picture = await makeThumb(bytes)
        if (picture) card = await makeCard(bytes)
      }
    } catch {
      // No picture is an ordinary outcome: the article is simply shown without one.
    }
    if (picture) {
      try {
        writeFileSync(join(thumbDir, String(id)), picture.data)
      } catch (error) {
        log(`Could not store a thumbnail: ${reason(error)}`)
        picture = null
      }
    }
    if (picture && card) {
      try {
        writeFileSync(join(cardDir, String(id)), card.data)
      } catch {
        // The article keeps its thumbnail, and the card is tried again when it is asked for.
      }
    }
    setThumb(db, id, picture ? THUMB_READY : THUMB_NONE, picture?.type ?? null, picture ? imageUrl : null)
    announceSoon()
  }

  const removeThumbs = (ids: number[]) => {
    for (const id of ids) {
      rmSync(join(thumbDir, String(id)), { force: true })
      rmSync(join(cardDir, String(id)), { force: true })
      cardFailed.delete(id)
    }
  }

  const storedCard = (id: number): Picture | null => {
    try {
      return { data: readFileSync(join(cardDir, String(id))), type: 'image/webp' }
    } catch {
      return null
    }
  }

  /** Makes the card of an article from before cards existed, from the picture its thumbnail came from. */
  function makeCardFor(id: number): Promise<Picture | null> {
    let job = cardJobs.get(id)
    if (!job) {
      job = new Promise<Picture | null>((resolve) => {
        cards.add(async () => {
          let card: Picture | null = null
          try {
            const source = thumbSource(db, id)
            if (source) card = await makeCard((await download(source, IMAGE_BYTES, 'image/*')).body)
            if (card) writeFileSync(join(cardDir, String(id)), card.data)
          } catch {
            // The picture has gone from its site, or the disk is full: the thumbnail stands in.
            card = null
          }
          if (!card) cardFailed.set(id, now())
          cardJobs.delete(id)
          resolve(card)
        })
      })
      cardJobs.set(id, job)
    }
    return job
  }

  // --- fetching -------------------------------------------------------------------

  /** `allowPrivate` is for addresses the user gave: only those may be on the home network. */
  async function fetchFeed(url: string, allowPrivate: boolean, headers: Record<string, string> = {}) {
    return get(net, url, { maxBytes: FEED_BYTES, allowPrivate, headers: { accept: FEED_ACCEPT, ...headers } })
  }

  /**
   * Finds the feed behind an address, which may be the feed itself or a web page that links to one.
   * `name` is set when the page knows what the feed should be called better than the feed does.
   */
  async function discover(address: string): Promise<{ url: string; parsed: ParsedFeed; lan: boolean; name?: string }> {
    let res
    try {
      res = await fetchFeed(address, true)
    } catch (error) {
      throw new FeedProblem(error instanceof FetchError ? `Could not open that address: ${error.message}.` : 'Could not open that address.')
    }
    if (res.status >= 400) throw new FeedProblem(`${new URL(address).hostname} answered with error ${res.status}.`)
    const body = decodeText(res.body, res.headers.get('content-type'))
    const direct = parseFeed(body, res.url)
    if (direct) return { url: address, parsed: direct, lan: res.private }

    // A Steam developer's page has a feed of the developer's own posts, which it does not advertise.
    const steam = steamCreatorFeed(res.url, body)
    const linked = steam ? [steam.url] : findFeedLinks(body, res.url)
    const candidates = linked.length > 0 ? linked.slice(0, 3) : GUESSES.map((path) => new URL(path, res.url).href)
    for (const candidate of candidates) {
      try {
        // A page may point at any address. Only one on the machine the user named may be on the home network.
        const attempt = await fetchFeed(candidate, new URL(candidate).host === new URL(res.url).host)
        if (attempt.status !== 200) continue
        const parsed = parseFeed(decodeText(attempt.body, attempt.headers.get('content-type')), attempt.url)
        if (parsed) return { url: candidate, parsed, lan: attempt.private, name: steam?.name ?? undefined }
      } catch {
        // Try the next candidate.
      }
    }
    throw new FeedProblem('No feed found at that address.')
  }

  async function refresh(row: FeedRow): Promise<Fetched> {
    const fetched: Fetched = { added: 0, failed: true }
    try {
      const conditional: Record<string, string> = {}
      if (row.etag) conditional['if-none-match'] = row.etag
      if (row.last_modified) conditional['if-modified-since'] = row.last_modified
      // A feed known to be on the internet stays there, even if its name later points at the home network.
      const res = await fetchFeed(row.url, row.lan !== 0, conditional)
      if (res.status === 304) {
        recordFetch(db, row.id, { at: now(), error: null })
        fetched.failed = false
      } else if (res.status !== 200) {
        recordFetch(db, row.id, { at: now(), error: `the site answered with error ${res.status}` })
      } else {
        const parsed = parseFeed(decodeText(res.body, res.headers.get('content-type')), res.url)
        if (!parsed) {
          recordFetch(db, row.id, { at: now(), error: 'the address no longer returns a feed' })
        } else {
          const added = feedRow(db, row.id) ? storeItems(row.id, parsed) : 0
          if (row.lan === null) setFeedLan(db, row.id, res.private)
          recordFetch(db, row.id, {
            at: now(),
            error: null,
            etag: res.headers.get('etag'),
            lastModified: res.headers.get('last-modified'),
            // Steam's feeds call themselves "4 RSS Feed": keep the name the feed already has.
            title: isSteamPlaceholderTitle(parsed.title) ? undefined : parsed.title,
            siteUrl: parsed.siteUrl,
          })
          if (added > 0) log(`${row.custom_title ?? row.title}: ${added} new`)
          fetched.added = added
          fetched.failed = false
        }
      }
    } catch (error) {
      recordFetch(db, row.id, { at: now(), error: error instanceof FetchError ? error.message : 'the feed could not be read' })
    } finally {
      fetching.delete(row.id)
      announceSoon()
    }
    return fetched
  }

  function refreshWhere(due: (row: FeedRow) => boolean): number {
    const rows = feedRows(db).filter((row) => due(row) && !fetching.has(row.id))
    for (const row of rows) {
      fetching.set(
        row.id,
        new Promise<Fetched>((resolve) => {
          fetches.add(async () => {
            try {
              resolve(await refresh(row))
            } finally {
              // Whoever waits for this fetch gets an answer even if it broke in a way refresh() does not expect.
              resolve({ added: 0, failed: true })
            }
          })
        }),
      )
    }
    return rows.length
  }

  function purge(): void {
    const cleared = purgeOld(db, now())
    removeThumbs(cleared)
    if (cleared.length > 0) log(`cleared out ${cleared.length} old articles`)
  }

  let timers: ReturnType<typeof setInterval>[] = []

  return {
    /** Subscribes to the feed at an address, or to the feed a web page at that address points to. */
    async addFeed(input: string): Promise<{ feed: Feed; added: boolean }> {
      const address = normaliseAddress(input)
      const already = findFeedByUrl(db, address)
      if (already) return { feed: already, added: false }
      const found = await discover(address)
      const same = findFeedByUrl(db, found.url)
      if (same) return { feed: same, added: false }
      const id = insertFeed(db, { url: found.url, title: found.name || found.parsed.title || new URL(found.url).hostname, siteUrl: found.parsed.siteUrl, lan: found.lan })
      storeItems(id, found.parsed)
      recordFetch(db, id, { at: now(), error: null })
      announceNow()
      return { feed: getFeed(db, id)!, added: true }
    },

    removeFeed(id: number): boolean {
      if (!feedRow(db, id)) return false
      removeThumbs(deleteFeed(db, id))
      announceNow()
      return true
    },

    renameFeed(id: number, title: string | null): boolean {
      const done = renameFeed(db, id, title)
      announceNow()
      return done
    },

    /** Adds every feed in an OPML file that is not already there. Their articles arrive in the background. */
    importOpml(xml: string): { added: number; existing: number } {
      const entries = parseOpml(xml)
      if (entries.length === 0) throw new FeedProblem('No feeds found in that file.')
      let added = 0
      for (const entry of entries) {
        if (findFeedByUrl(db, entry.url)) continue
        // The name in the file is the one the user knows the feed by, so it is kept as their own name for it.
        insertFeed(db, { url: entry.url, title: entry.title, customTitle: entry.title, siteUrl: null })
        added++
      }
      refreshWhere((row) => row.fetched_at === null)
      announceNow()
      return { added, existing: entries.length - added }
    },

    exportOpml: (): string => buildOpml(listFeeds(db), new Date(now())),

    /** Fetches every feed now, whatever its schedule says. Returns how many were queued. */
    refreshAll: (): number => refreshWhere(() => true),

    /**
     * Fetches every feed now and waits for the answers, so the person who asked can be told what came of it.
     * A feed that has not answered within `patienceMs` is counted as pending and carries on in the background.
     */
    async refreshAllAndWait(patienceMs = 25_000): Promise<FeedCheck> {
      refreshWhere(() => true)
      const under = [...fetching.values()]
      const done: Fetched[] = []
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.all(under.map((fetch) => fetch.then((fetched) => done.push(fetched)))),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, patienceMs)
        }),
      ])
      clearTimeout(timer)
      return {
        checked: under.length,
        added: done.reduce((sum, fetched) => sum + fetched.added, 0),
        failed: done.filter((fetched) => fetched.failed).length,
        pending: under.length - done.length,
      }
    },

    listFeeds: (): Feed[] => listFeeds(db),
    rev: (): number => articleRev(db),

    /** One page of what changed for devices after `since`. */
    page(since: number): { articles: ArticleOut[]; next: number; more: boolean } {
      const { articles, next, more } = articlesPage(db, since, PAGE_SIZE, now())
      const out = (row: ArticleRow): ArticleOut => ({
        id: row.id,
        feedId: row.feed_id,
        url: row.url,
        title: row.title,
        author: row.author,
        publishedAt: row.published_at,
        fetchedAt: row.fetched_at,
        excerpt: row.excerpt,
        html: row.html,
        thumb: row.thumb === THUMB_READY,
        lead: row.thumb === THUMB_READY && row.image_url && !/<img\b/i.test(row.html) ? proxyPath(row.image_url) : null,
      })
      return { articles: articles.map(out), next, more }
    },

    /** Called when a device saves an article, so every other device downloads it even if it is old. */
    articleSaved(id: number): void {
      touchArticle(db, id)
      announceSoon()
    },

    thumb(id: number): Picture | null {
      const type = thumbType(db, id)
      if (!type) return null
      try {
        return { data: readFileSync(join(thumbDir, String(id))), type }
      } catch {
        return null
      }
    },

    /** The wide picture for an article's card, or null when it has none: the thumbnail then serves. */
    async card(id: number): Promise<Picture | null> {
      const stored = storedCard(id)
      if (stored) return stored
      const failedAt = cardFailed.get(id)
      if (failedAt !== undefined && now() - failedAt < CARD_RETRY_AFTER) return null
      return makeCardFor(id)
    },

    /** Fetches a picture from an article body, but only for addresses this server signed. */
    async proxyImage(signature: string, encoded: string): Promise<Picture | null> {
      const url = Buffer.from(encoded, 'base64url').toString()
      const expected = Buffer.from(sign(url))
      const given = Buffer.from(signature)
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
      try {
        return await shrinkPicture((await download(url, IMAGE_BYTES, 'image/*')).body)
      } catch {
        return null
      }
    },

    subscribe(listener: (rev: number) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    /** Starts the half-hourly polling and the clearing out of old articles. */
    start(): void {
      for (const id of pendingThumbIds(db, 300)) thumbs.add(() => findThumb(id))
      const safely = (work: () => void) => () => {
        try {
          work()
        } catch (error) {
          jobFailed(error)
        }
      }
      const poll = safely(() => refreshWhere((row) => row.fetched_at === null || row.fetched_at <= now() - POLL_EVERY))
      const tidy = safely(purge)
      poll()
      tidy()
      timers = [setInterval(poll, MINUTE), setInterval(tidy, PURGE_EVERY)]
      for (const timer of timers) timer.unref()
    },

    stop(): void {
      for (const timer of timers) clearInterval(timer)
      timers = []
      clearTimeout(announceTimer)
    },

    purge,

    /** Resolves once all queued fetching and picture work is finished. For tests. */
    async idle(): Promise<void> {
      // A fetch queues its thumbnails before it finishes, so this order sees all of them.
      await fetches.idle()
      await thumbs.idle()
      await cards.idle()
      announceNow()
    },
  }
}
