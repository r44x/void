import { applyOp, emptyRecord, type Op, type SyncRecord } from '../shared/records.ts'
import { getMeta, setMeta, type Db } from './db.ts'

type Row = { collection: string; id: string; data: string; stamps: string; deleted: number }

function toRecord(row: Row): SyncRecord {
  return {
    collection: row.collection,
    id: row.id,
    data: JSON.parse(row.data) as SyncRecord['data'],
    stamps: JSON.parse(row.stamps) as SyncRecord['stamps'],
    deleted: row.deleted === 1,
  }
}

export function getEpoch(db: Db): string {
  return getMeta(db, 'epoch')!
}

/** The number of the latest change. Every change to a record gets the next number. */
export function currentRev(db: Db): number {
  return Number(getMeta(db, 'rev') ?? 0)
}

/** Applies writes from a device, all or nothing. Returns the latest revision afterwards. */
export function applyOps(db: Db, ops: Op[]): { rev: number; changed: boolean } {
  const select = db.prepare('SELECT collection, id, data, stamps, deleted FROM records WHERE collection = ? AND id = ?')
  const upsert = db.prepare(
    `INSERT INTO records (collection, id, data, stamps, deleted, rev) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection, id) DO UPDATE SET
       data = excluded.data, stamps = excluded.stamps, deleted = excluded.deleted, rev = excluded.rev`,
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    const start = currentRev(db)
    let rev = start
    for (const op of ops) {
      const row = select.get(op.collection, op.id) as Row | undefined
      const before = row ? toRecord(row) : emptyRecord(op.collection, op.id)
      const { record, changed } = applyOp(before, op)
      if (!changed) continue
      rev++
      upsert.run(record.collection, record.id, JSON.stringify(record.data), JSON.stringify(record.stamps), record.deleted ? 1 : 0, rev)
    }
    if (rev !== start) setMeta(db, 'rev', String(rev))
    db.exec('COMMIT')
    return { rev, changed: rev !== start }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function changesSince(db: Db, since: number): SyncRecord[] {
  const rows = db
    .prepare('SELECT collection, id, data, stamps, deleted FROM records WHERE rev > ? ORDER BY rev')
    .all(since) as Row[]
  return rows.map(toRecord)
}
