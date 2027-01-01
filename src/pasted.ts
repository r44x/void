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

/** A row of a machine in Hardware: which part is which model. */
export type PastedRow = { label: string; model: string }

/**
 * Pasted text as the rows of a machine. Rows copied from a spreadsheet come with a tab between their
 * cells: the first cell that says something is the label, and the rest the model. Typed text may say
 * "label: model" instead. A line with one thing on it is a label whose model is yet to be filled in.
 */
export function pastedRows(pasted: string, maxLabel: number, maxModel: number): PastedRow[] {
  const rows: PastedRow[] = []
  for (const line of pasted.split(/\r\n|\r|\n/)) {
    const cells = line.split('\t').map((cell) => cell.trim()).filter(Boolean)
    if (cells.length === 0) continue
    let [label, model] = [cells[0]!, cells.slice(1).join(' ')]
    const colon = cells.length === 1 ? label.indexOf(': ') : -1
    if (colon > 0) [label, model] = [label.slice(0, colon).trim(), label.slice(colon + 2).trim()]
    rows.push({ label: label.slice(0, maxLabel).trim(), model: model.slice(0, maxModel).trim() })
    if (rows.length === MAX_PASTED) break
  }
  return rows
}

/** A block copied from a spreadsheet as a whole machine: its first line is the name, the others its rows. */
export function pastedMachine(pasted: string, maxName: number, maxLabel: number, maxModel: number): { name: string; rows: PastedRow[] } | null {
  const lines = pasted.split(/\r\n|\r|\n/)
  const first = lines.findIndex((line) => line.trim())
  if (first < 0) return null
  const name = lines[first]!.split('\t').map((cell) => cell.trim()).filter(Boolean).join(' ').slice(0, maxName).trim()
  return { name, rows: pastedRows(lines.slice(first + 1).join('\n'), maxLabel, maxModel) }
}

/** Whether pasted text is several lines, and so several entries, rather than words for one. */
export function isSeveralLines(pasted: string): boolean {
  return pasted.split(/\r\n|\r|\n/).filter((line) => line.trim()).length > 1
}
