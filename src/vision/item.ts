import type { SyncRecord } from '../../shared/records.ts'
import { LONG_TEXT, MAX_TEXT } from '../../shared/schema.ts'
import { byPosition } from '../../shared/order.ts'

/**
 * What a thing on the Vision wall is, and everything about one that needs neither the screen nor the
 * device's storage. The things themselves are synced records (collection "vision", see shared/schema.ts).
 */

export const KINDS = ['note', 'image', 'link', 'audio', 'video', 'file'] as const
export type Kind = (typeof KINDS)[number]
/** How each kind is called in the filter. */
export const KIND_WORDS: Record<Kind, string> = { note: 'notes', image: 'images', link: 'links', audio: 'music', video: 'video', file: 'files' }

export type Item = {
  id: string
  kind: Kind
  position: string
  /** A note's text. */
  text: string
  /** A link's address, or where a kept file was fetched from. */
  url: string
  /** A link's or a track's title. */
  title: string
  /** The site of a link, the artist of a track. */
  by: string
  /** A link's description. */
  about: string
  tags: string[]
  /** The id of the kept file, for /api/vision/file. */
  file: string
  name: string
  type: string
  size: number
  /** The id of the small picture shown on the card, for /api/vision/small. */
  small: string
  /** The size of the picture or video, 0 when not known. */
  w: number
  h: number
  secs: number
  /** For a link: whether the server has read it yet ("" when not), and how that went. */
  fetched: '' | 'yes' | 'failed'
  /** "share" for what another app handed to VOID. The server does not follow such a link into the home network. */
  via: '' | 'share'
  addedAt: number
}

export const MAX_NOTE = LONG_TEXT['vision.text'] ?? MAX_TEXT
const MAX_TAG = 32
const MAX_TAGS = 20

export const fileUrl = (id: string) => `/api/vision/file/${id}`
export const saveUrl = (id: string) => `/api/vision/file/${id}?save`
export const smallUrl = (id: string) => `/api/vision/small/${id}`

/** A tag as it is kept: lower case, one line, no "#" in front. Empty when nothing is left of it. */
export function cleanTag(typed: string): string {
  return typed.replace(/[\n\r,]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '').toLowerCase().slice(0, MAX_TAG).trim()
}

/** Tags are kept in one field, one per line. */
export function tagsOf(kept: unknown): string[] {
  if (typeof kept !== 'string') return []
  const tags: string[] = []
  for (const line of kept.split('\n')) {
    const tag = cleanTag(line)
    if (tag && !tags.includes(tag)) tags.push(tag)
  }
  return tags.slice(0, MAX_TAGS)
}

export function toItems(records: SyncRecord[]): Item[] {
  const items: Item[] = []
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  for (const { id, data } of records) {
    // A record can arrive half-formed (an edit to something this device never saw created): it is skipped, not shown broken.
    if (typeof data.position !== 'string' || !KINDS.includes(data.kind as Kind)) continue
    const kind = data.kind as Kind
    if (kind !== 'note' && kind !== 'link' && !data.file) continue
    items.push({
      id,
      kind,
      position: data.position,
      text: text(data.text),
      url: text(data.url),
      title: text(data.title),
      by: text(data.by),
      about: text(data.about),
      tags: tagsOf(data.tags),
      file: text(data.file),
      name: text(data.name),
      type: text(data.type),
      size: number(data.size),
      small: text(data.small),
      w: number(data.w),
      h: number(data.h),
      secs: number(data.secs),
      fetched: data.fetched === 'yes' || data.fetched === 'failed' ? data.fetched : '',
      via: data.via === 'share' ? 'share' : '',
      addedAt: number(data.addedAt),
    })
  }
  return items.sort(byPosition)
}

export type Filter = { kind: Kind | null; tags: string[] }

export function matches(item: Item, filter: Filter): boolean {
  return (filter.kind === null || item.kind === filter.kind) && filter.tags.every((tag) => item.tags.includes(tag))
}

/** Every tag in use, the most used first, with how many items carry it. */
export function tagCounts(items: Item[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const item of items) for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1))
}

const ADDRESS = /^(?:https?:\/\/|www\.)[^\s<>"]+$/i
const withScheme = (address: string) => (/^www\./i.test(address) ? `https://${address}` : address)

/** What typed or pasted text is: a web address alone is a link, anything else a note. */
export function whatIs(typed: string): { kind: 'link'; url: string } | { kind: 'note'; text: string } | null {
  const text = typed.trim()
  if (!text) return null
  if (ADDRESS.test(text) && text.length <= MAX_TEXT) {
    try {
      return { kind: 'link', url: new URL(withScheme(text)).href }
    } catch {
      // Not an address after all.
    }
  }
  return { kind: 'note', text: text.slice(0, MAX_NOTE) }
}

/**
 * What another app shared, as it arrives: a title, some text, an address, any of them missing. Apps
 * put the address in the text as often as not ("Some headline https://example.com/x"). If there is an
 * address it is a link; otherwise the words are a note.
 */
export function whatWasShared(shared: { title?: string | null; text?: string | null; url?: string | null }): ReturnType<typeof whatIs> {
  const direct = whatIs(shared.url ?? '')
  if (direct?.kind === 'link') return direct
  const text = (shared.text ?? '').trim()
  const inText = /(?:^|\s)(https?:\/\/[^\s<>"]+)\s*$/i.exec(text)?.[1]
  const found = inText ? whatIs(inText) : null
  if (found?.kind === 'link') return found
  return whatIs([shared.title ?? '', text].map((part) => part.trim()).filter(Boolean).join('\n'))
}

/** A size for people: "640 KB", "12.4 MB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`
  if (bytes < 999_950_000) return `${(bytes / 1_000_000).toFixed(bytes < 9_950_000 ? 1 : 0)} MB`
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`
}

/** A length of time for a player: "3:07", "1:02:45". */
export function timeWords(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

/** The site an address belongs to, for showing under a link: "example.com". */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
