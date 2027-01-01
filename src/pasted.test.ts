import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSeveralLines, MAX_PASTED, pastedEntries, pastedMachine, pastedRows } from './pasted.ts'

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

test('a block copied from a spreadsheet is a machine: its first line the name, the others its rows', () => {
  const block = 'ELIXR GB (Feb 2021)\t\r\nCase\tCooler Master NR200P\r\nCPU\tAMD Ryzen 5 5600X 6 Core AM4\r\nMonitor #1\tSamsung Odyssey OLED G6 360Hz 27"\r\n\t\r\n'
  assert.deepEqual(pastedMachine(block, 120, 80, 2000), {
    name: 'ELIXR GB (Feb 2021)',
    rows: [
      { label: 'Case', model: 'Cooler Master NR200P' },
      { label: 'CPU', model: 'AMD Ryzen 5 5600X 6 Core AM4' },
      { label: 'Monitor #1', model: 'Samsung Odyssey OLED G6 360Hz 27"' },
    ],
  })
  assert.deepEqual(pastedMachine('\n  PIPLEX  \n', 120, 80, 2000), { name: 'PIPLEX', rows: [] })
  assert.equal(pastedMachine(' \n\t\n', 120, 80, 2000), null)
})

test('rows are read from cells, from "label: model", or from a label alone', () => {
  assert.deepEqual(pastedRows('GPU\tMSI GTX970 Gaming 4G (4GB GDDR5) > MSI RTX 3060 Gaming X 12G\n\tSSD\t\tSamsung 970\t1 TB\nRAM: 16GB DDR5\nCooling\nRatio 16:9', 80, 2000), [
    { label: 'GPU', model: 'MSI GTX970 Gaming 4G (4GB GDDR5) > MSI RTX 3060 Gaming X 12G' },
    { label: 'SSD', model: 'Samsung 970 1 TB' },
    { label: 'RAM', model: '16GB DDR5' },
    { label: 'Cooling', model: '' },
    { label: 'Ratio 16:9', model: '' },
  ])
  assert.deepEqual(pastedRows('a very long label\tmodel', 6, 3), [{ label: 'a very', model: 'mod' }])
})
