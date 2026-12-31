import { shorten, type Kind, type Source } from '../../shared/culture.ts'

/**
 * The two places culture looks things up: TMDB for films and series, Open Library for books.
 * Each function here turns one question into the requests it takes and the answer into the
 * same plain shape. How often a source is asked, and what happens when it says to slow down, is the
 * caller's business (see service.ts): these only say what to ask.
 */

/** Fetches one JSON document. Throws SourceProblem when the source cannot be asked now. */
export type Ask = (url: string, headers?: Record<string, string>) => Promise<{ status: number; body: unknown }>

export class SourceProblem extends Error {
  problem: 'no_key' | 'bad_key' | 'busy' | 'down'
  /** With "busy": how long the source is to be left alone. */
  waitMs: number
  constructor(problem: SourceProblem['problem'], waitMs = 0) {
    super(problem)
    this.problem = problem
    this.waitMs = waitMs
  }
}

/**
 * One thing a search found. `picture` is the address of a small picture at the source. `weight` is how
 * well known it is there, where 10 is "known" (see pickMatch): a book's editions, a fortieth of a film's votes.
 */
export type Hit = { source: Source; ref: string; kind: Kind; title: string; original?: string; year: number; by: string; summary: string; picture: string | null; weight: number }
/** Everything kept about an item. `picture` is the address of its poster or cover at the source. */
export type Info = { kind: Kind; title: string; year: number; by: string; length: number; genres: string; summary: string; picture: string | null }

const RESULTS = 10

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const names = (value: unknown, limit = 3): string =>
  list(value)
    .map((entry) => (isObject(entry) ? text(entry.name) : text(entry)))
    .filter(Boolean)
    .slice(0, limit)
    .join(', ')
/** The year a date such as "2021-09-15" or "2021" begins with. */
const yearOf = (value: unknown): number => {
  const year = Number(/^\d{4}/.exec(text(value))?.[0])
  return year >= 1000 && year <= 2999 ? year : 0
}

// --- TMDB: films and series -----------------------------------------------------

const TMDB = 'https://api.themoviedb.org/3'
const TMDB_PICTURES = 'https://image.tmdb.org/t/p'

/**
 * TMDB hands out two keys. The short one goes in the address, the long one in a header; either works,
 * so whichever the user pasted is used as what it looks like.
 */
function tmdb(key: string, path: string, params: Record<string, string> = {}): { url: string; headers: Record<string, string> } {
  const url = new URL(TMDB + path)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  if (/^[0-9a-f]{32}$/i.test(key)) {
    url.searchParams.set('api_key', key)
    return { url: url.href, headers: {} }
  }
  return { url: url.href, headers: { authorization: `Bearer ${key}` } }
}

async function askTmdb(ask: Ask, key: string, path: string, params?: Record<string, string>): Promise<Json | null> {
  if (!key) throw new SourceProblem('no_key')
  const { url, headers } = tmdb(key, path, params)
  const { status, body } = await ask(url, headers)
  if (status === 401) throw new SourceProblem('bad_key')
  if (status === 404) return null
  if (status !== 200 || !isObject(body)) throw new SourceProblem('down')
  return body
}

const tmdbPicture = (path: unknown, width: number): string | null => (/^\/[\w-]+\.(jpg|png|webp)$/i.test(text(path)) ? `${TMDB_PICTURES}/w${width}${text(path)}` : null)

export async function searchTmdb(ask: Ask, key: string, query: string): Promise<Hit[]> {
  const body = await askTmdb(ask, key, '/search/multi', { query, include_adult: 'false', language: 'en-US', page: '1' })
  const hits: Hit[] = []
  for (const entry of list(body?.results)) {
    if (!isObject(entry) || !Number.isSafeInteger(entry.id)) continue
    const film = entry.media_type === 'movie'
    if (!film && entry.media_type !== 'tv') continue
    const title = text(film ? entry.title : entry.name)
    if (!title) continue
    const original = text(film ? entry.original_title : entry.original_name)
    hits.push({
      source: 'tmdb',
      ref: `${film ? 'movie' : 'tv'}/${entry.id as number}`,
      kind: film ? 'film' : 'series',
      title,
      ...(original && original !== title ? { original } : {}),
      year: yearOf(film ? entry.release_date : entry.first_air_date),
      by: '',
      summary: shorten(text(entry.overview)),
      picture: tmdbPicture(entry.poster_path, 154),
      weight: count(entry.vote_count) / 40,
    })
    if (hits.length === RESULTS) break
  }
  return hits
}

/** Null when TMDB no longer has it. */
export async function detailsTmdb(ask: Ask, key: string, ref: string): Promise<Info | null> {
  const [type, id] = ref.split('/')
  if ((type !== 'movie' && type !== 'tv') || !/^\d+$/.test(id ?? '')) return null
  const film = type === 'movie'
  const body = await askTmdb(ask, key, `/${type}/${id}`, film ? { language: 'en-US', append_to_response: 'credits' } : { language: 'en-US' })
  if (!body) return null
  const crew = isObject(body.credits) ? list(body.credits.crew) : []
  return {
    kind: film ? 'film' : 'series',
    title: text(film ? body.title : body.name),
    year: yearOf(film ? body.release_date : body.first_air_date),
    by: film ? names(crew.filter((member) => isObject(member) && member.job === 'Director')) : names(body.created_by),
    // Minutes for a film, seasons for a series.
    length: count(film ? body.runtime : body.number_of_seasons),
    genres: names(body.genres),
    summary: shorten(text(body.overview)),
    picture: tmdbPicture(body.poster_path, 500),
  }
}

