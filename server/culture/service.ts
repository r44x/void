import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MATCH_EVERY_MS,
  MATCH_FOR_MS,
  MAX_QUERY,
  pickMatch,
  sourcePage,
  splitYear,
  TMDB_KEPT_MS,
  type Found,
  type KeyAnswer,
  type SearchAnswer,
  type Shelf,
} from '../../shared/culture.ts'
import { Clock, type Stamp } from '../../shared/hlc.ts'
import type { Fields } from '../../shared/records.ts'
import { getMeta, setMeta, type Db } from '../db.ts'
import { makePoster, sniffImageType, type Picture } from '../feeds/images.ts'
import { retryAfter } from '../feeds/service.ts'
import { decodeText, FetchError, get, realNet, type Net } from '../net.ts'
import { applyOps } from '../records.ts'
import { checkKey, detailsOpenLibrary, detailsTmdb, searchOpenLibrary, searchTmdb, SourceProblem, type Ask, type Hit, type Info } from './sources.ts'

/**
 * The server's side of culture. It answers searches, keeps the TMDB key, and works through the items
 * devices have added: a title that was only typed is matched to its source, and a matched item gets
 * its details and its poster, which are kept here so that devices never talk to the sources themselves.
 *
 * Every request to a source goes through fetchFrom(), which asks each site one thing at a time with a
 * pause after it, lets a person's search go before the background work, and leaves a site alone for as
 * long as it asks when it says it is busy.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * The only sites culture talks to, how many requests each may have under way, and the pause after one.
 * TMDB allows some forty requests a second and Open Library one; both are kept well under.
 */
const SITES: Record<string, { width: number; gapMs: number }> = {
  'api.themoviedb.org': { width: 1, gapMs: 120 },
  'image.tmdb.org': { width: 4, gapMs: 0 },
  'openlibrary.org': { width: 1, gapMs: 1_100 },
  'covers.openlibrary.org': { width: 2, gapMs: 200 },
}
/** A site that says it is busy without saying for how long is left alone this long. */
const BUSY_WAIT = MINUTE
const LONGEST_BUSY_WAIT = HOUR
/** How long the answer to a search is remembered, and how many are. */
const SEARCH_KEPT_MS = 12 * HOUR
const SEARCHES_KEPT = 300
const PREVIEWS_KEPT = 200
const PREVIEW_WIDTH = 160
const POSTER_WIDTH = 480
const JSON_BYTES = 2_000_000
const PICTURE_BYTES = 8_000_000
/** An item whose source could not be asked is tried again after these waits, the last one from then on. */
const RETRY_WAITS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, DAY]
const TIDY_EVERY = DAY

/** Thrown inside a search that a newer one has replaced before it was sent. */
class Superseded extends Error {}

type Gate = { heldFor: () => number; hold: (ms: number) => void; turn: (urgent: boolean) => Promise<(asked: boolean) => void> }

/** One site's queue: so many requests at a time, a pause after each, and people before background work. */
function createGate(width: number, gapMs: number, now: () => number): Gate {
  let running = 0
  let heldUntil = 0
  const urgent: (() => void)[] = []
  const patient: (() => void)[] = []
  const next = () => {
    const go = urgent.shift() ?? patient.shift()
    if (go) go()
    else running--
  }
  return {
    heldFor: () => Math.max(0, heldUntil - now()),
    hold(ms) {
      heldUntil = Math.max(heldUntil, now() + ms)
    },
    async turn(isUrgent) {
      // A place handed on by the request before stays counted, so nobody slips in between.
      if (running >= width) await new Promise<void>((resolve) => (isUrgent ? urgent : patient).push(resolve))
      else running++
      return (asked) => {
        // The pause is owed only if the site was really asked.
        if (asked && gapMs > 0) setTimeout(next, gapMs).unref()
        else next()
      }
    },
  }
}

