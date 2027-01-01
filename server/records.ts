import { randomUUID } from 'node:crypto'
import { CATALOGS, COUNTED_ROWS, countOf, flagOf, iconOf, RECIPE_STEPS } from '../shared/catalogs.ts'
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

/**
 * Gives the database a new name, so that every device starts over against it.
 * `serverWins` says how: true when a backup was put back to return to how things were, and devices
 * must take this copy in place of their own; false when devices should send all they hold, to fill
 * in what this database lacks.
 */
export function renewEpoch(db: Db, serverWins: boolean): void {
  setMeta(db, 'epoch', randomUUID())
  setMeta(db, 'serverWins', serverWins ? '1' : '0')
}

/** Whether devices that start over must take this database's copy in place of their own. */
export function serverWins(db: Db): boolean {
  return getMeta(db, 'serverWins') === '1'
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

export type LiveRecord = { id: string; position?: string; [field: string]: unknown }

/** Every record of a collection that is not deleted, as its id and its fields. */
export function liveRecords(db: Db, collection: string): LiveRecord[] {
  return (db.prepare('SELECT id, data FROM records WHERE collection = ? AND deleted = 0').all(collection) as { id: string; data: string }[]).map((row) => ({
    ...(JSON.parse(row.data) as Record<string, unknown>),
    id: row.id,
  }))
}

/** The stamps a record's fields were last written with. None for a record that is not there. */
export function stampsOf(db: Db, collection: string, id: string): string[] {
  const row = db.prepare('SELECT stamps FROM records WHERE collection = ? AND id = ?').get(collection, id) as { stamps: string } | undefined
  return row ? Object.values(JSON.parse(row.stamps) as Record<string, string>) : []
}

type Exported = {
  exportedAt: string
  lists: { name: string; tasks: { text: string; done: boolean }[] }[]
  /** The machines of Hardware with their rows. Left out while there are none. */
  hardware?: { name: string; icon?: string; note?: string; parts: { label: string; model: string }[] }[]
  /** The other catalogues (shared/catalogs.ts), each left out while it is empty: platforms, programs, recipes, with their rows. */
  games?: ExportedEntry[]
  gym?: ExportedEntry[]
  recipes?: ExportedEntry[]
  wardrobe?: ExportedEntry[]
}
/** A recipe's steps say which rows they cover by number, from 1; a step with none is said before the rows. */
type ExportedEntry = { name: string; icon?: string; note?: string; rows: { label: string; detail: string; count?: number; flag?: string }[]; steps?: { text: string; from?: number; to?: number }[] }

/** Every list with its tasks, and every catalogue's entries with their rows, in order, for the Export button. */
export function exportTodos(db: Db): Exported {
  const live = (collection: string) => liveRecords(db, collection)
  const inOrder = <T extends { id: string; position?: string }>(rows: T[]) =>
    rows.sort((a, b) => (a.position === b.position ? (a.id < b.id ? -1 : 1) : String(a.position) < String(b.position) ? -1 : 1))
  const todos = inOrder(live('todos'))
  // Hardware's rows are its "parts", each with a "model"; the catalogues that came after say "rows" and "detail".
  const catalogs: Record<string, unknown[]> = {}
  for (const [id, { entries, rows, parent, detail }] of Object.entries(CATALOGS)) {
    const all = inOrder(live(rows))
    const steps = id === 'recipes' ? inOrder(live(RECIPE_STEPS)) : []
    const found = inOrder(live(entries)).map((entry) => {
      const own = all.filter((row) => row[parent] === entry.id)
      const number = (rowId: unknown, fallback: number) => (own.findIndex((row) => row.id === rowId) + 1 || fallback)
      const said = steps
        .filter((step) => step.parentId === entry.id)
        .map((step) => {
          const text = String(step.text ?? '')
          if ((!step.from && !step.to) || own.length === 0) return { text }
          const [a, b] = [number(step.from, 1), number(step.to, own.length)]
          return { text, from: Math.min(a, b), to: Math.max(a, b) }
        })
      return {
        name: String(entry.name ?? ''),
        // An icon that is a character. One that is a picture is a file, which the Vision archive has.
        ...(iconOf(entry.icon) ? { icon: iconOf(entry.icon) } : {}),
        ...(typeof entry.note === 'string' && entry.note ? { note: entry.note } : {}),
        [id === 'hardware' ? 'parts' : 'rows']: own.map((row) => ({
          label: String(row.label ?? ''),
          [detail]: String(row[detail] ?? ''),
          // A counted row says how many there are of it, and its flag when it has one.
          ...(COUNTED_ROWS.includes(rows) ? { count: countOf(row.count), ...(flagOf(row.flag) ? { flag: flagOf(row.flag) } : {}) } : {}),
        })),
        ...(said.length > 0 ? { steps: said } : {}),
      }
    })
    if (found.length > 0) catalogs[id] = found
  }
  return {
    exportedAt: new Date().toISOString(),
    ...(catalogs as Pick<Exported, 'hardware' | 'games' | 'gym' | 'recipes' | 'wardrobe'>),
    lists: inOrder(live('lists')).map((list) => ({
      name: String(list.name ?? ''),
      tasks: todos.filter((todo) => todo.listId === list.id).map((todo) => ({ text: String(todo.text ?? ''), done: todo.done === true })),
    })),
  }
}
