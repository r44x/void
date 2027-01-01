import { useMemo } from 'react'
import { CATALOGS, CLIP_ROWS, COUNTED_ROWS, countOf, ENTRY_COLLECTIONS, flagOf, iconOf, RECIPE_STEPS, type CatalogId, type Flag } from '../shared/catalogs.ts'
import type { SyncRecord } from '../shared/records.ts'
import { byPosition, planMove, positionAtEnd } from '../shared/order.ts'
import { getCollection, newId, useCollection, write, writeMany, type Change } from './sync/store.ts'

/**
 * The catalogues among the sub views of Lists (Hardware, Games, Gym, Recipes): each holds entries, and each
 * entry rows of two texts. An entry's name carries whatever else is to be said of it as a whole.
 */
/** An entry's icon is a character (`icon`) or a picture the server keeps (`file`, with its small copy); both empty: none. */
export type Entry = { id: string; name: string; note: string; position: string; icon: string; file: string; small: string }
/** A row's clip: the file the server keeps, its small picture if any, its size where known, and whether it moves as a picture or plays as a video. */
export type RowClip = { file: string; small: string; w: number; h: number; clip: 'image' | 'video' }
/**
 * One row of an entry. Either text may be empty, never both. A row without a clip has an empty `file`.
 * `count` and `flag` are for the catalogues whose rows are counted (the wardrobe); elsewhere they are 1 and nothing.
 */
export type Row = {
  id: string
  entryId: string
  label: string
  detail: string
  position: string
  file: string
  small: string
  w: number
  h: number
  clip: '' | 'image' | 'video'
  count: number
  flag: Flag | ''
}
export type NewRow = { label: string; detail: string; count?: number; flag?: string }

/** Whether a catalogue's rows are counted and may be flagged. */
export const isCounted = (catalog: CatalogId) => COUNTED_ROWS.includes(CATALOGS[catalog].rows)

/** What a counted row keeps besides its two texts. Nothing for the rows of any other catalogue. */
function countedFields(catalog: CatalogId, row: NewRow): Record<string, string | number> {
  return isCounted(catalog) ? { count: countOf(row.count), flag: flagOf(row.flag) } : {}
}
/** A step of a recipe: what is done, and the first and last row it is done to (none for a step said before the rows). */
export type Step = { id: string; entryId: string; text: string; from: string; to: string; position: string }
/** A step of an entry that is being made with its rows: `from` and `to` count those rows from 0. */
export type NewStep = { text: string; from: number | null; to: number | null }
/** The user's own order, set by dragging, or by name. */
export type Order = 'own' | 'name'

export { FLAG_WORDS, FLAGS, MAX_COUNT, MAX_ENTRY_NAME, MAX_LABEL, type Flag } from '../shared/catalogs.ts'

const alphabet = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// As with lists, a record can arrive half-formed, and is then skipped rather than shown broken.

function toEntries(records: SyncRecord[]): Entry[] {
  const entries: Entry[] = []
  for (const { id, data } of records) {
    if (typeof data.name === 'string' && typeof data.position === 'string') {
      const file = typeof data.file === 'string' ? data.file : ''
      entries.push({
        id,
        name: data.name,
        note: typeof data.note === 'string' ? data.note : '',
        position: data.position,
        icon: file ? '' : iconOf(data.icon),
        file,
        small: file && typeof data.small === 'string' ? data.small : '',
      })
    }
  }
  return entries.sort(byPosition)
}

function toRows(catalog: CatalogId, records: SyncRecord[]): Row[] {
  const { parent, detail } = CATALOGS[catalog]
  const counted = isCounted(catalog)
  const rows: Row[] = []
  for (const { id, data } of records) {
    const entryId = data[parent]
    if (typeof entryId === 'string' && typeof data.position === 'string') {
      const label = typeof data.label === 'string' ? data.label : ''
      const text = data[detail]
      const file = typeof data.file === 'string' ? data.file : ''
      const size = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)
      if (label || text) {
        rows.push({
          id,
          entryId,
          label,
          detail: typeof text === 'string' ? text : '',
          position: data.position,
          file,
          small: file && typeof data.small === 'string' ? data.small : '',
          w: size(data.w),
          h: size(data.h),
          clip: !file ? '' : data.clip === 'video' ? 'video' : 'image',
          count: counted ? countOf(data.count) : 1,
          flag: counted ? flagOf(data.flag) : '',
        })
      }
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

function toSteps(records: SyncRecord[]): Step[] {
  const steps: Step[] = []
  for (const { id, data } of records) {
    if (typeof data.parentId === 'string' && typeof data.text === 'string' && data.text && typeof data.position === 'string') {
      const end = (value: unknown) => (typeof value === 'string' ? value : '')
      steps.push({ id, entryId: data.parentId, text: data.text, from: end(data.from), to: end(data.to), position: data.position })
    }
  }
  return steps.sort(byPosition)
}

const currentSteps = (entryId: string) => toSteps(getCollection(RECIPE_STEPS)).filter((step) => step.entryId === entryId)

/** Every recipe's steps, in the order they were given, keyed by recipe id. */
export function useStepsByEntry(): Map<string, Step[]> {
  const records = useCollection(RECIPE_STEPS)
  return useMemo(() => {
    const byEntry = new Map<string, Step[]>()
    for (const step of toSteps(records)) {
      const own = byEntry.get(step.entryId)
      if (own) own.push(step)
      else byEntry.set(step.entryId, [step])
    }
    return byEntry
  }, [records])
}

export function addStep(entryId: string, step: { text: string; from: string; to: string }): void {
  write(RECIPE_STEPS, newId(), { fields: { parentId: entryId, ...step, position: positionAtEnd(currentSteps(entryId)) } })
}

export function setStep(id: string, step: { text: string; from: string; to: string }): void {
  write(RECIPE_STEPS, id, { fields: step })
}

export function deleteStep(id: string): void {
  write(RECIPE_STEPS, id, { deleted: true })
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
    return { collection, id, fields: { [parent]: entryId, label: row.label, [detail]: row.detail, position, ...countedFields(catalog, row) } }
  })
}

