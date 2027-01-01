import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSeveralLines, MAX_PASTED, pastedEntries, pastedCatalogEntry, pastedRecipeTable, pastedRows, pastedWardrobe, type PasteRules } from './pasted.ts'

const texts = (pasted: string) => pastedEntries(pasted, 2000).map((entry) => entry.text)

test('each line that says something is an entry, in the order pasted', () => {
  assert.deepEqual(texts("Asteroids\nAvenging Spirit\r\n\r\n  Pokémon Version Argent  \n\t\nZelda Link's Awakening\n"), [
    'Asteroids',
    'Avenging Spirit',
    'Pokémon Version Argent',
    "Zelda Link's Awakening",
  ])
})

test("a copied list's bullets and checkboxes are dropped, and a tick is kept", () => {
  assert.deepEqual(pastedEntries('- milk\n* eggs\n• bread\n- [ ] call Ana\n- [x] pay rent\n[X] book train', 2000), [
    { text: 'milk', done: false },
    { text: 'eggs', done: false },
    { text: 'bread', done: false },
    { text: 'call Ana', done: false },
    { text: 'pay rent', done: true },
    { text: 'book train', done: true },
  ])
})

test('what only looks like a mark is left alone', () => {
  assert.deepEqual(texts('1942\n2. Liga\n-5 degrees\nYu-Gi-Oh! Duel des Ténèbres (GBC)\n*NSYNC\n[REC] 2'), [
    '1942',
    '2. Liga',
    '-5 degrees',
    'Yu-Gi-Oh! Duel des Ténèbres (GBC)',
    '*NSYNC',
    '[REC] 2',
  ])
})

test('a line too long for an entry is cut, and a paste too long for a list is cut', () => {
  assert.deepEqual(texts(`${'a'.repeat(30)}\nshort`).map((text) => text.length), [30, 5])
  assert.equal(pastedEntries('a'.repeat(30), 10)[0]!.text.length, 10)
  assert.equal(pastedEntries('line\n'.repeat(MAX_PASTED + 50), 2000).length, MAX_PASTED)
})

test('one line, with or without a line break after it, is not several', () => {
  assert.equal(isSeveralLines('Tennis'), false)
  assert.equal(isSeveralLines('Tennis\n'), false)
  assert.equal(isSeveralLines('\n  \nTennis\n\n'), false)
  assert.equal(isSeveralLines('Tennis\nLooney Tunes'), true)
})

const rules = (split: PasteRules['split'], more: Partial<PasteRules> = {}): PasteRules => ({ maxName: 120, maxLabel: 80, maxDetail: 2000, maxNote: 20000, split, ...more })

test('a block copied from a spreadsheet is a machine: its first line the name, the others its rows', () => {
  const block = 'ELIXR GB (Feb 2021)\t\r\nCase\tCooler Master NR200P\r\nCPU\tAMD Ryzen 5 5600X 6 Core AM4\r\nMonitor #1\tSamsung Odyssey OLED G6 360Hz 27"\r\n\t\r\n'
  assert.deepEqual(pastedCatalogEntry(block, rules('colon')), {
    name: 'ELIXR GB (Feb 2021)',
    rows: [
      { label: 'Case', detail: 'Cooler Master NR200P' },
      { label: 'CPU', detail: 'AMD Ryzen 5 5600X 6 Core AM4' },
      { label: 'Monitor #1', detail: 'Samsung Odyssey OLED G6 360Hz 27"' },
    ],
    note: '',
  })
  assert.deepEqual(pastedCatalogEntry('\n  PIPLEX  \n', rules('colon')), { name: 'PIPLEX', rows: [], note: '' })
  assert.equal(pastedCatalogEntry(' \n\t\n', rules('colon')), null)
})

