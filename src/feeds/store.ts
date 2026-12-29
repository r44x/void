import { useSyncExternalStore } from 'react'
import type { FeedCheck, FeedInfo } from '../../shared/protocol.ts'
import type { Fetch } from '../sync/engine.ts'
import type { ArticleMeta, LocalDb } from '../sync/localDb.ts'
import { forget, getCollection, onServerEvent } from '../sync/store.ts'
import { chooseDoomed, dropArticles, newestFirst, readFeeds, syncArticles } from './articleSync.ts'
import { currentMarks } from './marks.ts'
import { keepThumbs, setThumbDatabase } from './thumbs.ts'

/**
 * The page's live copy of feeds and articles. Like the todo store, every screen reads from
 * memory; the device's database and the server are caught up with in the background.
 */

export type FeedsStatus = {
  /** False until the first successful download on this device. */
  everSynced: boolean
  syncing: boolean
}

const LOCK = 'void-articles'
const CHANNEL = 'void-articles'
const POLL_EVERY_MS = 5 * 60_000
const EVENT_SPACING_MS = 3_000

let db: LocalDb
let feeds: FeedInfo[] = []
let articles: ArticleMeta[] = []
let byId = new Map<number, ArticleMeta>()
let status: FeedsStatus = { everSynced: false, syncing: false }
let cursor = -1
let channel: BroadcastChannel | null = null
const listeners = new Set<() => void>()

const emit = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const FIELDS = ['feedId', 'url', 'title', 'author', 'publishedAt', 'fetchedAt', 'excerpt', 'thumb', 'lead'] as const
const same = (a: ArticleMeta, b: ArticleMeta) => FIELDS.every((field) => a[field] === b[field])

async function loadFromDevice(): Promise<void> {
  const [storedFeeds, storedArticles, storedCursor, storedEpoch] = await Promise.all([
    readFeeds(db),
    db.getAll('articles'),
    db.get('meta', 'articleCursor'),
    db.get('meta', 'articleEpoch'),
  ])
  if (typeof storedEpoch === 'string') setThumbDatabase(storedEpoch)
  if (JSON.stringify(storedFeeds) !== JSON.stringify(feeds)) feeds = storedFeeds
  // An article that did not change keeps the object it had, so its row on screen is left alone.
  // While thumbnails are being made this runs every few seconds, over hundreds of articles.
  articles = storedArticles
    .map((article) => {
      const before = byId.get(article.id)
      return before && same(before, article) ? before : article
    })
    .sort(newestFirst)
  byId = new Map(articles.map((article) => [article.id, article]))
  if (typeof storedCursor === 'number') {
    cursor = storedCursor
    status = { ...status, everSynced: true }
  }
  emit()
}

export const useFeeds = (): FeedInfo[] => useSyncExternalStore(subscribe, () => feeds)
export const useArticles = (): ArticleMeta[] => useSyncExternalStore(subscribe, () => articles)
export const useFeedsStatus = (): FeedsStatus => useSyncExternalStore(subscribe, () => status)
export const getArticle = (id: number): ArticleMeta | undefined => byId.get(id)

/** The body of an article, from this device. Null if it is not held here. */
export async function loadBody(id: number): Promise<string | null> {
  return (await db.get('bodies', id)) ?? null
}

/** Lets go of articles that have aged out, and of marks for articles this device no longer holds. */
async function prune(): Promise<void> {
  const marks = currentMarks()
  const doomed = chooseDoomed(articles, marks, Date.now())
  if (doomed.length > 0) {
    await dropArticles(db, doomed)
    const gone = new Set(doomed)
    articles = articles.filter((article) => !gone.has(article.id))
    for (const id of doomed) byId.delete(id)
    emit()
  }
  // A mark for a newer article than any we hold may simply have arrived before its article.
  const newest = articles.reduce((max, article) => Math.max(max, article.id), 0)
  const stale = getCollection('articleState')
    .filter((record) => record.data.saved !== true && Number(record.id) <= newest && !byId.has(Number(record.id)))
    .map((record) => record.id)
  forget('articleState', stale)
}

const fetchFn: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
let running = false
let runAgain = false

export async function syncFeedsNow(): Promise<void> {
  if (running) {
    runAgain = true
    return
  }
  running = true
  status = { ...status, syncing: true }
  emit()
  try {
    do {
      runAgain = false
      const task = () => syncArticles(db, fetchFn)
      const outcome = await (navigator.locks ? navigator.locks.request(LOCK, task) : task())
      cursor = outcome.cursor
      if (outcome.changed || !status.everSynced) {
        await loadFromDevice()
        channel?.postMessage('changed')
      }
    } while (runAgain)
    status = { everSynced: true, syncing: false }
    emit()
    await prune()
    void keepThumbs(articles)
  } catch {
    // Out of reach. What is on the device stays readable; the next trigger tries again.
    status = { ...status, syncing: false }
    emit()
  } finally {
    running = false
  }
}

/** Loads the device's articles into memory and starts keeping them up to date. */
export async function startFeeds(localDb: LocalDb): Promise<void> {
  db = localDb
  await loadFromDevice()
  // The server announces every batch of finished thumbnails. One download every few seconds is plenty.
  let lastEvent = 0
  let eventTimer: ReturnType<typeof setTimeout> | undefined
  onServerEvent('articles', (data) => {
    if (Number(data) === cursor || eventTimer) return
    eventTimer = setTimeout(() => {
      eventTimer = undefined
      lastEvent = Date.now()
      void syncFeedsNow()
    }, Math.max(0, lastEvent + EVENT_SPACING_MS - Date.now()))
  })
  if ('BroadcastChannel' in globalThis) {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = () => void loadFromDevice()
  }
  addEventListener('online', () => void syncFeedsNow())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncFeedsNow()
  })
  setInterval(() => {
    if (document.visibilityState === 'visible') void syncFeedsNow()
  }, POLL_EVERY_MS)
  void syncFeedsNow()
}

// --- changing the list of feeds (needs the server) ------------------------------

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string }

const UNREACHABLE = 'The server is out of reach. Try again once it is back.'

async function call<T>(method: string, path: string, body?: unknown, raw?: string): Promise<Outcome<T>> {
  try {
    const res = await fetch(path, {
      method,
      headers: raw === undefined ? { 'content-type': 'application/json' } : { 'content-type': 'text/xml' },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(60_000),
    })
    const data = (await res.json().catch(() => ({}))) as T & { error?: string }
    if (!res.ok) return { ok: false, error: typeof data.error === 'string' && /\s/.test(data.error) ? data.error : 'The server could not do that.' }
    void syncFeedsNow()
    return { ok: true, value: data }
  } catch {
    return { ok: false, error: UNREACHABLE }
  }
}

export const addFeed = (url: string) => call<{ feed: FeedInfo; added: boolean }>('POST', '/api/feeds', { url })
export const removeFeed = (id: number) => call<{ ok: true }>('DELETE', `/api/feeds/${id}`)
export const renameFeed = (id: number, title: string | null) => call<{ ok: true }>('PATCH', `/api/feeds/${id}`, { title })
/** Has the server read every feed now. The answer comes once they have been read, and says what was found. */
export const checkFeedsNow = () => call<FeedCheck>('POST', '/api/feeds/refresh?wait=1')
export const importOpml = (xml: string) => call<{ added: number; existing: number }>('POST', '/api/opml', undefined, xml)
