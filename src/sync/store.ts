import { useSyncExternalStore } from 'react'
import { Clock } from '../../shared/hlc.ts'
import { applyOp, emptyRecord, mergeRecord, type Fields, type Op, type SyncRecord } from '../../shared/records.ts'
import { dropRefused as dropRefusedWrites, SyncRefused, syncAll, type Fetch } from './engine.ts'
import { countOutbox, forgetRecords, openLocalDb, persistWrites, readAllRecords, type LocalDb } from './localDb.ts'

/**
 * The page's live copy of the synced data, and the loop that keeps it level with the server.
 *
 * Every screen reads from memory, so nothing on screen waits for the disk or the network.
 * A write changes memory at once, is saved to the device in the background, and is queued
 * for the server. Changes from the server, other tabs and the service worker are merged in
 * with the same rules as everywhere else (shared/records.ts).
 */

/** 'unsaved': a change is on screen but could not be saved on this device, so closing VOID now would lose it. */
export type SyncState = 'synced' | 'syncing' | 'unreachable' | 'refused' | 'unsaved'
export type SyncStatus = {
  state: SyncState
  /** Local writes not yet confirmed by the server. */
  pending: number
  /** When this device last finished a sync, as an ISO time. */
  lastSyncedAt: string | null
  /** How many of the waiting writes the server has refused, and the reason it gave for one of them. */
  refused: number
  refusedWhy: string | null
}

export const SYNC_TAG = 'void-sync'
export const CHANNEL = 'void'
const LOCK = 'void-sync'
const LAST_SYNC_KEY = 'void.lastSyncedAt'
const RETRY_AFTER_MS = [2_000, 5_000, 15_000, 30_000, 60_000]
const POLL_EVERY_MS = 60_000
const WRITE_SETTLE_MS = 120

const key = (collection: string, id: string) => `${collection}/${id}`

let db: LocalDb
let clock: Clock
const records = new Map<string, SyncRecord>()
const listeners = new Set<() => void>()
/** Live, non-deleted records per collection. Rebuilt lazily after each change. */
let snapshot: Map<string, SyncRecord[]> | null = null
let status: SyncStatus = { state: 'syncing', pending: 0, lastSyncedAt: localStorage.getItem(LAST_SYNC_KEY), refused: 0, refusedWhy: null }
let channel: BroadcastChannel | null = null

function emit() {
  snapshot = null
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Lets code outside the screens hear of every change to the data or to the state of syncing. Returns how to stop. */
export function onStoreChange(listener: () => void): () => void {
  return subscribe(listener)
}

function setStatus(next: Partial<SyncStatus>) {
  status = { ...status, ...next }
  for (const listener of listeners) listener()
}

function getSnapshot(): Map<string, SyncRecord[]> {
  if (!snapshot) {
    snapshot = new Map()
    for (const record of records.values()) {
      if (record.deleted) continue
      const list = snapshot.get(record.collection)
      if (list) list.push(record)
      else snapshot.set(record.collection, [record])
    }
  }
  return snapshot
}

const NONE: SyncRecord[] = []

/** The live records of one collection. The array is stable until the data changes. */
export function useCollection(collection: string): SyncRecord[] {
  return useSyncExternalStore(subscribe, () => getSnapshot().get(collection) ?? NONE)
}

export function getCollection(collection: string): SyncRecord[] {
  return getSnapshot().get(collection) ?? NONE
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribe, () => status)
}

/** Merges records from elsewhere into memory. Returns true if anything on screen may change. */
function mergeIntoMemory(incoming: SyncRecord[]): boolean {
  let changed = false
  for (const theirs of incoming) {
    for (const stamp of Object.values(theirs.stamps)) clock.observe(stamp)
    const k = key(theirs.collection, theirs.id)
    const merged = mergeRecord(records.get(k) ?? emptyRecord(theirs.collection, theirs.id), theirs)
    if (merged.changed) {
      records.set(k, merged.record)
      changed = true
    }
  }
  return changed
}

export type Change = { collection: string; id: string; fields?: Fields; deleted?: true }

