import { ARTICLE_WINDOW, READ_KEPT_MS, UNREAD_KEPT_MS, isHeld } from '../../shared/limits.ts'
import type { ArticlesResponse, FeedInfo } from '../../shared/protocol.ts'
import type { Fetch } from '../sync/engine.ts'
import type { ArticleMeta, LocalDb } from '../sync/localDb.ts'

/**
 * Keeps this device's copy of the articles level with the server. Articles only ever flow
 * down; what the user does to them (read, saved) travels as synced records instead.
 * Uses only IndexedDB and fetch, so it runs the same in a page and in tests.
 */

/** What the user has done with an article. */
export type Mark = { read: boolean; saved: boolean; readAt: number; savedAt: number }

export type ArticleSyncOutcome = {
  /** True when the device's copy changed. */
  changed: boolean
  /** The server's change counter this device is now level with. */
  cursor: number
}

async function syncPage(db: LocalDb, fetchFn: Fetch): Promise<ArticleSyncOutcome & { more: boolean }> {
  const [epoch, cursor] = await Promise.all([db.get('meta', 'articleEpoch'), db.get('meta', 'articleCursor')])
  const query = `since=${typeof cursor === 'number' ? cursor : 0}&epoch=${encodeURIComponent(typeof epoch === 'string' ? epoch : '')}`
  const res = await fetchFn(`/api/articles?${query}`, { method: 'GET' })
  if (!res.ok) throw new Error(`article sync failed with status ${res.status}`)
  const body = (await res.json()) as ArticlesResponse

  const tx = db.transaction(['articles', 'bodies', 'meta'], 'readwrite')
  const articles = tx.objectStore('articles')
  const bodies = tx.objectStore('bodies')
  const meta = tx.objectStore('meta')
  let changed = body.articles.length > 0 || body.reset
  if (body.reset) {
    // The server is a different database: none of our articles exist there.
    void articles.clear()
    void bodies.clear()
  }
  for (const { html, ...article } of body.articles) {
    void articles.put(article)
    void bodies.put(html, article.id)
  }
  // A feed missing from the list was removed, and its articles go with it.
  const live = new Set(body.feeds.map((feed) => feed.id))
  for (const article of await articles.getAll()) {
    if (live.has(article.feedId)) continue
    void articles.delete(article.id)
    void bodies.delete(article.id)
    changed = true
  }
  const feeds = JSON.stringify(body.feeds)
  if ((await meta.get('feeds')) !== feeds) changed = true
  void meta.put(feeds, 'feeds')
  void meta.put(body.next, 'articleCursor')
  void meta.put(body.epoch, 'articleEpoch')
  await tx.done
  return { changed, cursor: body.next, more: body.more }
}

/** Downloads everything new. Throws if the server cannot be reached; what was stored so far is kept. */
export async function syncArticles(db: LocalDb, fetchFn: Fetch): Promise<ArticleSyncOutcome> {
  let changed = false
  for (let page = 0; page < 100; page++) {
    const outcome = await syncPage(db, fetchFn)
    changed ||= outcome.changed
    if (!outcome.more) return { changed, cursor: outcome.cursor }
  }
  throw new Error('article sync did not settle')
}

export async function readFeeds(db: LocalDb): Promise<FeedInfo[]> {
  const stored = await db.get('meta', 'feeds')
  return typeof stored === 'string' ? (JSON.parse(stored) as FeedInfo[]) : []
}

export async function dropArticles(db: LocalDb, ids: number[]): Promise<void> {
  if (ids.length === 0) return
  const tx = db.transaction(['articles', 'bodies'], 'readwrite')
  for (const id of ids) {
    void tx.objectStore('articles').delete(id)
    void tx.objectStore('bodies').delete(id)
  }
  await tx.done
}

/** Newest first. An article's date is when it was published, never later than when it arrived. */
export function newestFirst(a: ArticleMeta, b: ArticleMeta): number {
  return b.publishedAt - a.publishedAt || b.id - a.id
}

/**
 * Which articles this device should let go of, by the same rules the server uses:
 * saved ones stay, as do ones un-saved in the last 30 days; read ones go 30 days after
 * reading; anything goes 90 days after it arrived; and of what is left only the newest
 * ARTICLE_WINDOW are kept.
 */
export function chooseDoomed(articles: ArticleMeta[], marks: Map<number, Mark>, now: number): number[] {
  const doomed: number[] = []
  const rest: ArticleMeta[] = []
  for (const article of articles) {
    const mark = marks.get(article.id)
    if (mark && isHeld(mark.saved, mark.savedAt, now)) continue
    if ((mark?.read && mark.readAt < now - READ_KEPT_MS) || article.fetchedAt < now - UNREAD_KEPT_MS) doomed.push(article.id)
    else rest.push(article)
  }
  rest.sort(newestFirst)
  return [...doomed, ...rest.slice(ARTICLE_WINDOW).map((article) => article.id)]
}

/**
 * Which marks this device may forget: those of articles it does not hold and that will not come back.
 *
 * An article outside the newest ARTICLE_WINDOW is not held, but it comes back when newer ones go
 * (a feed is removed, old articles are cleared out), and it must then still be known as read. The
 * server clears a read article out 30 days after it was read, so only a mark older than that, with
 * a day to spare, is of no more use. A mark for a newer article than any held here may simply
 * have arrived before its article.
 */
export function staleMarks(marks: Map<number, Mark>, held: (id: number) => boolean, newestId: number, now: number): number[] {
  const stale: number[] = []
  for (const [id, mark] of marks) {
    if (id > newestId || held(id) || isHeld(mark.saved, mark.savedAt, now)) continue
    if (mark.read && mark.readAt > now - READ_KEPT_MS - 24 * 60 * 60 * 1000) continue
    stale.push(id)
  }
  return stale
}
