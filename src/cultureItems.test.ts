import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SyncRecord } from '../shared/records.ts'
import { byYear, dateWords, findOwn, lengthWords, listShelf, lookingUntil, ownedResult, ownedTitle, toItems, type CultureItem } from './cultureItems.ts'

const DAY = 24 * 60 * 60 * 1000
const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12).getTime()
const record = (id: string, data: SyncRecord['data']): SyncRecord => ({ collection: 'culture', id, data, stamps: {}, deleted: false }) as SyncRecord
const item = (id: string, more: Partial<CultureItem>): CultureItem => ({
  id, shelf: 'watch', kind: 'film', title: id, typed: '', year: 0, done: false, at: 0, source: 'tmdb', ref: `movie/${id}`, match: '', matchFrom: 0,
  by: '', length: 0, genres: '', summary: '', picture: '', ...more,
})

test('records become items, and half-formed ones are left out', () => {
  const items = toItems([
    record('a', { shelf: 'watch', title: 'Arrival', kind: 'film', year: 2016, done: true, at: 5, source: 'tmdb', ref: 'movie/329865', picture: 'abc' }),
    record('b', { shelf: 'books', title: ' dune ', typed: 'dune', match: 'wait', matchFrom: 7 }),
    record('c', { done: true }),
    record('d', { shelf: 'music', title: 'Nope' }),
    record('e', { shelf: 'watch', title: 'Odd', kind: 'opera', match: 'whatever', year: 'x' }),
  ])
  assert.deepEqual(items.map((entry) => entry.id), ['a', 'b', 'e'])
  assert.deepEqual({ done: items[0]!.done, year: items[0]!.year, picture: items[0]!.picture, match: items[0]!.match }, { done: true, year: 2016, picture: 'abc', match: '' })
  assert.deepEqual({ title: items[1]!.title, match: items[1]!.match, ref: items[1]!.ref, done: items[1]!.done }, { title: 'dune', match: 'wait', ref: '', done: false })
  assert.deepEqual({ kind: items[2]!.kind, match: items[2]!.match, year: items[2]!.year }, { kind: '', match: '', year: 0 })
})

test('a shelf lists what waits newest first, and what is done by year, last marked first', () => {
  const items = [
    item('old', { at: at(2025, 3, 1) }),
    item('new', { at: at(2026, 12, 30) }),
    item('seen-a', { done: true, at: at(2026, 5, 1) }),
    item('seen-b', { done: true, at: at(2026, 11, 2) }),
    item('seen-c', { done: true, at: at(2025, 12, 31) }),
    item('book', { shelf: 'books', kind: 'book', at: at(2026, 1, 1) }),
  ]
  assert.deepEqual(listShelf(items, 'watch', false).map((entry) => entry.id), ['new', 'old'])
  assert.deepEqual(listShelf(items, 'books', false).map((entry) => entry.id), ['book'])
  const journal = byYear(listShelf(items, 'watch', true))
  assert.deepEqual(journal.map((group) => [group.year, group.items.map((entry) => entry.id)]), [[2026, ['seen-b', 'seen-a']], [2025, ['seen-c']]])
})

test('typing finds the shelf\'s own items by the start of any word, accents or not', () => {
  const items = [
    item('1', { title: 'Amélie', at: 1 }),
    item('2', { title: 'Dune', by: 'Denis Villeneuve', at: 2 }),
    item('3', { title: 'Dune: Part Two', done: true, at: 3 }),
    item('4', { title: 'The Prune', at: 4 }),
    item('5', { shelf: 'books', kind: 'book', title: 'Dune', by: 'Frank Herbert', at: 5 }),
    item('6', { title: 'Blade Runner 2049', typed: 'bladerunner sequel', ref: '', at: 6 }),
  ]
  const found = (typed: string, shelf: 'watch' | 'books' = 'watch') => findOwn(items, shelf, typed).map((entry) => entry.id)
  assert.deepEqual(found('dun'), ['2', '3'], 'waiting first; "Prune" is not found by its middle')
  assert.deepEqual(found('amelie'), ['1'])
  assert.deepEqual(found('part dune'), ['3'])
  assert.deepEqual(found('villeneuve'), ['2'])
  assert.deepEqual(found('herbert', 'books'), ['5'])
  assert.deepEqual(found('sequel'), ['6'], 'what was typed counts too')
  assert.deepEqual(found('  '), [])
})

test('what is already on the shelf is recognised, by its source or by its title', () => {
  const items = [item('a', { title: 'The Thing', ref: 'movie/1091' }), item('b', { title: 'Léon', typed: 'leon the professional', ref: '', source: '' }), item('c', { shelf: 'books', title: 'The Thing', ref: 'OL1W', source: 'openlibrary' })]
  assert.equal(ownedResult(items, 'watch', { source: 'tmdb', ref: 'movie/1091' })?.id, 'a')
  assert.equal(ownedResult(items, 'watch', { source: 'tmdb', ref: 'tv/1091' }), undefined)
  assert.equal(ownedResult(items, 'books', { source: 'tmdb', ref: 'movie/1091' }), undefined)
  assert.equal(ownedTitle(items, 'watch', 'thing')?.id, 'a')
  assert.equal(ownedTitle(items, 'watch', 'Leon: The Professional')?.id, 'b')
  assert.equal(ownedTitle(items, 'watch', 'The Things'), undefined)
})

test('lengths and dates are said in the item\'s own terms', () => {
  assert.equal(lengthWords({ kind: 'film', length: 116 }), '1h 56m')
  assert.equal(lengthWords({ kind: 'film', length: 120 }), '2h')
  assert.equal(lengthWords({ kind: 'film', length: 45 }), '45m')
  assert.equal(lengthWords({ kind: 'film', length: 125 }), '2h 05m')
  assert.equal(lengthWords({ kind: 'series', length: 1 }), '1 season')
  assert.equal(lengthWords({ kind: 'series', length: 5 }), '5 seasons')
  assert.equal(lengthWords({ kind: 'book', length: 604 }), '604 pages')
  assert.equal(lengthWords({ kind: 'book', length: 0 }), '')
  assert.equal(lengthWords({ kind: '', length: 90 }), '')

  const now = at(2026, 12, 31)
  assert.equal(dateWords({ shelf: 'watch', done: false, at: at(2026, 12, 30) }, now), 'added 30 Dec')
  assert.equal(dateWords({ shelf: 'watch', done: true, at: at(2026, 3, 4) }, now), 'watched 4 Mar')
  assert.equal(dateWords({ shelf: 'books', done: true, at: at(2025, 3, 4) }, now), 'read 4 Mar 2025')
  assert.equal(dateWords({ shelf: 'books', done: true, at: at(2026, 3, 4) }, now, true), '4 Mar')
  assert.equal(dateWords({ shelf: 'books', done: false, at: 0 }, now), '')
})

test('a title not found is looked for during a month from when it was typed or tried again', () => {
  const now = at(2026, 12, 31)
  assert.equal(lookingUntil({ at: now - 3 * DAY, matchFrom: 0 }, now), now + 27 * DAY)
  assert.equal(lookingUntil({ at: now - 90 * DAY, matchFrom: now - DAY }, now), now + 29 * DAY)
  assert.equal(lookingUntil({ at: now - 31 * DAY, matchFrom: now - 31 * DAY }, now), null)
})