/** Makes local writes together. The screen updates once, at once; saving and syncing follow. */
export function writeMany(changes: Change[]): void {
  const writes: { record: SyncRecord; op: Op }[] = []
  for (const { collection, id, ...change } of changes) {
    const op: Op = { collection, id, ts: clock.next(), ...change }
    const k = key(collection, id)
    const { record, changed } = applyOp(records.get(k) ?? emptyRecord(collection, id), op)
    if (!changed) continue
    records.set(k, record)
    writes.push({ record, op })
  }
  if (writes.length === 0) return
  status = { ...status, pending: status.pending + writes.length }
  emit()
  void save(writes).then((saved) => {
    if (!saved) return setStatus({ state: 'unsaved' })
    channel?.postMessage('changed')
    scheduleSync(WRITE_SETTLE_MS)
  })
}

type Write = { record: SyncRecord; op: Op }

/** Writes that are on screen but could not be saved on this device. They are tried again with every later write and sync. */
let unsaved: Write[] = []
let saving: Promise<unknown> = Promise.resolve()

/**
 * Saves writes on the device, one batch after another, along with any that failed before.
 * Resolves to false if they could not be saved: the device's storage is full, or the browser
 * has closed it behind our back. For the second, a fresh connection is tried once.
 */
function save(writes: Write[]): Promise<boolean> {
  const run = saving.then(async () => {
    // What failed before is saved as the record stands now, not as it stood then.
    const batch = [...unsaved.map(({ record, op }) => ({ record: records.get(key(record.collection, record.id)) ?? record, op })), ...writes]
    if (batch.length === 0) return true
    try {
      await persistWrites(db, batch, clock.last)
    } catch (error) {
      try {
        const fresh = await openLocalDb()
        await persistWrites(fresh, batch, clock.last)
        db = fresh
      } catch {
        console.error('VOID could not save a change on this device', error)
        unsaved = batch
        return false
      }
    }
    unsaved = []
    return true
  })
  saving = run
  return run
}

/** What is not saved here is the first thing to say, whatever the server's state. */
const stateNow = (state: SyncState): SyncState => (unsaved.length > 0 ? 'unsaved' : state)

/** Makes one local write. */
export function write(collection: string, id: string, change: { fields?: Fields; deleted?: true }): void {
  writeMany([{ collection, id, ...change }])
}

/** Drops records from this device's copy without telling the server, to keep the copy small. */
export function forget(collection: string, ids: string[]): void {
  if (ids.length === 0) return
  for (const id of ids) records.delete(key(collection, id))
  emit()
  void forgetRecords(db, collection, ids)
}

// --- the sync loop -------------------------------------------------------

const fetchFn: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })

let running = false
let runAgain = false
let failures = 0
let timer: ReturnType<typeof setTimeout> | undefined
let serverRev = -1

function scheduleSync(delayMs: number) {
  clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), delayMs)
}

function withLock<T>(task: () => Promise<T>): Promise<T> {
  // Web Locks keep this tab, other tabs and the service worker from syncing at the same time.
  return navigator.locks ? navigator.locks.request(LOCK, task) : task()
}

export async function syncNow(): Promise<void> {
  if (running) {
    runAgain = true
    return
  }
  running = true
  clearTimeout(timer)
  if (status.state !== 'synced' && status.state !== 'unsaved') setStatus({ state: 'syncing' })
  try {
    // Writes that could not be saved before may be saved now, and can then be sent.
    if (unsaved.length > 0) await save([])
    do {
      runAgain = false
      const { remote, pending, rev, reset, refused, refusedWhy } = await withLock(() => syncAll(db, fetchFn))
      serverRev = rev
      if (reset) await reloadFromDevice()
      const changed = mergeIntoMemory(remote) || reset
      status = { ...status, pending: pending + unsaved.length, refused, refusedWhy }
      if (changed) {
        emit()
        // Another tab must drop what it holds after a reset, not merely add to it.
        channel?.postMessage(reset ? 'reset' : 'changed')
      }
    } while (runAgain)
    failures = 0
    const lastSyncedAt = new Date().toISOString()
    localStorage.setItem(LAST_SYNC_KEY, lastSyncedAt)
    // Everything else went through, but the writes the server would not take are still to be dealt with.
    setStatus({ state: stateNow(status.refused > 0 ? 'refused' : 'synced'), lastSyncedAt })
  } catch (error) {
    setStatus({ state: stateNow(error instanceof SyncRefused ? 'refused' : 'unreachable') })
    if (error instanceof SyncRefused) console.error('VOID sync was refused by the server', error)
    void askForBackgroundSync()
    if (document.visibilityState === 'visible') {
      scheduleSync(RETRY_AFTER_MS[Math.min(failures, RETRY_AFTER_MS.length - 1)]!)
      failures++
    }
  } finally {
    running = false
  }
}

