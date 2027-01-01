import assert from 'node:assert/strict'
import { test } from 'node:test'
import { layoutSteps, type StepRange } from './steps.ts'

const step = (id: string, text: string, from: string, to: string): StepRange => ({ id, text, from, to, position: id })
const place = (rows: string[], steps: StepRange[]) => {
  const { heads, cells, gaps, columns } = layoutSteps(rows, steps)
  return {
    heads: heads.map((head) => head.text),
    columns,
    cells: Object.fromEntries(cells.map((cell) => [cell.id, [cell.from, cell.to, cell.column]])),
    gaps: gaps.map((gap) => [gap.row, gap.column, gap.span]),
  }
}

test('steps that take in one another stand one after the other, left to right', () => {
  const crepes = ['flour', 'sugar', 'egg', 'milk', 'beer', 'vanilla']
  assert.deepEqual(place(crepes, [step('1', 'mix', 'flour', 'egg'), step('2', 'progressive mix', 'flour', 'milk'), step('3', 'mix', 'flour', 'vanilla')]), {
    heads: [],
    columns: 3,
    cells: { '1': [0, 2, 0], '2': [0, 3, 1], '3': [0, 5, 2] },
    // Beside the milk one column is free, beside the beer and the vanilla two, drawn as one cell.
    gaps: [[3, 0, 1], [4, 0, 2], [5, 0, 2]],
  })
})

test('a step is one column wide, the room beside it is empty cells, and a line with no ingredient goes above', () => {
  const crumble = ['apples', 'raspberries', 'sugar', 'flour', 'butter']
  const steps = [
    step('0', 'Preheat oven 180°C', '', ''),
    step('1', 'cut in cubes', 'apples', 'apples'),
    step('2', 'mix', 'apples', 'raspberries'),
    step('3', 'coat', 'apples', 'sugar'),
    step('4', 'mix', 'flour', 'butter'),
    step('5', 'mix & coat', 'apples', 'butter'),
    step('6', 'bake 20 min', 'apples', 'butter'),
  ]
  assert.deepEqual(place(crumble, steps), {
    heads: ['Preheat oven 180°C'],
    columns: 5,
    cells: { '1': [0, 0, 0], '2': [0, 1, 1], '3': [0, 2, 2], '4': [3, 4, 0], '5': [0, 4, 3], '6': [0, 4, 4] },
    // As in the sheet: one empty cell under "cut in cubes", one under it and "mix", and two beside the second "mix".
    gaps: [[1, 0, 1], [2, 0, 2], [3, 1, 2], [4, 1, 2]],
  })
})

test('a step whose ingredient is gone, or whose ends are the wrong way round, still has a place; with no ingredients every step is a line', () => {
  assert.deepEqual(place(['a', 'b', 'c'], [step('1', 'mix', 'c', 'a'), step('2', 'rest', 'gone', 'b'), step('3', 'chop', 'b', 'gone')]).cells, {
    '1': [0, 2, 2],
    '2': [0, 1, 0],
    '3': [1, 2, 1],
  })
  assert.deepEqual(place([], [step('2', 'bake', 'a', 'b'), step('1', 'mix', 'a', 'a')]), { heads: ['mix', 'bake'], columns: 0, cells: {}, gaps: [] })
})
