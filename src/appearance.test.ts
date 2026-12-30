import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ACCENTS, applyAppearance, BACKGROUND, DEFAULT_APPEARANCE, faviconFor, FONTS, toAppearance } from './appearance.ts'

/** Relative luminance of "#rrggbb", as WCAG defines it. */
function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

test('every accent colour is readable as text on its page', () => {
  for (const accent of ACCENTS) {
    assert.ok(contrast(accent.dark, BACKGROUND.dark) >= 4.5, `${accent.id} on the dark page: ${contrast(accent.dark, BACKGROUND.dark).toFixed(2)}`)
    assert.ok(contrast(accent.light, BACKGROUND.light) >= 4.5, `${accent.id} on the light page: ${contrast(accent.light, BACKGROUND.light).toFixed(2)}`)
  }
})

test('the stylesheet starts from the same colours and font as the defaults', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  const amber = ACCENTS.find((accent) => accent.id === DEFAULT_APPEARANCE.accent)!
  assert.ok(css.includes(`--accent-dark: ${amber.dark};`))
  assert.ok(css.includes(`--accent-light: ${amber.light};`))
  assert.ok(css.includes(`--ui-font: ${FONTS.find((font) => font.id === DEFAULT_APPEARANCE.font)!.stack};`))
  assert.ok(css.includes(`--bg: ${BACKGROUND.dark};`))
  assert.ok(css.includes(`--bg: ${BACKGROUND.light};`))
})

test('stored choices are read back, and anything unknown falls back to the default', () => {
  assert.deepEqual(toAppearance({}), DEFAULT_APPEARANCE)
  assert.deepEqual(toAppearance({ theme: 'light', accent: 'teal', font: 'inter', textSize: 'larger', density: 'compact', feedLayout: 'cards', feedOrder: 'newest' }), {
    theme: 'light',
    accent: 'teal',
    font: 'inter',
    textSize: 'larger',
    density: 'compact',
    feedLayout: 'cards',
    feedOrder: 'newest',
  })
  assert.equal(DEFAULT_APPEARANCE.feedOrder, 'oldest', 'articles come oldest first until newest first is chosen')
  assert.equal(toAppearance({ feedOrder: 'random' }).feedOrder, 'oldest')
  assert.equal(DEFAULT_APPEARANCE.feedLayout, 'list', 'articles are a list until cards are chosen')
  assert.equal(toAppearance({ feedLayout: 'mosaic' }).feedLayout, 'list')
  assert.deepEqual(toAppearance({ theme: 'sepia', accent: 7, font: null, textSize: 'huge', density: 'roomy' }), { ...DEFAULT_APPEARANCE, density: 'roomy' })
})

test('choices land on the root element, and the defaults leave no mark of theme, size or density', () => {
  const attributes = new Map<string, string>()
  const properties = new Map<string, string>()
  const root = {
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    style: { setProperty: (name: string, value: string) => void properties.set(name, value) },
  }

  applyAppearance({ theme: 'dark', accent: 'blue', font: 'system', textSize: 'large', density: 'roomy', feedLayout: 'cards', feedOrder: 'oldest' }, root)
  assert.deepEqual(Object.fromEntries(attributes), { 'data-theme': 'dark', 'data-text-size': 'large', 'data-density': 'roomy' })
  assert.equal(properties.get('--accent-dark'), '#7fb4ff')
  assert.equal(properties.get('--accent-light'), '#1f55b5')
  assert.equal(properties.get('--ui-font'), 'system-ui, sans-serif')

  applyAppearance(DEFAULT_APPEARANCE, root)
  assert.equal(attributes.size, 0)
  assert.equal(properties.get('--accent-dark'), '#f2b84b')
})

test('the tab icon is the shipped drawing, in the chosen accent', () => {
  const shipped = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8').trim()
  const drawn = (accent: Parameters<typeof faviconFor>[0]) => decodeURIComponent(faviconFor(accent).replace('data:image/svg+xml,', ''))

  assert.equal(drawn('amber').toLowerCase(), shipped.toLowerCase())
  assert.ok(drawn('blue').includes('stroke="#7fb4ff"'))
  assert.ok(faviconFor('blue').startsWith('data:image/svg+xml,'))
  // No raw "#" may be left: in an address it would cut the drawing short.
  assert.ok(!faviconFor('blue').includes('#'))
})
