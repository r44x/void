import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMeta, setMeta, type Db } from './db.ts'

/** How many nightly copies are kept. */
export const BACKUPS_KEPT = 7
const NAME = /^void-\d{4}-\d{2}-\d{2}\.db$/
const HOUR = 3_600_000

export type Backups = ReturnType<typeof createBackups>

/*
 * Telling a restored copy from the database that was running.
 *
 * The database and a small file beside it hold the same token. Right after each backup is
 * made the token is changed in both, so every backup carries a token that is no longer the
 * file's. A database started with a token unlike the file's is therefore a copy put back,
 * and it is given a new epoch. Devices then start over against it, instead of trusting
 * counters and article ids from the database it replaced.
 */

const tokenFile = (dataDir: string) => join(dataDir, 'void.token')

function newToken(db: Db, dataDir: string): void {
  const token = randomUUID()
  setMeta(db, 'token', token)
  writeFileSync(tokenFile(dataDir), token)
}

/** Call once at start. Returns true if the database turned out to be a restored copy. */
export function renewIfRestored(db: Db, dataDir: string): boolean {
  let onDisk: string | null = null
  try {
    onDisk = readFileSync(tokenFile(dataDir), 'utf8').trim()
  } catch {
    // No file yet: a first start, or a data folder from before backups were stamped.
  }
  const restored = onDisk !== null && getMeta(db, 'token') !== onDisk
  if (restored) setMeta(db, 'epoch', randomUUID())
  if (restored || onDisk === null) newToken(db, dataDir)
  return restored
}

/**
 * One complete copy of the database per day, in <data>/backups, the newest seven kept.
 * They guard against a mistake or a bad update, not against the disk dying: for that the
 * whole data folder still wants a copy somewhere else.
 */
export function createBackups(options: { db: Db; dataDir: string; now?: () => number; log?: (message: string) => void }) {
  const { db, now = Date.now, log = () => {} } = options
  const dir = join(options.dataDir, 'backups')
  let timer: ReturnType<typeof setInterval> | undefined

  /** The copies on disk, oldest first. */
  function list(): string[] {
    try {
      return readdirSync(dir)
        .filter((name) => NAME.test(name))
        .sort()
    } catch {
      return []
    }
  }

  /** Makes today's copy unless it exists, then drops the oldest beyond the limit. Returns the new file's name. */
  function runIfDue(): string | null {
    const name = `void-${new Date(now()).toISOString().slice(0, 10)}.db`
    if (list().includes(name)) return null
    mkdirSync(dir, { recursive: true })
    // Written under another name first, so a copy cut short is never mistaken for a whole one.
    const partial = join(dir, `${name}.partial`)
    rmSync(partial, { force: true })
    db.prepare('VACUUM INTO ?').run(partial)
    renameSync(partial, join(dir, name))
    newToken(db, options.dataDir)
    for (const old of list().slice(0, -BACKUPS_KEPT)) rmSync(join(dir, old), { force: true })
    log(`Backup written: ${name}`)
    return name
  }

  /** When the newest copy was made, or null when there is none. */
  function latestAt(): number | null {
    const newest = list().at(-1)
    if (!newest) return null
    try {
      return statSync(join(dir, newest)).mtimeMs
    } catch {
      return null
    }
  }

  function attempt(): void {
    try {
      runIfDue()
    } catch (error) {
      log(`Backup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    list,
    runIfDue,
    latestAt,
    start() {
      attempt()
      timer = setInterval(attempt, HOUR)
      timer.unref()
    },
    stop() {
      clearInterval(timer)
    },
  }
}
