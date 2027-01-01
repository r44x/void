import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { streamSSE } from 'hono/streaming'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { CLIP_ROWS, ENTRY_COLLECTIONS } from '../shared/catalogs.ts'
import type { ArticlesResponse, SyncResponse } from '../shared/protocol.ts'
import type { Op } from '../shared/records.ts'
import { MAX_OPS_PER_REQUEST, parseOp } from '../shared/schema.ts'
import type { Db } from './db.ts'
import type { Picture } from './feeds/images.ts'
import { FeedProblem, type FeedService } from './feeds/service.ts'
import { createMcp, holdsToken, mcpToken, setMcp } from './mcp.ts'
import { applyOps, changesSince, currentRev, exportTodos, getEpoch, renewEpoch, serverWins } from './records.ts'
import { VisionProblem, type Vision } from './vision/service.ts'

export type ServerInfo = {
  version: string
  startedAt: string
  boots: number
}

export type AppOptions = {
  info: ServerInfo
  db: Db
  feeds: FeedService
  vision: Vision
  /** Extra facts for the status screen, read fresh on every request. */
  health?: () => Record<string, unknown>
  /** Folder holding the built web app. Omitted in development, where Vite serves it. */
  staticRoot?: string
  /** How often an idle event stream sends a keep-alive, in milliseconds. */
  pingEveryMs?: number
}

const IMMUTABLE = 'public, max-age=31536000, immutable'
const EVENTS_PATH = '/api/events'
/** Answers that are sent as they are: a stream that must not be held back, and files that are compressed already or asked for in parts. */
const UNCOMPRESSED = /^\/api\/(events$|vision\/(file|small|archive)\b)/

/** The part of a file a request asks for, null when it asks for all of it, or 'none' when it asks for a part that is not there. */
function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | 'none' {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '')
  if (!asked || (asked[1] === '' && asked[2] === '')) return null
  if (asked[1] === '') {
    const last = Number(asked[2])
    return last === 0 ? 'none' : { start: Math.max(0, size - last), end: size - 1 }
  }
  const start = Number(asked[1])
  const end = asked[2] === '' ? size - 1 : Math.min(Number(asked[2]), size - 1)
  return start >= size || end < start ? 'none' : { start, end }
}

