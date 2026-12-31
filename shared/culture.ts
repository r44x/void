/**
 * Culture: films and series to watch, books to read. What the server and the devices must agree on.
 *
 * An item is a synced record (collection "culture", see schema.ts). A device creates it, with what was
 * picked from a search or with nothing but the words typed, and marks it watched or read. The server
 * fills in the rest: it looks the item up at its source, keeps the poster, and matches typed titles.
 */

export type Shelf = 'watch' | 'books'
export const SHELVES: readonly Shelf[] = ['watch', 'books']
/** Empty for a title on the watch shelf that has not been matched: it may be either. */
export type Kind = 'film' | 'series' | 'book' | ''
export type Source = 'tmdb' | 'openlibrary'

/**
 * Where a typed title stands with being matched to its source:
 * - "wait": typed, and the server has yet to look for it
 * - "none": looked for, nothing found; tried again daily for a while
 * - "choose": found, but not plainly one thing: the user picks
 * - "auto": the server matched it by itself
 * - "typed": the user wants it kept as typed
 * - "": picked from the search by the user
 */
export type Match = '' | 'wait' | 'none' | 'choose' | 'auto' | 'typed'

/** One thing a search found, as a device gets it. */
export type Found = {
  source: Source
  /** The item's name at its source: "movie/438631", "tv/1396", "OL45804W". */
  ref: string
  kind: Kind
  title: string
  /** The title in its own language, when that differs. */
  original?: string
  /** 0 when unknown. */
  year: number
  /** Who made it: the authors of a book. Films and series get theirs when added. */
  by: string
  summary: string
  /** The address, on this server, of a small picture; null when there is none. */
  preview: string | null
}

/** Why a search brought nothing. */
export type SearchProblem = 'no_key' | 'bad_key' | 'busy' | 'down'

/** The answer to GET /api/culture/search. */
export type SearchAnswer = {
  results: Found[]
  problem?: SearchProblem
  /** With "busy": how long the source asked to be left alone, in seconds. */
  waitSeconds?: number
  /** True when a newer search took this one's place before it was sent: the answer is to be ignored. */
  superseded?: boolean
}

/** The TMDB key as a device may see it: whether there is one, and how it ends. Never the key. */
export type KeyState = { set: boolean; hint: string }
/** The answer to GET /api/culture/key, and to a POST that was accepted. */
export type KeyAnswer = { tmdb: KeyState }

const DAY = 24 * 60 * 60 * 1000
/** A typed title that finds no match is looked for again once a day for this long. */
export const MATCH_FOR_MS = 30 * DAY
export const MATCH_EVERY_MS = DAY
export const MAX_SUMMARY = 1200
export const MAX_QUERY = 120

/** A title reduced to what matters for comparing: no case, accents, punctuation or leading article. */
export function plainTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '')
}

/** "Dune 2021" and "Dune (2021)" are the title "Dune" and the year 2021. A title that is only a year stays a title. */
export function splitYear(typed: string): { title: string; year: number } {
  const text = typed.trim().replace(/\s+/g, ' ')
  const found = /^(.+?)[\s,]*\(?((?:18|19|20)\d\d)\)?$/.exec(text)
  if (!found || !/[\p{L}\p{N}]/u.test(found[1]!)) return { title: text, year: 0 }
  return { title: found[1]!.trim(), year: Number(found[2]) }
}

/**
 * `weight` says how well known a result is at its source, on a scale where 10 is "known": the editions
 * of a book, the votes on a film. The sources' catalogues hold many obscure things named like famous ones.
 */
type Candidate = Pick<Found, 'title' | 'original' | 'year' | 'by'> & { weight?: number }

/** A result is "the" one of its name when it is known and this many times better known than every other of that name. */
const KNOWN = 10
const FAR_AHEAD = 8

/**
 * Which of the things found a typed title plainly means, if any. It is taken when one result, and
 * no other, carries exactly that title (and that year, when one was typed), or when one of that title
 * is far better known than all the others of it: the novel Neuromancer, not a pamphlet of the same
 * name. A book may also be typed with its author after the title. Anything less sure is left for the
 * user to choose.
 */
export function pickMatch<T extends Candidate>(typed: string, found: T[]): T | 'choose' | 'none' {
  if (found.length === 0) return 'none'
  const whole = plainTitle(typed)
  const { title, year } = splitYear(typed)
  const wanted = plainTitle(title)
  const named = (candidate: T, plain: string) =>
    plainTitle(candidate.title) === plain || (candidate.original !== undefined && plainTitle(candidate.original) === plain)
  const withAuthor = (candidate: T) => candidate.by !== '' && plainTitle(`${candidate.title} ${candidate.by.split(',')[0]}`) === whole
  // The year is tried as part of the title first: "Blade Runner 2049" is a title, not a film of 2049.
  let matches = found.filter((candidate) => named(candidate, whole) || withAuthor(candidate))
  if (matches.length === 0 && year) matches = found.filter((candidate) => named(candidate, wanted) && candidate.year === year)
  if (matches.length === 1) return matches[0]!
  const [first, ...rest] = [...matches].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
  if (first && (first.weight ?? 0) >= KNOWN && rest.every((other) => (other.weight ?? 0) * FAR_AHEAD <= first.weight!)) return first
  return 'choose'
}

/** The page of an item at its source, for the "open at" link. */
export function sourcePage(source: string, ref: string): string | null {
  if (!ref) return null
  if (source === 'tmdb' && /^(movie|tv)\/\d+$/.test(ref)) return `https://www.themoviedb.org/${ref}`
  if (source === 'openlibrary' && /^OL\d+[WM]$/.test(ref)) return `https://openlibrary.org/${ref.endsWith('W') ? 'works' : 'books'}/${ref}`
  return null
}

export const SOURCE_NAMES: Record<Source, string> = { tmdb: 'TMDB', openlibrary: 'Open Library' }
/**
 * TMDB lets what comes from it be kept for six months at most. Well before that, the server asks
 * again, which also brings a series its new seasons.
 */
export const TMDB_KEPT_MS = 150 * DAY

/** Cuts a long summary at the end of a word. */
export function shorten(text: string, max = MAX_SUMMARY): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40)).replace(/[\s,;:.]+$/, '')}…`
}
