import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Stamp } from '../../shared/hlc.ts'
import type { Op, SyncRecord } from '../../shared/records.ts'

/**
 * The copy of VOID's data kept on this device (IndexedDB).
 * - records: every synced record, as last known here
 * - outbox: local writes the server has not confirmed yet, oldest first
 * - meta: small values such as the sync cursor
 */
interface Schema extends DBSchema {
  records: { key: [string, string]; value: SyncRecord }
  outbox: { key: number; value: Op }
  meta: { key: string; value: string | number }
}

export type LocalDb = IDBPDatabase<Schema>

export function openLocalDb(name = 'void'): Promise<LocalDb> {
  return openDB<Schema>(name, 1, {
    upgrade(db) {
      db.createObjectStore('records', { keyPath: ['collection', 'id'] })
      db.createObjectStore('outbox', { autoIncrement: true })
      db.createObjectStore('meta')
    },
  })
}

export function readAllRecords(db: LocalDb): Promise<SyncRecord[]> {
  return db.getAll('records')
}

export function countOutbox(db: LocalDb): Promise<number> {
  return db.count('outbox')
}

/** Saves a local write: the record as it now stands, the write to send, and the clock. */
export async function persistWrite(db: LocalDb, record: SyncRecord, op: Op, clock: Stamp): Promise<void> {
  const tx = db.transaction(['records', 'outbox', 'meta'], 'readwrite')
  void tx.objectStore('records').put(record)
  void tx.objectStore('outbox').add(op)
  void tx.objectStore('meta').put(clock, 'clock')
  await tx.done
}
