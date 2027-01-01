import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { Parser } from 'htmlparser2'
import { CATALOGS, COUNTED_ROWS, countOf, flagOf, FLAGS, iconOf, MAX_COUNT, MAX_ENTRY_NAME, MAX_LABEL, RECIPE_STEPS, type CatalogId } from '../shared/catalogs.ts'
import { Clock } from '../shared/hlc.ts'
import { ARTICLE_WINDOW } from '../shared/limits.ts'
import { byPosition, planMove, positionAtEnd, type Positioned } from '../shared/order.ts'
import type { Fields, Op } from '../shared/records.ts'
import { LONG_TEXT, MAX_TEXT, parseOp } from '../shared/schema.ts'
import { getMeta, setMeta, type Db } from './db.ts'
import type { FeedService } from './feeds/service.ts'
import { liveRecords, stampsOf, type LiveRecord } from './records.ts'

/**
 * VOID as an MCP server: the tools an assistant (Claude) reads and changes VOID with, at /mcp.
 *
 * It speaks the Streamable HTTP form of the Model Context Protocol in its plainest shape: every message is
 * one POST answered with one JSON body. There is no stream and no session, so any request stands alone.
 * The specification is at https://modelcontextprotocol.io/specification.
 * It is closed until a token is made in Settings, and then opens only to a request that carries the token.
 *
 * A tool writes the way a device does: records with a stamp, merged field by field and told to every open
 * device. Nothing here deletes.
 */

const TOKEN = 'mcpToken'
const CLOCK = 'mcpClock'
/**
 * The versions of the protocol this can speak, newest first. The older ones open with a handshake
 * (`initialize`); from 2026-07-28 there is none, and every request says its version itself.
 */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const STATELESS = ['2026-07-28']
const META_VERSION = 'io.modelcontextprotocol/protocolVersion'
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities'
const META_SERVER = 'io.modelcontextprotocol/serverInfo'

/** The token that opens /mcp, or null while it is closed. */
export function mcpToken(db: Db): string | null {
  return getMeta(db, TOKEN) || null
}

/** Opens /mcp with a new token, or closes it. */
export function setMcp(db: Db, on: boolean): string | null {
  const token = on ? randomBytes(24).toString('base64url') : ''
  setMeta(db, TOKEN, token)
  return token || null
}

/** Whether an Authorization header carries the token. Takes the same time whatever is wrong with it. */
export function holdsToken(header: string | undefined, token: string): boolean {
  const given = Buffer.from(/^Bearer +(\S+)$/i.exec(header ?? '')?.[1] ?? '')
  const wanted = Buffer.from(token)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** Something wrong with what a tool was asked, said in words the assistant can act on. */
class ToolProblem extends Error {}

type Args = Record<string, unknown>
type Rec = LiveRecord & Positioned
type Change = { collection: string; id: string; fields: Fields }
type Tool = { name: string; title: string; description: string; reads?: true; inputSchema: object; run: (args: Args) => unknown }

export type McpOptions = {
  db: Db
  feeds: FeedService
  version: string
  /** Saves writes and tells every open device (see app.ts). */
  commit: (ops: Op[]) => number
  now?: () => number
}

const BLOCKS = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'figure', 'figcaption', 'ul', 'ol', 'table'])

/** An article's words without its markup, a line for each paragraph. */
export function plainText(html: string): string {
  let out = ''
  const parser = new Parser({
    ontext: (text) => void (out += text),
    onopentagname: (name) => void (name === 'br' && (out += '\n')),
    onclosetag: (name) => void (BLOCKS.has(name) && (out += '\n')),
  })
  parser.end(html)
  return out
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\s]*/g, '\n')
    .trim()
}

function newId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]).join('')
}

