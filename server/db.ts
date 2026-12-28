import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

/** Opens (and creates if needed) the single SQLite file that holds all of VOID's data. */
export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true })
  const db = new DatabaseSync(join(dataDir, 'void.db'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT')
  return db
}

/** Counts server starts. A count that survives a restart proves the data folder persists. */
export function recordBoot(db: Db): number {
  db.prepare(
    `INSERT INTO meta (key, value) VALUES ('boots', '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
  ).run()
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'boots'`).get() as { value: string }
  return Number(row.value)
}
