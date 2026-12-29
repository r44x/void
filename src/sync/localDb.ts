import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Stamp } from '../../shared/hlc.ts'
import type { ArticleInfo } from '../../shared/protocol.ts'
import type { Op, SyncRecord } from '../../shared/records.ts'

/** What the lists need to know about an article. The body is kept apart so lists load fast. */
export type ArticleMeta = Omit<ArticleInfo, 'html'>

/**
 * The copy of VOID's data kept on this device (IndexedDB).
 * - records: every synced record (todos, places, read and saved marks), as last known here
 * - outbox: local writes the server has not confirmed yet, oldest first
 * - meta: small values such as the sync cursors and the list of feeds
 * - articles, bodies: the articles kept for offline reading
 */
interface Schema extends DBSchema {
  records: { key: [string, string]; value: SyncRecord }
  outbox: { key: number; value: Op }
  meta: { key: string; value: string | number }
  articles: { key: number; value: ArticleMeta }
  bodies: { key: number; value: string }
}

export type LocalDb = IDBPDatabase<Schema>

export function openLocalDb(name = 'void'): Promise<LocalDb> {
  return openDB<Schema>(name, 2, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('records', { keyPath: ['collection', 'id'] })
        db.createObjectStore('outbox', { autoIncrement: true })
        db.createObjectStore('meta')
      }
      if (oldVersion < 2) {
        db.createObjectStore('articles', { keyPath: 'id' })
        db.createObjectStore('bodies')
      }
    },
  })
}

export function readAllRecords(db: LocalDb): Promise<SyncRecord[]> {
  return db.getAll('records')
}

export function countOutbox(db: LocalDb): Promise<number> {
  return db.count('outbox')
}

/** Saves local writes: each record as it now stands, the writes to send, and the clock. */
export async function persistWrites(db: LocalDb, writes: { record: SyncRecord; op: Op }[], clock: Stamp): Promise<void> {
  const tx = db.transaction(['records', 'outbox', 'meta'], 'readwrite')
  for (const { record, op } of writes) {
    void tx.objectStore('records').put(record)
    void tx.objectStore('outbox').add(op)
  }
  void tx.objectStore('meta').put(clock, 'clock')
  await tx.done
}

export function persistWrite(db: LocalDb, record: SyncRecord, op: Op, clock: Stamp): Promise<void> {
  return persistWrites(db, [{ record, op }], clock)
}

/** Drops records from this device only. Nothing is sent to the server. */
export async function forgetRecords(db: LocalDb, collection: string, ids: string[]): Promise<void> {
  const tx = db.transaction('records', 'readwrite')
  for (const id of ids) void tx.store.delete([collection, id])
  await tx.done
}
