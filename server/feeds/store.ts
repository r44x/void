import { isStamp, stampTime } from '../../shared/hlc.ts'
import { ARTICLE_WINDOW, READ_KEPT_MS, UNREAD_KEPT_MS, isHeld } from '../../shared/limits.ts'
import { getMeta, setMeta, transaction, type Db } from '../db.ts'

/** Reading and writing feeds and articles in the database. No network, no clocks of its own. */

export type Feed = {
  id: number
  url: string
  title: string
  siteUrl: string | null
  /** Why the last fetch failed, or null if it worked. */
  error: string | null
  fetchedAt: number | null
}

export type FeedRow = {
  id: number
  url: string
  title: string
  custom_title: string | null
  site_url: string | null
  etag: string | null
  last_modified: string | null
  fetched_at: number | null
  error: string | null
  /** 1 if the feed lives on the home network, 0 if on the internet, null until its first fetch tells. */
  lan: number | null
  /** Fetches that have failed in a row. */
  failures: number
  /** When the feed is next due, or null for half an hour after the last fetch. */
  next_at: number | null
  /** One of the HOLD_ values: whether the site itself asked for the wait, or said the feed is gone. */
  hold: number
  /** How long the feed asks readers to leave between visits, or null if it does not say. */
  every_ms: number | null
}

/** The wait until `next_at` is this reader's own pacing: checking by hand may cut it short. */
export const HOLD_NONE = 0
/** The site asked for the wait (too many requests, or "retry after"): nothing cuts it short. */
export const HOLD_ASKED = 1
/** The site said the feed is gone for good: it is not fetched again. */
export const HOLD_GONE = 2

export type NewArticle = {
  guid: string
  url: string | null
  title: string
  author: string | null
  publishedAt: number
  excerpt: string
  html: string
  imageUrl: string | null
}

export type ArticleRow = {
  id: number
  feed_id: number
  url: string | null
  title: string
  author: string | null
  published_at: number
  fetched_at: number
  excerpt: string
  html: string
  image_url: string | null
  thumb: number
  rev: number
}

/** Thumbnail states. */
export const THUMB_PENDING = 0
export const THUMB_READY = 1
export const THUMB_NONE = 2

/**
 * One counter orders every change to feeds and articles. Devices remember the number they
 * are level with and ask for what came after it.
 */
export function articleRev(db: Db): number {
  return Number(getMeta(db, 'articleRev') ?? 0)
}

export function bumpRev(db: Db): number {
  const rev = articleRev(db) + 1
  setMeta(db, 'articleRev', String(rev))
  return rev
}

const toFeed = (row: FeedRow): Feed => ({
  id: row.id,
  url: row.url,
  title: row.custom_title ?? row.title,
  siteUrl: row.site_url,
  error: row.error,
  fetchedAt: row.fetched_at,
})

export function feedRows(db: Db): FeedRow[] {
  return db.prepare('SELECT * FROM feeds ORDER BY COALESCE(custom_title, title) COLLATE NOCASE, id').all() as FeedRow[]
}

export function listFeeds(db: Db): Feed[] {
  return feedRows(db).map(toFeed)
}

export function feedRow(db: Db, id: number): FeedRow | undefined {
  return db.prepare('SELECT * FROM feeds WHERE id = ?').get(id) as FeedRow | undefined
}

export function getFeed(db: Db, id: number): Feed | undefined {
  const row = feedRow(db, id)
  return row && toFeed(row)
}

export function findFeedByUrl(db: Db, url: string): Feed | undefined {
  const row = db.prepare('SELECT * FROM feeds WHERE url = ?').get(url) as FeedRow | undefined
  return row && toFeed(row)
}

export function insertFeed(db: Db, feed: { url: string; title: string; siteUrl: string | null; customTitle?: string; lan?: boolean }): number {
  return transaction(db, () => {
    const result = db
      .prepare('INSERT INTO feeds (url, title, custom_title, site_url, lan) VALUES (?, ?, ?, ?, ?)')
      .run(feed.url, feed.title, feed.customTitle ?? null, feed.siteUrl, feed.lan === undefined ? null : Number(feed.lan))
    bumpRev(db)
    return Number(result.lastInsertRowid)
  })
}

export function setFeedLan(db: Db, id: number, lan: boolean): void {
  db.prepare('UPDATE feeds SET lan = ? WHERE id = ?').run(Number(lan), id)
}