// --- Open Library: books, with no key ---------------------------------------------

const OPEN_LIBRARY = 'https://openlibrary.org'
const OPEN_LIBRARY_COVERS = 'https://covers.openlibrary.org'
const BOOK_FIELDS = 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,edition_count'

// Asked this way, a cover that does not exist is an error and not a blank picture.
const openLibraryCover = (id: unknown, size: 'M' | 'L'): string | null => (count(id) ? `${OPEN_LIBRARY_COVERS}/b/id/${count(id)}-${size}.jpg?default=false` : null)

async function askOpenLibrary(ask: Ask, address: string): Promise<Json | null> {
  const { status, body } = await ask(address)
  if (status === 404) return null
  if (status !== 200 || !isObject(body)) throw new SourceProblem('down')
  return body
}

function openLibraryBooks(body: Json | null, size: 'M' | 'L'): (Hit & { pages: number })[] {
  const hits: (Hit & { pages: number })[] = []
  for (const doc of list(body?.docs)) {
    if (!isObject(doc)) continue
    const ref = /^\/works\/(OL\d+W)$/.exec(text(doc.key))?.[1]
    const title = text(doc.title)
    if (!ref || !title) continue
    hits.push({
      source: 'openlibrary',
      ref,
      kind: 'book',
      title,
      year: count(doc.first_publish_year),
      by: names(doc.author_name),
      summary: '',
      picture: openLibraryCover(doc.cover_i, size),
      weight: count(doc.edition_count),
      pages: count(doc.number_of_pages_median),
    })
  }
  return hits
}

export async function searchOpenLibrary(ask: Ask, query: string): Promise<Hit[]> {
  const url = new URL(`${OPEN_LIBRARY}/search.json`)
  url.searchParams.set('q', query)
  url.searchParams.set('limit', String(RESULTS))
  url.searchParams.set('fields', BOOK_FIELDS)
  return openLibraryBooks(await askOpenLibrary(ask, url.href), 'M').map(({ pages: _pages, ...hit }) => hit)
}

/** Two questions: the search knows the author, year, pages and cover of a work; the work itself knows what it is about. */
export async function detailsOpenLibrary(ask: Ask, ref: string): Promise<Info | null> {
  if (!/^OL\d+W$/.test(ref)) return null
  const url = new URL(`${OPEN_LIBRARY}/search.json`)
  url.searchParams.set('q', `key:/works/${ref}`)
  url.searchParams.set('limit', '1')
  url.searchParams.set('fields', BOOK_FIELDS)
  const [found] = openLibraryBooks(await askOpenLibrary(ask, url.href), 'L')
  let work = await askOpenLibrary(ask, `${OPEN_LIBRARY}/works/${ref}.json`)
  // A work merged into another answers with where it went.
  const moved = /^\/works\/(OL\d+W)$/.exec(text(work?.location))?.[1]
  if (moved && moved !== ref) work = await askOpenLibrary(ask, `${OPEN_LIBRARY}/works/${moved}.json`)
  if (!found && !work) return null
  // A description is a plain string in some works and { value } in others.
  const description = isObject(work?.description) ? text(work.description.value) : text(work?.description)
  const cover = found?.picture ?? openLibraryCover(list(work?.covers).find((id) => count(id) > 0), 'L')
  return {
    kind: 'book',
    title: found?.title ?? text(work?.title),
    year: found?.year ?? 0,
    by: found?.by ?? '',
    length: found?.pages ?? 0,
    genres: '',
    // Descriptions often end with a list of links and editions, set off by a rule.
    summary: shorten(plainDescription(description)),
    picture: cover,
  }
}

/**
 * Open Library's descriptions are written in Markdown, and often end with notes for its editors
 * (where the text is from, which editions hold the work). What is kept is the words of the first part.
 */
export function plainDescription(description: string): string {
  return (description.split(/\n\s*(?:-{4,}|\(\[source\]|\[source\]|\*\*Contains|\*\*Also contained)/i)[0] ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[\d+\]/g, '$1')
    .replace(/^\s*\[\d+\]:\s*\S+.*$/gm, '')
    // Emphasis marks stand outside a word: the underscores of snake_case are left alone.
    .replace(/(?<![\p{L}\p{N}])(\*{1,3}|_{1,3})(?=\S)([^*_\n]+?)(?<=\S)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/^\s*(?:#{1,6}|>)\s*/gm, '')
}

// --- checking a key before it is kept ---------------------------------------------------

/** Asks TMDB the smallest thing a key allows. Resolves if it took the key; throws SourceProblem if not. */
export async function checkKey(ask: Ask, key: string): Promise<void> {
  if (!(await askTmdb(ask, key, '/authentication'))) throw new SourceProblem('down')
}
