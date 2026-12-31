import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickMatch, plainTitle, shorten, sourcePage, splitYear } from './culture.ts'

const film = (title: string, year: number, more: { original?: string; by?: string } = {}) => ({ title, year, by: '', ...more })

test('titles are compared without case, accents, punctuation or a leading article', () => {
  assert.equal(plainTitle('  The  Léon: The Professional! '), 'leon the professional')
  assert.equal(plainTitle('Amélie'), plainTitle('amelie'))
  assert.equal(plainTitle('Fast & Furious'), plainTitle('fast and furious'))
  assert.equal(plainTitle('千と千尋の神隠し'), '千と千尋の神隠し')
})

test('a year after a title is told apart from a title that ends in a number', () => {
  assert.deepEqual(splitYear('Dune 2021'), { title: 'Dune', year: 2021 })
  assert.deepEqual(splitYear('Dune (1984)'), { title: 'Dune', year: 1984 })
  assert.deepEqual(splitYear('1917'), { title: '1917', year: 0 })
  assert.deepEqual(splitYear('Apollo 13'), { title: 'Apollo 13', year: 0 })
  assert.deepEqual(splitYear('  The   Thing , 1982 '), { title: 'The Thing', year: 1982 })
})

test('a typed title is matched only when one result plainly carries it', () => {
  const arrival = film('Arrival', 2016)
  assert.equal(pickMatch('arrival', [arrival, film('The Arrival of Wang', 2011)]), arrival)
  assert.equal(pickMatch('Arrival', []), 'none')
  assert.equal(pickMatch('Arival', [arrival]), 'choose', 'a near miss is for the user to confirm')

  const dunes = [film('Dune', 2021), film('Dune', 1984), film('Dune: Part Two', 2024)]
  assert.equal(pickMatch('Dune', dunes), 'choose', 'two things share the title')
  assert.equal(pickMatch('Dune 1984', dunes), dunes[1], 'the year settles it')
  assert.equal(pickMatch('dune (2021)', dunes), dunes[0])
  assert.equal(pickMatch('Dune 1999', dunes), 'choose', 'no Dune of that year')

  const runner = [film('Blade Runner', 1982), film('Blade Runner 2049', 2017)]
  assert.equal(pickMatch('Blade Runner 2049', runner), runner[1], 'a number that is part of the title is not a year')
  assert.equal(pickMatch('blade runner', runner), runner[0])

  const spirited = film('Spirited Away', 2001, { original: '千と千尋の神隠し' })
  assert.equal(pickMatch('千と千尋の神隠し', [spirited]), spirited, 'the title in its own language counts')
})

test('of several results with one name, one far better known than the rest is the match', () => {
  const known = { ...film('Parasite', 2019), weight: 400 }
  const obscure = { ...film('Parasite', 1982), weight: 3 }
  assert.equal(pickMatch('parasite', [obscure, known]), known)
  assert.equal(pickMatch('parasite', [known, { ...obscure, weight: 60 }]), 'choose', 'the other is known too')
  assert.equal(pickMatch('parasite', [{ ...known, weight: 9 }, { ...obscure, weight: 0 }]), 'choose', 'neither is known')
  assert.equal(pickMatch('parasite', [film('Parasite', 2019), film('Parasite', 1982)]), 'choose', 'nothing says which is known')
  assert.equal(pickMatch('parasite 1982', [known, obscure]), obscure, 'a typed year still settles it')
})

test('a book may be typed with its author', () => {
  const books = [film('Dune', 1965, { by: 'Frank Herbert' }), film('Dune', 1999, { by: 'Brian Herbert, Kevin J. Anderson' })]
  assert.equal(pickMatch('Dune', books), 'choose')
  assert.equal(pickMatch('Dune Frank Herbert', books), books[0])
})

test('an item links to its page at its source, and to nothing odd', () => {
  assert.equal(sourcePage('tmdb', 'movie/438631'), 'https://www.themoviedb.org/movie/438631')
  assert.equal(sourcePage('tmdb', 'tv/1396'), 'https://www.themoviedb.org/tv/1396')
  assert.equal(sourcePage('openlibrary', 'OL893415W'), 'https://openlibrary.org/works/OL893415W')
  assert.equal(sourcePage('tmdb', '../../evil'), null)
  assert.equal(sourcePage('elsewhere', 'x'), null)
  assert.equal(sourcePage('tmdb', ''), null)
})

test('a long summary is cut at the end of a word', () => {
  assert.equal(shorten('  A   short one. '), 'A short one.')
  const cut = shorten('word '.repeat(100), 52)
  assert.equal(cut, `${'word '.repeat(10).trim()}…`)
})
