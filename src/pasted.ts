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

/** Whether pasted text is several lines, and so several entries, rather than words for one. */
export function isSeveralLines(pasted: string): boolean {
  return pasted.split(/\r\n|\r|\n/).filter((line) => line.trim()).length > 1
}
