import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { MAX_QUERY, type Found, type KeyAnswer, type SearchAnswer, type SearchProblem, type Shelf } from '../shared/culture.ts'
import { fieldsOfFound, toItems, type CultureItem } from './cultureItems.ts'
import { newId, useCollection, write } from './sync/store.ts'

/**
 * Culture on a device: the two shelves, read from the synced records, the changes a device makes
 * to them, and the search, which goes through the server (it holds the key and paces the sources).
 */

export function useCulture(): CultureItem[] {
  const records = useCollection('culture')
  return useMemo(() => toItems(records), [records])
}

/** The poster as the server holds it. Its address changes when the picture does, so it can be kept for good. */
export const posterUrl = (item: Pick<CultureItem, 'id' | 'picture'>): string | null =>
  item.picture ? `/api/culture/picture/${encodeURIComponent(item.id)}/${item.picture}` : null

// --- changes ------------------------------------------------------------------------------

/** Adds what was picked from a search. The server completes it: who made it, how long it is, its poster. */
export function addFound(shelf: Shelf, found: Found): string {
  const id = newId()
  write('culture', id, { fields: { shelf, typed: '', done: false, at: Date.now(), ...fieldsOfFound(found) } })
  return id
}

/** Adds a title as it was typed. The server looks for what it is, now or once this device reaches it. */
export function addTyped(shelf: Shelf, typed: string): string {
  const id = newId()
  const title = typed.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY)
  const now = Date.now()
  write('culture', id, { fields: { shelf, title, typed: title, done: false, at: now, match: 'wait', matchFrom: now } })
  return id
}

/** Marks an item watched or read, or puts it back. Its one date becomes today's. */
export function setDone(id: string, done: boolean): void {
  write('culture', id, { fields: { done, at: Date.now() } })
}

export function removeItem(id: string): void {
  write('culture', id, { deleted: true })
}

/** What the source gave an item, emptied: for a match that is being replaced or given up. */
const NO_INFO = { length: 0, genres: '', picture: '', infoFor: '' }

/** Says an item is this search result after all. The server fetches the rest again. */
export function rematch(id: string, found: Found): void {
  write('culture', id, { fields: { ...NO_INFO, ...fieldsOfFound(found) } })
}

/** Gives up on matching: the item is the words that were typed, and the server leaves it alone. */
export function keepTyped(item: CultureItem): void {
  write('culture', item.id, { fields: { ...NO_INFO, source: '', ref: '', kind: '', title: item.typed || item.title, year: 0, by: '', summary: '', match: 'typed' } })
}

/** Has the server look for a typed title again, daily, for another month. */
export function tryAgain(id: string): void {
  write('culture', id, { fields: { match: 'wait', matchFrom: Date.now() } })
}

// --- the search ---------------------------------------------------------------------------

/** How long the typing must rest before the source is asked. */
const SETTLE = 350
/** Shorter than this, a search would bring back half the catalogue. */
export const MIN_SEARCH = 2