type Item = {
  id: string
  shelf: Shelf
  title: string
  typed: string
  at: number
  done: boolean
  source: string
  ref: string
  match: string
  matchFrom: number
  picture: string
  infoFor: string
  data: Fields
  stamps: Record<string, Stamp>
}

export type CultureOptions = {
  db: Db
  dataDir: string
  net?: Net
  now?: () => number
  log?: (message: string) => void
  /** False in tests: no pause after a request, and none between two items. */
  paced?: boolean
}

export type CultureService = ReturnType<typeof createCultureService>

export function createCultureService(options: CultureOptions) {
  const { db, dataDir, net = realNet, now = Date.now, log = () => {}, paced = true } = options
  const pictureDir = join(dataDir, 'culture')
  mkdirSync(pictureDir, { recursive: true })
  const file = (id: string) => join(pictureDir, id)

  // Addresses of previews are signed, so the server only fetches pictures it named itself.
  let secret = getMeta(db, 'imageSecret')
  if (!secret) {
    secret = randomBytes(32).toString('hex')
    setMeta(db, 'imageSecret', secret)
  }
  const sign = (url: string) => createHmac('sha256', secret).update(`culture ${url}`).digest('base64url').slice(0, 22)
  const previewPath = (url: string | null) => (url ? `/api/culture/preview/${sign(url)}/${Buffer.from(url).toString('base64url')}` : null)

  // The server's own writes are stamped like a device's, so they take part in "the last write wins".
  const clock = new Clock('server', now, getMeta(db, 'cultureClock'))
  const tmdbKey = () => getMeta(db, 'tmdbKey') ?? ''

  const listeners = new Set<() => void>()
  let started = false
  let stopped = false
  let timers: ReturnType<typeof setTimeout>[] = []

  // --- asking the sources --------------------------------------------------------

  const gates = new Map<string, Gate>()
  function gateFor(host: string): Gate | null {
    const site = SITES[host]
    if (!site) return null
    let gate = gates.get(host)
    if (!gate) {
      gate = createGate(site.width, paced ? site.gapMs : 0, now)
      gates.set(host, gate)
    }
    return gate
  }

  type FetchOptions = { urgent: boolean; still?: () => boolean; headers: Record<string, string>; maxBytes: number }

  async function fetchFrom(url: string, { urgent, still, headers, maxBytes }: FetchOptions) {
    const gate = gateFor(new URL(url).host)
    if (!gate) throw new SourceProblem('down')
    if (gate.heldFor() > 0) throw new SourceProblem('busy', gate.heldFor())
    const release = await gate.turn(urgent)
    let asked = false
    try {
      // While this waited its turn, the person may have typed on, or the site may have said it is busy.
      if (still && !still()) throw new Superseded()
      if (gate.heldFor() > 0) throw new SourceProblem('busy', gate.heldFor())
      asked = true
      const res = await get(net, url, { maxBytes, timeoutMs: 12_000, headers })
      if (res.status === 429 || res.status === 503) {
        const wait = Math.min(Math.max(retryAfter(res.headers, now()) ?? BUSY_WAIT, 10_000), LONGEST_BUSY_WAIT)
        gate.hold(wait)
        log(`${new URL(url).host} asked to be left alone for ${Math.round(wait / 1000)} s`)
        throw new SourceProblem('busy', wait)
      }
      return res
    } catch (error) {
      if (error instanceof FetchError) throw new SourceProblem('down')
      throw error
    } finally {
      release(asked)
    }
  }

  const asker =
    (urgent: boolean, still?: () => boolean): Ask =>
    async (url, headers) => {
      const res = await fetchFrom(url, { urgent, still, headers: { accept: 'application/json', ...headers }, maxBytes: JSON_BYTES })
      let body: unknown = null
      try {
        body = JSON.parse(decodeText(res.body, 'application/json; charset=utf-8'))
      } catch {
        // Not JSON: the adapters treat that as the source being down.
      }
      return { status: res.status, body }
    }

  /** A picture's bytes, or null when the source has none at that address. */
  async function fetchPicture(url: string, urgent: boolean): Promise<Uint8Array | null> {
    const res = await fetchFrom(url, { urgent, headers: { accept: 'image/*' }, maxBytes: PICTURE_BYTES })
    if (res.status === 404 || res.status === 403) return null
    if (res.status !== 200) throw new SourceProblem('down')
    return res.body
  }

  // --- searching -------------------------------------------------------------------

  const searches = new Map<string, { at: number; hits: Hit[] }>()
  const underWay = new Map<string, Promise<Hit[]>>()

  /**
   * What a source finds for some words. Answers are remembered, so typing the same thing again, or
   * deleting a letter, asks nothing. With a year after the title the title is also looked for alone,
   * since the sources search titles and "Dune 2021" is not one.
   */
  function find(shelf: Shelf, typed: string, urgent: boolean, still?: () => boolean): Promise<Hit[]> {
    const query = typed.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY)
    if (query.length < 2) return Promise.resolve([])
    const name = `${shelf}|${query.toLowerCase()}`
    const kept = searches.get(name)
    if (kept && now() - kept.at < SEARCH_KEPT_MS) return Promise.resolve(kept.hits)
    const running = underWay.get(name)
    if (running) return running
    const ask = asker(urgent, still)
    const one = (words: string) => (shelf === 'watch' ? searchTmdb(ask, tmdbKey(), words) : searchOpenLibrary(ask, words))
    const search = (async () => {
      let hits = await one(query)
      const { title, year } = splitYear(query)
      if (year && title.length >= 2) {
        const ofYear = (await one(title)).filter((hit) => hit.year === year)
        hits = [...ofYear, ...hits.filter((hit) => !ofYear.some((other) => other.ref === hit.ref))]
      }
      searches.delete(name)
      searches.set(name, { at: now(), hits })
      if (searches.size > SEARCHES_KEPT) searches.delete(searches.keys().next().value!)
      return hits
    })().finally(() => underWay.delete(name))
    underWay.set(name, search)
    return search
  }

  /** The newest search a person has made on each shelf. One that is still waiting when the next arrives is not sent. */
  const newest: Record<Shelf, number> = { watch: 0, books: 0 }

  // --- the items, which are synced records ---------------------------------------------

  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  const number = (value: unknown): number => (typeof value === 'number' ? value : 0)

  function toItem(row: { id: string; data: string; stamps: string }): Item | null {
    const data = JSON.parse(row.data) as Fields
    if (data.shelf !== 'watch' && data.shelf !== 'books') return null
    return {
      id: row.id,
      shelf: data.shelf,
      title: text(data.title),
      typed: text(data.typed),
      at: number(data.at),
      done: data.done === true,
      source: text(data.source),
      ref: text(data.ref),
      match: text(data.match),
      matchFrom: number(data.matchFrom),
      picture: text(data.picture),
      infoFor: text(data.infoFor),
      data,
      stamps: JSON.parse(row.stamps) as Record<string, Stamp>,
    }
  }

  function items(): Item[] {
    const rows = db.prepare(`SELECT id, data, stamps FROM records WHERE collection = 'culture' AND deleted = 0`).all() as { id: string; data: string; stamps: string }[]
    return rows.map(toItem).filter((item): item is Item => item !== null)
  }

  function item(id: string): Item | null {
    const row = db.prepare(`SELECT id, data, stamps FROM records WHERE collection = 'culture' AND id = ? AND deleted = 0`).get(id) as
      | { id: string; data: string; stamps: string }
      | undefined
    return row ? toItem(row) : null
  }

  /** Writes fields of an item as the server, later than every write the item has had. Fields already so are left alone. */
  function writeFields(target: Item, fields: Fields): void {
    const changed: Fields = {}
    for (const [name, value] of Object.entries(fields)) {
      if (target.data[name] !== value && !(target.data[name] === undefined && (value === '' || value === 0))) changed[name] = value
    }
    if (Object.keys(changed).length === 0) return
    for (const stamp of Object.values(target.stamps)) clock.observe(stamp)
    const applied = applyOps(db, [{ collection: 'culture', id: target.id, ts: clock.next(), fields: changed }])
    setMeta(db, 'cultureClock', clock.last)
    if (applied.changed) for (const listener of listeners) listener()
  }

  const work = {
    get: db.prepare('SELECT tried_at AS triedAt, fetched_at AS fetchedAt FROM culture_work WHERE id = ?'),
    tried: db.prepare('INSERT INTO culture_work (id, tried_at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET tried_at = excluded.tried_at'),
    fetched: db.prepare('INSERT INTO culture_work (id, fetched_at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET fetched_at = excluded.fetched_at'),
  }
  const workOf = (id: string) => (work.get.get(id) as { triedAt: number; fetchedAt: number } | undefined) ?? { triedAt: 0, fetchedAt: 0 }

  /** A typed title is looked for at once, then once a day for a month if nothing plainly matched. */
  function needsMatch(target: Item, at: number): boolean {
    if (target.ref) return false
    if (target.match === 'wait') return true
    if (target.match !== 'none' && target.match !== 'choose') return false
    return at - (target.matchFrom || target.at) < MATCH_FOR_MS && at - workOf(target.id).triedAt >= MATCH_EVERY_MS
  }

  /** A matched item needs its details when it has none for that match, has lost its poster's file, or has had them too long. */
  function needsInfo(target: Item, at: number): boolean {
    if (!target.ref || !target.source) return false
    if (target.infoFor !== `${target.source}:${target.ref}`) return true
    if (target.picture && !existsSync(file(target.id))) return true
    return target.source === 'tmdb' && at - workOf(target.id).fetchedAt > TMDB_KEPT_MS
  }

  // --- the background work ----------------------------------------------------------------

  /** Items whose source could not be asked: how often that has happened, and when to try again. */
  const putOff = new Map<string, { tries: number; until: number; forKey: boolean }>()

  async function match(target: Item): Promise<Item | null> {
    const typed = target.typed || target.title
    const hits = await find(target.shelf, typed, false)
    work.tried.run(target.id, now())
    const pick = pickMatch(typed, hits)
    // The search took a while: the item may have been matched by hand, or removed, meanwhile.
    const fresh = item(target.id)
    if (!fresh || fresh.ref || !['wait', 'none', 'choose'].includes(fresh.match)) return null
    if (pick === 'none' || pick === 'choose') {
      writeFields(fresh, { match: pick })
      return null
    }
    writeFields(fresh, { source: pick.source, ref: pick.ref, kind: pick.kind, title: pick.title, year: pick.year, by: pick.by, summary: pick.summary, match: 'auto' })
    return item(target.id)
  }

  async function details(source: string, ref: string): Promise<Info | null> {
    const ask = asker(false)
    if (source === 'tmdb') return detailsTmdb(ask, tmdbKey(), ref)
    if (source === 'openlibrary') return detailsOpenLibrary(ask, ref)
    return null
  }

  async function complete(target: Item): Promise<void> {
    const name = `${target.source}:${target.ref}`
    const info = await details(target.source, target.ref)
    const same = () => {
      const fresh = item(target.id)
      return fresh && `${fresh.source}:${fresh.ref}` === name ? fresh : null
    }
    let fresh = same()
    if (!fresh) return
    work.fetched.run(target.id, now())
    // The source has no such thing (any more): what the item carries is kept, and it is not asked about again.
    if (!info) return writeFields(fresh, { infoFor: name })
    const known: Fields = { kind: info.kind, year: info.year, by: info.by, length: info.length, genres: info.genres, summary: info.summary }
    if (info.title) known.title = info.title
    // What is known goes out before the poster is fetched, which can take a moment or fail by itself.
    writeFields(fresh, known)
    let picture = ''
    const bytes = info.picture ? await fetchPicture(info.picture, false) : null
    const poster = bytes ? await makePoster(bytes, POSTER_WIDTH) : null
    fresh = same()
    if (!fresh) return
    if (poster) {
      writeFileSync(file(target.id), poster.data)
      picture = createHash('sha1').update(poster.data).digest('hex').slice(0, 12)
    } else {
      rmSync(file(target.id), { force: true })
    }
    writeFields(fresh, { picture, infoFor: name })
  }

  async function attend(target: Item): Promise<void> {
    let current: Item | null = target
    if (needsMatch(current, now())) current = await match(current)
    if (current && needsInfo(current, now())) await complete(current)
  }

  let draining: Promise<void> | null = null
  let again = false
  let wakeTimer: ReturnType<typeof setTimeout> | undefined

  async function drain(): Promise<void> {
    const at = now()
    const due = items()
      .filter((target) => (putOff.get(target.id)?.until ?? 0) <= at && (needsMatch(target, at) || needsInfo(target, at)))
      .sort((a, b) => a.at - b.at)
    for (const [index, target] of due.entries()) {
      if (stopped) return
      try {
        await attend(target)
        putOff.delete(target.id)
      } catch (error) {
        const before = putOff.get(target.id)?.tries ?? 0
        const wait = RETRY_WAITS[Math.min(before, RETRY_WAITS.length - 1)]!
        if (error instanceof SourceProblem) {
          const forKey = error.problem === 'no_key' || error.problem === 'bad_key'
          // Without a key there is nothing to try until one is given.
          putOff.set(target.id, { tries: before + 1, until: forKey ? Infinity : now() + Math.max(wait, error.waitMs), forKey })
        } else {
          log(`Culture: could not look up "${target.title}": ${error instanceof Error ? error.message : String(error)}`)
          putOff.set(target.id, { tries: before + 1, until: now() + wait, forKey: false })
        }
      }
      // Never in a burst: a moment between two items, on top of each site's own pause.
      if (paced && index < due.length - 1) await new Promise((resolve) => setTimeout(resolve, 400).unref())
    }
  }

  /** Looks for items that need attention, now and whenever one that was put off falls due. */
  function wake(): void {
    if (stopped) return
    if (draining) {
      again = true
      return
    }
    draining = drain()
      .catch((error) => log(`Culture: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        draining = null
        if (again) {
          again = false
          wake()
        } else if (started) {
          // Next: the first item put off, or the hourly look for titles due their daily try.
          const soonest = Math.min(HOUR, ...[...putOff.values()].map((entry) => entry.until - now()).filter((wait) => Number.isFinite(wait)))
          clearTimeout(wakeTimer)
          wakeTimer = setTimeout(wake, Math.max(soonest, 5_000))
          wakeTimer.unref()
        }
      })
  }

  /** Removes posters whose item is gone or has changed to something without one. */
  function tidy(): void {
    const kept = new Set(items().filter((target) => target.picture).map((target) => target.id))
    for (const name of readdirSync(pictureDir)) {
      if (!kept.has(name)) rmSync(join(pictureDir, name), { force: true })
    }
    db.prepare(`DELETE FROM culture_work WHERE id NOT IN (SELECT id FROM records WHERE collection = 'culture' AND deleted = 0)`).run()
  }

  const previews = new Map<string, Picture>()

  const keyState = (): KeyAnswer => {
    const key = tmdbKey()
    return { tmdb: { set: key !== '', hint: key ? key.slice(-4) : '' } }
  }

  return {
    /** What a person's search finds, with each result's small picture as an address on this server. */
    async search(shelf: Shelf, query: string): Promise<SearchAnswer> {
      const mine = ++newest[shelf]
      try {
        const hits = await find(shelf, query, true, () => newest[shelf] === mine)
        const results: Found[] = hits.map(({ picture, weight: _weight, ...hit }) => ({ ...hit, preview: previewPath(picture) }))
        return { results }
      } catch (error) {
        if (error instanceof Superseded) return { results: [], superseded: true }
        if (error instanceof SourceProblem) {
          return { results: [], problem: error.problem, ...(error.problem === 'busy' ? { waitSeconds: Math.ceil(error.waitMs / 1000) } : {}) }
        }
        throw error
      }
    },

    /** A search result's small picture, fetched for addresses this server signed and no others. */
    async preview(signature: string, encoded: string): Promise<Picture | null> {
      const url = Buffer.from(encoded, 'base64url').toString()
      const expected = Buffer.from(sign(url))
      const given = Buffer.from(signature)
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
      const kept = previews.get(url)
      if (kept) return kept
      try {
        const bytes = await fetchPicture(url, true)
        const picture = bytes ? await makePoster(bytes, PREVIEW_WIDTH) : null
        if (picture) {
          previews.set(url, picture)
          if (previews.size > PREVIEWS_KEPT) previews.delete(previews.keys().next().value!)
        }
        return picture
      } catch {
        return null
      }
    },

    /** The poster or cover kept for an item. */
    picture(id: string): Picture | null {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !existsSync(file(id))) return null
      const data = readFileSync(file(id))
      const type = sniffImageType(data)
      return type ? { data, type } : null
    },

    keyState,

    /** Keeps a TMDB key once TMDB has accepted it. An empty one removes the key. */
    async setKey(value: string): Promise<{ ok: true; key: KeyAnswer } | { ok: false; error: string }> {
      const key = value.trim()
      if (key !== '') {
        if (key.length > 600 || !/^[\w.-]+$/.test(key)) return { ok: false, error: 'That does not look like a TMDB key. Copy it again from your TMDB account settings.' }
        try {
          await checkKey(asker(true), key)
        } catch (error) {
          if (error instanceof SourceProblem && error.problem === 'bad_key') {
            return { ok: false, error: 'TMDB does not know this key. Copy it again from your TMDB account settings.' }
          }
          return { ok: false, error: 'TMDB could not be reached to check the key. Try again in a moment.' }
        }
      }
      setMeta(db, 'tmdbKey', key)
      // Searches that failed for want of a key, and items waiting for one, are worth another go.
      searches.clear()
      for (const [id, entry] of putOff) if (entry.forKey) putOff.delete(id)
      wake()
      return { ok: true, key: keyState() }
    },

    /** Everything on both shelves, for the Export button. */
    exportCulture() {
      const entry = (target: Item) => {
        const { data } = target
        return {
          title: target.title,
          ...(data.kind ? { kind: data.kind } : {}),
          ...(number(data.year) ? { year: data.year } : {}),
          ...(text(data.by) ? { by: data.by } : {}),
          status: target.shelf === 'watch' ? (target.done ? 'watched' : 'to watch') : target.done ? 'read' : 'to read',
          date: target.at ? new Date(target.at).toISOString() : null,
          ...(sourcePage(target.source, target.ref) ? { link: sourcePage(target.source, target.ref) } : {}),
        }
      }
      const all = items().sort((a, b) => b.at - a.at)
      return {
        exportedAt: new Date(now()).toISOString(),
        watch: all.filter((target) => target.shelf === 'watch').map(entry),
        books: all.filter((target) => target.shelf === 'books').map(entry),
      }
    },

    /** Called when the server has changed an item. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    wake,

    start(): void {
      started = true
      const safely = (job: () => void) => () => {
        try {
          job()
        } catch (error) {
          log(`Culture: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      safely(tidy)()
      const timer = setInterval(safely(tidy), TIDY_EVERY)
      timer.unref()
      timers = [timer]
      wake()
    },

    stop(): void {
      stopped = true
      for (const timer of timers) clearInterval(timer)
      timers = []
      clearTimeout(wakeTimer)
    },

    tidy,

    /** Resolves once the background work has nothing left to do for now. For tests. */
    async idle(): Promise<void> {
      while (draining) await draining
    },
  }
}
