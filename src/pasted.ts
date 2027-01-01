/**
 * Pasted text as the entries of a list: one for each line that says something.
 * A list copied from elsewhere often brings its own marks, which are dropped: a bullet before the
 * text, and a checkbox, whose tick is kept. Numbers are left alone, since a line may begin with one
 * of its own ("1942", "2. Liga").
 */
export type PastedEntry = { text: string; done: boolean }

/** The most entries one paste may make. More than this is a document, not a list. */
export const MAX_PASTED = 1000

const BULLET = /^(?:[-*+•·‣◦–—]\s+)?(?:\[([ xX✓✔]?)\]\s+)?/

export function pastedEntries(pasted: string, maxLength: number): PastedEntry[] {
  const entries: PastedEntry[] = []
  for (const line of pasted.split(/\r\n|\r|\n/)) {
    const marks = BULLET.exec(line.trimStart())!
    const text = line.trimStart().slice(marks[0].length).trim().slice(0, maxLength).trim()
    if (text) entries.push({ text, done: marks[1] !== undefined && marks[1].trim() !== '' })
    if (entries.length === MAX_PASTED) break
  }
  return entries
}

/** A row of an entry in one of the catalogues (Hardware, Games, Gym, Recipes): its two texts. */
export type PastedRow = { label: string; detail: string }

/**
 * How a catalogue reads what is pasted into it. `split` says where a line without cells is cut in two:
 * - "colon": at "label: detail" (Hardware, Recipes)
 * - "sets": before the sets and reps an exercise ends with, "Bench press 4x8 60 kg" (Gym)
 * - "none": nowhere, since a title may hold anything (Games)
 * `method` is for a whole recipe: the lines after one that says "Method" are its note, not rows.
 */
export type PasteRules = { maxName: number; maxLabel: number; maxDetail: number; maxNote: number; split: 'colon' | 'sets' | 'none'; method?: boolean }

const SETS = /^(.*?\S)\s*(?:[:–—-]\s*)?(\d+\s*[x×]\s*\d+.*)$/i
const METHOD = /^(?:method|steps|instructions|directions|preparation|préparation|étapes)\s*:?$/i
const INGREDIENTS = /^(?:ingredients|ingrédients)\s*:?$/i

/**
 * Pasted text as rows. Rows copied from a spreadsheet come with a tab between their cells: the first cell
 * that says something is the label, and the rest the detail. A line of plain text is cut as the rules say,
 * or is a label whose detail is yet to be filled in. A bullet before the text is dropped.
 */
export function pastedRows(pasted: string, rules: PasteRules): PastedRow[] {
  const rows: PastedRow[] = []
  for (const line of pasted.split(/\r\n|\r|\n/)) {
    const cells = line.split('\t').map((cell) => cell.trim()).filter(Boolean)
    if (cells.length === 0) continue
    let label = cells[0]!.slice(BULLET.exec(cells[0]!)![0].length).trim() || cells[0]!
    let detail = cells.slice(1).join(' ')
    if (cells.length === 1 && rules.split === 'colon') {
      const colon = label.indexOf(': ')
      if (colon > 0) [label, detail] = [label.slice(0, colon).trim(), label.slice(colon + 2).trim()]
    } else if (cells.length === 1 && rules.split === 'sets') {
      const sets = SETS.exec(label)
      if (sets) [label, detail] = [sets[1]!, sets[2]!.trim()]
    }
    rows.push({ label: label.slice(0, rules.maxLabel).trim(), detail: detail.slice(0, rules.maxDetail).trim() })
    if (rows.length === MAX_PASTED) break
  }
  return rows
}

/**
 * A pasted block as a whole entry: its first line is the name, the others its rows. For a recipe, a line
 * that only says "Ingredients" is passed over, and everything after one that says "Method" is the method.
 */
export function pastedCatalogEntry(pasted: string, rules: PasteRules): { name: string; rows: PastedRow[]; note: string } | null {
  const lines = pasted.split(/\r\n|\r|\n/)
  const first = lines.findIndex((line) => line.trim())
  if (first < 0) return null
  const name = lines[first]!.split('\t').map((cell) => cell.trim()).filter(Boolean).join(' ').slice(0, rules.maxName).trim()
  let rest = lines.slice(first + 1)
  let note = ''
  if (rules.method) {
    const method = rest.findIndex((line) => METHOD.test(line.trim()))
    if (method >= 0) {
      note = rest.slice(method + 1).map((line) => line.trimEnd()).join('\n').trim().slice(0, rules.maxNote).trim()
      rest = rest.slice(0, method)
    }
    rest = rest.filter((line) => !INGREDIENTS.test(line.trim()))
  }
  return { name, rows: pastedRows(rest.join('\n'), rules), note }
}

/** An item of the wardrobe as pasted: what it is, its size, how many, and its flag as a word. */
export type PastedItem = PastedRow & { count: number; flag: string }

const WHOLE = /^\d{1,3}$/

/** A name written all in capitals ("JACKETS/COATS") reads as a sentence: "Jackets/coats". Any other is left as typed. */
function calm(name: string): string {
  return /\p{Ll}/u.test(name) || !/\p{Lu}/u.test(name) ? name : name.charAt(0) + name.slice(1).toLowerCase()
}

/**
 * A wardrobe copied from a spreadsheet, as categories with their items. A line may be laid out in three ways:
 * - category, count, item, size, flag: the category is said on the line of its first item and the lines
 *   under it leave that cell empty; a number before its name ("3 JACKETS/COATS") is a sum, and dropped
 * - count, item, size, flag: the same without the first column
 * - item, size, flag: where no count is given, which makes one of it
 * A line without an item is passed over, so a line of totals or of headings is. Items said before any
 * category come under a category with no name.
 */
