import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Stamp } from '../../shared/hlc.ts'
import type { ArticleInfo } from '../../shared/protocol.ts'
import type { Op, SyncRecord } from '../../shared/records.ts'
import { RETIRED } from '../../shared/schema.ts'

/** What the lists need to know about an article. The body is kept apart so lists load fast. */
export type ArticleMeta = Omit<ArticleInfo, 'html'>

/**
 * The copy of VOID's data kept on this device (IndexedDB).
 * - records: every synced record (todos, places, read and saved marks), as last known here
 * - outbox: local writes the server has not confirmed yet, oldest first
 * - meta: small values such as the sync cursors and the list of feeds; also, under keys of their own,
 *   what another app shared to VOID and Vision has not taken in yet (see vision/inbox.ts)
 * - articles, bodies: the articles kept for offline reading
 */
interface Schema extends DBSchema {
  records: { key: [string, string]; value: SyncRecord }
  outbox: { key: number; value: Op }
  meta: { key: string; value: string | number | Shared }
  articles: { key: number; value: ArticleMeta }
  bodies: { key: number; value: string }
}

/** Something another app shared to VOID: words (a title, text, an address, any of them), or a file. */
export type Shared = { at: number; words?: { title?: string; text?: string; url?: string }; file?: Blob; name?: string }

export type LocalDb = IDBPDatabase<Schema>

export async function openLocalDb(name = 'void'): Promise<LocalDb> {
  const db = await openDatabase(name)
  await clearRetired(db)
  return db
}

/**
 * Deletes what a removed feature left on this device (see RETIRED): its records, and its writes still
 * waiting to be sent, which the server would only refuse. Done at every opening, since it costs next
 * to nothing and a tab still running the old app may have written more since the last one.
 */
async function clearRetired(db: LocalDb): Promise<void> {
  const retired = (item: { collection: string; id: string }) =>
    RETIRED.collections.some((collection) => collection === item.collection) || RETIRED.records.some(([collection, id]) => collection === item.collection && id === item.id)
  const tx = db.transaction(['records', 'outbox'], 'readwrite')
  for (const collection of RETIRED.collections) void tx.objectStore('records').delete(IDBKeyRange.bound([collection, ''], [collection, '\uffff']))
  for (const [collection, id] of RETIRED.records) void tx.objectStore('records').delete([collection, id])
  for (let cursor = await tx.objectStore('outbox').openCursor(); cursor; cursor = await cursor.continue()) {
    if (retired(cursor.value)) void cursor.delete()
  }
  await tx.done
}

function openDatabase(name: string): Promise<LocalDb> {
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
