import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { streamSSE } from 'hono/streaming'
import type { SyncResponse } from '../shared/protocol.ts'
import type { Op } from '../shared/records.ts'
import { MAX_OPS_PER_REQUEST, parseOp } from '../shared/schema.ts'
import type { Db } from './db.ts'
import { applyOps, changesSince, currentRev, getEpoch } from './records.ts'

export type ServerInfo = {
  version: string
  startedAt: string
  boots: number
}

export type AppOptions = {
  info: ServerInfo
  db: Db
  /** Folder holding the built web app. Omitted in development, where Vite serves it. */
  staticRoot?: string
  /** How often an idle event stream sends a keep-alive, in milliseconds. */
  pingEveryMs?: number
}

const IMMUTABLE = 'public, max-age=31536000, immutable'
const EVENTS_PATH = '/api/events'

export function createApp({ info, db, staticRoot, pingEveryMs = 25_000 }: AppOptions) {
  const app = new Hono()
  /** Open event streams, each told the new revision whenever data changes. */
  const watchers = new Set<(rev: number) => void>()

  // The event stream must reach the device as it is written, so it is never compressed.
  const compressed = compress()
  app.use(async (c, next) => (c.req.path === EVENTS_PATH ? next() : compressed(c, next)))

  app.get('/api/status', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ...info, now: new Date().toISOString() })
  })

  app.post('/api/sync', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store')
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'bad_json' }, 400)
    }
    const { epoch, since, ops } = (body ?? {}) as Record<string, unknown>
    if (epoch !== null && typeof epoch !== 'string') return c.json({ error: 'bad_epoch' }, 400)
    if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < 0) return c.json({ error: 'bad_since' }, 400)
    if (!Array.isArray(ops) || ops.length > MAX_OPS_PER_REQUEST) return c.json({ error: 'bad_ops' }, 400)

    const serverEpoch = getEpoch(db)
    if ((epoch !== null && epoch !== serverEpoch) || since > currentRev(db)) {
      return c.json({ epoch: serverEpoch, rev: 0, reset: true, records: [] } satisfies SyncResponse)
    }

    const parsed: Op[] = []
    for (const input of ops) {
      const op = parseOp(input)
      if (typeof op === 'string') return c.json({ error: 'bad_op', detail: op }, 400)
      parsed.push(op)
    }
    const { rev, changed } = applyOps(db, parsed)
    if (changed) for (const tell of watchers) tell(rev)
    return c.json({ epoch: serverEpoch, rev, reset: false, records: changesSince(db, since) } satisfies SyncResponse)
  })

  app.get(EVENTS_PATH, (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Accel-Buffering', 'no') // tells nginx-based proxies not to hold the stream back
    return streamSSE(c, async (stream) => {
      let open = true
      const tell = (rev: number) => void stream.writeSSE({ event: 'rev', data: String(rev) })
      watchers.add(tell)
      stream.onAbort(() => {
        open = false
        watchers.delete(tell)
      })
      await stream.writeSSE({ event: 'rev', data: String(currentRev(db)) })
      while (open) {
        await stream.sleep(pingEveryMs)
        if (open) await stream.writeSSE({ event: 'ping', data: '' })
      }
    })
  })

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))

  if (staticRoot) {
    // Hashed build assets never change; everything else must be revalidated so updates land.
    const cacheHeaders = (path: string, c: { header: (name: string, value: string) => void }) => {
      c.header('Cache-Control', /[\\/]assets[\\/]/.test(path) ? IMMUTABLE : 'no-cache')
    }
    app.use('*', serveStatic({ root: staticRoot, onFound: cacheHeaders }))
    // Any other path is a screen of the single-page app.
    app.get('*', serveStatic({ root: staticRoot, path: 'index.html', onFound: cacheHeaders }))
  }

  return app
}
