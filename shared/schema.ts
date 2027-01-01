import { isStamp } from './hlc.ts'
import type { Fields, Op } from './records.ts'

type FieldType = 'string' | 'boolean' | 'number'

/**
 * An entry of a catalogue (see shared/catalogs.ts): its name, an optional note, and an optional icon, which is
 * one character (`icon`) or a small picture kept with Vision's files (`file`, and `small`, its small copy).
 */
const ENTRY = { name: 'string', note: 'string', position: 'string', icon: 'string', file: 'string', small: 'string' } as const satisfies Record<string, FieldType>

/** Every collection that syncs, and the fields each record may carry. */
export const COLLECTIONS: Record<string, Record<string, FieldType>> = {
  /** `kind` is "notes" for a list without checkboxes; a checklist has no such field, or "tasks". */
  lists: { name: 'string', position: 'string', kind: 'string' },
  /** `note` is free text kept under a task; a task without one has no such field, or an empty one. */
  /**
   * A line of a list. One that is a picture has `file`, the picture's id on the server (kept with Vision's
   * files, see /api/vision/file), `small`, the id of its small copy, and `w` and `h`, its size; its `text` may be empty.
   */
  todos: { listId: 'string', text: 'string', note: 'string', done: 'boolean', position: 'string', file: 'string', small: 'string', w: 'number', h: 'number' },
  /** Hardware, a sub view of Lists: a machine, whose name says all there is to say of it as a whole, with an optional note. */
  hardware: { ...ENTRY },
  /** A row of a machine: which part (`label`) is which model. `hardwareId` is the machine's id. */
  hardwareParts: { hardwareId: 'string', label: 'string', model: 'string', position: 'string' },
  /**
   * The other catalogues among the sub views of Lists (see shared/catalogs.ts), each an entry collection and a
   * row collection of one shape: a row belongs to the entry whose id is its `parentId`, and says two things,
   * its `label` and its `detail`. Games: platforms and their games (title, note). Gym: programs and their
   * exercises (exercise, sets and reps), each of which may carry a clip of the movement (see CLIP_ROWS). Recipes: a recipe, whose `note` is
   * its method, and its ingredients (ingredient, amount).
   */
  gamePlatforms: { ...ENTRY },
  games: { parentId: 'string', label: 'string', detail: 'string', position: 'string' },
  gymPrograms: { ...ENTRY },
  gymExercises: { parentId: 'string', label: 'string', detail: 'string', position: 'string', file: 'string', small: 'string', w: 'number', h: 'number', clip: 'string' },
  recipes: { ...ENTRY },
  recipeIngredients: { parentId: 'string', label: 'string', detail: 'string', position: 'string' },
  /**
   * Wardrobe: categories of clothes ("Jackets/coats") and their items. An item's `label` is what it is and its
   * `detail` its size; `count` says how many there are and `flag` what is to be done about it (see COUNTED_ROWS).
   */
  wardrobe: { ...ENTRY },
  wardrobeItems: { parentId: 'string', label: 'string', detail: 'string', position: 'string', count: 'number', flag: 'string' },
  /**
   * A step of a recipe (`parentId`), drawn beside the ingredients it brings together: `from` and `to` are the
   * ids of the first and the last of them. A step with neither is said before the ingredients ("Preheat oven").
   */
  recipeSteps: { parentId: 'string', text: 'string', from: 'string', to: 'string', position: 'string' },
  /** Small key/value settings; the record id is the key. */
  settings: { value: 'string' },
  /** Whether an article has been read or saved; the record id is the article's id on the server. */
  articleState: { read: 'boolean', saved: 'boolean' },
  /** Places to show the weather for. */
  places: { name: 'string', region: 'string', latitude: 'number', longitude: 'number', position: 'string' },
  /**
   * A thing on the Vision wall. `kind` is note, link, image, video, audio or file.
   * - a note has `text`
   * - a link has `url` and, once the server has read the page (`fetched` is then "yes", or "failed"),
   *   `title`, `about` (its description) and `by` (the site's name)
   * - a kept file has `file` (its id on the server), `name`, `type`, `size`, for a track `title`,
   *   `by` (the artist) and `secs`, and `url` when it was fetched from a link
   * `small` is the id of the small picture shown on the card (see /api/vision/small), `w` and `h` the size
   * of the picture or video. `tags` holds the tags, one per line. `via` is "share" for what another app
   * handed to VOID rather than the user typing it: the server does not follow such a link into the home network.
   */
  vision: {
    kind: 'string',
    position: 'string',
    text: 'string',
    url: 'string',
    title: 'string',
    by: 'string',
    about: 'string',
    tags: 'string',
    file: 'string',
    name: 'string',
    type: 'string',
    size: 'number',
    small: 'string',
    w: 'number',
    h: 'number',
    secs: 'number',
    fetched: 'string',
    via: 'string',
    addedAt: 'number',
  },
}

/**
 * What VOID no longer has, and a database or a device that ran the version that had it may still hold.
 * Culture, shelves for films, series and books, was in 0.5.0 only. A write to a retired collection is
 * refused like one to any unknown collection; what was stored of it is deleted wherever it is met.
 */
export const RETIRED = {
  collections: ['culture'],
  /** Single records, as collection and id: here the setting that chose how the shelves were laid out. */
  records: [['settings', 'cultureLayout']],
} as const

/**
 * Collections whose record ids are handed out by the server's database. If that database is
 * ever replaced, the ids mean something else, so a device drops these instead of re-sending them.
 */
export const SERVER_SCOPED = new Set(['articleState'])

export const MAX_TEXT = 2000
/** Fields that may be longer than MAX_TEXT, as "collection.field". */
export const LONG_TEXT: Record<string, number> = { 'vision.text': 20_000, 'recipes.note': 20_000 }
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
      if (typeof value === 'string' && value.length > (LONG_TEXT[`${collection}.${name}`] ?? MAX_TEXT)) return `field ${name} is too long`
      if (typeof value === 'number' && !Number.isFinite(value)) return `field ${name} must be a finite number`
      clean[name] = value as string | boolean | number
    }
    op.fields = clean
  }
  if (!op.fields && !op.deleted) return 'op changes nothing'
  return op
}
