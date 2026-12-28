import type { Stamp } from './hlc.ts'

export type FieldValue = string | number | boolean | null
export type Fields = Record<string, FieldValue>

/** One synced thing (a list, a todo, a setting), with the stamp of each field's last write. */
export type SyncRecord = {
  collection: string
  id: string
  data: Fields
  stamps: Record<string, Stamp>
  deleted: boolean
}

/** One write: set some fields of a record, or delete it. */
export type Op = {
  collection: string
  id: string
  ts: Stamp
  fields?: Fields
  deleted?: true
}

export function emptyRecord(collection: string, id: string): SyncRecord {
  return { collection, id, data: {}, stamps: {}, deleted: false }
}

/**
 * Applies a write. For each field the later stamp wins. A delete always wins and is
 * permanent: edits that arrive afterwards are kept in the data but the record stays deleted.
 */
export function applyOp(record: SyncRecord, op: Op): { record: SyncRecord; changed: boolean } {
  let changed = false
  const data = { ...record.data }
  const stamps = { ...record.stamps }
  for (const [field, value] of Object.entries(op.fields ?? {})) {
    const current = stamps[field]
    if (current === undefined || op.ts > current) {
      data[field] = value
      stamps[field] = op.ts
      changed = true
    }
  }
  const deleted = record.deleted || op.deleted === true
  if (deleted !== record.deleted) changed = true
  return changed ? { record: { ...record, data, stamps, deleted }, changed } : { record, changed }
}

/** Merges another copy of the same record into `mine`, field by field. */
export function mergeRecord(mine: SyncRecord, theirs: SyncRecord): { record: SyncRecord; changed: boolean } {
  let changed = false
  const data = { ...mine.data }
  const stamps = { ...mine.stamps }
  for (const [field, stamp] of Object.entries(theirs.stamps)) {
    const current = stamps[field]
    if (current === undefined || stamp > current) {
      data[field] = theirs.data[field] ?? null
      stamps[field] = stamp
      changed = true
    }
  }
  const deleted = mine.deleted || theirs.deleted
  if (deleted !== mine.deleted) changed = true
  return changed ? { record: { ...mine, data, stamps, deleted }, changed } : { record: mine, changed }
}

/** The writes that rebuild a record from nothing, used to re-send everything after a server reset. */
export function opsForRecord(record: SyncRecord): Op[] {
  const byStamp = new Map<Stamp, Fields>()
  for (const [field, stamp] of Object.entries(record.stamps)) {
    const fields = byStamp.get(stamp) ?? {}
    fields[field] = record.data[field] ?? null
    byStamp.set(stamp, fields)
  }
  const ops: Op[] = [...byStamp].map(([ts, fields]) => ({ collection: record.collection, id: record.id, ts, fields }))
  if (record.deleted) {
    const latest = [...byStamp.keys()].sort().at(-1)
    if (latest) ops.push({ collection: record.collection, id: record.id, ts: latest, deleted: true })
  }
  return ops
}
