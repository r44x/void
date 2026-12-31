import { SYNC_VERSION, type SyncRequest, type SyncResponse } from '../../shared/protocol.ts'
import { emptyRecord, mergeRecord, opsForRecord, type Op, type SyncRecord } from '../../shared/records.ts'
import { MAX_OPS_PER_REQUEST, MAX_REQUEST_BYTES, SERVER_SCOPED } from '../../shared/schema.ts'
import type { LocalDb } from './localDb.ts'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** The server answered but will not take the request at all. Retrying the same request cannot help. */
export class SyncRefused extends Error {}

/*
 * Writes the server would not apply, each with the reason it gave. They stay in the outbox, so nothing
 * is thrown away, but are left out of later requests: the answer would be the same. They are kept in
 * memory only, so each is tried once more whenever VOID is opened, by when the server may have been
 * updated to an app that knows them.
 */
const parkedBy = new WeakMap<LocalDb, Map<number, string>>()

function parkedOf(db: LocalDb): Map<number, string> {
  let parked = parkedBy.get(db)
  if (!parked) parkedBy.set(db, (parked = new Map()))
  return parked
}

/** Gives up on the writes the server refused: they are removed from the outbox for good. Returns how many. */
export async function dropRefused(db: LocalDb): Promise<number> {
  const parked = parkedOf(db)
  const tx = db.transaction('outbox', 'readwrite')
  for (const key of parked.keys()) void tx.store.delete(key)
  await tx.done
  const dropped = parked.size
  parked.clear()
  return dropped
}

const encoder = new TextEncoder()
const key = (item: { collection: string; id: string }) => `${item.collection}/${item.id}`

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
  /** How many waiting writes the server has refused, and the reason it gave for one of them. */
  refused: number
  refusedWhy: string | null
}

/**
 * One exchange with the server: send waiting writes, receive what changed, merge it.
 * Uses only IndexedDB and fetch, so it runs the same in a page, a service worker and tests.
 * Throws if the server cannot be reached; nothing is lost, the writes stay queued.
 */
export async function syncOnce(db: LocalDb, fetchFn: Fetch): Promise<SyncOutcome> {
  const parked = parkedOf(db)
  // One more than a request takes, past the ones left out, shows whether more are waiting behind it.
  const reach = MAX_OPS_PER_REQUEST + parked.size + 1
  const read = db.transaction(['outbox', 'meta'])
  const [waitingKeys, waitingOps, epoch, cursor] = await Promise.all([
    read.objectStore('outbox').getAllKeys(undefined, reach),
    read.objectStore('outbox').getAll(undefined, reach),
    read.objectStore('meta').get('epoch'),
    read.objectStore('meta').get('cursor'),
  ])
  await read.done
  // A refused write that is no longer waiting was dropped, here or in another tab.
  if (waitingKeys.length < reach) {
    for (const parkedKey of parked.keys()) if (!waitingKeys.includes(parkedKey)) parked.delete(parkedKey)
  }

  // As many writes as fit in one request, by count and by size. Always at least one, or nothing would ever go.
  const keys: number[] = []
  const ops: Op[] = []
  let bytes = 0
  let more = false
  for (const [index, op] of waitingOps.entries()) {
    if (parked.has(waitingKeys[index]!)) continue
    const size = encoder.encode(JSON.stringify(op)).length + 1
    if (ops.length === MAX_OPS_PER_REQUEST || (ops.length > 0 && bytes + size > MAX_REQUEST_BYTES)) {
      more = true
      break
    }
    keys.push(waitingKeys[index]!)
    ops.push(op)
    bytes += size
  }

  const request: SyncRequest = {
    v: SYNC_VERSION,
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
    // The server is not the database we knew, so this device starts from zero.
    //
    // Usually it queues everything it holds, which includes any writes that were already waiting: the
    // server may have lost it all. But if a backup was put back (`discard`), sending everything would
    // undo that: a list deleted by mistake would be deleted again. Then the server's copy takes the place
    // of this one. Only what was changed here and never sent is kept, and sent whole, since the backup
    // may not have that record at all.
    const unsent = new Set(response.discard ? (await outbox.getAll()).map(key) : [])
    await outbox.clear()
    parked.clear()
    for (const record of await records.getAll()) {
      // A mark's id pointed at an article in the old database; in the new one it would mean something else.
      if (SERVER_SCOPED.has(record.collection) || (response.discard && !unsent.has(key(record)))) {
        void records.delete([record.collection, record.id])
        continue
      }
      for (const op of opsForRecord(record)) void outbox.add(op)
    }
    void meta.put(response.epoch, 'epoch')
    void meta.put(0, 'cursor')
    const pending = await outbox.count()
    await tx.done
    return { remote: [], pending, rev: 0, reset: true, more: true, refused: 0, refusedWhy: null }
  }

  // What the server applied is done with. What it refused stays, set aside.
  const refusedAt = new Map((response.refused ?? []).map(({ index, reason }) => [index, reason]))
  for (const [index, sent] of keys.entries()) {
    const reason = refusedAt.get(index)
    if (reason === undefined) void outbox.delete(sent)
    else parked.set(sent, reason)
  }
  for (const remote of response.records) {
    const local = (await records.get([remote.collection, remote.id])) ?? emptyRecord(remote.collection, remote.id)
    const merged = mergeRecord(local, remote)
    if (merged.changed) void records.put(merged.record)
  }
  void meta.put(response.epoch, 'epoch')
  void meta.put(response.rev, 'cursor')
  const pending = await outbox.count()
  await tx.done
  const refusedWhy = parked.values().next().value ?? null
  return { remote: response.records, pending, rev: response.rev, reset: false, more, refused: parked.size, refusedWhy }
}

/** Syncs until nothing more is waiting. Returns everything the server sent along the way. */
export async function syncAll(db: LocalDb, fetchFn: Fetch): Promise<Omit<SyncOutcome, 'more'>> {
  const remote: SyncRecord[] = []
  let reset = false
  for (let round = 0; round < 50; round++) {
    const outcome = await syncOnce(db, fetchFn)
    remote.push(...outcome.remote)
    reset ||= outcome.reset
    if (!outcome.more) return { remote, pending: outcome.pending, rev: outcome.rev, reset, refused: outcome.refused, refusedWhy: outcome.refusedWhy }
  }
  throw new Error('sync did not settle')
}