test('rows are read from cells, from "label: detail", or from a label alone', () => {
  assert.deepEqual(pastedRows('GPU\tMSI GTX970 Gaming 4G (4GB GDDR5) > MSI RTX 3060 Gaming X 12G\n\tSSD\t\tSamsung 970\t1 TB\nRAM: 16GB DDR5\nCooling\nRatio 16:9\n- Fan', rules('colon')), [
    { label: 'GPU', detail: 'MSI GTX970 Gaming 4G (4GB GDDR5) > MSI RTX 3060 Gaming X 12G' },
    { label: 'SSD', detail: 'Samsung 970 1 TB' },
    { label: 'RAM', detail: '16GB DDR5' },
    { label: 'Cooling', detail: '' },
    { label: 'Ratio 16:9', detail: '' },
    { label: 'Fan', detail: '' },
  ])
  assert.deepEqual(pastedRows('a very long label\tmodel', rules('colon', { maxLabel: 6, maxDetail: 3 })), [{ label: 'a very', detail: 'mod' }])
})

test('a title of a game is kept whole, whatever it holds', () => {
  assert.deepEqual(pastedCatalogEntry("Game Boy\nZelda: Link's Awakening\n• Tetris\nDiablo II\tx2", rules('none')), {
    name: 'Game Boy',
    rows: [
      { label: "Zelda: Link's Awakening", detail: '' },
      { label: 'Tetris', detail: '' },
      { label: 'Diablo II', detail: 'x2' },
    ],
    note: '',
  })
})

test('an exercise is cut before its sets and reps, and a line without them is left whole, as a heading', () => {
  assert.deepEqual(pastedRows('Day 1: Push\nBench press 4x8 60 kg\nIncline press - 3 × 10\nDips: 3x12\nPlank\t3 × 60 s\n5x5 squats', rules('sets')), [
    { label: 'Day 1: Push', detail: '' },
    { label: 'Bench press', detail: '4x8 60 kg' },
    { label: 'Incline press', detail: '3 × 10' },
    { label: 'Dips', detail: '3x12' },
    { label: 'Plank', detail: '3 × 60 s' },
    { label: '5x5 squats', detail: '' },
  ])
})

test('a whole recipe: the name, its ingredients, and its method after the line that says so', () => {
  const recipe = 'Pancakes\n\nIngredients:\n- 250 g flour\n- Milk: 50 cl\n- 3 eggs\n\nMethod\n1. Mix the flour and the eggs.\n\n2. Add the milk: slowly.\n'
  assert.deepEqual(pastedCatalogEntry(recipe, rules('colon', { method: true })), {
    name: 'Pancakes',
    rows: [
      { label: '250 g flour', detail: '' },
      { label: 'Milk', detail: '50 cl' },
      { label: '3 eggs', detail: '' },
    ],
    note: '1. Mix the flour and the eggs.\n\n2. Add the milk: slowly.',
  })
  assert.equal(pastedCatalogEntry('Soup\nWater\nSalt', rules('colon', { method: true }))!.note, '')
})

