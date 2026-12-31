import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { RETIRED } from '../shared/schema.ts'

export type Db = DatabaseSync

/** Opens (and creates if needed) the single SQLite file that holds all of VOID's data. */
export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true })
  const db = new DatabaseSync(join(dataDir, 'void.db'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT')
  // Everything that syncs between devices lives in one table; see shared/records.ts.
  db.exec(`CREATE TABLE IF NOT EXISTS records (
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT NOT NULL,
    stamps TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    PRIMARY KEY (collection, id)
  ) STRICT`)
  db.exec('CREATE INDEX IF NOT EXISTS records_rev ON records (rev)')
  // Feeds and their articles belong to the server: it fetches them, devices only download them.
  // AUTOINCREMENT matters. Read and saved marks are keyed by article id, so an id must never be reused.
  db.exec(`CREATE TABLE IF NOT EXISTS feeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    custom_title TEXT,
    site_url TEXT,
    etag TEXT,
    last_modified TEXT,
    fetched_at INTEGER,
    error TEXT,
    lan INTEGER
  ) STRICT`)
  db.exec(`CREATE TABLE IF NOT EXISTS articles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feed_id INTEGER NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
    guid TEXT NOT NULL,
    url TEXT,
    title TEXT NOT NULL,
    author TEXT,
    published_at INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL,
    excerpt TEXT NOT NULL,
    html TEXT NOT NULL,
    image_url TEXT,
    thumb INTEGER NOT NULL DEFAULT 0,
    thumb_type TEXT,
    purged INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    UNIQUE (feed_id, guid)
  ) STRICT`)
  // Columns added since the first release. A database from before them gains each one here.
  const feedColumns = new Set((db.prepare('PRAGMA table_info(feeds)').all() as { name: string }[]).map((column) => column.name))
  const addFeedColumn = (name: string, type: string) => {
    if (!feedColumns.has(name)) db.exec(`ALTER TABLE feeds ADD COLUMN ${name} ${type}`)
  }
  // How a feed is paced: fetches that failed in a row, when it is next due, whether its site
  // asked for the wait (or said it is gone), and how long the feed itself asks readers to leave.
  addFeedColumn('failures', 'INTEGER NOT NULL DEFAULT 0')
  addFeedColumn('next_at', 'INTEGER')
  addFeedColumn('hold', 'INTEGER NOT NULL DEFAULT 0')
  addFeedColumn('every_ms', 'INTEGER')
  db.exec('CREATE INDEX IF NOT EXISTS articles_rev ON articles (rev)')
  db.exec('CREATE INDEX IF NOT EXISTS articles_newest ON articles (published_at, id)')
  // The files Vision keeps, which live in <data>/vision under their id. A "preview" is a link's picture:
  // only its small version exists. `facts` is what the server read from the file (see VisionFile), as JSON.
  db.exec(`CREATE TABLE IF NOT EXISTS vision_files (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    crc INTEGER NOT NULL,
    small_type TEXT,
    small_size INTEGER NOT NULL DEFAULT 0,
    facts TEXT NOT NULL DEFAULT '{}',
    added_at INTEGER NOT NULL
  ) STRICT`)
  clearRetired(db, dataDir)
  // The epoch names this database. Devices use it to notice a replaced database.
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('epoch', ?)`).run(randomUUID())
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '0')`).run()
  return db
}

/**
 * Deletes what a removed feature left behind (see RETIRED). Of Culture: its records, the table of the
 * server's work on them, the TMDB key it kept, and its folder of posters. The rows go without a trace,
 * not as deletions to pass on: the devices clear their own copies the same way.
 */
function clearRetired(db: Db, dataDir: string): void {
  const drop = db.prepare('DELETE FROM records WHERE collection = ?')
  for (const collection of RETIRED.collections) drop.run(collection)
  const dropOne = db.prepare('DELETE FROM records WHERE collection = ? AND id = ?')
  for (const [collection, id] of RETIRED.records) dropOne.run(collection, id)
  db.exec('DROP TABLE IF EXISTS culture_work')
  db.exec(`DELETE FROM meta WHERE key IN ('tmdbKey', 'cultureClock')`)
  rmSync(join(dataDir, 'culture'), { recursive: true, force: true })
}

export function getMeta(db: Db, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

/** Runs `work` so that either all of its changes are saved or none are. */
export function transaction<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Counts server starts. A count that survives a restart proves the data folder persists. */
export function recordBoot(db: Db): number {
  const boots = Number(getMeta(db, 'boots') ?? 0) + 1
  setMeta(db, 'boots', String(boots))
  return boots
}