/** Gives up on the writes the server refused. This device keeps what they changed; the server and other devices never get it. */
export async function dropRefused(): Promise<void> {
  await withLock(() => dropRefusedWrites(db))
  setStatus({ refused: 0, refusedWhy: null, pending: (await countOutbox(db)) + unsaved.length })
  void syncNow()
}

/** Asks the browser to wake the service worker when the network returns, even if VOID is closed. */
async function askForBackgroundSync() {
  try {
    const registration = await navigator.serviceWorker?.ready
    await (registration as (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined)?.sync?.register(SYNC_TAG)
  } catch {
    // Not supported or not allowed here. Syncing when VOID is next opened still works.
  }
}

// --- live updates from the server ----------------------------------------

let events: EventSource | null = null
const eventHandlers = new Map<string, (data: string) => void>([
  ['rev', (data) => {
    if (Number(data) !== serverRev) void syncNow()
  }],
])

/** Lets another part of the app hear a named event from the server's live stream. */
export function onServerEvent(name: string, handler: (data: string) => void): void {
  eventHandlers.set(name, handler)
}

const RECONNECT_AFTER_MS = [5_000, 15_000, 60_000]
let reconnects = 0
let reconnectTimer: ReturnType<typeof setTimeout> | undefined

function connectEvents() {
  clearTimeout(reconnectTimer)
  if (events || document.visibilityState !== 'visible') return
  const stream = new EventSource('/api/events')
  events = stream
  for (const name of ['rev', 'articles']) {
    stream.addEventListener(name, (event) => eventHandlers.get(name)?.((event as MessageEvent<string>).data))
  }
  stream.addEventListener('open', () => (reconnects = 0))
  // A dropped connection is taken up again by the browser. But an answer that is not a stream at all
  // (the proxy saying "bad gateway" while the server restarts) closes it for good, so then it is opened anew.
  stream.addEventListener('error', () => {
    if (stream.readyState !== EventSource.CLOSED || events !== stream) return
    events = null
    reconnectTimer = setTimeout(connectEvents, RECONNECT_AFTER_MS[Math.min(reconnects, RECONNECT_AFTER_MS.length - 1)]!)
    reconnects++
  })
}

function disconnectEvents() {
  clearTimeout(reconnectTimer)
  events?.close()
  events = null
}

// --- start-up -------------------------------------------------------------

function randomId(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

/** A new record id. Works on plain http too, where crypto.randomUUID is not available. */
export function newId(): string {
  return randomId(20)
}

/** Throws away what is in memory and reads the device's copy afresh. */
async function reloadFromDevice() {
  records.clear()
  await loadFromDevice()
  emit()
}

async function loadFromDevice() {
  const [all, waiting] = await Promise.all([readAllRecords(db), countOutbox(db)])
  const pending = waiting + unsaved.length
  const changed = mergeIntoMemory(all)
  if (changed || pending !== status.pending) {
    status = { ...status, pending }
    emit()
  }
}

/** Loads the device's copy into memory and starts syncing. Resolves when the screen can render. */
export async function startStore(): Promise<LocalDb> {
  db = await openLocalDb()
  let device = await db.get('meta', 'device')
  if (typeof device !== 'string') {
    device = randomId(8)
    await db.put('meta', device, 'device')
  }
  const saved = await db.get('meta', 'clock')
  // Each page load gets its own suffix, so two tabs can never issue the same stamp.
  clock = new Clock(device + randomId(4), Date.now, typeof saved === 'string' ? saved : undefined)
  await loadFromDevice()

  if ('BroadcastChannel' in globalThis) {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = (event) => {
      if (event.data === 'reset') void reloadFromDevice()
      else if (event.data === 'changed') void loadFromDevice()
    }
  }
  addEventListener('online', () => void syncNow())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      connectEvents()
      void syncNow()
    } else {
      disconnectEvents()
    }
  })
  setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow()
  }, POLL_EVERY_MS)
  connectEvents()
  void syncNow()
  // Asks the browser not to clear VOID's storage when the device runs short of space: it holds
  // changes made offline that the server has not seen yet. An installed app is normally granted this.
  void navigator.storage?.persist?.().catch(() => {})
  return db
}
