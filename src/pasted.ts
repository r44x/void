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

/** Whether pasted text is several lines, and so several entries, rather than words for one. */
export function isSeveralLines(pasted: string): boolean {
  return pasted.split(/\r\n|\r|\n/).filter((line) => line.trim()).length > 1
}
