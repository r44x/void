import { CATALOGS, CLIP_ROWS } from '../../shared/catalogs.ts'
import { liveRecords } from '../records.ts'
import { randomBytes } from 'node:crypto'
import { createReadStream, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { MAX_VISION_FILE } from '../../shared/limits.ts'
import type { VisionFile, VisionFileKind, VisionLink, VisionUsage } from '../../shared/protocol.ts'
import type { Db } from '../db.ts'
import { findPagePreview } from '../feeds/html.ts'
import { loadSharp, sniffImageType } from '../feeds/images.ts'
import { decodeText, FetchError, get, open, realNet, type Net } from '../net.ts'
import { cleanName, nameFromDownload, sortFile } from './kinds.ts'
import { zip, zipEntryFor, type ZipEntry } from './zip.ts'

/**
 * The files of the Vision wall. The wall itself is synced records, like the lists (collection
 * "vision"); this keeps what those records point at: each file under its id in <data>/vision, with
 * a small picture beside it (`<id>.s`) where one can be made, for the card. A file being received is
 * `<id>.part` until it is whole.
 *
 * The nightly backup copies the database, not this folder: see archive() for taking the files out.
 */

/** Something the person at the screen should be told, with the HTTP status that goes with it. */
export class VisionProblem extends Error {
  status: number
  /** Sent along with the message, such as how much of an upload the server holds. */
  detail: Record<string, unknown>
  constructor(status: number, message: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.detail = detail
  }
}

export type VisionOptions = {
  db: Db
  dataDir: string
  net?: Net
  now?: () => number
  log?: (message: string) => void
}

export type Vision = ReturnType<typeof createVision>

const FILE_ID = /^[a-z0-9]{8,40}$/
/** The most one request may add to an upload. Devices send far less (UPLOAD_PIECE). */
const MAX_PIECE = 8 * 1024 * 1024
/** Cards are a few hundred pixels wide; this covers them on a dense screen. */
const SMALL_WIDTH = 720
const COVER_WIDTH = 480
/** An animated picture larger than this is shown as it is rather than made small, which would take long. */
const MAX_ANIMATED = 20 * 1024 * 1024
const PAGE_BYTES = 2 * 1024 * 1024
/** For this long, a file downloaded from an address is handed out again instead of being downloaded again. */
const REFETCH_AFTER_MS = 60 * 60_000
const PREVIEW_BYTES = 15 * 1024 * 1024
const DOWNLOAD_MS = 30 * 60_000
const DAY = 24 * 60 * 60 * 1000
/** A file no record points at is kept this long: its record may be waiting on a device that is offline. */
const UNUSED_KEPT_MS = 7 * DAY
/** An upload that stopped is given up on after this long. */
const PART_KEPT_MS = DAY
const SWEEP_EVERY_MS = 6 * 60 * 60 * 1000

type Row = {
  id: string
  kind: VisionFileKind | 'preview'
  type: string
  name: string
  size: number
  crc: number
  small_type: string | null
  small_size: number
  facts: string
  added_at: number
}

type Facts = Pick<VisionFile, 'w' | 'h' | 'secs' | 'title' | 'by'>

const newFileId = () => randomBytes(15).toString('hex').slice(0, 20)

export function createVision(options: VisionOptions) {
  const { db, net = realNet, now = Date.now, log = () => {} } = options
  const dir = join(options.dataDir, 'vision')
  mkdirSync(dir, { recursive: true })
  const whole = (id: string) => join(dir, id)
  const smallOf = (id: string) => join(dir, `${id}.s`)
  const partOf = (id: string) => join(dir, `${id}.part`)
  let timer: ReturnType<typeof setInterval> | undefined

  const rowOf = (id: string) => db.prepare('SELECT * FROM vision_files WHERE id = ?').get(id) as Row | undefined
  const sizeOnDisk = (path: string): number | null => {
    try {
      return statSync(path).size
    } catch {
      return null
    }
  }

  function toFile(row: Row): VisionFile {
    return {
      id: row.id,
      kind: row.kind === 'preview' ? 'image' : row.kind,
      type: row.type,
      name: row.name,
      size: row.size,
      small: row.small_type ? row.id : null,
      ...(JSON.parse(row.facts) as Facts),
    }
  }

  // --- small pictures ------------------------------------------------------

  type Small = { type: string; size: number; w?: number; h?: number }

  /** Writes a small version of a picture beside the file `id`. Null when the bytes are no picture that can be used. */
  async function makeSmall(id: string, source: string | Uint8Array, width: number, animated = false): Promise<Small | null> {
    const sharp = await loadSharp()
    if (!sharp) {
      // Without the image library a picture that is small already is kept as it is.
      if (typeof source === 'string' || source.byteLength > 600_000) return null
      const type = sniffImageType(source)
      if (!type) return null
      writeFileSync(smallOf(id), source)
      return { type, size: source.byteLength }
    }
    try {
      const made = await sharp(source, { failOn: 'none', animated })
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: 76, effort: animated ? 2 : 4 })
        .toFile(smallOf(id))
      // For an animation the plain height is that of all its frames, one under the other.
      return { type: 'image/webp', size: made.size, w: made.width, h: made.pageHeight ?? made.height }
    } catch {
      rmSync(smallOf(id), { force: true })
      return null
    }
  }

  /** The size of a picture file and a small version of it. Null when it cannot be read as a picture at all. */
  async function describePicture(id: string, size: number): Promise<{ facts: Facts; small: Small | null } | null> {
    const sharp = await loadSharp()
    if (!sharp) return { facts: {}, small: null }
    try {
      const meta = await sharp(whole(id), { failOn: 'none', animated: true }).metadata()
      let w = meta.width ?? 0
      let h = meta.pageHeight ?? meta.height ?? 0
      // A photo taken with the phone on its side is stored lying down, with a note to turn it.
      if ((meta.orientation ?? 1) >= 5) [w, h] = [h, w]
      if (!w || !h) return null
      const animated = (meta.pages ?? 1) > 1
      const small = animated && size > MAX_ANIMATED ? null : await makeSmall(id, whole(id), SMALL_WIDTH, animated)
      // A still picture that cannot be made small cannot be decoded, whatever its header says.
      if (!small && !animated) return null
      return { facts: { w, h }, small }
    } catch {
      return null
    }
  }

  /** What a track's tags say of it, and its cover as a small picture. */
  async function describeTrack(id: string): Promise<{ facts: Facts; small: Small | null }> {
    try {
      const { parseFile, selectCover } = await import('music-metadata')
      const meta = await parseFile(whole(id))
      const facts: Facts = {}
      const secs = meta.format.duration
      if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) facts.secs = Math.round(secs)
      if (meta.common.title) facts.title = meta.common.title.trim().slice(0, 300)
      if (meta.common.artist) facts.by = meta.common.artist.trim().slice(0, 300)
      const cover = selectCover(meta.common.picture)
      const small = cover ? await makeSmall(id, cover.data, COVER_WIDTH) : null
      if (small?.w && small.h) Object.assign(facts, { w: small.w, h: small.h })
      return { facts, small }
    } catch {
      return { facts: {}, small: null }
    }
  }

  // --- taking files in -----------------------------------------------------

  /** Turns a received file (`<id>.part`) into a kept one: works out what it is, describes it, records it. */
  async function register(id: string, name: string, claimed: string): Promise<VisionFile> {
    const size = sizeOnDisk(partOf(id))
    if (size === null) throw new VisionProblem(404, 'Nothing was received under this id.')
    if (size === 0) {
      rmSync(partOf(id), { force: true })
      throw new VisionProblem(400, 'The file is empty.')
    }
    let head: Uint8Array | null = null
    let crc = 0
    for await (const piece of createReadStream(partOf(id)) as AsyncIterable<Buffer>) {
      head ??= new Uint8Array(piece.subarray(0, 64))
      crc = crc32(piece, crc)
    }
    const clean = cleanName(name)
    let { kind, type } = sortFile(head ?? new Uint8Array(), clean, claimed)
    renameSync(partOf(id), whole(id))
    let facts: Facts = {}
    let small: Small | null = null
    if (kind === 'image') {
      const picture = await describePicture(id, size)
      if (picture) ({ facts, small } = picture)
      else [kind, type] = ['file', 'application/octet-stream']
    } else if (kind === 'audio') {
      ;({ facts, small } = await describeTrack(id))
    }
    db.prepare(
      'INSERT INTO vision_files (id, kind, type, name, size, crc, small_type, small_size, facts, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, kind, type, clean, size, crc, small?.type ?? null, small?.size ?? 0, JSON.stringify(facts), now())
    return toFile(rowOf(id)!)
  }

  /**
   * Adds a piece to an upload. `at` is where the piece starts in the file. A piece may be sent again:
   * it replaces what was there from that point on. One that starts past what the server holds is
   * refused, with how much it holds, so the device can go on from there. Returns the size so far.
   */
  async function addPiece(id: string, at: number, body: ReadableStream<Uint8Array> | null): Promise<number> {
    if (!FILE_ID.test(id) || !Number.isSafeInteger(at) || at < 0) throw new VisionProblem(400, 'That is not an upload this server understands.')
    if (rowOf(id)) throw new VisionProblem(409, 'This file is already kept.', { done: true })
    const have = sizeOnDisk(partOf(id)) ?? 0
    if (at > have) throw new VisionProblem(409, 'A piece before this one is missing.', { have })
    const handle = await openFile(partOf(id), at === 0 ? 'w' : 'r+')
    let position = at
    try {
      const reader = body?.getReader()
      for (;;) {
        const { value, done } = (await reader?.read()) ?? { value: undefined, done: true }
        if (done || !value) break
        if (position + value.byteLength > MAX_VISION_FILE) throw new VisionProblem(413, 'Files over 500 MB are not kept.')
        if (position + value.byteLength - at > MAX_PIECE) throw new VisionProblem(413, 'That piece is too large.')
        await handle.write(value, 0, value.byteLength, position)
        position += value.byteLength
      }
      await handle.truncate(position)
    } catch (error) {
      // What arrived before the trouble is dropped, so a retry of the same piece starts clean.
      await handle.truncate(at).catch(() => {})
      throw error
    } finally {
      await handle.close()
    }
    return position
  }

  /** Ends an upload: the pieces become a kept file. Asking again for a file that is already kept answers the same. */
  async function finish(id: string, name: string, claimed: string, size: number | undefined): Promise<VisionFile> {
    if (!FILE_ID.test(id)) throw new VisionProblem(400, 'That is not an upload this server understands.')
    const kept = rowOf(id)
    if (kept) return toFile(kept)
    const have = sizeOnDisk(partOf(id))
    if (have === null) throw new VisionProblem(404, 'Nothing was received under this id.', { have: 0 })
    if (size !== undefined && size !== have) throw new VisionProblem(409, 'The upload is not whole.', { have })
    return register(id, name, claimed)
  }

  /** Sets the small picture of a kept file that has none: the frame a device took from a video. */
  async function setSmall(id: string, bytes: Uint8Array): Promise<{ small: string; w?: number; h?: number }> {
    const row = rowOf(id)
    if (!row) throw new VisionProblem(404, 'No such file.')
    if (!sniffImageType(bytes)) throw new VisionProblem(400, 'That is not a picture.')
    if (!row.small_type) {
      const small = await makeSmall(id, bytes, SMALL_WIDTH)
      if (!small) throw new VisionProblem(400, 'That picture could not be read.')
      const facts = { ...(JSON.parse(row.facts) as Facts), ...(small.w && small.h ? { w: small.w, h: small.h } : {}) }
      db.prepare('UPDATE vision_files SET small_type = ?, small_size = ?, facts = ? WHERE id = ?').run(small.type, small.size, JSON.stringify(facts), id)
    }
    const { w, h } = toFile(rowOf(id)!)
    return { small: id, w, h }
  }

  // --- links -----------------------------------------------------------------

  const problemOf = (error: unknown): VisionProblem =>
    error instanceof VisionProblem
      ? error
      : error instanceof FetchError
        ? // A site that did not answer may answer later; one that answered wrongly will not.
          new VisionProblem(error.temporary ? 503 : 422, `The link could not be read: ${error.message}.`)
        : new VisionProblem(500, 'The link could not be read.')

  /** Keeps a page's preview picture, small. Null when it has none that can be used. */
  async function keepPreview(address: string, allowPrivate: boolean): Promise<Pick<VisionFile, 'small' | 'w' | 'h'> | null> {
    try {
      const got = await get(net, address, { maxBytes: PREVIEW_BYTES, allowPrivate })
      if (got.status !== 200 || !sniffImageType(got.body)) return null
      const id = newFileId()
      const small = await makeSmall(id, got.body, SMALL_WIDTH)
      if (!small) return null
      const facts: Facts = small.w && small.h ? { w: small.w, h: small.h } : {}
      db.prepare(
        `INSERT INTO vision_files (id, kind, type, name, size, crc, small_type, small_size, facts, added_at) VALUES (?, 'preview', ?, '', 0, 0, ?, ?, ?, ?)`,
      ).run(id, small.type, small.type, small.size, JSON.stringify(facts), now())
      return { small: id, ...facts }
    } catch {
      return null
    }
  }

  const fetching = new Map<string, Promise<VisionLink>>()
  const fetched = new Map<string, { at: number; link: VisionLink }>()

  /**
   * Reads the address the user gave. A page becomes what a card shows of it: title, description, the
   * site's name and its preview picture. Anything else is a file, and is kept like an upload.
   */
  function fetchLink(address: string, typed = false): Promise<VisionLink> {
    const key = `${typed ? 'typed' : 'given'} ${address.trim()}`
    // A file that was downloaded for this address a moment ago is the answer again: a device whose request
    // died while it waited asks a second time, and must not set off a second download.
    const recent = fetched.get(key)
    if (recent && recent.at > now() - REFETCH_AFTER_MS && recent.link.is === 'file' && db.prepare('SELECT 1 FROM vision_files WHERE id = ?').get(recent.link.file.id)) {
      return Promise.resolve(recent.link)
    }
    // Two devices asking for the same address at once share one reading of it.
    const running = fetching.get(key)
    if (running) return running
    const reading = readLink(address, typed)
      .then((link) => {
        if (link.is === 'file') fetched.set(key, { at: now(), link })
        for (const [other, entry] of fetched) if (entry.at <= now() - REFETCH_AFTER_MS) fetched.delete(other)
        return link
      })
      .finally(() => fetching.delete(key))
    fetching.set(key, reading)
    return reading
  }

  async function readLink(address: string, typed: boolean): Promise<VisionLink> {
    let opened
    try {
      // An address the user typed may be a machine on the home network. One that another app handed over may not.
      opened = await open(net, address.trim(), { allowPrivate: typed, headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' } })
    } catch (error) {
      throw problemOf(error)
    }
    try {
      if (opened.status >= 400) {
        const later = opened.status === 429 || opened.status >= 500
        throw new VisionProblem(later ? 503 : 422, `The link could not be read: its site answered ${opened.status}.`)
      }
      const type = (opened.headers.get('content-type') ?? '').toLowerCase()
      if (/^(text\/html|application\/xhtml\+xml)\b/.test(type)) {
        const reader = opened.body?.getReader()
        const pieces: Uint8Array[] = []
        let size = 0
        const latin1 = new TextDecoder('latin1')
        let tail = ''
        for (;;) {
          const { value, done } = (await reader?.read()) ?? { value: undefined, done: true }
          if (done || !value) break
          pieces.push(value)
          size += value.byteLength
          // Everything a preview needs is in the page's head.
          const text = tail + latin1.decode(value).toLowerCase()
          if (text.includes('</head>') || size > PAGE_BYTES) break
          tail = text.slice(-6)
        }
        opened.cancel()
        const preview = findPagePreview(decodeText(Buffer.concat(pieces), type), opened.url)
        const picture = preview.image ? await keepPreview(preview.image, opened.private) : null
        return { is: 'page', url: opened.url, title: preview.title, about: preview.about, by: preview.by, small: picture?.small ?? null, w: picture?.w, h: picture?.h }
      }

      const length = Number(opened.headers.get('content-length') ?? 0)
      if (length > MAX_VISION_FILE) throw new VisionProblem(422, 'The file behind this link is over 500 MB, which is more than is kept.')
      opened.allow(DOWNLOAD_MS)
      const id = newFileId()
      const handle = await openFile(partOf(id), 'w')
      try {
        const reader = opened.body?.getReader()
        let size = 0
        for (;;) {
          const { value, done } = (await reader?.read()) ?? { value: undefined, done: true }
          if (done || !value) break
          size += value.byteLength
          if (size > MAX_VISION_FILE) throw new VisionProblem(422, 'The file behind this link is over 500 MB, which is more than is kept.')
          await handle.write(value)
        }
      } catch (error) {
        await handle.close()
        rmSync(partOf(id), { force: true })
        throw error instanceof VisionProblem ? error : opened.explain(error)
      }
      await handle.close()
      return { is: 'file', file: await register(id, nameFromDownload(opened.url, opened.headers.get('content-disposition')), type.split(';')[0]!.trim()) }
    } catch (error) {
      throw problemOf(error)
    } finally {
      opened.cancel()
    }
  }

  // --- handing files out ---------------------------------------------------

  /** A kept file, to be served: where it is and what to call it. Null when there is none. */
  function file(id: string): { path: string; type: string; name: string; size: number; kind: VisionFileKind } | null {
    const row = FILE_ID.test(id) ? rowOf(id) : undefined
    if (!row || row.kind === 'preview') return null
    const size = sizeOnDisk(whole(id))
    return size === null ? null : { path: whole(id), type: row.type, name: row.name, size, kind: row.kind }
  }

  /** The small picture that goes with an id. Null when there is none. */
  function small(id: string): { path: string; type: string; size: number } | null {
    const row = FILE_ID.test(id) ? rowOf(id) : undefined
    if (!row?.small_type) return null
    const size = sizeOnDisk(smallOf(id))
    return size === null ? null : { path: smallOf(id), type: row.small_type, size }
  }

  function usage(): VisionUsage {
    const sum = db.prepare(`SELECT COALESCE(SUM(kind != 'preview'), 0) AS files, COALESCE(SUM(size + small_size), 0) AS bytes FROM vision_files`).get() as VisionUsage
    return { files: Number(sum.files), bytes: Number(sum.bytes) }
  }

  // --- what the wall still points at ---------------------------------------

  type Item = { id: string; data: Record<string, unknown> }

  /** The live records of the wall, in the order it shows them. */
  function items(): Item[] {
    const rows = db.prepare(`SELECT id, data FROM records WHERE collection = 'vision' AND deleted = 0`).all() as { id: string; data: string }[]
    return rows
      .map((row) => ({ id: row.id, data: JSON.parse(row.data) as Record<string, unknown> }))
      .sort((a, b) => {
        const [x, y] = [String(a.data.position ?? ''), String(b.data.position ?? '')]
        return x === y ? (a.id < b.id ? -1 : 1) : x < y ? -1 : 1
      })
  }

  /** The live lines of lists that are pictures, with the name of their list, in the order of the lists. */
  function listPictures(): { list: string; data: Record<string, unknown> }[] {
    const rows = db.prepare(`SELECT collection, id, data FROM records WHERE collection IN ('todos', 'lists') AND deleted = 0`).all() as { collection: string; id: string; data: string }[]
    const parsed = rows.map((row) => ({ ...row, data: JSON.parse(row.data) as Record<string, unknown> }))
    const lists = new Map(parsed.filter((row) => row.collection === 'lists').map((row) => [row.id, row.data]))
    const key = (data: Record<string, unknown> | undefined) => String(data?.position ?? '')
    return parsed
      .filter((row) => row.collection === 'todos' && typeof row.data.file === 'string')
      .sort((a, b) => {
        const [x, y] = [key(lists.get(String(a.data.listId))) + ' ' + key(a.data), key(lists.get(String(b.data.listId))) + ' ' + key(b.data)]
        return x === y ? (a.id < b.id ? -1 : 1) : x < y ? -1 : 1
      })
      .map((row) => ({ list: String(lists.get(String(row.data.listId))?.name ?? ''), data: row.data }))
  }

  /** The live rows of catalogues that carry a clip (an exercise's), with the name of their entry, in the order of the entries. */
  function rowClips(): { entry: string; data: Record<string, unknown> }[] {
    return Object.values(CATALOGS)
      .filter(({ rows }) => CLIP_ROWS.includes(rows))
      .flatMap(({ entries, rows, parent }) => {
        const names = new Map(liveRecords(db, entries).map((entry) => [entry.id, entry]))
        const key = (record: { position?: string } | undefined) => String(record?.position ?? '')
        return liveRecords(db, rows)
          .filter((row) => typeof row.file === 'string' && row.file !== '')
          .map((row) => ({ row, at: `${key(names.get(String(row[parent])))} ${key(row)} ${row.id}` }))
          .sort((a, b) => (a.at < b.at ? -1 : 1))
          .map(({ row }) => ({ entry: String(names.get(String(row[parent]))?.name ?? ''), data: row as Record<string, unknown> }))
      })
  }

  /** The live entries of catalogues whose icon is a picture, with the catalogue they are in. */
  function entryIcons(): { catalog: string; data: Record<string, unknown> }[] {
    return Object.entries(CATALOGS).flatMap(([catalog, { entries }]) =>
      liveRecords(db, entries)
        .filter((entry) => typeof entry.file === 'string' && entry.file !== '')
        .map((entry) => ({ catalog, data: entry as Record<string, unknown> })),
    )
  }

  function pointedAt(): Set<string> {
    const ids = new Set<string>()
    for (const { data } of [...items(), ...listPictures(), ...rowClips(), ...entryIcons()]) {
      if (typeof data.file === 'string') ids.add(data.file)
      if (typeof data.small === 'string') ids.add(data.small)
    }
    return ids
  }

  function forget(id: string): void {
    for (const path of [whole(id), smallOf(id), partOf(id)]) rmSync(path, { force: true })
    db.prepare('DELETE FROM vision_files WHERE id = ?').run(id)
  }

  /** Call after items were deleted from the wall, lines from a list, rows that may carry a clip or entries that may carry an icon, with their ids: the files only they pointed at go too. */
  function itemsDeleted(itemIds: string[], collection = 'vision'): void {
    if (itemIds.length === 0) return
    const read = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?')
    const kept = pointedAt()
    for (const itemId of itemIds) {
      const row = read.get(collection, itemId) as { data: string } | undefined
      if (!row) continue
      const data = JSON.parse(row.data) as Record<string, unknown>
      for (const id of [data.file, data.small]) {
        if (typeof id === 'string' && FILE_ID.test(id) && !kept.has(id)) forget(id)
      }
    }
  }

  /**
   * Clears what nothing needs any more: files no item has pointed at for a week (a file is uploaded before
   * its item is written, and a link's preview is replaced when it is read again), uploads that stopped
   * a day ago, and anything in the folder the database knows nothing of. Returns how many were removed.
   */
  function sweep(): number {
    let removed = 0
    const kept = pointedAt()
    const rows = db.prepare('SELECT id, added_at FROM vision_files').all() as { id: string; added_at: number }[]
    const known = new Set(rows.map((row) => row.id))
    for (const row of rows) {
      if (kept.has(row.id) || row.added_at > now() - UNUSED_KEPT_MS) continue
      forget(row.id)
      known.delete(row.id)
      removed++
    }
    for (const name of readdirSync(dir)) {
      const id = name.replace(/\.(s|part)$/, '')
      if (known.has(id) && !name.endsWith('.part')) continue
      try {
        if (statSync(join(dir, name)).mtimeMs > now() - PART_KEPT_MS) continue
        rmSync(join(dir, name), { force: true })
        removed++
      } catch {
        // Gone already, or not ours to remove.
      }
    }
    if (removed > 0) log(`Vision: cleared ${removed} files nothing points at`)
    return removed
  }

  // --- taking everything out -----------------------------------------------

  /**
   * Everything on the wall as one zip: `vision.json` lists the items in order, with their text, links and
   * tags, and `files/` holds every kept file under its own name. The pictures in lists come with it,
   * under `lists/`, the clips of exercises under `clips/` and the pictures that are icons of entries under `icons/`, since they are kept in the same place and the nightly backup has none of them either.
   */
  function archive(): { name: string; stream: AsyncGenerator<Uint8Array> } {
    const taken = new Set<string>()
    const unique = (name: string) => {
      const dot = name.lastIndexOf('.')
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
      let candidate = name
      for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`
      taken.add(candidate.toLowerCase())
      return candidate
    }
    const entries: ZipEntry[] = []
    const listed = items().map(({ data }) => {
      const item: Record<string, unknown> = {}
      for (const field of ['kind', 'text', 'url', 'title', 'by', 'about', 'name', 'addedAt']) {
        if (data[field] !== undefined && data[field] !== null && data[field] !== '') item[field] = data[field]
      }
      const tags = typeof data.tags === 'string' ? data.tags.split('\n').filter(Boolean) : []
      if (tags.length > 0) item.tags = tags
      const row = typeof data.file === 'string' && FILE_ID.test(data.file) ? rowOf(data.file) : undefined
      // A file that is not on the disk as the database describes it would spoil the whole archive.
      if (row && row.kind !== 'preview' && sizeOnDisk(whole(row.id)) === row.size) {
        const path = `files/${unique(row.name)}`
        item.file = path
        entries.push({ name: path, size: row.size, crc: row.crc, time: row.added_at, data: () => createReadStream(whole(row.id)) as AsyncIterable<Buffer> })
      }
      return item
    })
    const inLists = listPictures().flatMap(({ list, data }) => {
      const row = typeof data.file === 'string' && FILE_ID.test(data.file) ? rowOf(data.file) : undefined
      if (!row || row.kind === 'preview' || sizeOnDisk(whole(row.id)) !== row.size) return []
      const path = `lists/${unique(row.name)}`
      entries.push({ name: path, size: row.size, crc: row.crc, time: row.added_at, data: () => createReadStream(whole(row.id)) as AsyncIterable<Buffer> })
      const line: Record<string, unknown> = { list, file: path }
      for (const field of ['text', 'note']) if (typeof data[field] === 'string' && data[field] !== '') line[field] = data[field]
      return [line]
    })
    const clips = rowClips().flatMap(({ entry, data }) => {
      const row = typeof data.file === 'string' && FILE_ID.test(data.file) ? rowOf(data.file) : undefined
      if (!row || row.kind === 'preview' || sizeOnDisk(whole(row.id)) !== row.size) return []
      const path = `clips/${unique(row.name)}`
      entries.push({ name: path, size: row.size, crc: row.crc, time: row.added_at, data: () => createReadStream(whole(row.id)) as AsyncIterable<Buffer> })
      return [{ of: entry, row: String(data.label ?? ''), file: path }]
    })
    const icons = entryIcons().flatMap(({ catalog, data }) => {
      const row = typeof data.file === 'string' && FILE_ID.test(data.file) ? rowOf(data.file) : undefined
      if (!row || row.kind === 'preview' || sizeOnDisk(whole(row.id)) !== row.size) return []
      const path = `icons/${unique(row.name)}`
      entries.push({ name: path, size: row.size, crc: row.crc, time: row.added_at, data: () => createReadStream(whole(row.id)) as AsyncIterable<Buffer> })
      return [{ of: String(data.name ?? ''), in: catalog, file: path }]
    })
    const index = Buffer.from(
      JSON.stringify(
        {
          exportedAt: new Date(now()).toISOString(),
          items: listed,
          ...(inLists.length > 0 ? { lists: inLists } : {}),
          ...(clips.length > 0 ? { clips } : {}),
          ...(icons.length > 0 ? { icons } : {}),
        },
        null,
        2,
      ),
    )
    return { name: `void-vision-${new Date(now()).toISOString().slice(0, 10)}.zip`, stream: zip([zipEntryFor('vision.json', index, now()), ...entries]) }
  }

  return {
    addPiece,
    finish,
    setSmall,
    fetchLink,
    file,
    small,
    usage,
    itemsDeleted,
    sweep,
    archive,
    start() {
      const attempt = () => {
        try {
          sweep()
        } catch (error) {
          log(`Vision: clearing failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      attempt()
      timer = setInterval(attempt, SWEEP_EVERY_MS)
      timer.unref()
    },
    stop() {
      clearInterval(timer)
    },
  }
}
