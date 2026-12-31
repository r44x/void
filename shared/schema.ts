import { isStamp } from './hlc.ts'
import type { Fields, Op } from './records.ts'

type FieldType = 'string' | 'boolean' | 'number'

/** Every collection that syncs, and the fields each record may carry. */
export const COLLECTIONS: Record<string, Record<string, FieldType>> = {
  /** `kind` is "notes" for a list without checkboxes; a checklist has no such field, or "tasks". */
  lists: { name: 'string', position: 'string', kind: 'string' },
  /** `note` is free text kept under a task; a task without one has no such field, or an empty one. */
  todos: { listId: 'string', text: 'string', note: 'string', done: 'boolean', position: 'string' },
  /** Small key/value settings; the record id is the key. */
  settings: { value: 'string' },
  /** Whether an article has been read or saved; the record id is the article's id on the server. */
  articleState: { read: 'boolean', saved: 'boolean' },
  /** Places to show the weather for. */
  places: { name: 'string', region: 'string', latitude: 'number', longitude: 'number', position: 'string' },
  /**
   * A film or series to watch, or a book to read (see culture.ts). A device writes the first two lines;
   * the server writes the last, from the item's source. `at` is when it was added, then when it was
   * marked watched or read. `infoFor` names the source and ref the server's fields were fetched for.
   */
  culture: {
    shelf: 'string', kind: 'string', title: 'string', typed: 'string', year: 'number', done: 'boolean', at: 'number',
    source: 'string', ref: 'string', match: 'string', matchFrom: 'number',
    by: 'string', length: 'number', genres: 'string', summary: 'string', picture: 'string', infoFor: 'string',
  },
}

/**
 * Collections whose record ids are handed out by the server's database. If that database is
 * ever replaced, the ids mean something else, so a device drops these instead of re-sending them.
 */
export const SERVER_SCOPED = new Set(['articleState'])

export const MAX_TEXT = 2000
export const MAX_OPS_PER_REQUEST = 500
/**
 * A device sends no more than about this much in one request, and the rest in the next. The server and
 * the proxies in front of it refuse large bodies (nginx at 1 MB unless told otherwise), and a refused
 * body would be sent again and again. A note of accented or Asian text takes up to six bytes a character.
 */
export const MAX_REQUEST_BYTES = 400_000
const ID = /^[A-Za-z0-9_-]{1,64}$/

/** Checks a write received from a device. Returns the clean write, or a reason it is refused. */
export function parseOp(input: unknown): Op | string {
  if (typeof input !== 'object' || input === null) return 'op is not an object'
  const { collection, id, ts, fields, deleted } = input as Record<string, unknown>
  if (typeof collection !== 'string' || !Object.hasOwn(COLLECTIONS, collection)) return 'unknown collection'
  if (typeof id !== 'string' || !ID.test(id)) return 'bad id'
  if (!isStamp(ts)) return 'bad stamp'
  if (deleted !== undefined && deleted !== true) return 'bad deleted flag'
  const op: Op = { collection, id, ts }
  if (deleted) op.deleted = true
  if (fields !== undefined) {
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) return 'bad fields'
    const allowed = COLLECTIONS[collection]!
    const clean: Fields = {}
    for (const [name, value] of Object.entries(fields)) {
      const type = allowed[name]
      if (!type) return `unknown field ${name}`
      if (typeof value !== type) return `field ${name} must be a ${type}`
      if (typeof value === 'string' && value.length > MAX_TEXT) return `field ${name} is too long`
      if (typeof value === 'number' && !Number.isFinite(value)) return `field ${name} must be a finite number`
      clean[name] = value as string | boolean | number
    }
    op.fields = clean
  }
  if (!op.fields && !op.deleted) return 'op changes nothing'
  return op
}