export function pastedWardrobe(pasted: string, rules: PasteRules): { name: string; rows: PastedItem[] }[] {
  const categories: { name: string; rows: PastedItem[] }[] = []
  const lines = pasted.split(/\r\n|\r|\n/).map((line) => line.split('\t').map((cell) => cell.trim()))
  // The block has a column of categories where some line says a count in its second cell, after words or nothing.
  const withCategories = lines.some((cells) => cells.length > 2 && !WHOLE.test(cells[0]!) && WHOLE.test(cells[1]!))
  let made = 0
  for (const cells of lines) {
    if (cells.every((cell) => !cell)) continue
    let category = ''
    let rest: string[]
    let count = 1
    if (withCategories) {
      category = cells[0]!.replace(/^\d+\s+/, '')
      count = WHOLE.test(cells[1] ?? '') ? Number(cells[1]) : 1
      rest = cells.slice(2)
    } else if (WHOLE.test(cells[0]!) && cells.length > 1) {
      count = Number(cells[0])
      rest = cells.slice(1)
    } else {
      rest = cells.slice(cells.findIndex(Boolean))
    }
    const label = (rest[0] ?? '').slice(BULLET.exec(rest[0] ?? '')![0].length).trim()
    if (category && /^total$/i.test(category)) continue
    if (category) categories.push({ name: calm(category).slice(0, rules.maxName).trim(), rows: [] })
    if (!label || made === MAX_PASTED) continue
    if (categories.length === 0) categories.push({ name: '', rows: [] })
    made++
    categories.at(-1)!.rows.push({
      label: label.slice(0, rules.maxLabel).trim(),
      detail: (rest[1] ?? '').slice(0, rules.maxDetail).trim(),
      count,
      flag: rest.slice(2).find(Boolean) ?? '',
    })
  }
  return categories
}

/** A cell of a table on the clipboard, as copied from a spreadsheet: what it says and how many rows and columns it is merged over. */
export type PastedCell = { text: string; rowSpan: number; colSpan: number }
/** A step of a pasted recipe. `from` and `to` count its rows from 0; a step with neither is said before the ingredients. */
export type PastedStep = { text: string; from: number | null; to: number | null }

/**
 * A recipe copied from a spreadsheet where the steps are merged cells beside the ingredients they bring
 * together. The first line is the name and the first column the ingredients; a cell of any other column is
 * a step over the rows it is merged across, and a line merged across the whole table is said before the
 * ingredients. Gives nothing for a table with no merged step: that one is rows of two texts, read as text.
 */
export function pastedRecipeTable(table: PastedCell[][], rules: PasteRules): { name: string; rows: PastedRow[]; steps: PastedStep[]; note: string } | null {
  // Where each cell stands: a cell merged over rows takes its column in the lines below it too.
  type Placed = PastedCell & { line: number; column: number }
  const placed: Placed[] = []
  const taken: boolean[][] = []
  table.forEach((cells, line) => {
    let column = 0
    for (const cell of cells) {
      while (taken[line]?.[column]) column++
      const rowSpan = Math.max(1, Math.min(cell.rowSpan || 1, table.length - line))
      const colSpan = Math.max(1, cell.colSpan || 1)
      for (let down = 0; down < rowSpan; down++) for (let across = 0; across < colSpan; across++) (taken[line + down] ??= [])[column + across] = true
      placed.push({ text: cell.text.replace(/\s+/g, ' ').trim(), rowSpan, colSpan, line, column })
      column += colSpan
    }
  })
  const said = placed.filter((cell) => cell.text)
  const first = said[0]?.line
  if (first === undefined || !said.some((cell) => cell.column > 0 && cell.rowSpan > 1)) return null
  const name = said.filter((cell) => cell.line === first).map((cell) => cell.text).join(' ').slice(0, rules.maxName).trim()

  const rows: PastedRow[] = []
  const steps: PastedStep[] = []
  /** Which row each line of the table became, for the lines that are an ingredient. */
  const rowOf = new Map<number, number>()
  const beside: Placed[] = []
  for (const cell of said) {
    if (cell.line <= first) continue
    if (cell.column > 0) beside.push(cell)
    // A first cell merged into the columns of the steps is no ingredient: it is said before them ("Preheat oven").
    // It need not reach the table's last column, which a selection wider than the recipe moves further right.
    else if (cell.colSpan > 1) steps.push({ text: cell.text.slice(0, rules.maxLabel).trim(), from: null, to: null })
    else if (rows.length < MAX_PASTED) {
      rowOf.set(cell.line, rows.length)
      rows.push({ label: cell.text.slice(0, rules.maxLabel).trim(), detail: '' })
    }
  }
  for (const cell of beside) {
    const covered: number[] = []
    for (let line = cell.line; line < cell.line + cell.rowSpan; line++) if (rowOf.has(line)) covered.push(rowOf.get(line)!)
    const text = cell.text.slice(0, rules.maxLabel).trim()
    steps.push(covered.length > 0 ? { text, from: covered[0]!, to: covered.at(-1)! } : { text, from: null, to: null })
  }
  return { name, rows, steps, note: '' }
}

/** Whether pasted text is several lines, and so several entries, rather than words for one. */
export function isSeveralLines(pasted: string): boolean {
  return pasted.split(/\r\n|\r|\n/).filter((line) => line.trim()).length > 1
}
