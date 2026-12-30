/**
 * How VOID looks, as chosen in Settings: light or dark, the accent colour, the font, the size
 * of the text, how tightly lines are packed, and whether articles are listed as lines or as cards. This file only knows the choices and how to put them on a page;
 * where they are kept is src/appearanceStore.ts.
 */

export const THEMES = ['auto', 'dark', 'light'] as const
export type Theme = (typeof THEMES)[number]

/** The page behind everything, per theme. Must match --bg in styles.css. */
export const BACKGROUND = { dark: '#0b0b0c', light: '#f4f2ec' } as const

/**
 * Accent colours. Each has a shade for the dark page and one for the light page, both readable
 * as text on it (appearance.test.ts checks the contrast). None is red, which means trouble here.
 */
export const ACCENTS = [
  { id: 'amber', name: 'amber', dark: '#f2b84b', light: '#8a5a00' },
  { id: 'green', name: 'green', dark: '#8fd46a', light: '#2f6a14' },
  { id: 'teal', name: 'teal', dark: '#5fd3c0', light: '#00695c' },
  { id: 'blue', name: 'blue', dark: '#7fb4ff', light: '#1f55b5' },
  { id: 'violet', name: 'violet', dark: '#b79cff', light: '#5b3fc4' },
  { id: 'pink', name: 'pink', dark: '#f08ad8', light: '#9c1f86' },
] as const
export type AccentId = (typeof ACCENTS)[number]['id']

const MONO_FALLBACK = "ui-monospace, 'Cascadia Mono', Consolas, monospace"
const SANS_FALLBACK = 'system-ui, sans-serif'

/** Fonts for the interface. All but the last ship with the app (see main.tsx), so they work offline. */
export const FONTS = [
  { id: 'jetbrains', name: 'JetBrains Mono', note: 'mono', stack: `'JetBrains Mono', ${MONO_FALLBACK}` },
  { id: 'plex', name: 'IBM Plex Mono', note: 'mono', stack: `'IBM Plex Mono', ${MONO_FALLBACK}` },
  { id: 'atkinson-mono', name: 'Atkinson Hyperlegible Mono', note: 'mono, legible', stack: `'Atkinson Hyperlegible Mono', ${MONO_FALLBACK}` },
  { id: 'inter', name: 'Inter', note: 'sans', stack: `Inter, ${SANS_FALLBACK}` },
  { id: 'atkinson', name: 'Atkinson Hyperlegible Next', note: 'sans, legible', stack: `'Atkinson Hyperlegible Next', ${SANS_FALLBACK}` },
  { id: 'system', name: 'System', note: "this device's own font", stack: SANS_FALLBACK },
] as const
export type FontId = (typeof FONTS)[number]['id']

/** 13, 14 and 15 pixels for interface text; small print and articles grow with it (see styles.css). */
export const TEXT_SIZES = ['normal', 'large', 'larger'] as const
export type TextSize = (typeof TEXT_SIZES)[number]

export const DENSITIES = ['compact', 'normal', 'roomy'] as const
export type Density = (typeof DENSITIES)[number]

/** How the articles of the feeds screen are laid out: one line each, or a grid of large pictures. */
export const FEED_LAYOUTS = ['list', 'cards'] as const
export type FeedLayout = (typeof FEED_LAYOUTS)[number]

/** Which end of the articles comes first: the oldest, to read them in the order they came out, or the newest. */
export const FEED_ORDERS = ['oldest', 'newest'] as const
export type FeedOrder = (typeof FEED_ORDERS)[number]

export type Appearance = { theme: Theme; accent: AccentId; font: FontId; textSize: TextSize; density: Density; feedLayout: FeedLayout; feedOrder: FeedOrder }

export const DEFAULT_APPEARANCE: Appearance = { theme: 'auto', accent: 'amber', font: 'jetbrains', textSize: 'normal', density: 'normal', feedLayout: 'list', feedOrder: 'oldest' }

const oneOf = <T extends string>(choices: readonly T[], value: unknown, fallback: T): T =>
  choices.includes(value as T) ? (value as T) : fallback

/**
 * Makes sense of stored choices. Anything missing or unknown (say, a colour added by a newer
 * version of the app on another device) becomes the default rather than an error.
 */
export function toAppearance(stored: Partial<Record<keyof Appearance, unknown>>): Appearance {
  return {
    theme: oneOf(THEMES, stored.theme, DEFAULT_APPEARANCE.theme),
    accent: oneOf(ACCENTS.map((accent) => accent.id), stored.accent, DEFAULT_APPEARANCE.accent),
    font: oneOf(FONTS.map((font) => font.id), stored.font, DEFAULT_APPEARANCE.font),
    textSize: oneOf(TEXT_SIZES, stored.textSize, DEFAULT_APPEARANCE.textSize),
    density: oneOf(DENSITIES, stored.density, DEFAULT_APPEARANCE.density),
    feedLayout: oneOf(FEED_LAYOUTS, stored.feedLayout, DEFAULT_APPEARANCE.feedLayout),
    feedOrder: oneOf(FEED_ORDERS, stored.feedOrder, DEFAULT_APPEARANCE.feedOrder),
  }
}

/** What applyAppearance needs of the page's root element. */
type Root = {
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  style: { setProperty(name: string, value: string): void }
}

/**
 * The tab icon in the chosen accent, as an address a <link rel="icon"> can point at.
 * The same drawing as public/favicon.svg: a ring on the dark page colour, whatever the theme, so it reads on any tab bar.
 */
export function faviconFor(accentId: AccentId): string {
  const accent = ACCENTS.find((candidate) => candidate.id === accentId)!
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${BACKGROUND.dark}"/><circle cx="32" cy="32" r="16.8" fill="none" stroke="${accent.dark}" stroke-width="4.8"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(drawing)}`
}

/** Puts the choices on the page's root element, where styles.css reads them. */
export function applyAppearance(appearance: Appearance, root: Root): void {
  const set = (name: string, value: string | null) => (value === null ? root.removeAttribute(name) : root.setAttribute(name, value))
  set('data-theme', appearance.theme === 'auto' ? null : appearance.theme)
  set('data-text-size', appearance.textSize === 'normal' ? null : appearance.textSize)
  set('data-density', appearance.density === 'normal' ? null : appearance.density)
  const accent = ACCENTS.find((candidate) => candidate.id === appearance.accent)!
  root.style.setProperty('--accent-dark', accent.dark)
  root.style.setProperty('--accent-light', accent.light)
  root.style.setProperty('--ui-font', FONTS.find((candidate) => candidate.id === appearance.font)!.stack)
}
