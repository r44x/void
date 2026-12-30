import type { Op, SyncRecord } from './records.ts'

export type SyncRequest = {
  /** The server database this device last synced with, or null on first contact. */
  epoch: string | null
  /** The device has everything up to this revision. */
  since: number
  ops: Op[]
}

export type SyncResponse = {
  epoch: string
  /** The device now has everything up to this revision. */
  rev: number
  /**
   * True when the server is not the database this device knew (replaced, or restored
   * from an older backup). Nothing was applied; the device must send all it has, from zero.
   */
  reset: boolean
  /** Records changed since the request's `since`, including by the request's own writes. */
  records: SyncRecord[]
}

/** A feed the server follows. */
export type FeedInfo = {
  id: number
  url: string
  title: string
  siteUrl: string | null
  /** Why the last fetch failed, or null if it worked. */
  error: string | null
  fetchedAt: number | null
}

/** What came of checking every feed at once, on request. */
export type FeedCheck = {
  /** How many feeds were asked. */
  checked: number
  /** New articles found. */
  added: number
  /** Feeds that could not be read. */
  failed: number
  /** Feeds that had not answered when the server stopped waiting; they carry on in the background. */
  pending: number
  /** Feeds left alone: checked moments ago, asked by their site to be left alone, or gone for good. */
  skipped?: number
}

/** An article as the server sends it. */
export type ArticleInfo = {
  id: number
  feedId: number
  url: string | null
  title: string
  author: string | null
  publishedAt: number
  fetchedAt: number
  excerpt: string
  /** The body, already made safe by the server. */
  html: string
  /** True when /api/thumb/<id> has a picture. */
  thumb: boolean
  /** A large picture to show above the body when the body has none of its own. */
  lead: string | null
}

/** The answer to GET /api/articles?since=<cursor>&epoch=<epoch>. */
export type ArticlesResponse = {
  epoch: string
  /** True when the device's copy belongs to another database and must be thrown away first. */
  reset: boolean
  /** Every feed, always in full. A feed missing here has been removed. */
  feeds: FeedInfo[]
  /** Articles that are new or changed since the cursor. */
  articles: ArticleInfo[]
  /** The cursor to send next time. */
  next: number
  /** True when another page is waiting. */
  more: boolean
}
