import type { Op, SyncRecord } from './records.ts'

/**
 * The version of the exchange a device speaks. From 2 on it understands `discard` and `refused`
 * in the answer; an older app sends no version and is answered the old way.
 */
export const SYNC_VERSION = 2

export type SyncRequest = {
  v?: number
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
   * True when the server is not the database this device knew. Nothing was applied, and the device
   * starts again from zero: by sending all it has, or by taking the server's copy if `discard` is set.
   */
  reset: boolean
  /**
   * With `reset`: the database is a backup that was put back, to go back to how things were. The device
   * must not send what it holds, which would undo that. It keeps only the writes it had not sent yet.
   */
  discard?: boolean
  /** Records changed since the request's `since`, including by the request's own writes. */
  records: SyncRecord[]
  /** Writes of this request that were not applied, by their place in `ops`, and why. The others were. */
  refused?: { index: number; reason: string }[]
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

/** What Vision can keep as a file. Anything the browser cannot show or play is a plain "file". */
export type VisionFileKind = 'image' | 'video' | 'audio' | 'file'

/** A file the server keeps for Vision, as it answers once the file is whole. */
export type VisionFile = {
  id: string
  kind: VisionFileKind
  /** The content type the file is served with. */
  type: string
  name: string
  size: number
  /** The id under which /api/vision/small has a small picture for the card, or null: the picture itself made smaller, or a track's cover. */
  small: string | null
  /** The size of the picture, where the server could tell. */
  w?: number
  h?: number
  /** A track's length in seconds, its title and its artist, where its tags say. */
  secs?: number
  title?: string
  by?: string
}

/** The answer to POST /api/vision/link: what the address turned out to be. */
export type VisionLink =
  | { is: 'file'; file: VisionFile }
  | {
      is: 'page'
      /** The address after redirects. */
      url: string
      title: string
      about: string
      by: string
      /** The page's preview picture, as an id for /api/vision/small, with its size. */
      small: string | null
      w?: number
      h?: number
    }

/** How much Vision keeps on the server, for the settings screen. */
export type VisionUsage = { files: number; bytes: number }