test('a recipe copied from a spreadsheet brings its steps: merged cells beside the ingredients they bring together', () => {
  const cell = (text: string, rowSpan = 1, colSpan = 1) => ({ text, rowSpan, colSpan })
  const crumble = [
    [cell('Apple & Raspberries Crumble', 1, 6)],
    [cell('Preheat oven 180°C', 1, 6)],
    [cell('3 apples'), cell('cut in\ncubes'), cell('mix', 2), cell('coat', 3), cell('mix & coat', 5), cell('bake 20 min', 5)],
    [cell('150 g raspberries'), cell('')],
    [cell('½ cup (80 g) sugar'), cell('', 1, 2)],
    [cell('¾ cup (100 g) white flour'), cell('mix', 2, 2), cell('', 2)],
    [cell('50 g butter')],
    [cell('', 1, 6)],
  ]
  assert.deepEqual(pastedRecipeTable(crumble, rules('colon')), {
    name: 'Apple & Raspberries Crumble',
    rows: ['3 apples', '150 g raspberries', '½ cup (80 g) sugar', '¾ cup (100 g) white flour', '50 g butter'].map((label) => ({ label, detail: '' })),
    steps: [
      { text: 'Preheat oven 180°C', from: null, to: null },
      { text: 'cut in cubes', from: 0, to: 0 },
      { text: 'mix', from: 0, to: 1 },
      { text: 'coat', from: 0, to: 2 },
      { text: 'mix & coat', from: 0, to: 4 },
      { text: 'bake 20 min', from: 0, to: 4 },
      { text: 'mix', from: 3, to: 4 },
    ],
    note: '',
  })
  // A selection a column wider than the recipe: the line said before the ingredients no longer reaches the last column, and is still no ingredient.
  const wider = crumble.map((line, at) => (at === 2 ? [...line, cell('')] : line))
  assert.deepEqual(pastedRecipeTable(wider, rules('colon'))?.steps[0], { text: 'Preheat oven 180°C', from: null, to: null })
  assert.equal(pastedRecipeTable(wider, rules('colon'))?.rows.length, 5)
  // Without a merged step it is a plain table of two texts, which is read as text instead.
  assert.equal(pastedRecipeTable([[cell('Carbonara')], [cell('Spaghetti'), cell('400 g')], [cell('Pecorino'), cell('60 g')]], rules('colon')), null)
  assert.equal(pastedRecipeTable([], rules('colon')), null)
})

test('a wardrobe copied from a spreadsheet: a category on the line of its first item, then count, item, size and flag', () => {
  const sheet = [
    'TOTAL\t87\t\tSize\t',
    '3 JACKETS/COATS\t1\tEpic Games rain coat\tL\t',
    '\t2\tPuffer jacket\tM Tall\timprove',
    '\t0\tsmart winter coat black\t\tfind',
    '',
    '2 PANTS\t2\tCargo Trouser - 1 black 1 caramel\t32/Long\t',
    '8 SHOES\t1\tNike Air Force 1\tUK9\tTO DO',
    '\t\tSlippers\t\tgive',
    'MISC\t\t\t\t',
    '\t1\tBelt\t\t',
  ].join('\r\n')
  assert.deepEqual(pastedWardrobe(sheet, rules('none')), [
    {
      name: 'Jackets/coats',
      rows: [
        { label: 'Epic Games rain coat', detail: 'L', count: 1, flag: '' },
        { label: 'Puffer jacket', detail: 'M Tall', count: 2, flag: 'improve' },
        { label: 'smart winter coat black', detail: '', count: 0, flag: 'find' },
      ],
    },
    { name: 'Pants', rows: [{ label: 'Cargo Trouser - 1 black 1 caramel', detail: '32/Long', count: 2, flag: '' }] },
    {
      name: 'Shoes',
      rows: [
        { label: 'Nike Air Force 1', detail: 'UK9', count: 1, flag: 'TO DO' },
        { label: 'Slippers', detail: '', count: 1, flag: 'give' },
      ],
    },
    { name: 'Misc', rows: [{ label: 'Belt', detail: '', count: 1, flag: '' }] },
  ])
})

test('items pasted without a column of categories: with their counts, or by name alone', () => {
  assert.deepEqual(pastedWardrobe('2\tWhite tee\tM\n1\tBlack tee\tL\tgive', rules('none')), [
    {
      name: '',
      rows: [
        { label: 'White tee', detail: 'M', count: 2, flag: '' },
        { label: 'Black tee', detail: 'L', count: 1, flag: 'give' },
      ],
    },
  ])
  assert.deepEqual(pastedWardrobe('White tee\tM\n- Black tee', rules('none'))[0]!.rows, [
    { label: 'White tee', detail: 'M', count: 1, flag: '' },
    { label: 'Black tee', detail: '', count: 1, flag: '' },
  ])
  // A name that is not all capitals is kept as typed.
  assert.equal(pastedWardrobe('Gym T-shirts\t3\tDry fit\tM', rules('none'))[0]!.name, 'Gym T-shirts')
})
