import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { streamSSE } from 'hono/streaming'
import { MAX_QUERY, SHELVES, type Shelf } from '../shared/culture.ts'
import type { ArticlesResponse, SyncResponse } from '../shared/protocol.ts'
import type { Op } from '../shared/records.ts'
import { MAX_OPS_PER_REQUEST, parseOp } from '../shared/schema.ts'
import type { CultureService } from './culture/service.ts'
import type { Db } from './db.ts'
import type { Picture } from './feeds/images.ts'
import { FeedProblem, type FeedService } from './feeds/service.ts'
import { applyOps, changesSince, currentRev, exportTodos, getEpoch, renewEpoch, serverWins } from './records.ts'

export type ServerInfo = {
  version: string
  startedAt: string
  boots: number
}

export type AppOptions = {
  info: ServerInfo
  db: Db
  feeds: FeedService
  culture: CultureService
  /** Extra facts for the status screen, read fresh on every request. */
  health?: () => Record<string, unknown>
  /** Folder holding the built web app. Omitted in development, where Vite serves it. */
  staticRoot?: string
  /** How often an idle event stream sends a keep-alive, in milliseconds. */
  pingEveryMs?: number
}

const IMMUTABLE = 'public, max-age=31536000, immutable'
const EVENTS_PATH = '/api/events'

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

export function createApp({ info, db, feeds, culture, health, staticRoot, pingEveryMs = 25_000 }: AppOptions) {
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

  // What the server fills in on a culture item is a change to a record like any other.
  culture.subscribe(() => broadcast('rev', String(currentRev(db))))

  // The event stream must reach the device as it is written, so it is never compressed.
  const compressed = compress()
  app.use(async (c, next) => (c.req.path === EVENTS_PATH ? next() : compressed(c, next)))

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
    const { rev, changed } = applyOps(db, parsed)
    if (changed) broadcast('rev', String(rev))
    for (const op of parsed) {
      if (op.collection === 'articleState' && op.fields?.saved === true) feeds.articleSaved(Number(op.id))
    }
    // An item added, or matched by hand, may need looking up at its source.
    if (changed && parsed.some((op) => op.collection === 'culture')) culture.wake()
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

  // --- culture: films, series and books ---------------------------------------------

  app.get('/api/culture/search', async (c) => {
    noStore(c)
    const shelf = c.req.query('shelf') as Shelf
    const query = c.req.query('q') ?? ''
    if (!SHELVES.includes(shelf) || query.length > MAX_QUERY * 2) return c.json({ error: 'bad_request' }, 400)
    return c.json(await culture.search(shelf, query))
  })

  app.get('/api/culture/preview/:signature/:address', async (c) => picture(await culture.preview(c.req.param('signature'), c.req.param('address')), c))

  // The second part of the address changes when the picture does, so an answer can be kept for good.
  app.get('/api/culture/picture/:id/:version', (c) => picture(culture.picture(c.req.param('id')), c))

  app.get('/api/culture/key', (c) => {
    noStore(c)
    return c.json(culture.keyState())
  })

  app.post('/api/culture/key', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    noStore(c)
    const body = await readJson(c)
    if (typeof body?.tmdb !== 'string') return c.json({ error: 'bad_request' }, 400)
    const outcome = await culture.setKey(body.tmdb)
    return outcome.ok ? c.json(outcome.key) : c.json({ error: outcome.error }, 400)
  })

  app.get('/api/export/culture.json', (c) => {
    noStore(c)
    c.header('Content-Disposition', 'attachment; filename="void-culture.json"')
    return c.json(culture.exportCulture())
  })

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))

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
