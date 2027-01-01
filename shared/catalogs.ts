/**
 * The sub views of Lists that are catalogues: entries (a machine, a platform, a program, a recipe, a category of clothes), each
 * with rows of two texts (a label and a detail) and an optional note. This says where each keeps its data:
 * the collection of its entries, the collection of its rows, and the two fields of a row whose names are
 * not the same everywhere. Hardware came first and named its own; the others share theirs.
 */
export type CatalogData = { entries: string; rows: string; parent: string; detail: string }

export const CATALOGS = {
  hardware: { entries: 'hardware', rows: 'hardwareParts', parent: 'hardwareId', detail: 'model' },
  games: { entries: 'gamePlatforms', rows: 'games', parent: 'parentId', detail: 'detail' },
  gym: { entries: 'gymPrograms', rows: 'gymExercises', parent: 'parentId', detail: 'detail' },
  recipes: { entries: 'recipes', rows: 'recipeIngredients', parent: 'parentId', detail: 'detail' },
  wardrobe: { entries: 'wardrobe', rows: 'wardrobeItems', parent: 'parentId', detail: 'detail' },
} as const satisfies Record<string, CatalogData>

export type CatalogId = keyof typeof CATALOGS

/** Where the steps of recipes are kept: the one catalogue whose entries have more than rows and a note. */
export const RECIPE_STEPS = 'recipeSteps'

/** The longest name of an entry, and the longest label of a row. */
export const MAX_ENTRY_NAME = 120
export const MAX_LABEL = 160

/**
 * The row collections whose rows may carry a clip: a moving picture or a short video kept on the server with
 * Vision's files (an exercise's movement). Such a row has `file`, the file's id, `small`, the id of its
 * small picture if it has one, `w` and `h`, its size where known, and `clip`, "image" or "video".
 */
export const CLIP_ROWS: readonly string[] = ['gymExercises']

/**
 * The row collections whose rows are counted and may be flagged: the items of the wardrobe. Such a row has
 * `count`, how many there are of it (0 for one that is wanted and not yet owned; a row without the field
 * counts as 1), and `flag`, one of FLAGS or nothing: what is to be done about it.
 */
export const COUNTED_ROWS: readonly string[] = ['wardrobeItems']
export const MAX_COUNT = 999

/** What can be said of a counted row: replace it with better, find one, give it away, or something else to do. */
export const FLAGS = ['improve', 'find', 'give', 'todo'] as const
export type Flag = (typeof FLAGS)[number]
export const FLAG_WORDS: Record<Flag, string> = { improve: 'improve', find: 'find', give: 'give', todo: 'to do' }

/** The flag a word stands for, as typed in a spreadsheet ("TO DO", "give"). Anything else is no flag. */
export function flagOf(word: unknown): Flag | '' {
  if (typeof word !== 'string') return ''
  const clean = word.trim().toLowerCase().replace(/[\s_-]+/g, '')
  return (FLAGS as readonly string[]).includes(clean) ? (clean as Flag) : ''
}

/** A count as kept: a whole number from 0 to MAX_COUNT. Anything else is 1. */
export function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(MAX_COUNT, Math.floor(value)) : 1
}

/**
 * Every entry of a catalogue may carry an icon, shown before its name in the list: `icon`, one character
 * (an emoji, as a rule), or a small square picture the user sent, kept with Vision's files as `file` and
 * `small`. An entry has one or the other, or neither.
 */
export const ENTRY_COLLECTIONS: readonly string[] = Object.values(CATALOGS).map(({ entries }) => entries)

/** An icon as kept: the first character of what was typed, as a reader counts characters, so an emoji made of several parts is one. */
export function iconOf(typed: unknown): string {
  if (typeof typed !== 'string') return ''
  const clean = typed.trim()
  if (!clean) return ''
  const first = typeof Intl.Segmenter === 'function' ? (new Intl.Segmenter().segment(clean)[Symbol.iterator]().next().value?.segment ?? '') : (Array.from(clean)[0] ?? '')
  // A run of joined parts longer than any emoji is not one.
  return first.length <= 32 ? first : ''
}
