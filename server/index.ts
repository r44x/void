import { serve } from '@hono/node-server'
import { existsSync, readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { createApp } from './app.ts'
import { openDb, recordBoot } from './db.ts'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
const dataDir = process.env.VOID_DATA_DIR ?? './data'
const port = Number(process.env.PORT ?? 8080)

const db = openDb(dataDir)
const boots = recordBoot(db)

const app = createApp({
  info: { version: pkg.version, startedAt: new Date().toISOString(), boots },
  db,
  staticRoot: existsSync('./dist/index.html') ? './dist' : undefined,
})

const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`VOID ${pkg.version} listening on :${info.port}, data in ${dataDir}, boot #${boots}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // Event streams stay open for hours, so they are cut rather than waited for.
    ;(server as Server).closeAllConnections?.()
    server.close(() => {
      db.close()
      process.exit(0)
    })
  })
}
