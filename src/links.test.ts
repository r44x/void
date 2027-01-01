import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textParts } from './links.ts'

test('a text without an address is one piece, and an empty one none', () => {
  assert.deepEqual(textParts('Vendre Steam Deck'), ['Vendre Steam Deck'])
  assert.deepEqual(textParts('see the www of things'), ['see the www of things'])
  assert.deepEqual(textParts(''), [])
})

test('an address alone, and addresses among words', () => {
  assert.deepEqual(textParts('https://acrnm.com/'), [{ text: 'https://acrnm.com/', href: 'https://acrnm.com/' }])
  assert.deepEqual(textParts('TOTO seat http://en.edo-products.com/x?a=1#top then www.example.co.uk/shop'), [
    'TOTO seat ',
    { text: 'http://en.edo-products.com/x?a=1#top', href: 'http://en.edo-products.com/x?a=1#top' },
    ' then ',
    { text: 'www.example.co.uk/shop', href: 'https://www.example.co.uk/shop' },
  ])
  assert.deepEqual(textParts('one\nhttps://a.example/1\nhttps://b.example/2'), [
    'one\n',
    { text: 'https://a.example/1', href: 'https://a.example/1' },
    '\n',
    { text: 'https://b.example/2', href: 'https://b.example/2' },
  ])
})

test('what ends the sentence or closes a bracket is not part of the address', () => {
  assert.deepEqual(textParts('Read https://example.com/a.'), ['Read ', { text: 'https://example.com/a', href: 'https://example.com/a' }, '.'])
  assert.deepEqual(textParts('(see https://example.com/a), ok?'), ['(see ', { text: 'https://example.com/a', href: 'https://example.com/a' }, '), ok?'])
  assert.deepEqual(textParts('https://en.wikipedia.org/wiki/Void_(astronomy)'), [
    { text: 'https://en.wikipedia.org/wiki/Void_(astronomy)', href: 'https://en.wikipedia.org/wiki/Void_(astronomy)' },
  ])
})

test('only what leads somewhere on the web is a link', () => {
  assert.deepEqual(textParts('javascript://alert(1) and ftp://files.example/x'), ['javascript://alert(1) and ftp://files.example/x'])
  assert.deepEqual(textParts('https://'), ['https://'])
  assert.deepEqual(textParts('awww.cute.example'), ['awww.cute.example'])
  assert.deepEqual(textParts('http://localhost:8080/lists'), [{ text: 'http://localhost:8080/lists', href: 'http://localhost:8080/lists' }])
})