/** A new entry at the end, with rows, a note and steps if it comes with them. Gives back its id. */
export function createEntry(catalog: CatalogId, name: string, rows: NewRow[] = [], note = '', steps: NewStep[] = []): string {
  const id = newId()
  const fields = { name, position: positionAtEnd(currentEntries(catalog)), ...(note ? { note } : {}) }
  const made = rowChanges(catalog, id, rows, [])
  const after: { id: string; position: string }[] = []
  const stepChanges = steps.map((step): Change => {
    const stepId = newId()
    const position = positionAtEnd(after)
    after.push({ id: stepId, position })
    const end = (at: number | null) => (at === null ? '' : (made[at]?.id ?? ''))
    return { collection: RECIPE_STEPS, id: stepId, fields: { parentId: id, text: step.text, from: end(step.from), to: end(step.to), position } }
  })
  writeMany([{ collection: CATALOGS[catalog].entries, id, fields }, ...made, ...stepChanges])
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
  const steps = catalog === 'recipes' ? currentSteps(id).map((step): Change => ({ collection: RECIPE_STEPS, id: step.id, deleted: true })) : []
  writeMany([...steps, ...currentRows(catalog, id).map((row): Change => ({ collection: rows, id: row.id, deleted: true })), { collection: entries, id, deleted: true }])
}

export function moveEntry(catalog: CatalogId, id: string, toIndex: number): void {
  for (const change of planMove(currentEntries(catalog), id, toIndex)) write(CATALOGS[catalog].entries, change.id, { fields: { position: change.position } })
}

/** Adds rows at the end of an entry, in the order given. */
export function addRows(catalog: CatalogId, entryId: string, rows: NewRow[]): void {
  writeMany(rowChanges(catalog, entryId, rows, currentRows(catalog, entryId).map(({ id, position }) => ({ id, position }))))
}

export function setRow(catalog: CatalogId, id: string, row: NewRow): void {
  write(CATALOGS[catalog].rows, id, { fields: { label: row.label, [CATALOGS[catalog].detail]: row.detail, ...countedFields(catalog, row) } })
}

/**
 * Gives an entry its icon: a character, or a picture the server keeps. With null it has none. The file of a
 * picture taken away or replaced is cleared by the server in time.
 */
export function setEntryIcon(catalog: CatalogId, id: string, icon: { icon: string } | { file: string; small: string } | null): void {
  const fields = icon && 'file' in icon ? { icon: '', file: icon.file, small: icon.small } : { icon: iconOf(icon?.icon), file: '', small: '' }
  write(CATALOGS[catalog].entries, id, { fields })
}

/** The small copy of every picture that is an entry's icon, for keeping on this device. */
export function currentIconSmalls(): string[] {
  return ENTRY_COLLECTIONS.flatMap((collection) => getCollection(collection).flatMap(({ data }) => (typeof data.file === 'string' && data.file && typeof data.small === 'string' && data.small ? [data.small] : [])))
}

/** Gives a row its clip, or with null takes it away. The file of a clip taken away is cleared by the server in time. */
export function setRowClip(catalog: CatalogId, id: string, clip: RowClip | null): void {
  write(CATALOGS[catalog].rows, id, { fields: clip ?? { file: '', small: '', w: 0, h: 0, clip: '' } })
}

/** Every clip there is, for keeping on this device: the whole file, and its small picture where it has one. */
export function currentClips(): { file: string; small: string }[] {
  return CLIP_ROWS.flatMap((collection) =>
    getCollection(collection).flatMap(({ data }) => (typeof data.file === 'string' && data.file ? [{ file: data.file, small: typeof data.small === 'string' ? data.small : '' }] : [])),
  )
}

/** Deletes a row. A step that began or ended at it begins or ends at the row beside it; a step on it alone goes with it. */
export function deleteRow(catalog: CatalogId, entryId: string, id: string): void {
  const changes: Change[] = [{ collection: CATALOGS[catalog].rows, id, deleted: true }]
  if (catalog === 'recipes') {
    const rows = currentRows(catalog, entryId)
    const at = new Map(rows.map((row, index) => [row.id, index]))
    for (const step of currentSteps(entryId)) {
      if (step.from !== id && step.to !== id) continue
      // The ends as the table shows them: one that names no row stands for the recipe's own end.
      const a = at.get(step.from) ?? 0
      const b = at.get(step.to) ?? rows.length - 1
      const [first, last] = [Math.min(a, b), Math.max(a, b)]
      const gone = at.get(id)!
      if (first === last) changes.push({ collection: RECIPE_STEPS, id: step.id, deleted: true })
      else changes.push({ collection: RECIPE_STEPS, id: step.id, fields: { from: rows[first === gone ? first + 1 : first]!.id, to: rows[last === gone ? last - 1 : last]!.id } })
    }
  }
  writeMany(changes)
}

export function moveRow(catalog: CatalogId, entryId: string, id: string, toIndex: number): void {
  for (const change of planMove(currentRows(catalog, entryId), id, toIndex)) write(CATALOGS[catalog].rows, change.id, { fields: { position: change.position } })
}
