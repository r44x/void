import { MATCH_FOR_MS, SHELVES, plainTitle, type Found, type Kind, type Match, type Shelf } from '../shared/culture.ts'
import type { SyncRecord } from '../shared/records.ts'
import { formatDate } from './format.ts'

/**
 * A film, a series or a book on one of the two shelves of Culture, as the screens use it. What the
 * record holds beyond the title comes from the item's source, by way of the server (see shared/culture.ts).
 */
export type CultureItem = {
  id: string
  shelf: Shelf
  kind: Kind
  title: string
  /** What was typed, for an item that was added by its title alone. */
  typed: string
  year: number
  /** Watched, or read. */
  done: boolean
  /** When it was added, or when it was last marked or put back. */
  at: number
  source: string
  /** The item's name at its source. Empty while it is only a title. */
  ref: string
  match: Match
  matchFrom: number
  by: string
  /** Minutes of a film, seasons of a series, pages of a book. */
  length: number
  genres: string
  summary: string
  /** Names the poster the server holds for it; empty when it has none. */
  picture: string
}

const MATCHES: readonly string[] = ['', 'wait', 'none', 'choose', 'auto', 'typed']
const KINDS: readonly string[] = ['film', 'series', 'book', '']
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** Records that arrive half-formed (an edit to an item this device never saw added) are skipped, not shown broken. */
export function toItems(records: SyncRecord[]): CultureItem[] {
  const items: CultureItem[] = []
  for (const { id, data } of records) {
    const shelf = data.shelf as Shelf
    const title = text(data.title).trim()
    if (!SHELVES.includes(shelf) || !title) continue
    items.push({
      id,
      shelf,
      kind: (KINDS.includes(text(data.kind)) ? text(data.kind) : '') as Kind,
      title,
      typed: text(data.typed),
      year: count(data.year),
      done: data.done === true,
      at: count(data.at),
      source: text(data.source),
      ref: text(data.ref),
      match: (MATCHES.includes(text(data.match)) ? text(data.match) : '') as Match,
      matchFrom: count(data.matchFrom),
      by: text(data.by),
      length: count(data.length),
      genres: text(data.genres),
      summary: text(data.summary),
      picture: text(data.picture),
    })
  }
  return items
}

/** Last added, or last marked, first. */
const newestFirst = (a: CultureItem, b: CultureItem) => b.at - a.at || (a.id < b.id ? -1 : 1)

/** One side of a shelf: what is waiting, newest added first, or what is done, last marked first. */
export function listShelf(items: CultureItem[], shelf: Shelf, done: boolean): CultureItem[] {
  return items.filter((item) => item.shelf === shelf && item.done === done).sort(newestFirst)
}

/** What is done reads as a journal: a heading for each year, the latest first. `items` is already in order. */
export function byYear(items: CultureItem[]): { year: number; items: CultureItem[] }[] {
  const groups: { year: number; items: CultureItem[] }[] = []
  for (const item of items) {
    const year = new Date(item.at).getFullYear()
    const last = groups[groups.length - 1]
    if (last && last.year === year) last.items.push(item)
    else groups.push({ year, items: [item] })
  }
  return groups
}

/** Text reduced for finding words in it: no case, no accents, no punctuation. */
const loose = (words: string) =>
  words
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** The items of a shelf that carry every word typed, in their title or in who made them. Waiting ones first. */
export function findOwn(items: CultureItem[], shelf: Shelf, typed: string): CultureItem[] {
  const words = loose(typed).split(' ').filter(Boolean)
  if (words.length === 0) return []
  return items
    .filter((item) => {
      if (item.shelf !== shelf) return false
      const hay = ` ${loose(`${item.title} ${item.typed} ${item.by}`)}`
      // Each word may be the start of one: "dun" finds Dune, "une" does not.
      return words.every((word) => hay.includes(` ${word}`))
    })
    .sort((a, b) => Number(a.done) - Number(b.done) || newestFirst(a, b))
}

/** The item of the shelf that already is this search result, if there is one. */
export function ownedResult(items: CultureItem[], shelf: Shelf, found: Pick<Found, 'source' | 'ref'>): CultureItem | undefined {
  return items.find((item) => item.shelf === shelf && item.ref === found.ref && item.source === found.source)
}

/** The item of the shelf that already carries this title, so that typing it again does not list it twice. */
export function ownedTitle(items: CultureItem[], shelf: Shelf, typed: string): CultureItem | undefined {
  const wanted = plainTitle(typed)
  return items.find((item) => item.shelf === shelf && (plainTitle(item.title) === wanted || (item.typed !== '' && plainTitle(item.typed) === wanted)))
}

/** What a new item starts as when picked from a search: the fields a device writes. */
export function fieldsOfFound(found: Found) {
  return { source: found.source, ref: found.ref, kind: found.kind, title: found.title, year: found.year, by: found.by, summary: found.summary, match: '' }
}

/** "1h 56m", "5 seasons", "604 pages"; empty when the source did not say. */
export function lengthWords(item: Pick<CultureItem, 'kind' | 'length'>): string {
  const { kind, length } = item
  if (length <= 0) return ''
  if (kind === 'film') return length < 60 ? `${length}m` : `${Math.floor(length / 60)}h${length % 60 ? ` ${String(length % 60).padStart(2, '0')}m` : ''}`
  if (kind === 'series') return length === 1 ? '1 season' : `${length} seasons`
  if (kind === 'book') return length === 1 ? '1 page' : `${length} pages`
  return ''
}

export const SHELF_WORDS = {
  watch: { todo: 'to watch', done: 'watched', find: 'Find or add a film or series', thing: 'film or series', source: 'TMDB' },
  books: { todo: 'to read', done: 'read', find: 'Find or add a book', thing: 'book', source: 'Open Library' },
} as const

/** The one date an item carries: "added 31 Dec", then "watched 4 Jan" or "read 4 Jan". The year is said when it is not this one. */
export function dateWords(item: Pick<CultureItem, 'shelf' | 'done' | 'at'>, now: number, bare = false): string {
  if (!item.at) return ''
  const day = formatDate(item.at, now)
  return bare ? day : `${item.done ? SHELF_WORDS[item.shelf].done : 'added'} ${day}`
}

/** Until when the server keeps looking, once a day, for a title it has not found. Null once it has stopped. */
export function lookingUntil(item: Pick<CultureItem, 'at' | 'matchFrom'>, now: number): number | null {
  const until = (item.matchFrom || item.at) + MATCH_FOR_MS
  return until > now ? until : null
}
