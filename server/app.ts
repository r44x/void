import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { compress } from 'hono/compress'

export type ServerInfo = {
  version: string
  startedAt: string
  boots: number
}

export type AppOptions = {
  info: ServerInfo
  /** Folder holding the built web app. Omitted in development, where Vite serves it. */
  staticRoot?: string
}

const IMMUTABLE = 'public, max-age=31536000, immutable'

export function createApp({ info, staticRoot }: AppOptions) {
  const app = new Hono()
  app.use(compress())

  app.get('/api/status', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ...info, now: new Date().toISOString() })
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