const object = (properties: Record<string, object>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const TEXT = { type: 'string' }
const INDEX = { type: 'integer', minimum: 0, description: 'The place to move it to among its neighbours: 0 is first.' }
const CATALOG = {
  type: 'string',
  enum: Object.keys(CATALOGS),
  description:
    'Which catalogue. Each holds entries with rows of a label and a detail. hardware: machines; part and model. games: platforms; game title and note. gym: programs; exercise and sets x reps (a row marked "clip" has a picture or video of the movement, which the user adds in VOID). recipes: recipes; ingredient and amount. wardrobe: categories of clothes; item and size, with a count (how many; 0 for one that is wanted and not owned) and an optional flag (improve, find, give, todo).',
}
const ICON = { type: 'string', description: 'One emoji shown before the entry\'s name in its list. Empty takes the icon away, also one that is a picture the user chose in VOID (read back as "iconPicture").' }
const COUNT = { type: 'integer', minimum: 0, maximum: MAX_COUNT, description: 'Wardrobe only: how many there are. Left out on a new row: 1.' }
const FLAG = { type: 'string', enum: [...FLAGS, ''], description: 'Wardrobe only: what is to be done about the item. Empty takes the flag away.' }
const ROWS = {
  type: 'array',
  items: object({ label: TEXT, detail: TEXT, count: COUNT, flag: FLAG }, ['label']),
  description: 'Rows, in order. For a recipe an ingredient with its amount may stand whole in the label ("50 g butter").',
}

export function createMcp({ db, feeds, version, commit, now = Date.now }: McpOptions) {
  const clock = new Clock('mcpserver', now, getMeta(db, CLOCK))

  // --- reading and writing records --------------------------------------------

  const all = (collection: string): Rec[] =>
    liveRecords(db, collection)
      .map((record) => ({ ...record, position: typeof record.position === 'string' ? record.position : '' }))
      .sort(byPosition)

  /** Writes fields of records, all or nothing. Each write is stamped after whatever the record already holds, so it wins. */
  function write(changes: Change[]): void {
    if (changes.length === 0) return
    for (const { collection, id } of changes) {
      for (const stamp of stampsOf(db, collection, id)) clock.observe(stamp)
    }
    const ops = changes.map((change) => {
      const op = parseOp({ ...change, ts: clock.next() })
      if (typeof op === 'string') throw new ToolProblem(`VOID refuses this: ${op}.`)
      return op
    })
    commit(ops)
    setMeta(db, CLOCK, clock.last)
  }

  /** Positions for `count` new things after the existing ones. */
  function appended(existing: Positioned[], count: number): string[] {
    const after = existing.map(({ id, position }) => ({ id, position }))
    return Array.from({ length: count }, (_, i) => {
      const position = positionAtEnd(after)
      after.push({ id: `new${i}`, position })
      return position
    })
  }

  const moved = (collection: string, siblings: Rec[], id: string, index: number): Change[] =>
    planMove(siblings, id, index).map((move) => ({ collection, id: move.id, fields: { position: move.position } }))

  // --- reading what a tool was given ------------------------------------------

  function text(args: Args, name: string, max = MAX_TEXT): string | undefined {
    const value = args[name]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string') throw new ToolProblem(`"${name}" must be text.`)
    const clean = value.trim()
    if (clean.length > max) throw new ToolProblem(`"${name}" is longer than ${max} characters.`)
    return clean
  }
  function needed(args: Args, name: string, max?: number): string {
    const value = text(args, name, max)
    if (!value) throw new ToolProblem(`"${name}" is needed.`)
    return value
  }
  function flag(args: Args, name: string): boolean | undefined {
    const value = args[name]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'boolean') throw new ToolProblem(`"${name}" must be true or false.`)
    return value
  }
  function whole(args: Args, name: string, min: number, max: number): number | undefined {
    const value = args[name]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new ToolProblem(`"${name}" must be a whole number from ${min} to ${max}.`)
    return value
  }
  /** A list of things, each an object; a bare text stands for an object whose `main` field it is. */
  function several(args: Args, name: string, main: string, most = 500): Args[] {
    const value = args[name]
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.length > most) throw new ToolProblem(`"${name}" must be a list of at most ${most}.`)
    return value.map((one: unknown) => {
      if (typeof one === 'string') return { [main]: one }
      if (typeof one !== 'object' || one === null || Array.isArray(one)) throw new ToolProblem(`Each of "${name}" must be an object with "${main}".`)
      return one as Args
    })
  }

  /** The record an id or a name points at. A name must be the whole name, and belong to one record only: as written, or else in any case. */
  function find(collection: string, ref: string, what: string): Rec {
    const records = all(collection)
    const byId = records.find((record) => record.id === ref)
    if (byId) return byId
    const exact = records.filter((record) => record.name === ref)
    const named = exact.length > 0 ? exact : records.filter((record) => String(record.name ?? '').toLowerCase() === ref.toLowerCase())
    if (named.length === 1) return named[0]!
    if (named.length > 1) throw new ToolProblem(`More than one ${what} is named "${ref}": give its id.`)
    const names = records.map((record) => `"${String(record.name ?? '')}"`).join(', ')
    throw new ToolProblem(`There is no ${what} "${ref}". ${names ? `There are: ${names}.` : `There is no ${what} yet.`}`)
  }
  function byId(records: Rec[], id: string, what: string): Rec {
    const found = records.find((record) => record.id === id)
    if (!found) throw new ToolProblem(`There is no ${what} with the id "${id}". Read first to get the ids.`)
    return found
  }

  // --- lists ------------------------------------------------------------------

  const listOut = (list: Rec, todos: Rec[]) => {
    const notes = list.kind === 'notes'
    return {
      id: list.id,
      name: String(list.name ?? ''),
      kind: notes ? 'notes' : 'tasks',
      lines: todos
        .filter((todo) => todo.listId === list.id)
        .map((todo) => ({
          id: todo.id,
          text: String(todo.text ?? ''),
          ...(todo.note ? { note: String(todo.note) } : {}),
          ...(notes ? {} : { done: todo.done === true }),
          ...(todo.file ? { picture: true } : {}),
        })),
    }
  }

  function newLines(listId: string, existing: Rec[], given: Args[]): Change[] {
    const positions = appended(existing, given.length)
    return given.map((line, i) => {
      const note = text(line, 'note')
      return { collection: 'todos', id: newId(), fields: { listId, text: needed(line, 'text'), done: flag(line, 'done') ?? false, position: positions[i]!, ...(note ? { note } : {}) } }
    })
  }

  // --- catalogues ---------------------------------------------------------------

  function catalogOf(args: Args): CatalogId {
    const id = args.catalog
    if (typeof id !== 'string' || !Object.hasOwn(CATALOGS, id)) throw new ToolProblem(`"catalog" must be one of ${Object.keys(CATALOGS).join(', ')}.`)
    return id as CatalogId
  }

  const counted = (catalog: CatalogId) => COUNTED_ROWS.includes(CATALOGS[catalog].rows)

  /** The count and the flag given for a row, which only a counted catalogue takes. Nothing given: nothing. */
  function countAndFlag(catalog: CatalogId, args: Args, fresh: boolean): Fields {
    const count = whole(args, 'count', 0, MAX_COUNT)
    const word = text(args, 'flag')
    if (!counted(catalog)) {
      if (count !== undefined || word) throw new ToolProblem('Only the wardrobe has a count and a flag.')
      return {}
    }
    if (word && !flagOf(word)) throw new ToolProblem(`"flag" must be one of ${FLAGS.join(', ')}, or empty.`)
    return { ...(count !== undefined ? { count } : fresh ? { count: 1 } : {}), ...(word !== undefined ? { flag: flagOf(word) } : fresh ? { flag: '' } : {}) }
  }

  /** The fields an icon given in words sets: the character, and no picture. Nothing given: nothing. */
  function iconFields(args: Args): Fields {
    const typed = text(args, 'icon')
    if (typed === undefined) return {}
    const icon = iconOf(typed)
    if (typed && (!icon || icon !== typed)) throw new ToolProblem('"icon" must be one emoji, or empty.')
    return { icon, file: '', small: '' }
  }

  function entryOut(catalog: CatalogId, entry: Rec, rows: Rec[], steps: Rec[]) {
    const { parent, detail } = CATALOGS[catalog]
    const own = rows.filter((row) => row[parent] === entry.id)
    const at = (id: unknown, fallback: number) => own.findIndex((row) => row.id === id) + 1 || fallback
    const said = steps
      .filter((step) => step.parentId === entry.id)
      .map((step) => {
        const base = { id: step.id, text: String(step.text ?? '') }
        if ((!step.from && !step.to) || own.length === 0) return base
        const [a, b] = [at(step.from, 1), at(step.to, own.length)]
        return { ...base, from: Math.min(a, b), to: Math.max(a, b) }
      })
    return {
      id: entry.id,
      name: String(entry.name ?? ''),
      ...(entry.file ? { iconPicture: true } : iconOf(entry.icon) ? { icon: iconOf(entry.icon) } : {}),
      ...(entry.note ? { note: String(entry.note) } : {}),
      rows: own.map((row) => ({
        id: row.id,
        label: String(row.label ?? ''),
        ...(row[detail] ? { detail: String(row[detail]) } : {}),
        ...(row.file ? { clip: true } : {}),
        ...(counted(catalog) ? { count: countOf(row.count), ...(flagOf(row.flag) ? { flag: flagOf(row.flag) } : {}) } : {}),
      })),
      ...(said.length > 0 ? { steps: said } : {}),
    }
  }

  function newRows(catalog: CatalogId, entryId: string, existing: Rec[], given: Args[]): Change[] {
    const { rows, parent, detail } = CATALOGS[catalog]
    const positions = appended(existing, given.length)
    return given.map((row, i) => ({
      collection: rows,
      id: newId(),
      fields: { [parent]: entryId, label: needed(row, 'label', MAX_LABEL), [detail]: text(row, 'detail') ?? '', position: positions[i]!, ...countAndFlag(catalog, row, true) },
    }))
  }

  /**
   * The two ends of a step, as ids of ingredients, from their numbers (from 1). Nothing given: undefined.
   * A `from` of 0 is a step said before the ingredients, which has no ends.
   */
  function stepEnds(args: Args, rowIds: string[]): { from: string; to: string } | undefined {
    const from = whole(args, 'from', 0, rowIds.length)
    const to = whole(args, 'to', 0, rowIds.length)
    if (from === undefined && to === undefined) return undefined
    if (from === 0 || (from === undefined && to === 0)) return { from: '', to: '' }
    const a = from ?? to!
    const b = to || a
    return { from: rowIds[Math.min(a, b) - 1]!, to: rowIds[Math.max(a, b) - 1]! }
  }

  // --- feeds ------------------------------------------------------------------

  type ArticleRow = { id: number; feed_id: number; url: string | null; title: string; author: string | null; published_at: number; excerpt: string }

  const marks = () => new Map(liveRecords(db, 'articleState').map((mark) => [Number(mark.id), { read: mark.read === true, saved: mark.saved === true }]))

  /** The articles the app shows: the newest ones, and the saved ones whatever their age. Newest first. */
  function shownArticles(saved: number[]): ArticleRow[] {
    return db
      .prepare(
        `SELECT id, feed_id, url, title, author, published_at, excerpt FROM articles
         WHERE purged = 0 AND (id IN (SELECT id FROM articles WHERE purged = 0 ORDER BY published_at DESC, id DESC LIMIT ?)
           OR id IN (SELECT value FROM json_each(?)))
         ORDER BY published_at DESC, id DESC`,
      )
      .all(ARTICLE_WINDOW, JSON.stringify(saved)) as ArticleRow[]
  }

  const savedIds = (all: Map<number, { saved: boolean }>) => [...all].filter(([, mark]) => mark.saved).map(([id]) => id)
  const when = (ms: unknown) => (typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : undefined)
  const short = (value: string, most: number) => (value.length > most ? `${value.slice(0, most)}…` : value)

  // --- the tools ----------------------------------------------------------------

  const tools: Tool[] = [
    {
      name: 'lists_read',
      title: 'Read lists',
      reads: true,
      description:
        'The user\'s lists with their lines, in the user\'s order. A list of kind "tasks" is a checklist: each line has "done". A list of kind "notes" is plain lines. A line may have a note under it, and may be a picture. Give "list" (an id or a whole name) for one list only.',
      inputSchema: object({ list: { ...TEXT, description: 'The id or the name of one list. Left out: every list.' } }),
      run: (args) => {
        const ref = text(args, 'list')
        const todos = all('todos')
        const lists = ref ? [find('lists', ref, 'list')] : all('lists')
        return { lists: lists.map((list) => listOut(list, todos)) }
      },
    },
    {
      name: 'list_create',
      title: 'Create a list',
      description: 'Makes a new list after the others, with lines if given. Gives back its id.',
      inputSchema: object(
        {
          name: TEXT,
          kind: { type: 'string', enum: ['tasks', 'notes'], description: 'tasks (a checklist, the default) or notes (plain lines).' },
          lines: { type: 'array', items: object({ text: TEXT, note: TEXT, done: { type: 'boolean' } }, ['text']), description: 'The lines to start with, in order.' },
        },
        ['name'],
      ),
      run: (args) => {
        const name = needed(args, 'name')
        const kind = text(args, 'kind')
        if (kind !== undefined && kind !== 'tasks' && kind !== 'notes') throw new ToolProblem('"kind" must be tasks or notes.')
        const id = newId()
        const lines = newLines(id, [], several(args, 'lines', 'text'))
        write([{ collection: 'lists', id, fields: { name, position: positionAtEnd(all('lists')), ...(kind === 'notes' ? { kind } : {}) } }, ...lines])
        return { id, name, lines: lines.map((line) => line.id) }
      },
    },
    {
      name: 'list_update',
      title: 'Change a list',
      description: 'Renames a list, turns it into a checklist or into notes, or moves it among the lists. Only what is given changes.',
      inputSchema: object({ list: { ...TEXT, description: 'The id or the name of the list.' }, name: TEXT, kind: { type: 'string', enum: ['tasks', 'notes'] }, index: INDEX }, ['list']),
      run: (args) => {
        const list = find('lists', needed(args, 'list'), 'list')
        const name = text(args, 'name')
        const kind = text(args, 'kind')
        if (name === '') throw new ToolProblem('A list needs a name.')
        if (kind !== undefined && kind !== 'tasks' && kind !== 'notes') throw new ToolProblem('"kind" must be tasks or notes.')
        const lists = all('lists')
        const index = whole(args, 'index', 0, lists.length)
        const fields: Fields = { ...(name ? { name } : {}), ...(kind ? { kind } : {}) }
        write([...(Object.keys(fields).length > 0 ? [{ collection: 'lists', id: list.id, fields }] : []), ...(index === undefined ? [] : moved('lists', lists, list.id, index))])
        return { id: list.id, name: name || String(list.name ?? '') }
      },
    },
    {
      name: 'tasks_add',
      title: 'Add lines to a list',
      description: 'Adds lines at the end of a list, in the order given: tasks in a checklist, plain lines in a list of notes. Gives back their ids.',
      inputSchema: object(
        {
          list: { ...TEXT, description: 'The id or the name of the list.' },
          tasks: { type: 'array', items: object({ text: TEXT, note: { ...TEXT, description: 'Free text kept under the line.' }, done: { type: 'boolean' } }, ['text']) },
        },
        ['list', 'tasks'],
      ),
      run: (args) => {
        const list = find('lists', needed(args, 'list'), 'list')
        const given = several(args, 'tasks', 'text')
        if (given.length === 0) throw new ToolProblem('"tasks" is needed: at least one line to add.')
        const lines = newLines(list.id, all('todos').filter((todo) => todo.listId === list.id), given)
        write(lines)
        return { list: String(list.name ?? ''), added: lines.map((line) => ({ id: line.id, text: line.fields.text })) }
      },
    },
    {
      name: 'task_update',
      title: 'Change a line of a list',
      description:
        'Changes one line of a list, by its id: its text, its note (an empty note takes the note away), whether it is done, its place in the list, or the list it is in. Only what is given changes.',
      inputSchema: object(
        { id: TEXT, text: TEXT, note: TEXT, done: { type: 'boolean' }, index: INDEX, list: { ...TEXT, description: 'The id or the name of another list to move it to; it goes to the end unless "index" says where.' } },
        ['id'],
      ),
      run: (args) => {
        const todos = all('todos')
        const todo = byId(todos, needed(args, 'id'), 'line')
        const newText = text(args, 'text')
        const note = text(args, 'note')
        const done = flag(args, 'done')
        if (newText === '' && !todo.file) throw new ToolProblem('A line needs its text. Nothing here deletes a line: the user does that in VOID.')
        const target = text(args, 'list') ? find('lists', text(args, 'list')!, 'list') : null
        const listId = target && target.id !== todo.listId ? target.id : null
        const siblings = todos.filter((other) => other.listId === (listId ?? todo.listId) && other.id !== todo.id)
        const index = whole(args, 'index', 0, siblings.length)
        const fields: Fields = {
          ...(newText !== undefined ? { text: newText } : {}),
          ...(note !== undefined ? { note } : {}),
          ...(done !== undefined ? { done } : {}),
          ...(listId ? { listId, position: positionAtEnd(siblings) } : {}),
        }
        const placed = listId ? [...siblings, { ...todo, position: String(fields.position) }] : todos.filter((other) => other.listId === todo.listId)
        write([...(Object.keys(fields).length > 0 ? [{ collection: 'todos', id: todo.id, fields }] : []), ...(index === undefined ? [] : moved('todos', placed, todo.id, index))])
        return { id: todo.id, text: newText ?? String(todo.text ?? ''), ...(done !== undefined ? { done } : {}) }
      },
    },
    {
      name: 'catalog_read',
      title: 'Read a catalogue',
      reads: true,
      description:
        'The entries of one catalogue with their rows, and a recipe\'s steps. A step is done to the ingredients numbered "from" to "to" (from 1, in the order of the rows); a step without them is said before the ingredients, such as "Preheat oven". Give "entry" (an id or a whole name) for one entry only.',
      inputSchema: object({ catalog: CATALOG, entry: { ...TEXT, description: 'The id or the name of one entry. Left out: every entry.' } }, ['catalog']),
      run: (args) => {
        const catalog = catalogOf(args)
        const { entries, rows } = CATALOGS[catalog]
        const ref = text(args, 'entry')
        const found = ref ? [find(entries, ref, 'entry')] : all(entries)
        const allRows = all(rows)
        const steps = catalog === 'recipes' ? all(RECIPE_STEPS) : []
        return { catalog, entries: found.map((entry) => entryOut(catalog, entry, allRows, steps)) }
      },
    },
    {
      name: 'catalog_entry_add',
      title: 'Add an entry to a catalogue',
      description:
        'Adds a machine, a platform, a program or a recipe, with its rows, and for a recipe its steps. A recipe is written as its ingredients, then steps that each say what is done to a run of them: "mix" from 1 to 3, then "bake 20 min" from 1 to 5. Gives back its id.',
      inputSchema: object(
        {
          catalog: CATALOG,
          name: TEXT,
          icon: ICON,
          note: { ...TEXT, description: 'Free text under the entry.' },
          rows: ROWS,
          steps: {
            type: 'array',
            description: 'Recipes only. Each step is done to the ingredients numbered "from" to "to", counted from 1. Leave both out for a step said before the ingredients.',
            items: object({ text: TEXT, from: { type: 'integer', minimum: 1 }, to: { type: 'integer', minimum: 1 } }, ['text']),
          },
        },
        ['catalog', 'name'],
      ),
      run: (args) => {
        const catalog = catalogOf(args)
        const { entries } = CATALOGS[catalog]
        const name = needed(args, 'name', MAX_ENTRY_NAME)
        const note = text(args, 'note', LONG_TEXT[`${entries}.note`] ?? MAX_TEXT)
        const id = newId()
        const rows = newRows(catalog, id, [], several(args, 'rows', 'label'))
        const givenSteps = several(args, 'steps', 'text')
        if (givenSteps.length > 0 && catalog !== 'recipes') throw new ToolProblem('Only a recipe has steps.')
        const positions = appended([], givenSteps.length)
        const rowIds = rows.map((row) => row.id)
        const steps = givenSteps.map((step, i): Change => {
          const ends = stepEnds(step, rowIds) ?? { from: '', to: '' }
          return { collection: RECIPE_STEPS, id: newId(), fields: { parentId: id, text: needed(step, 'text'), ...ends, position: positions[i]! } }
        })
        const icon = iconFields(args).icon
        write([{ collection: entries, id, fields: { name, position: positionAtEnd(all(entries)), ...(note ? { note } : {}), ...(icon ? { icon } : {}) } }, ...rows, ...steps])
        return { id, name, rows: rows.length, steps: steps.length }
      },
    },
    {
      name: 'catalog_entry_update',
      title: 'Change an entry of a catalogue',
      description: 'Renames an entry, sets its note (an empty note takes it away) or its icon, or moves it among the entries. Recipes are shown by name, so moving one shows nothing. Only what is given changes.',
      inputSchema: object({ catalog: CATALOG, entry: { ...TEXT, description: 'The id or the name of the entry.' }, name: TEXT, icon: ICON, note: TEXT, index: INDEX }, ['catalog', 'entry']),
      run: (args) => {
        const catalog = catalogOf(args)
        const { entries } = CATALOGS[catalog]
        const entry = find(entries, needed(args, 'entry'), 'entry')
        const name = text(args, 'name', MAX_ENTRY_NAME)
        const note = text(args, 'note', LONG_TEXT[`${entries}.note`] ?? MAX_TEXT)
        if (name === '') throw new ToolProblem('An entry needs a name.')
        const siblings = all(entries)
        const index = whole(args, 'index', 0, siblings.length)
        const fields: Fields = { ...(name ? { name } : {}), ...(note !== undefined ? { note } : {}), ...iconFields(args) }
        write([...(Object.keys(fields).length > 0 ? [{ collection: entries, id: entry.id, fields }] : []), ...(index === undefined ? [] : moved(entries, siblings, entry.id, index))])
        return { id: entry.id, name: name || String(entry.name ?? '') }
      },
    },
    {
      name: 'catalog_rows_add',
      title: 'Add rows to an entry',
      description: 'Adds rows at the end of an entry: parts of a machine, games of a platform, exercises of a program, ingredients of a recipe. Gives back their ids.',
      inputSchema: object({ catalog: CATALOG, entry: { ...TEXT, description: 'The id or the name of the entry.' }, rows: ROWS }, ['catalog', 'entry', 'rows']),
      run: (args) => {
        const catalog = catalogOf(args)
        const { entries, rows, parent } = CATALOGS[catalog]
        const entry = find(entries, needed(args, 'entry'), 'entry')
        const given = several(args, 'rows', 'label')
        if (given.length === 0) throw new ToolProblem('"rows" is needed: at least one row to add.')
        const made = newRows(catalog, entry.id, all(rows).filter((row) => row[parent] === entry.id), given)
        write(made)
        return { entry: String(entry.name ?? ''), added: made.map((row) => ({ id: row.id, label: row.fields.label })) }
      },
    },
    {
      name: 'catalog_row_update',
      title: 'Change a row of an entry',
      description: 'Changes one row, by its id: its label, its detail (an empty detail clears it), its count and flag in the wardrobe, or its place among the rows of its entry. Only what is given changes.',
      inputSchema: object({ catalog: CATALOG, id: TEXT, label: TEXT, detail: TEXT, count: COUNT, flag: FLAG, index: INDEX }, ['catalog', 'id']),
      run: (args) => {
        const catalog = catalogOf(args)
        const { rows, parent, detail } = CATALOGS[catalog]
        const allRows = all(rows)
        const row = byId(allRows, needed(args, 'id'), 'row')
        const label = text(args, 'label', MAX_LABEL)
        const newDetail = text(args, 'detail')
        if (label === '') throw new ToolProblem('A row needs its label. Nothing here deletes a row: the user does that in VOID.')
        const siblings = allRows.filter((other) => other[parent] === row[parent])
        const index = whole(args, 'index', 0, siblings.length)
        const fields: Fields = { ...(label ? { label } : {}), ...(newDetail !== undefined ? { [detail]: newDetail } : {}), ...countAndFlag(catalog, args, false) }
        write([...(Object.keys(fields).length > 0 ? [{ collection: rows, id: row.id, fields }] : []), ...(index === undefined ? [] : moved(rows, siblings, row.id, index))])
        return { id: row.id, label: label || String(row.label ?? '') }
      },
    },
    {
      name: 'recipe_step_set',
      title: 'Add or change a step of a recipe',
      description:
        'Without "id", adds a step to a recipe; with the "id" of a step, changes it. A step is done to the ingredients numbered "from" to "to", counted from 1 in the order of the recipe\'s rows. A "from" of 0, or neither on a new step, makes it a step said before the ingredients.',
      inputSchema: object(
        { recipe: { ...TEXT, description: 'The id or the name of the recipe.' }, id: { ...TEXT, description: 'The id of the step to change. Left out: a new step.' }, text: TEXT, from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 } },
        ['recipe'],
      ),
      run: (args) => {
        const recipe = find('recipes', needed(args, 'recipe'), 'recipe')
        const rowIds = all('recipeIngredients')
          .filter((row) => row.parentId === recipe.id)
          .map((row) => row.id)
        const steps = all(RECIPE_STEPS).filter((step) => step.parentId === recipe.id)
        const said = text(args, 'text')
        const ends = stepEnds(args, rowIds)
        const stepId = text(args, 'id')
        if (!stepId) {
          const id = newId()
          write([{ collection: RECIPE_STEPS, id, fields: { parentId: recipe.id, text: needed(args, 'text'), ...(ends ?? { from: '', to: '' }), position: positionAtEnd(steps) } }])
          return { id, text: said }
        }
        const step = byId(steps, stepId, 'step in this recipe')
        if (said === '') throw new ToolProblem('A step needs its text. Nothing here deletes a step: the user does that in VOID.')
        const fields: Fields = { ...(said ? { text: said } : {}), ...ends }
        if (Object.keys(fields).length > 0) write([{ collection: RECIPE_STEPS, id: step.id, fields }])
        return { id: step.id, text: said || String(step.text ?? '') }
      },
    },
    {
      name: 'feeds_read',
      title: 'Read the feeds',
      reads: true,
      description: 'The feeds VOID follows, each with how many of its articles are unread, and what went wrong if its last fetch failed.',
      inputSchema: object({}),
      run: () => {
        const known = marks()
        const unread = new Map<number, number>()
        for (const article of shownArticles(savedIds(known))) {
          if (!known.get(article.id)?.read) unread.set(article.feed_id, (unread.get(article.feed_id) ?? 0) + 1)
        }
        return {
          feeds: feeds.listFeeds().map((feed) => ({ id: feed.id, title: feed.title, url: feed.url, unread: unread.get(feed.id) ?? 0, ...(feed.error ? { problem: feed.error } : {}) })),
        }
      },
    },
    {
      name: 'articles_read',
      title: 'Read the list of articles',
      reads: true,
      description:
        'Articles from the feeds, newest first, each with its id, title, feed, address, date, the start of its text, and whether it is read or saved. "total" counts all that match; "limit" caps how many are listed. Use article_read for the whole text of one.',
      inputSchema: object({
        show: { type: 'string', enum: ['unread', 'all', 'saved'], description: 'Which articles. The default is unread.' },
        feed: { type: 'integer', description: 'The id of one feed.' },
        search: { ...TEXT, description: 'Words that the title or the start of the text must contain.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many to list. The default is 30.' },
      }),
      run: (args) => {
        const show = text(args, 'show') ?? 'unread'
        if (show !== 'unread' && show !== 'all' && show !== 'saved') throw new ToolProblem('"show" must be unread, all or saved.')
        const feed = whole(args, 'feed', 1, Number.MAX_SAFE_INTEGER)
        const search = text(args, 'search')?.toLowerCase()
        const limit = whole(args, 'limit', 1, 100) ?? 30
        const known = marks()
        const titles = new Map(feeds.listFeeds().map((one) => [one.id, one.title]))
        const matching = shownArticles(savedIds(known)).filter((article) => {
          const mark = known.get(article.id)
          if (show === 'unread' && mark?.read) return false
          if (show === 'saved' && !mark?.saved) return false
          if (feed !== undefined && article.feed_id !== feed) return false
          return !search || `${article.title}\n${article.excerpt}`.toLowerCase().includes(search)
        })
        return {
          total: matching.length,
          articles: matching.slice(0, limit).map((article) => ({
            id: article.id,
            title: article.title,
            feed: titles.get(article.feed_id) ?? '',
            ...(article.url ? { url: article.url } : {}),
            published: when(article.published_at),
            excerpt: short(article.excerpt, 240),
            read: known.get(article.id)?.read ?? false,
            saved: known.get(article.id)?.saved ?? false,
          })),
        }
      },
    },
    {
      name: 'article_read',
      title: 'Read an article',
      reads: true,
      description: 'The whole text of one article as the feed gave it, without pictures. A feed may give only the start of an article: the address leads to the rest.',
      inputSchema: object({ id: { type: 'integer' } }, ['id']),
      run: (args) => {
        const id = whole(args, 'id', 1, Number.MAX_SAFE_INTEGER)
        const row = db.prepare('SELECT feed_id, url, title, author, published_at, html FROM articles WHERE id = ? AND purged = 0').get(id ?? 0) as
          | { feed_id: number; url: string | null; title: string; author: string | null; published_at: number; html: string }
          | undefined
        if (!row) throw new ToolProblem(`There is no article with the id ${String(args.id)}.`)
        const mark = marks().get(id!)
        return {
          id,
          title: row.title,
          feed: feeds.listFeeds().find((feed) => feed.id === row.feed_id)?.title ?? '',
          ...(row.author ? { author: row.author } : {}),
          ...(row.url ? { url: row.url } : {}),
          published: when(row.published_at),
          read: mark?.read ?? false,
          saved: mark?.saved ?? false,
          text: short(plainText(row.html), 40_000),
        }
      },
    },
    {
      name: 'articles_mark',
      title: 'Mark articles read or saved',
      description: 'Marks articles as read or unread, and as saved for later or not, by their ids. Reading an article with article_read does not mark it read.',
      inputSchema: object({ ids: { type: 'array', items: { type: 'integer' } }, read: { type: 'boolean' }, saved: { type: 'boolean' } }, ['ids']),
      run: (args) => {
        const ids = args.ids
        if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) throw new ToolProblem('"ids" must be a list of article ids, at most 500.')
        const read = flag(args, 'read')
        const saved = flag(args, 'saved')
        if (read === undefined && saved === undefined) throw new ToolProblem('Say "read" or "saved", true or false.')
        const known = new Set((db.prepare('SELECT id FROM articles WHERE purged = 0 AND id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as { id: number }[]).map((row) => row.id))
        const missing = (ids as number[]).filter((id) => !known.has(id))
        if (missing.length > 0) throw new ToolProblem(`There is no article with the id ${missing.join(', ')}.`)
        write([...known].map((id) => ({ collection: 'articleState', id: String(id), fields: { ...(read !== undefined ? { read } : {}), ...(saved !== undefined ? { saved } : {}) } })))
        return { marked: known.size, ...(read !== undefined ? { read } : {}), ...(saved !== undefined ? { saved } : {}) }
      },
    },
    {
      name: 'vision_read',
      title: 'Read the Vision wall',
      reads: true,
      description:
        'What the user keeps on the Vision wall, in their order: notes with their text, links with their address and what the page says of itself, and kept files (pictures, videos, music, others) by name. The files themselves are not given.',
      inputSchema: object({
        kind: { type: 'string', enum: ['note', 'link', 'image', 'video', 'audio', 'file'], description: 'Only things of this kind.' },
        tag: { ...TEXT, description: 'Only things with this tag.' },
      }),
      run: (args) => {
        const kind = text(args, 'kind')
        const tag = text(args, 'tag')?.toLowerCase()
        const items = all('vision')
          .map((item) => ({ item, tags: String(item.tags ?? '').split('\n').filter(Boolean) }))
          .filter(({ item, tags }) => (!kind || item.kind === kind) && (!tag || tags.some((one) => one.toLowerCase() === tag)))
        const said = (value: unknown, most = 2000) => (typeof value === 'string' && value ? short(value, most) : undefined)
        return {
          items: items.map(({ item, tags }) => ({
            id: item.id,
            kind: String(item.kind ?? ''),
            text: said(item.text),
            url: said(item.url),
            title: said(item.title),
            by: said(item.by),
            about: said(item.about, 400),
            name: said(item.name),
            ...(tags.length > 0 ? { tags } : {}),
            added: when(item.addedAt),
          })),
        }
      },
    },
  ]

  const listed = tools.map(({ name, title, description, inputSchema, reads }) => ({
    name,
    title,
    description,
    inputSchema,
    annotations: { title, readOnlyHint: reads === true, destructiveHint: false, openWorldHint: false },
  }))

  const INSTRUCTIONS =
    'VOID is the user\'s own home app: lists of tasks and notes, five catalogues (hardware, games, gym programs, recipes, wardrobe), a feed reader, and a wall of kept things called Vision. ' +
    'Read before you write: the read tools give the ids the other tools take. Lists, entries and recipes may also be named by their whole name. ' +
    'What you change shows on the user\'s devices at once. No tool deletes anything: the user does that in VOID.'

  type Answer = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } }
  /** What to answer a message with, and the HTTP status it goes out under. A null body is a bare acknowledgement. */
  type Reply = { status: number; body: Answer | null }
  const ACKNOWLEDGED: Reply = { status: 202, body: null }
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

  /**
   * Answers one message of the protocol. `header` reads a header of the request that carried it.
   *
   * A message says which form it speaks. One whose `_meta` names a protocol version is the stateless form
   * (2026-07-28): it is checked against the request's headers, and its result says its type and who
   * answers. Any other is the older form, which opens with `initialize`.
   */
  function handle(message: unknown, header: (name: string) => string | undefined = () => undefined): Reply {
    const failed = (id: string | number | null, code: number, text: string, status = 200, data?: unknown): Reply => ({
      status,
      body: { jsonrpc: '2.0', id, error: { code, message: text, ...(data === undefined ? {} : { data }) } },
    })
    if (!isObject(message)) return failed(null, -32600, 'Invalid request', 400)
    const { jsonrpc, id, method, params } = message
    if (jsonrpc !== '2.0' || typeof method !== 'string') {
      // An answer to something this server never asked is let go.
      return 'result' in message || 'error' in message ? ACKNOWLEDGED : failed(null, -32600, 'Invalid request', 400)
    }
    if (typeof id !== 'string' && typeof id !== 'number') return ACKNOWLEDGED
    const given = isObject(params) ? params : {}
    const meta = isObject(given._meta) ? given._meta : {}
    const asked = meta[META_VERSION]
    const stateless = asked !== undefined
    if (stateless) {
      if (typeof asked !== 'string' || !STATELESS.includes(asked)) {
        return failed(id, -32022, 'Unsupported protocol version', 400, { supported: [...STATELESS, ...VERSIONS], requested: asked })
      }
      const mismatch = (name: string, body: unknown) =>
        failed(id, -32020, `Header mismatch: ${name} header value '${header(name) ?? ''}' does not match body value '${String(body)}'`, 400)
      if (header('MCP-Protocol-Version') !== asked) return mismatch('MCP-Protocol-Version', asked)
      if (header('Mcp-Method') !== method) return mismatch('Mcp-Method', method)
      if (method === 'tools/call' && header('Mcp-Name') !== given.name) return mismatch('Mcp-Name', given.name)
      if (!isObject(meta[META_CAPABILITIES])) return failed(id, -32602, `Invalid params: _meta needs ${META_CAPABILITIES}`, 400)
    }
    const done = (result: Record<string, unknown>): Reply => ({
      status: 200,
      body: { jsonrpc: '2.0', id, result: stateless ? { resultType: 'complete', ...result, _meta: { [META_SERVER]: { name: 'void', title: 'VOID', version } } } : result },
    })
    switch (method) {
      case 'initialize': {
        const wanted = given.protocolVersion
        return done({
          protocolVersion: typeof wanted === 'string' && VERSIONS.includes(wanted) ? wanted : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'void', title: 'VOID', version },
          instructions: INSTRUCTIONS,
        })
      }
      case 'server/discover':
        return done({ supportedVersions: [...STATELESS, ...VERSIONS], capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: 'private' })
      case 'ping':
        return done({})
      case 'tools/list':
        // The tools only change with a new version of VOID; a client may keep the list for a few minutes.
        return done({ tools: listed, ...(stateless ? { ttlMs: 300_000, cacheScope: 'private' } : {}) })
      case 'tools/call': {
        const tool = tools.find((one) => one.name === given.name)
        if (!tool) return failed(id, -32602, `Unknown tool: ${String(given.name)}`)
        try {
          return done({ content: [{ type: 'text', text: JSON.stringify(tool.run(isObject(given.arguments) ? given.arguments : {})) }], isError: false })
        } catch (error) {
          // What was asked could not be done: the assistant is told why, and may try again.
          if (error instanceof ToolProblem) return done({ content: [{ type: 'text', text: error.message }], isError: true })
          console.error(`mcp: ${tool.name} failed`, error)
          return failed(id, -32603, 'VOID could not do this.')
        }
      }
      default:
        return failed(id, -32601, `Method not found: ${method}`, stateless ? 404 : 200)
    }
  }

  return { handle, tools: listed }
}
