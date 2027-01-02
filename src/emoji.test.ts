import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { emojiIn, nameEmoji, searchEmoji } from './emoji.ts'

const all = nameEmoji(createRequire(import.meta.url)('emojilib') as Record<string, string[]>)
const found = (typed: string) => searchEmoji(all, typed).map(({ emoji }) => emoji)

test('letters and digits are not taken as an emoji, and an emoji is found whole', () => {
  for (const typed of ['', 'c', 'coat', '12', '#', 'é', '日']) assert.equal(emojiIn(typed), null, typed)
  assert.equal(emojiIn('🧥'), '🧥')
  assert.equal(emojiIn('coat🧥'), '🧥')
  assert.equal(emojiIn('🏋️‍♂️'), '🏋️‍♂️')
  assert.equal(emojiIn('🇫🇷🇵🇹'), '🇫🇷')
  assert.equal(emojiIn('1️⃣'), '1️⃣')
})

test('emoji are found by name, by other words, by the start of a word and in the plural', () => {
  assert.equal(found('coat')[0], '🧥')
  assert.ok(found('jackets').includes('🧥'))
  assert.ok(found('trous').includes('👖'))
  assert.ok(found('Shoe').includes('👟'))
  assert.equal(found('video game')[0], '🎮')
  assert.equal(found('potato')[0], '🥔')
})

test('every word has to fit, and nothing typed or nothing known finds nothing', () => {
  assert.ok(found('red heart').includes('❤️'))
  assert.deepEqual(found('red zzzz'), [])
  assert.deepEqual(found('  '), [])
  assert.ok(searchEmoji(all, 'a').length <= 64)
})
