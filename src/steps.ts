/**
 * The steps of a recipe, drawn as a table beside its ingredients: each step stands to the right of the
 * ingredients it brings together, as tall as they are, and a step that takes in the result of others
 * stands to their right.
 *
 *   flour  | mix | progressive | mix
 *   sugar  |     | mix         |
 *   egg    |     |             |
 *   milk   |-----|             |
 *   beer   |-------------------|
 *
 * As in a spreadsheet, a step is one column wide, and the room no step takes is drawn as empty cells:
 * one for each run of free columns beside an ingredient, so every line of the table joins another.
 *
 * A step names the first and the last ingredient it covers, by id; one that names none is said before
 * the ingredients ("Preheat oven 180°C").
 */
export type StepRange = { id: string; text: string; from: string; to: string; position: string }

/** A step's place in the table. Rows count the ingredients from 0, both ends included; columns count the steps' columns from 0. */
export type StepCell = { id: string; text: string; from: number; to: number; column: number }

/** Room beside one ingredient that no step takes: `span` columns from `column`. */
export type StepGap = { row: number; column: number; span: number }

export function layoutSteps(rowIds: string[], steps: StepRange[]): { heads: StepRange[]; cells: StepCell[]; gaps: StepGap[]; columns: number } {
  const sorted = [...steps].sort((a, b) => (a.position === b.position ? (a.id < b.id ? -1 : 1) : a.position < b.position ? -1 : 1))
  // With no ingredient to stand beside, every step is a line above.
  if (rowIds.length === 0) return { heads: sorted, cells: [], gaps: [], columns: 0 }
  const index = new Map(rowIds.map((id, at) => [id, at]))
  const heads: StepRange[] = []
  const cells: StepCell[] = []
  for (const step of sorted) {
    if (!step.from && !step.to) {
      heads.push(step)
      continue
    }
    // An end that names an ingredient that is gone falls back to the recipe's own end.
    const a = index.get(step.from) ?? 0
    const b = index.get(step.to) ?? rowIds.length - 1
    cells.push({ id: step.id, text: step.text, from: Math.min(a, b), to: Math.max(a, b), column: 0 })
  }
  // The shortest first: a step goes right of every step it shares an ingredient with that is already placed.
  // Steps of one height keep the order they were given in ("mix", then "bake").
  const order = cells.map((cell, at) => ({ cell, at })).sort((x, y) => x.cell.to - x.cell.from - (y.cell.to - y.cell.from) || x.at - y.at)
  const placed: StepCell[] = []
  const overlap = (x: StepCell, y: StepCell) => x.from <= y.to && y.from <= x.to
  for (const { cell } of order) {
    for (const before of placed) if (overlap(before, cell)) cell.column = Math.max(cell.column, before.column + 1)
    placed.push(cell)
  }
  const columns = placed.reduce((most, cell) => Math.max(most, cell.column + 1), 0)
  const taken = rowIds.map(() => new Array<boolean>(columns).fill(false))
  for (const cell of placed) for (let row = cell.from; row <= cell.to; row++) taken[row]![cell.column] = true
  const gaps: StepGap[] = []
  taken.forEach((row, at) => {
    let start = -1
    for (let column = 0; column <= columns; column++) {
      if (column < columns && !row[column]) {
        if (start < 0) start = column
      } else if (start >= 0) {
        gaps.push({ row: at, column: start, span: column - start })
        start = -1
      }
    }
  })
  return { heads, cells, gaps, columns }
}
