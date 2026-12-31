import { serve } from '@hono/node-server'
import { existsSync, readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { createApp } from './app.ts'
import { createBackups, renewIfRestored } from './backup.ts'
import { openDb, recordBoot } from './db.ts'
import { canResize } from './feeds/images.ts'
import { createFeedService } from './feeds/service.ts'
import { counts } from './feeds/store.ts'
import { createVision } from './vision/service.ts'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
const dataDir = process.env.VOID_DATA_DIR ?? './data'
const port = Number(process.env.PORT ?? 8080)

const db = openDb(dataDir)
const boots = recordBoot(db)
const restored = renewIfRestored(db, dataDir)
if (restored === 'put-back') console.log('This database is a backup that was put back: every device will take its copy in place of its own.')
if (restored === 'new-home') console.log('This database is a backup in a new folder: every device will send what it holds, to fill in what is newer.')

const feeds = createFeedService({ db, dataDir, log: (message) => console.log(message) })
const backups = createBackups({ db, dataDir, log: (message) => console.log(message) })
const vision = createVision({ db, dataDir, log: (message) => console.log(message) })
const resizing = await canResize()
if (!resizing) console.warn('The image library could not load: thumbnails will be kept at their original size.')

const app = createApp({
  info: { version: pkg.version, startedAt: new Date().toISOString(), boots },
  db,
  feeds,
  vision,
  health: () => {
    const backupAt = backups.latestAt()
    return { ...counts(db), resizing, lastBackupAt: backupAt === null ? null : new Date(backupAt).toISOString(), vision: vision.usage() }
  },
  staticRoot: existsSync('./dist/index.html') ? './dist' : undefined,
})

const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`VOID ${pkg.version} listening on :${info.port}, data in ${dataDir}, boot #${boots}`)
  feeds.start()
  backups.start()
  vision.start()
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // Event streams stay open for hours, so they are cut rather than waited for.
    feeds.stop()
    backups.stop()
    vision.stop()
    ;(server as Server).closeAllConnections?.()
    server.close(() => {
      db.close()
      process.exit(0)
    })
  })
}
