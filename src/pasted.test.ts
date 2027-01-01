import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSeveralLines, MAX_PASTED, pastedEntries } from './pasted.ts'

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
