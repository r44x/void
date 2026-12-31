import { useLayoutEffect, useMemo } from 'react'
import { applyAppearance, BACKGROUND, DEFAULT_APPEARANCE, faviconFor, toAppearance, type Appearance } from './appearance.ts'
import { useCollection, writeMany } from './sync/store.ts'
import type { SyncRecord } from '../shared/records.ts'

/**
 * The look is kept as a few small settings that sync like everything else, so every device
 * follows a change. A copy stays on the device too, so the page is right from its first paint.
 */

const KEYS = ['theme', 'accent', 'font', 'textSize', 'density', 'feedLayout', 'cultureLayout'] as const
const CACHE_KEY = 'void.appearance'

function fromRecords(records: SyncRecord[]): Appearance {
  const stored: Partial<Record<keyof Appearance, unknown>> = {}
  for (const key of KEYS) stored[key] = records.find((record) => record.id === key)?.data.value
  return toAppearance(stored)
}

function show(appearance: Appearance): void {
  applyAppearance(appearance, document.documentElement)
  // The browser's own bars take the page's colour: per device theme, or one colour when the theme is fixed.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const forLight = meta.media.includes('light')
    meta.content = appearance.theme === 'auto' ? (forLight ? BACKGROUND.light : BACKGROUND.dark) : BACKGROUND[appearance.theme]
  }
  // The tab's icon wears the accent. The amber file in index.html stays as it is: it is what shows before this runs.
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  const drawn = appearance.accent === DEFAULT_APPEARANCE.accent ? '/favicon.svg' : faviconFor(appearance.accent)
  if (icon && icon.getAttribute('href') !== drawn) icon.setAttribute('href', drawn)
}

/** Before anything is drawn: dress the page as it was last time on this device. */
export function showRememberedAppearance(): void {
  let remembered: Appearance = DEFAULT_APPEARANCE
  try {
    remembered = toAppearance(JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}') as Partial<Appearance>)
  } catch {
    // Nothing readable is the same as nothing remembered.
  }
  show(remembered)
}

/** The current choices. */
export function useAppearance(): Appearance {
  const settings = useCollection('settings')
  return useMemo(() => fromRecords(settings), [settings])
}

/** Keeps the page dressed as the settings say, whichever device they were last changed on. */
export function useAppearanceOnPage(): void {
  const appearance = useAppearance()
  useLayoutEffect(() => {
    show(appearance)
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(appearance))
    } catch {
      // Without storage the next visit starts from the defaults for a moment.
    }
  }, [appearance])
}

export function changeAppearance(change: Partial<Appearance>): void {
  writeMany(Object.entries(change).map(([id, value]) => ({ collection: 'settings', id, fields: { value } })))
}

export function resetAppearance(): void {
  changeAppearance(DEFAULT_APPEARANCE)
}