/** The header that makes a browser save an answer under a name, whatever letters the name has. */
function savedAs(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/**
 * What the page may load and talk to. Articles are other people's HTML; even after cleaning,
 * this stops anything in them from running script or calling out.
 */
const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

export function createApp({ info, db, feeds, vision, health, staticRoot, pingEveryMs = 25_000 }: AppOptions) {
  const app = new Hono()
  /** Open event streams. Each is told when todos or articles change. */
  const watchers = new Set<(event: string, data: string) => void>()
  const broadcast = (event: string, data: string) => {
    for (const tell of watchers) tell(event, data)
  }
  feeds.subscribe((rev) => {
    broadcast('articles', String(rev))
    // Articles that come back into the newest 500 bring their read and saved marks with them, which are records.
    broadcast('rev', String(currentRev(db)))
  })

  // The event stream must reach the device as it is written, so it is never compressed. Neither are Vision's files.
  const compressed = compress()
  app.use(async (c, next) => (UNCOMPRESSED.test(c.req.path) ? next() : compressed(c, next)))

  // VOID has no login, so a request is trusted for where it comes from. Another website open in
  // the same browser must not be able to change anything here. A browser says when a request
  // comes from another site. Older browsers do not, but they ask the server before sending
  // anything across sites except a plain form post, and this server never says yes. So a
  // POST must carry a JSON or XML body, which a plain form post cannot.
  app.use('/api/*', async (c, next) => {
    const method = c.req.method
    if (method === 'GET' || method === 'HEAD') return next()
    const from = c.req.header('sec-fetch-site')
    if (from !== undefined && from !== 'same-origin' && from !== 'none') return c.json({ error: 'cross_site' }, 403)
    const type = c.req.header('content-type') ?? ''
    if (method === 'POST' && !/^(application\/json|application\/xml|text\/xml)\b/i.test(type)) return c.json({ error: 'bad_content_type' }, 415)
    return next()
  })

  const noStore = (c: Context) => c.header('Cache-Control', 'no-store')
  const readJson = async (c: Context): Promise<Record<string, unknown> | null> => {
    try {
      const body: unknown = await c.req.json()
      return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  const idParam = (c: Context): number | null => {
    const id = Number(c.req.param('id'))
    return Number.isSafeInteger(id) && id > 0 ? id : null
  }
  const picture = (found: Picture | null, c: Context) => {
    if (!found) return c.json({ error: 'not_found' }, 404)
    return new Response(found.data as BodyInit, {
      headers: {
        'Content-Type': found.type,
        'Cache-Control': IMMUTABLE,
        'X-Content-Type-Options': 'nosniff',
        // If someone opens a picture's address directly, it is shown as a picture and nothing else.
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  }

  /**
   * A device is level with this database by name, yet has seen changes it does not hold: the database
   * has gone back in time. An older copy of the whole data folder was put in its place, or a power
   * cut took its last writes. Either way its counters no longer mean what devices think, so it gets a
   * new name and every device starts over, sending what it holds.
   */
  function wentBack(): void {
    renewEpoch(db, false)
  }

  /** Saves writes, tells every open device, and does what follows from them. Gives back the latest revision. */
  const commit = (ops: Op[]): number => {
    const { rev, changed } = applyOps(db, ops)
    if (changed) broadcast('rev', String(rev))
    for (const op of ops) {
      if (op.collection === 'articleState' && op.fields?.saved === true) feeds.articleSaved(Number(op.id))
    }
    // What was deleted may have had a file: an item of the wall, a picture in a list, the clip of an exercise, or an entry's icon.
    for (const collection of ['vision', 'todos', ...CLIP_ROWS, ...ENTRY_COLLECTIONS]) {
      vision.itemsDeleted(ops.filter((op) => op.collection === collection && op.deleted).map((op) => op.id), collection)
    }
    return rev
  }
  const mcp = createMcp({ db, feeds, version: info.version, commit })

  app.get('/api/status', (c) => {
    noStore(c)
    return c.json({ ...info, now: new Date().toISOString(), ...health?.() })
  })

  // --- todos, places and marks: the synced records ---------------------------

  app.post('/api/sync', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
    noStore(c)
    const body = await readJson(c)
    if (!body) return c.json({ error: 'bad_json' }, 400)
    const { epoch, since, ops } = body
    if (epoch !== null && typeof epoch !== 'string') return c.json({ error: 'bad_epoch' }, 400)
    if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < 0) return c.json({ error: 'bad_since' }, 400)
    if (!Array.isArray(ops) || ops.length > MAX_OPS_PER_REQUEST) return c.json({ error: 'bad_ops' }, 400)
    // An app from before version 2 of the exchange knows neither `discard` nor `refused`.
    const modern = typeof body.v === 'number' && body.v >= 2

    if (epoch === getEpoch(db) && since > currentRev(db)) wentBack()
    const serverEpoch = getEpoch(db)
    if ((epoch !== null && epoch !== serverEpoch) || since > currentRev(db)) {
      const discard = serverWins(db)
      // An old app would answer a reset by sending all it holds, deletions included, and so undo the
      // backup that was put back. It is refused instead, which changes nothing on it, until it has updated itself.
      if (discard && !modern) return c.json({ error: 'update_needed' }, 400)
      return c.json({ epoch: serverEpoch, rev: 0, reset: true, discard, records: [] } satisfies SyncResponse)
    }

    const parsed: Op[] = []
    const refused: NonNullable<SyncResponse['refused']> = []
    for (const [index, input] of ops.entries()) {
      const op = parseOp(input)
      if (typeof op !== 'string') parsed.push(op)
      // An old app drops everything it sent once the request succeeds, so for it one bad write still refuses them all.
      else if (!modern) return c.json({ error: 'bad_op', detail: op }, 400)
      else refused.push({ index, reason: op })
    }
    const rev = commit(parsed)
    const answer: SyncResponse = { epoch: serverEpoch, rev, reset: false, records: changesSince(db, since) }
    if (refused.length > 0) answer.refused = refused
    return c.json(answer)
  })

  app.get(EVENTS_PATH, (c) => {
    noStore(c)
    c.header('X-Accel-Buffering', 'no') // tells nginx-based proxies not to hold the stream back
    return streamSSE(c, async (stream) => {
      let open = true
      const tell = (event: string, data: string) => void stream.writeSSE({ event, data })
      watchers.add(tell)
      stream.onAbort(() => {
        open = false
        watchers.delete(tell)
      })
      await stream.writeSSE({ event: 'rev', data: String(currentRev(db)) })
      await stream.writeSSE({ event: 'articles', data: String(feeds.rev()) })
      while (open) {
        await stream.sleep(pingEveryMs)
        if (open) await stream.writeSSE({ event: 'ping', data: '' })
      }
    })
  })

  app.get('/api/export/todos.json', (c) => {
    noStore(c)
    c.header('Content-Disposition', 'attachment; filename="void-todos.json"')
    return c.json(exportTodos(db))
  })

  // --- feeds and articles -----------------------------------------------------

  app.get('/api/articles', (c) => {
    noStore(c)
    const since = Number(c.req.query('since') ?? 0)
    const epoch = c.req.query('epoch') || null
    if (!Number.isSafeInteger(since) || since < 0) return c.json({ error: 'bad_since' }, 400)
    if (epoch === getEpoch(db) && since > feeds.rev()) wentBack()
    const serverEpoch = getEpoch(db)
    const reset = (epoch !== null && epoch !== serverEpoch) || since > feeds.rev()
    const page = feeds.page(reset ? 0 : since)
    return c.json({ epoch: serverEpoch, reset, feeds: feeds.listFeeds(), ...page } satisfies ArticlesResponse)
  })

  app.post('/api/feeds', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    noStore(c)
    const body = await readJson(c)
    if (typeof body?.url !== 'string') return c.json({ error: 'Type the address of a feed or a website.' }, 400)
    try {
      return c.json(await feeds.addFeed(body.url))
    } catch (error) {
      if (error instanceof FeedProblem) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  // With ?wait=1 the answer comes once the feeds have been read, and says what was found.
  app.post('/api/feeds/refresh', async (c) => {
    noStore(c)
    if (c.req.query('wait')) return c.json(await feeds.refreshAllAndWait())
    return c.json({ queued: feeds.refreshAll() })
  })

  app.patch('/api/feeds/:id', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    noStore(c)
    const id = idParam(c)
    const body = await readJson(c)
    const title = body?.title
    if (id === null || (title !== null && typeof title !== 'string')) return c.json({ error: 'bad_request' }, 400)
    const clean = title?.trim().slice(0, 200) || null
    return feeds.renameFeed(id, clean) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404)
  })

  app.delete('/api/feeds/:id', (c) => {
    noStore(c)
    const id = idParam(c)
    return id !== null && feeds.removeFeed(id) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404)
  })

  app.get('/api/opml', (c) => {
    noStore(c)
    c.header('Content-Type', 'text/x-opml; charset=utf-8')
    c.header('Content-Disposition', 'attachment; filename="void-feeds.opml"')
    return c.body(feeds.exportOpml())
  })

  app.post('/api/opml', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
    noStore(c)
    try {
      return c.json(feeds.importOpml(await c.req.text()))
    } catch (error) {
      if (error instanceof FeedProblem) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  app.get('/api/thumb/:id', (c) => {
    const id = idParam(c)
    return picture(id === null ? null : feeds.thumb(id), c)
  })

  app.get('/api/card/:id', async (c) => {
    const id = idParam(c)
    const card = id === null ? null : await feeds.card(id)
    // "No card" can change (the picture's site may answer next time), so that answer is not kept.
    if (!card) noStore(c)
    return picture(card, c)
  })

  app.get('/api/img/:signature/:address', async (c) => picture(await feeds.proxyImage(c.req.param('signature'), c.req.param('address')), c))

  // --- vision: the files behind the wall --------------------------------------

  const visionProblem = (c: Context, error: unknown) => {
    if (!(error instanceof VisionProblem)) throw error
    return c.json({ error: error.message, ...error.detail }, error.status as 400)
  }

  // A file arrives in pieces, each a request small enough for any proxy on the way (see UPLOAD_PIECE).
  app.put('/api/vision/upload/:id', async (c) => {
    noStore(c)
    try {
      return c.json({ have: await vision.addPiece(c.req.param('id'), Number(c.req.query('at') ?? 0), c.req.raw.body) })
    } catch (error) {
      return visionProblem(c, error)
    }
  })

  app.post('/api/vision/upload/:id', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    noStore(c)
    const body = await readJson(c)
    const { name, type, size } = body ?? {}
    if (typeof name !== 'string' || (size !== undefined && typeof size !== 'number')) return c.json({ error: 'bad_request' }, 400)
    try {
      return c.json(await vision.finish(c.req.param('id'), name, typeof type === 'string' ? type : '', size))
    } catch (error) {
      return visionProblem(c, error)
    }
  })

  // The picture of a video is taken by a device, which can play it; the server cannot.
  app.put('/api/vision/small/:id', bodyLimit({ maxSize: 4 * 1024 * 1024 }), async (c) => {
    noStore(c)
    try {
      return c.json(await vision.setSmall(c.req.param('id'), new Uint8Array(await c.req.arrayBuffer())))
    } catch (error) {
      return visionProblem(c, error)
    }
  })

  app.post('/api/vision/link', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    noStore(c)
    const body = await readJson(c)
    if (typeof body?.url !== 'string') return c.json({ error: 'bad_request' }, 400)
    try {
      // Only an address the user typed themself may be on the home network.
      return c.json(await vision.fetchLink(body.url, body.typed === true))
    } catch (error) {
      return visionProblem(c, error)
    }
  })

  /** Sends a file from the disk, whole or the part asked for: a player asks for a film in parts as it goes. */
  const sendFile = (c: Context, found: { path: string; type: string; size: number }, headers: Record<string, string>) => {
    const range = rangeOf(c.req.header('range'), found.size)
    const common = {
      'Content-Type': found.type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': IMMUTABLE,
      'X-Content-Type-Options': 'nosniff',
      // Opened directly, a file is shown or played as what it is and can do nothing else.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; img-src 'self'; sandbox",
      ...headers,
    }
    if (range === 'none') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${found.size}` } })
    const { start, end } = range ?? { start: 0, end: found.size - 1 }
    const body = c.req.method === 'HEAD' || found.size === 0 ? null : (Readable.toWeb(createReadStream(found.path, { start, end })) as BodyInit)
    return new Response(body, {
      status: range ? 206 : 200,
      headers: { ...common, 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${found.size}` } : {}) },
    })
  }

  app.get('/api/vision/file/:id', (c) => {
    const found = vision.file(c.req.param('id'))
    if (!found) return c.json({ error: 'not_found' }, 404)
    // Only what a browser shows or plays is ever sent to be opened in place; anything else is saved.
    const save = found.kind === 'file' || c.req.query('save') !== undefined
    return sendFile(c, found, save ? { 'Content-Disposition': savedAs(found.name) } : {})
  })

  app.get('/api/vision/small/:id', (c) => {
    const found = vision.small(c.req.param('id'))
    // A video has no picture until a device has made one, so "none" is not an answer to keep.
    if (!found) noStore(c)
    return found ? sendFile(c, found, {}) : c.json({ error: 'not_found' }, 404)
  })

  app.get('/api/vision/archive.zip', (c) => {
    noStore(c)
    const { name, stream } = vision.archive()
    return new Response(Readable.toWeb(Readable.from(stream)) as BodyInit, {
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': savedAs(name), 'Cache-Control': 'no-store' },
    })
  })

  // --- MCP: the door an assistant comes in by (see mcp.ts) --------------------

  const mcpState = (token: string | null) => ({ on: token !== null, token })

  app.get('/api/mcp', (c) => {
    noStore(c)
    return c.json(mcpState(mcpToken(db)))
  })

  // Turning it on makes a new token, so turning it on again shuts out whoever held the old one.
  app.post('/api/mcp', bodyLimit({ maxSize: 1024 }), async (c) => {
    noStore(c)
    const body = await readJson(c)
    if (typeof body?.on !== 'boolean') return c.json({ error: 'bad_request' }, 400)
    return c.json(mcpState(setMcp(db, body.on)))
  })

  app.all('/mcp', bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
    noStore(c)
    const token = mcpToken(db)
    if (token === null) return c.json({ error: 'mcp_off' }, 404)
    // An assistant's program is not a web page. A page of another site, open in a browser that can reach VOID, is turned away.
    const from = c.req.header('sec-fetch-site')
    const origin = c.req.header('origin')
    const foreign = origin !== undefined && URL.parse(origin)?.host !== c.req.header('host')
    if (foreign || (from !== undefined && from !== 'same-origin' && from !== 'none')) return c.json({ error: 'cross_site' }, 403)
    if (!holdsToken(c.req.header('authorization'), token)) {
      c.header('WWW-Authenticate', 'Bearer')
      return c.json({ error: 'unauthorized' }, 401)
    }
    // Answers are whole, never a stream, so there is nothing to listen to and no session to end.
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST')
      return c.json({ error: 'method_not_allowed' }, 405)
    }
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
    }
    const header = (name: string) => c.req.header(name)
    // Several messages in one request, which only the protocol of early 2025 allows, are answered together.
    if (Array.isArray(body)) {
      const answers = body.flatMap((message) => mcp.handle(message, header).body ?? [])
      return answers.length > 0 ? c.json(answers) : c.body(null, 202)
    }
    const answer = mcp.handle(body, header)
    // A message that asks for nothing back (a notification) is only acknowledged.
    return answer.body === null ? c.body(null, 202) : c.json(answer.body, answer.status as 200)
  })

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))

  // An installed app receives what is shared to it at this address, and its own worker answers (see sw.ts).
  // A browser with no worker yet ends up here: the wall opens, without what was shared.
  app.post('/share', (c) => c.redirect('/vision', 303))

  if (staticRoot) {
    // Hashed build assets never change; everything else must be revalidated so updates land.
    const headers = (path: string, c: Context) => {
      c.header('Cache-Control', /[\\/]assets[\\/]/.test(path) ? IMMUTABLE : 'no-cache')
      if (path.endsWith('.html')) {
        c.header('Content-Security-Policy', PAGE_POLICY)
        c.header('X-Content-Type-Options', 'nosniff')
        c.header('Referrer-Policy', 'no-referrer')
      }
    }
    app.use('*', serveStatic({ root: staticRoot, onFound: headers }))
    // Any other path is a screen of the single-page app.
    app.get('*', serveStatic({ root: staticRoot, path: 'index.html', onFound: headers }))
  }

  return app
}
