import type { SyncRequest, SyncResponse } from '../../shared/protocol.ts'
import { emptyRecord, mergeRecord, opsForRecord, type SyncRecord } from '../../shared/records.ts'
import { MAX_OPS_PER_REQUEST, SERVER_SCOPED } from '../../shared/schema.ts'
import type { LocalDb } from './localDb.ts'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** The server answered but will not take these writes. Retrying the same writes cannot help. */
export class SyncRefused extends Error {}

export type SyncOutcome = {
  /** Records the server sent, already merged into the local database. */
  remote: SyncRecord[]
  /** Local writes still waiting to be sent. */
  pending: number
  /** The server revision this device is now level with. */
  rev: number
  /** True when the server turned out to be a different database and this device started over. */
  reset: boolean
  /** True when another round is needed straight away. */
  more: boolean
}

/**
 * One exchange with the server: send waiting writes, receive what changed, merge it.
 * Uses only IndexedDB and fetch, so it runs the same in a page, a service worker and tests.
 * Throws if the server cannot be reached; nothing is lost, the writes stay queued.
 */
export async function syncOnce(db: LocalDb, fetchFn: Fetch): Promise<SyncOutcome> {
  const read = db.transaction(['outbox', 'meta'])
  const [keys, ops, epoch, cursor] = await Promise.all([
    read.objectStore('outbox').getAllKeys(undefined, MAX_OPS_PER_REQUEST),
    read.objectStore('outbox').getAll(undefined, MAX_OPS_PER_REQUEST),
    read.objectStore('meta').get('epoch'),
    read.objectStore('meta').get('cursor'),
  ])
  await read.done

  const request: SyncRequest = {
    epoch: typeof epoch === 'string' ? epoch : null,
    since: typeof cursor === 'number' ? cursor : 0,
    ops,
  }
  const res = await fetchFn('/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (res.status === 400) throw new SyncRefused(await res.text())
  if (!res.ok) throw new Error(`sync failed with status ${res.status}`)
  const response = (await res.json()) as SyncResponse

  const tx = db.transaction(['records', 'outbox', 'meta'], 'readwrite')
  const records = tx.objectStore('records')
  const outbox = tx.objectStore('outbox')
  const meta = tx.objectStore('meta')

  if (response.reset) {
    // The server is not the database we knew. Start from zero and queue everything we hold,
    // which includes any writes that were already waiting.
    await outbox.clear()
    for (const record of await records.getAll()) {
      if (SERVER_SCOPED.has(record.collection)) {
        // Its id pointed at a row in the old database; in the new one it would mean something else.
        void records.delete([record.collection, record.id])
        continue
      }
      for (const op of opsForRecord(record)) void outbox.add(op)
    }
    void meta.put(response.epoch, 'epoch')
    void meta.put(0, 'cursor')
    const pending = await outbox.count()
    await tx.done
    return { remote: [], pending, rev: 0, reset: true, more: true }
  }

  for (const key of keys) void outbox.delete(key)
  for (const remote of response.records) {
    const local = (await records.get([remote.collection, remote.id])) ?? emptyRecord(remote.collection, remote.id)
    const merged = mergeRecord(local, remote)
    if (merged.changed) void records.put(merged.record)
  }
  void meta.put(response.epoch, 'epoch')
  void meta.put(response.rev, 'cursor')
  const pending = await outbox.count()
  await tx.done
  return { remote: response.records, pending, rev: response.rev, reset: false, more: pending > 0 && keys.length === MAX_OPS_PER_REQUEST }
}

/** Syncs until nothing more is waiting. Returns everything the server sent along the way. */
export async function syncAll(db: LocalDb, fetchFn: Fetch): Promise<{ remote: SyncRecord[]; pending: number; rev: number; reset: boolean }> {
  const remote: SyncRecord[] = []
  let reset = false
  for (let round = 0; round < 50; round++) {
    const outcome = await syncOnce(db, fetchFn)
    remote.push(...outcome.remote)
    reset ||= outcome.reset
    if (!outcome.more) return { remote, pending: outcome.pending, rev: outcome.rev, reset }
  }
  throw new Error('sync did not settle')
}
