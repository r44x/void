import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSteamPlaceholderTitle, steamCreatorFeed } from './steam.ts'

const page = (title: string, data: string) => `<html><head><title>${title}</title></head><body><div data-props="${data}"></div></body></html>`

test('a Steam developer page leads to that developer\'s own news feed, under its name', () => {
  const html = page('Steam Developer: Valve', '{&quot;clanAccountID&quot;:4,&quot;items&quot;:[]}')
  assert.deepEqual(steamCreatorFeed('https://store.steampowered.com/developer/valve', html), {
    url: 'https://store.steampowered.com/feeds/news/group/4/',
    name: 'Valve',
  })
})

test('publisher, franchise and curator pages work the same way, with names decoded', () => {
  const html = page('Steam Publisher: Bits &amp; Pieces', '{"clanAccountID":1012195}')
  for (const kind of ['publisher', 'franchise', 'curator']) {
    assert.deepEqual(steamCreatorFeed(`https://store.steampowered.com/${kind}/bits/`, html), {
      url: 'https://store.steampowered.com/feeds/news/group/1012195/',
      name: 'Bits & Pieces',
    })
  }
})

test('other pages, other sites and pages without a group number are left alone', () => {
  const html = page('Steam Developer: Valve', '{&quot;clanAccountID&quot;:4}')
  assert.equal(steamCreatorFeed('https://store.steampowered.com/app/440/', html), null)
  assert.equal(steamCreatorFeed('https://store.steampowered.com.evil.example/developer/valve', html), null)
  assert.equal(steamCreatorFeed('https://example.com/developer/valve', html), null)
  assert.equal(steamCreatorFeed('https://store.steampowered.com/developer/valve', page('Steam Developer: Valve', '{}')), null)
  assert.equal(steamCreatorFeed('not an address', html), null)
})

test('a page with no usable title still gives the feed, without a name', () => {
  assert.deepEqual(steamCreatorFeed('https://store.steampowered.com/developer/valve', '<div data-props="{&quot;clanAccountID&quot;:4}">'), {
    url: 'https://store.steampowered.com/feeds/news/group/4/',
    name: null,
  })
})

test('Steam\'s numbered feed titles are recognised as placeholders', () => {
  assert.equal(isSteamPlaceholderTitle('4 RSS Feed'), true)
  assert.equal(isSteamPlaceholderTitle('440 RSS Feed '), true)
  assert.equal(isSteamPlaceholderTitle('Valve RSS Feed'), false)
  assert.equal(isSteamPlaceholderTitle('Kernel Notes'), false)
})