/** Notes that a feed has moved for good. False if another feed is already at the new address. */
export function moveFeed(db: Db, id: number, url: string): boolean {
  return transaction(db, () => {
    if (db.prepare('SELECT 1 FROM feeds WHERE url = ? AND id <> ?').get(url, id)) return false
    const changed = db.prepare('UPDATE feeds SET url = ? WHERE id = ?').run(url, id).changes > 0
    if (changed) bumpRev(db)
    return changed
  })
}

/** Sets the user's own name for a feed, or with null goes back to the feed's own title. */
export function renameFeed(db: Db, id: number, title: string | null): boolean {
  return transaction(db, () => {
    const changed = db.prepare('UPDATE feeds SET custom_title = ? WHERE id = ?').run(title, id).changes > 0
    if (changed) bumpRev(db)
    return changed
  })
}

/** Removes a feed with all of its articles and their marks. Returns the ids of the articles removed. */
export function deleteFeed(db: Db, id: number): number[] {
  return transaction(db, () => {
    const ids = (db.prepare('SELECT id FROM articles WHERE feed_id = ?').all(id) as { id: number }[]).map((row) => row.id)
    const dropMarks = db.prepare(`DELETE FROM records WHERE collection = 'articleState' AND id = ?`)
    for (const articleId of ids) dropMarks.run(String(articleId))
    const before = windowIds(db)
    db.prepare('DELETE FROM feeds WHERE id = ?').run(id)
    bumpRev(db)
    resendNewcomers(db, before)
    return ids
  })
}

export function recordFetch(
  db: Db,
  id: number,
  result: {
    at: number
    error: string | null
    etag?: string | null
    lastModified?: string | null
    title?: string
    siteUrl?: string | null
    /** Pacing: left as it was when not given. */
    failures?: number
    nextAt?: number | null
    hold?: number
    everyMs?: number | null
  },
): void {
  transaction(db, () => {
    const before = feedRow(db, id)
    if (!before) return
    const title = result.title || before.title
    const siteUrl = result.siteUrl === undefined ? before.site_url : result.siteUrl
    db.prepare(
      'UPDATE feeds SET fetched_at = ?, error = ?, etag = ?, last_modified = ?, title = ?, site_url = ?, failures = ?, next_at = ?, hold = ?, every_ms = ? WHERE id = ?',
    ).run(
      result.at,
      result.error,
      result.etag === undefined ? before.etag : result.etag,
      result.lastModified === undefined ? before.last_modified : result.lastModified,
      title,
      siteUrl,
      result.failures ?? before.failures,
      result.nextAt === undefined ? before.next_at : result.nextAt,
      result.hold ?? before.hold,
      result.everyMs === undefined ? before.every_ms : result.everyMs,
      id,
    )
    // Devices show the feed's name and its error, so they need to hear when either changes.
    if (before.error !== result.error || before.title !== title || before.fetched_at === null) bumpRev(db)
  })
}

/** Every guid ever stored for a feed, including articles that have since been cleared out. */
export function knownGuids(db: Db, feedId: number): Set<string> {
  const rows = db.prepare('SELECT guid FROM articles WHERE feed_id = ?').all(feedId) as { guid: string }[]
  return new Set(rows.map((row) => row.guid))
}

/**
 * Stores new articles and returns their ids. `remembered` are guids to note without
 * keeping the article, so a long back catalogue is not mistaken for news later.
 */
export function insertArticles(db: Db, feedId: number, articles: NewArticle[], remembered: string[], now: number): number[] {
  return transaction(db, () => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO articles (feed_id, guid, url, title, author, published_at, fetched_at, excerpt, html, image_url, thumb, purged, rev)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const ids: number[] = []
    for (const a of articles) {
      const result = insert.run(feedId, a.guid, a.url, a.title, a.author, a.publishedAt, now, a.excerpt, a.html, a.imageUrl, THUMB_PENDING, 0, bumpRev(db))
      if (result.changes > 0) ids.push(Number(result.lastInsertRowid))
    }
    for (const guid of remembered) insert.run(feedId, guid, null, '', null, now, now, '', '', null, THUMB_NONE, 1, 0)
    return ids
  })
}

