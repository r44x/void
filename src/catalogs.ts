import { useMemo } from 'react'
import { CATALOGS, type CatalogId } from '../shared/catalogs.ts'
import type { SyncRecord } from '../shared/records.ts'
import { byPosition, planMove, positionAtEnd } from './order.ts'
import { getCollection, newId, useCollection, write, writeMany, type Change } from './sync/store.ts'

/**
 * The catalogues among the sub views of Lists (Hardware, Games, Gym, Recipes): each holds entries, and each
 * entry rows of two texts. An entry's name carries whatever else is to be said of it as a whole.
 */
export type Entry = { id: string; name: string; note: string; position: string }
/** One row of an entry. Either text may be empty, never both. */
export type Row = { id: string; entryId: string; label: string; detail: string; position: string }
export type NewRow = { label: string; detail: string }
/** The user's own order, set by dragging, or by name. */
export type Order = 'own' | 'name'

export const MAX_ENTRY_NAME = 120
export const MAX_LABEL = 80

const alphabet = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// As with lists, a record can arrive half-formed, and is then skipped rather than shown broken.

function toEntries(records: SyncRecord[]): Entry[] {
  const entries: Entry[] = []
  for (const { id, data } of records) {
    if (typeof data.name === 'string' && typeof data.position === 'string') {
      entries.push({ id, name: data.name, note: typeof data.note === 'string' ? data.note : '', position: data.position })
    }
  }
  return entries.sort(byPosition)
}

function toRows(catalog: CatalogId, records: SyncRecord[]): Row[] {
  const { parent, detail } = CATALOGS[catalog]
  const rows: Row[] = []
  for (const { id, data } of records) {
    const entryId = data[parent]
    if (typeof entryId === 'string' && typeof data.position === 'string') {
      const label = typeof data.label === 'string' ? data.label : ''
      const text = data[detail]
      if (label || text) rows.push({ id, entryId, label, detail: typeof text === 'string' ? text : '', position: data.position })
    }
  }
  return rows.sort(byPosition)
}

const currentEntries = (catalog: CatalogId) => toEntries(getCollection(CATALOGS[catalog].entries))
const currentRows = (catalog: CatalogId, entryId: string) => toRows(catalog, getCollection(CATALOGS[catalog].rows)).filter((row) => row.entryId === entryId)

/** The entries of a catalogue, in the order it shows them in. */
export function useEntries(catalog: CatalogId, order: Order): Entry[] {
  const records = useCollection(CATALOGS[catalog].entries)
  return useMemo(() => {
    const entries = toEntries(records)
    return order === 'name' ? entries.sort((a, b) => alphabet.compare(a.name, b.name) || byPosition(a, b)) : entries
  }, [records, order])
}

/** Every entry's rows, in order, keyed by entry id. */
export function useRowsByEntry(catalog: CatalogId, order: Order): Map<string, Row[]> {
  const records = useCollection(CATALOGS[catalog].rows)
  return useMemo(() => {
    const rows = toRows(catalog, records)
    if (order === 'name') rows.sort((a, b) => alphabet.compare(a.label, b.label) || byPosition(a, b))
    const byEntry = new Map<string, Row[]>()
    for (const row of rows) {
      const own = byEntry.get(row.entryId)
      if (own) own.push(row)
      else byEntry.set(row.entryId, [row])
    }
    return byEntry
  }, [catalog, records, order])
}

/** The labels in use, the most used first: what to offer while a new one is typed. */
export function knownLabels(rowsByEntry: Map<string, Row[]>): string[] {
  const counts = new Map<string, number>()
  for (const rows of rowsByEntry.values()) {
    for (const { label } of rows) if (label) counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([label]) => label)
}

function rowChanges(catalog: CatalogId, entryId: string, rows: NewRow[], after: { id: string; position: string }[]): Change[] {
  const { rows: collection, parent, detail } = CATALOGS[catalog]
  return rows.map((row) => {
    const id = newId()
    const position = positionAtEnd(after)
    after.push({ id, position })
    return { collection, id, fields: { [parent]: entryId, label: row.label, [detail]: row.detail, position } }
  })
}

/** A new entry at the end, with rows and a note if it comes with them. Gives back its id. */
export function createEntry(catalog: CatalogId, name: string, rows: NewRow[] = [], note = ''): string {
  const id = newId()
  const fields = { name, position: positionAtEnd(currentEntries(catalog)), ...(note ? { note } : {}) }
  writeMany([{ collection: CATALOGS[catalog].entries, id, fields }, ...rowChanges(catalog, id, rows, [])])
  return id
}

export function renameEntry(catalog: CatalogId, id: string, name: string): void {
  write(CATALOGS[catalog].entries, id, { fields: { name } })
}

/** An empty note takes the note away. */
export function setEntryNote(catalog: CatalogId, id: string, note: string): void {
  write(CATALOGS[catalog].entries, id, { fields: { note } })
}

export function deleteEntry(catalog: CatalogId, id: string): void {
  const { entries, rows } = CATALOGS[catalog]
  writeMany([...currentRows(catalog, id).map((row): Change => ({ collection: rows, id: row.id, deleted: true })), { collection: entries, id, deleted: true }])
}

export function moveEntry(catalog: CatalogId, id: string, toIndex: number): void {
  for (const change of planMove(currentEntries(catalog), id, toIndex)) write(CATALOGS[catalog].entries, change.id, { fields: { position: change.position } })
}

/** Adds rows at the end of an entry, in the order given. */
export function addRows(catalog: CatalogId, entryId: string, rows: NewRow[]): void {
  writeMany(rowChanges(catalog, entryId, rows, currentRows(catalog, entryId).map(({ id, position }) => ({ id, position }))))
}

export function setRow(catalog: CatalogId, id: string, row: NewRow): void {
  write(CATALOGS[catalog].rows, id, { fields: { label: row.label, [CATALOGS[catalog].detail]: row.detail } })
}

export function deleteRow(catalog: CatalogId, id: string): void {
  write(CATALOGS[catalog].rows, id, { deleted: true })
}

export function moveRow(catalog: CatalogId, entryId: string, id: string, toIndex: number): void {
  for (const change of planMove(currentRows(catalog, entryId), id, toIndex)) write(CATALOGS[catalog].rows, change.id, { fields: { position: change.position } })
}
