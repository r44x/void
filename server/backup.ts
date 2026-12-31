import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMeta, setMeta, type Db } from './db.ts'
import { renewEpoch } from './records.ts'

/** How many nightly copies are kept. */
export const BACKUPS_KEPT = 7
const NAME = /^void-\d{4}-\d{2}-\d{2}\.db$/
const HOUR = 3_600_000

export type Backups = ReturnType<typeof createBackups>

/*
 * Telling a backup from the database that was running.
 *
 * Every backup carries a mark saying it is one, which the running database does not. (Backups made
 * by earlier versions have no mark. For those, the database and a small file beside it hold the same
 * token, changed in both right after each backup, so a backup's token is no longer the file's.)
 * A database that starts as a backup is given a new epoch, and devices start over against it instead
 * of trusting counters and article ids from the database it replaced. How they start over depends
 * on where the backup was put:
 *
 * - Over the database of a folder where VOID was running, to go back to how things were. The backup
 *   wins: devices take its copy in place of their own, or their deletions and later edits would undo it.
 * - Into an empty folder, a new home after the old one was lost. Devices send all they hold, so
 *   whatever they have that is newer than the backup is not lost with it.
 */

const tokenFile = (dataDir: string) => join(dataDir, 'void.token')

function newToken(db: Db, dataDir: string): void {
  const token = randomUUID()
  setMeta(db, 'token', token)
  writeFileSync(tokenFile(dataDir), token)
}

/** What a database turned out to be at start: the one that was running, or a backup, and then where it was put. */
export type Restored = false | 'put-back' | 'new-home'

/** Call once at start, before anything else is written to the data folder. */
export function renewIfRestored(db: Db, dataDir: string): Restored {
  let onDisk: string | null = null
  try {
    onDisk = readFileSync(tokenFile(dataDir), 'utf8').trim()
  } catch {
    // No file yet: a first start, a new home, or a data folder from before backups were stamped.
  }
  const marked = getMeta(db, 'backup') === '1'
  // The token file is written at every first start, so a folder without one has never had VOID running in it.
  const restored: Restored = marked || (onDisk !== null && getMeta(db, 'token') !== onDisk) ? (onDisk !== null ? 'put-back' : 'new-home') : false
  if (restored) {
    renewEpoch(db, restored === 'put-back')
    setMeta(db, 'backup', '0')
  }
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
    // The copy is made while the mark is set, so it carries the mark and the running database does not.
    // If the server dies in between, the running database keeps it and is taken for a backup at the next
    // start. Devices then take its copy, which is the current one, so nothing is lost by that.
    setMeta(db, 'backup', '1')
    try {
      db.prepare('VACUUM INTO ?').run(partial)
    } finally {
      setMeta(db, 'backup', '0')
    }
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
