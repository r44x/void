import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SyncRecord } from '../../shared/records.ts'
import { planFirst } from '../../shared/order.ts'
import { cleanTag, matches, sizeWords, siteOf, tagCounts, tagsOf, timeWords, toItems, whatIs, whatWasShared, type Item } from './item.ts'

const record = (id: string, data: SyncRecord['data']): SyncRecord => ({ collection: 'vision', id, data, stamps: {}, deleted: false })

test('records become items in the order of the wall, and half-formed ones are left out', () => {
  const items = toItems([
    record('b', { kind: 'note', position: 'a1', text: 'second' }),
    record('a', { kind: 'link', position: 'a0', url: 'https://example.com/', fetched: 'yes', title: 'Example', tags: 'Read\n#later\nread' }),
    record('c', { kind: 'image', position: 'a2', file: 'f1', small: 'f1', w: 800, h: 600, size: 1234, name: 'p.jpg' }),
    record('no-position', { kind: 'note', text: 'an edit to something never seen created' }),
    record('no-kind', { position: 'a3' }),
    record('odd-kind', { kind: 'hologram', position: 'a4' }),
    record('no-file', { kind: 'image', position: 'a5' }),
    record('tie', { kind: 'note', position: 'a1', text: 'same place, later id' }),
  ])
  assert.deepEqual(items.map((item) => item.id), ['a', 'b', 'tie', 'c'])
  assert.deepEqual(items[0]!.tags, ['read', 'later'])
  assert.deepEqual([items[0]!.fetched, items[1]!.fetched], ['yes', ''])
  assert.deepEqual(toItems([record('s', { kind: 'link', position: 'a0', url: 'https://example.com/', via: 'share' }), record('t', { kind: 'link', position: 'a1', url: 'https://example.com/', via: 'anything else' })]).map((item) => item.via), ['share', ''])
  assert.deepEqual([items[3]!.w, items[3]!.h, items[3]!.secs, items[3]!.title], [800, 600, 0, ''])
})

test('a tag is kept lower case, on one line, without its hash', () => {
  assert.equal(cleanTag('  #Ideas '), 'ideas')
  assert.equal(cleanTag('two   words'), 'two words')
  assert.equal(cleanTag('a,b\nc'), 'a b c')
  assert.equal(cleanTag('#'), '')
  assert.equal(cleanTag('x'.repeat(50)).length, 32)
  assert.deepEqual(tagsOf('one\n\nOne\n two \n'), ['one', 'two'])
  assert.deepEqual(tagsOf(undefined), [])
  assert.equal(tagsOf(Array.from({ length: 30 }, (_, i) => `t${i}`).join('\n')).length, 20)
})

test('typed text that is only a web address is a link, anything else a note', () => {
  assert.deepEqual(whatIs(' https://example.com/a?b=1 '), { kind: 'link', url: 'https://example.com/a?b=1' })
  assert.deepEqual(whatIs('www.example.com'), { kind: 'link', url: 'https://www.example.com/' })
  assert.deepEqual(whatIs('HTTP://EXAMPLE.COM'), { kind: 'link', url: 'http://example.com/' })
  assert.deepEqual(whatIs('see https://example.com'), { kind: 'note', text: 'see https://example.com' })
  assert.deepEqual(whatIs('https://example.com and more'), { kind: 'note', text: 'https://example.com and more' })
  assert.deepEqual(whatIs('example.com'), { kind: 'note', text: 'example.com' })
  assert.deepEqual(whatIs('javascript:alert(1)'), { kind: 'note', text: 'javascript:alert(1)' })
  assert.equal(whatIs('   '), null)
  assert.equal(whatIs('x'.repeat(30_000))!.kind === 'note' && (whatIs('x'.repeat(30_000)) as { text: string }).text.length, 20_000)
})

test('what another app shares is a link when it holds an address, wherever the app put it', () => {
  assert.deepEqual(whatWasShared({ url: 'https://example.com/x' }), { kind: 'link', url: 'https://example.com/x' })
  assert.deepEqual(whatWasShared({ title: 'A headline', text: 'https://example.com/x' }), { kind: 'link', url: 'https://example.com/x' })
  assert.deepEqual(whatWasShared({ text: 'A headline worth reading https://example.com/x' }), { kind: 'link', url: 'https://example.com/x' })
  assert.deepEqual(whatWasShared({ title: 'Quote', text: 'words with no address' }), { kind: 'note', text: 'Quote\nwords with no address' })
  assert.deepEqual(whatWasShared({ text: 'https://example.com/x was nice, I thought' }), { kind: 'note', text: 'https://example.com/x was nice, I thought' })
  assert.equal(whatWasShared({ title: null, text: '', url: null }), null)
})

test('the filter keeps one kind and the items that carry every chosen tag', () => {
  const item = (kind: Item['kind'], tags: string[]) => ({ kind, tags }) as Item
  const items = [item('note', ['a', 'b']), item('image', ['a']), item('image', ['a', 'b']), item('link', [])]
  const count = (kind: Item['kind'] | null, tags: string[]) => items.filter((it) => matches(it, { kind, tags })).length
  assert.deepEqual([count(null, []), count('image', []), count(null, ['a']), count(null, ['a', 'b']), count('image', ['b']), count('video', [])], [4, 2, 3, 2, 1, 0])
  assert.deepEqual(tagCounts(items), [
    { tag: 'a', count: 3 },
    { tag: 'b', count: 2 },
  ])
})

test('sizes, times and sites are written for people', () => {
  assert.deepEqual([sizeWords(512), sizeWords(640_000), sizeWords(1_500_000), sizeWords(48_200_000), sizeWords(2_300_000_000)], ['512 B', '640 KB', '1.5 MB', '48 MB', '2.3 GB'])
  assert.deepEqual([timeWords(0), timeWords(187), timeWords(3765), timeWords(59.9)], ['0:00', '3:07', '1:02:45', '0:59'])
  assert.deepEqual([siteOf('https://www.example.com/a/b'), siteOf('http://sub.example.org:8080/'), siteOf('nonsense')], ['example.com', 'sub.example.org', ''])
})

test('a new item gets a place before all the others', () => {
  const first = planFirst([])
  assert.deepEqual(first.moves, [])
  const second = planFirst([{ id: 'a', position: first.position }])
  assert.ok(second.position < first.position)
  assert.deepEqual(second.moves, [])
  const third = planFirst([{ id: 'b', position: second.position }, { id: 'a', position: first.position }])
  assert.ok(third.position < second.position)
  // A position from elsewhere that this scheme cannot count down from: everything is given a fresh place, in the same order.
  const odd = planFirst([{ id: 'x', position: '' }, { id: 'y', position: '!!' }])
  assert.deepEqual(odd.moves.map((move) => move.id), ['x', 'y'])
  assert.ok(odd.position < odd.moves[0]!.position && odd.moves[0]!.position < odd.moves[1]!.position)
})