/** Forgets cleared-out articles that the feed itself no longer lists. */
export function forgetGone(db: Db, feedId: number, currentGuids: Set<string>): void {
  const rows = db.prepare('SELECT id, guid FROM articles WHERE feed_id = ? AND purged = 1').all(feedId) as { id: number; guid: string }[]
  const gone = rows.filter((row) => !currentGuids.has(row.guid))
  if (gone.length === 0) return
  transaction(db, () => {
    const remove = db.prepare('DELETE FROM articles WHERE id = ?')
    for (const row of gone) remove.run(row.id)
  })
}

export function articleForThumb(db: Db, id: number): { id: number; url: string | null; image_url: string | null } | undefined {
  return db.prepare('SELECT id, url, image_url FROM articles WHERE id = ? AND purged = 0 AND thumb = ?').get(id, THUMB_PENDING) as
    | { id: number; url: string | null; image_url: string | null }
    | undefined
}

export function pendingThumbIds(db: Db, limit: number): number[] {
  const rows = db.prepare('SELECT id FROM articles WHERE purged = 0 AND thumb = ? ORDER BY id DESC LIMIT ?').all(THUMB_PENDING, limit) as { id: number }[]
  return rows.map((row) => row.id)
}

export function setThumb(db: Db, id: number, thumb: number, type: string | null, imageUrl: string | null): void {
  transaction(db, () => {
    const done = db.prepare('UPDATE articles SET thumb = ?, thumb_type = ?, image_url = ?, rev = ? WHERE id = ? AND purged = 0').run(thumb, type, imageUrl, articleRev(db) + 1, id)
    if (done.changes > 0) bumpRev(db)
  })
}

/** Where the picture of an article came from, once its thumbnail is made. */
export function thumbSource(db: Db, id: number): string | null {
  const row = db.prepare('SELECT image_url FROM articles WHERE id = ? AND purged = 0 AND thumb = ?').get(id, THUMB_READY) as { image_url: string | null } | undefined
  return row?.image_url ?? null
}

export function thumbType(db: Db, id: number): string | null {
  const row = db.prepare('SELECT thumb_type FROM articles WHERE id = ? AND thumb = ?').get(id, THUMB_READY) as { thumb_type: string | null } | undefined
  return row?.thumb_type ?? null
}

/** Makes every device download an article again, for example once it has been saved. */
export function touchArticle(db: Db, id: number): void {
  transaction(db, () => {
    const done = db.prepare('UPDATE articles SET rev = ? WHERE id = ? AND purged = 0').run(articleRev(db) + 1, id)
    if (done.changes > 0) bumpRev(db)
  })
}

// The same rule as isHeld() in shared/limits.ts: saved, or un-saved after the given moment.
// A stamp starts with its time in milliseconds, 13 digits.
const HELD_IDS = `SELECT CAST(id AS INTEGER) FROM records
  WHERE collection = 'articleState' AND deleted = 0
    AND (json_extract(data, '$.saved') = 1 OR CAST(substr(json_extract(stamps, '$.saved'), 1, 13) AS INTEGER) > ?)`

// Newest first means by the date an article was published, as in the list the user reads.
// The order they happened to be fetched in says nothing: a feed added today may hold only old posts.
const NEWEST_FIRST = 'published_at DESC, id DESC'

/** The newest ARTICLE_WINDOW articles: the ones every device holds. */
function windowIds(db: Db): Set<number> {
  const rows = db.prepare(`SELECT id FROM articles WHERE purged = 0 ORDER BY ${NEWEST_FIRST} LIMIT ?`).all(ARTICLE_WINDOW) as { id: number }[]
  return new Set(rows.map((row) => row.id))
}

/**
 * After articles went away, older ones move up into the window. Devices only ask for what
 * changed after the number they are level with, so the newcomers are numbered afresh.
 */
function resendNewcomers(db: Db, before: Set<number>): void {
  const renumber = db.prepare('UPDATE articles SET rev = ? WHERE id = ?')
  // A device may have let go of a newcomer's read or saved mark along with the article, so the mark is sent again too.
  const remark = db.prepare(`UPDATE records SET rev = ? WHERE collection = 'articleState' AND id = ?`)
  const marksAt = Number(getMeta(db, 'rev') ?? 0)
  let marksRev = marksAt
  for (const id of windowIds(db)) {
    if (before.has(id)) continue
    renumber.run(bumpRev(db), id)
    if (remark.run(marksRev + 1, String(id)).changes > 0) marksRev++
  }
  if (marksRev !== marksAt) setMeta(db, 'rev', String(marksRev))
}

