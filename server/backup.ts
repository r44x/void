import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from './db.ts'

/** How many nightly copies are kept. */
export const BACKUPS_KEPT = 7
const NAME = /^void-\d{4}-\d{2}-\d{2}\.db$/
const HOUR = 3_600_000

export type Backups = ReturnType<typeof createBackups>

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