/** Null when the server could not be reached. */
async function ask(shelf: Shelf, query: string, signal: AbortSignal): Promise<SearchAnswer | null> {
  try {
    const res = await fetch(`/api/culture/search?shelf=${shelf}&q=${encodeURIComponent(query)}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) })
    if (!res.ok) return null
    const answer = (await res.json()) as SearchAnswer
    return Array.isArray(answer.results) ? answer : null
  } catch {
    return null
  }
}

export type Search = {
  /** "idle": too little typed. "unreachable": the server did not answer, so nothing can be looked up now. */
  phase: 'idle' | 'searching' | 'done' | 'unreachable'
  /** The words these results are for. */
  query: string
  results: Found[]
  problem?: SearchProblem
  waitSeconds?: number
}

const IDLE: Search = { phase: 'idle', query: '', results: [] }

/**
 * Searches the shelf's source for what is typed, once the typing rests. A search that is overtaken by
 * the next is dropped, here and on the server, so a word typed quickly costs the source one request.
 * While the next answer is on its way the last results stay up.
 */
export function useSearch(shelf: Shelf, typed: string): Search {
  const query = typed.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY)
  const [search, setSearch] = useState<Search>(IDLE)
  useEffect(() => {
    if (query.length < MIN_SEARCH) return setSearch(IDLE)
    setSearch((before) => ({ ...before, phase: 'searching' }))
    const stop = new AbortController()
    const timer = setTimeout(() => {
      void ask(shelf, query, stop.signal).then((answer) => {
        if (stop.signal.aborted || answer?.superseded) return
        if (!answer) return setSearch({ phase: 'unreachable', query, results: [] })
        setSearch({ phase: 'done', query, results: answer.results, problem: answer.problem, waitSeconds: answer.waitSeconds })
      })
    }, SETTLE)
    return () => {
      clearTimeout(timer)
      stop.abort()
    }
  }, [shelf, query])
  return query.length < MIN_SEARCH ? IDLE : search
}

// --- the TMDB key -------------------------------------------------------------------------

/** Whether the server has a key for TMDB: undefined until it has said, null when it cannot be asked. */
type KeyKnown = KeyAnswer | null | undefined
let key: KeyKnown
let asking = false
const keyListeners = new Set<() => void>()
const setKey = (next: KeyKnown) => {
  key = next
  for (const listener of keyListeners) listener()
}

async function loadKey(): Promise<void> {
  if (asking) return
  asking = true
  try {
    const res = await fetch('/api/culture/key', { signal: AbortSignal.timeout(15_000) })
    setKey(res.ok ? ((await res.json()) as KeyAnswer) : null)
  } catch {
    setKey(null)
  } finally {
    asking = false
  }
}

export function useTmdbKey(): KeyKnown {
  const known = useSyncExternalStore(
    (listener) => {
      keyListeners.add(listener)
      return () => keyListeners.delete(listener)
    },
    () => key,
  )
  // Asked when a screen that shows it opens: it may have been set from another device since.
  useEffect(() => void loadKey(), [])
  return known
}

/** Hands the server a key (or none, to remove it). The server checks it with TMDB before keeping it. */
export async function saveTmdbKey(value: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/culture/key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tmdb: value }),
      signal: AbortSignal.timeout(30_000),
    })
    const body = (await res.json().catch(() => ({}))) as Partial<KeyAnswer> & { error?: string }
    if (!res.ok || !body.tmdb) return { ok: false, error: typeof body.error === 'string' && /\s/.test(body.error) ? body.error : 'The server could not do that.' }
    setKey({ tmdb: body.tmdb })
    return { ok: true }
  } catch {
    return { ok: false, error: 'The server is out of reach. Try again once it is back.' }
  }
}

// --- posters, kept for offline -------------------------------------------------------------

export const POSTER_CACHE = 'void-posters'
let keeping = false
let keepAgain: CultureItem[] | null = null

/**
 * Keeps every item's poster on this device, so the shelves show their pictures offline. The service
 * worker serves /api/culture/picture/ from this same cache (see sw.ts). Posters of items that are
 * gone, or whose picture has changed, are let go.
 */
export async function keepPosters(items: CultureItem[]): Promise<void> {
  if (!('caches' in globalThis)) return
  if (keeping) {
    keepAgain = items
    return
  }
  keeping = true
  try {
    const cache = await caches.open(POSTER_CACHE)
    const wanted = new Set<string>()
    for (const item of items) {
      const url = posterUrl(item)
      if (url) wanted.add(new URL(url, location.origin).href)
    }
    for (const request of await cache.keys()) {
      if (wanted.has(request.url)) wanted.delete(request.url)
      else void cache.delete(request)
    }
    // On a metered connection the pictures are fetched as they come on screen instead.
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
    if (saveData || !navigator.onLine) return
    const missing = [...wanted]
    let next = 0
    const worker = async () => {
      while (next < missing.length) {
        const url = missing[next++]!
        try {
          const res = await fetch(url)
          if (res.ok) await cache.put(url, res)
        } catch {
          return // Offline or out of space: stop quietly, the next change tries again.
        }
      }
    }
    await Promise.all([worker(), worker(), worker()])
  } finally {
    keeping = false
    if (keepAgain) {
      const queued = keepAgain
      keepAgain = null
      void keepPosters(queued)
    }
  }
}

/** Keeps the posters in step with the shelves, from wherever in the app the user is. */
export function useKeptPosters(): void {
  const items = useCulture()
  useEffect(() => {
    // Not in the way of the first paint, and not once per record of a sync that brings many.
    const timer = setTimeout(() => void keepPosters(items), 2_000)
    return () => clearTimeout(timer)
  }, [items])
}