/**
 * The next page of articles that changed after \`since\`, oldest change first.
 * Only the newest ARTICLE_WINDOW articles and the held ones (see isHeld) are ever sent.
 */
export function articlesPage(db: Db, since: number, limit: number, now: number): { articles: ArticleRow[]; next: number; more: boolean } {
  const edge = db.prepare(`SELECT published_at, id FROM articles WHERE purged = 0 ORDER BY ${NEWEST_FIRST} LIMIT 1 OFFSET ?`).get(ARTICLE_WINDOW - 1) as
    | { published_at: number; id: number }
    | undefined
  const rows = db
    .prepare(
      `SELECT id, feed_id, url, title, author, published_at, fetched_at, excerpt, html, image_url, thumb, rev
       FROM articles
       WHERE rev > ? AND purged = 0
         AND (published_at > ? OR (published_at = ? AND id >= ?) OR id IN (${HELD_IDS}))
       ORDER BY rev LIMIT ?`,
    )
    .all(since, edge?.published_at ?? -1, edge?.published_at ?? -1, edge?.id ?? 0, now - READ_KEPT_MS, limit + 1) as ArticleRow[]
  const more = rows.length > limit
  const articles = more ? rows.slice(0, limit) : rows
  return { articles, more, next: more ? articles.at(-1)!.rev : articleRev(db) }
}

type Mark = { read: boolean; readAt: number; saved: boolean; savedAt: number }

function articleMarks(db: Db): Map<number, Mark> {
  const rows = db.prepare(`SELECT id, data, stamps FROM records WHERE collection = 'articleState' AND deleted = 0`).all() as {
    id: string
    data: string
    stamps: string
  }[]
  const marks = new Map<number, Mark>()
  for (const row of rows) {
    const data = JSON.parse(row.data) as { read?: unknown; saved?: unknown }
    const stamps = JSON.parse(row.stamps) as { read?: unknown; saved?: unknown }
    const time = (stamp: unknown) => (isStamp(stamp) ? stampTime(stamp) : 0)
    marks.set(Number(row.id), { read: data.read === true, saved: data.saved === true, readAt: time(stamps.read), savedAt: time(stamps.saved) })
  }
  return marks
}

/**
 * Clears out old articles: read ones 30 days after they were read, unread ones 90 days
 * after they arrived. Saved articles are never cleared, and neither is one un-saved in the
 * last 30 days. The row itself stays, emptied,
 * for as long as the feed still lists the article, so it is not fetched again as new.
 * Returns the ids cleared, so their thumbnails can be deleted.
 */
export function purgeOld(db: Db, now: number): number[] {
  const marks = articleMarks(db)
  const rows = db.prepare('SELECT id, fetched_at FROM articles WHERE purged = 0').all() as { id: number; fetched_at: number }[]
  const doomed = rows.filter(({ id, fetched_at }) => {
    const mark = marks.get(id)
    if (mark && isHeld(mark.saved, mark.savedAt, now)) return false
    if (mark?.read && mark.readAt < now - READ_KEPT_MS) return true
    return fetched_at < now - UNREAD_KEPT_MS
  })
  transaction(db, () => {
    const before = windowIds(db)
    const empty = db.prepare(`UPDATE articles SET purged = 1, title = '', excerpt = '', html = '', author = NULL, image_url = NULL, thumb = ?, thumb_type = NULL WHERE id = ?`)
    for (const { id } of doomed) empty.run(THUMB_NONE, id)
    // Marks for articles that no longer exist are of no use to anyone.
    db.exec(`DELETE FROM records WHERE collection = 'articleState' AND CAST(id AS INTEGER) NOT IN (SELECT id FROM articles WHERE purged = 0)`)
    if (doomed.length > 0) resendNewcomers(db, before)
  })
  return doomed.map((row) => row.id)
}

export function counts(db: Db): { feeds: number; articles: number } {
  const feeds = (db.prepare('SELECT COUNT(*) AS n FROM feeds').get() as { n: number }).n
  const articles = (db.prepare('SELECT COUNT(*) AS n FROM articles WHERE purged = 0').get() as { n: number }).n
  return { feeds, articles }
}
