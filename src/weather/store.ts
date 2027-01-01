import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { SyncRecord } from '../../shared/records.ts'
import { byPosition, positionAtEnd } from '../../shared/order.ts'
import { getCollection, newId, useCollection, write } from '../sync/store.ts'
import { forecastUrl, parseForecast, parsePlaces, searchUrl, type Forecast, type FoundPlace } from './forecast.ts'

export type Place = { id: string; name: string; region: string; latitude: number; longitude: number; position: string }

// ---- saved places (synced between devices) ----

function toPlaces(records: SyncRecord[]): Place[] {
  const places: Place[] = []
  for (const { id, data } of records) {
    const { name, region, latitude, longitude, position } = data
    if (typeof name === 'string' && typeof latitude === 'number' && typeof longitude === 'number' && typeof position === 'string') {
      places.push({ id, name, region: typeof region === 'string' ? region : '', latitude, longitude, position })
    }
  }
  return places.sort(byPosition)
}

export function usePlaces(): Place[] {
  const records = useCollection('places')
  const places = useMemo(() => toPlaces(records), [records])
  // A place removed on another device leaves its forecast behind on this one.
  useEffect(() => forgetForecastsExcept(new Set(places.map((place) => place.id))), [places])
  return places
}

export function addPlace(found: FoundPlace): string {
  const id = newId()
  write('places', id, { fields: { ...found, position: positionAtEnd(toPlaces(getCollection('places'))) } })
  return id
}

export function removePlace(id: string): void {
  write('places', id, { deleted: true })
}

// ---- which place this device is looking at ----

const CHOSEN = 'void.place'

/** The place shown on this device: the one last chosen here, or else the first. */
export function useChosenPlace(places: Place[]): [Place | undefined, (id: string) => void] {
  const [chosen, setChosen] = useState(() => {
    try {
      return localStorage.getItem(CHOSEN)
    } catch {
      return null
    }
  })
  const place = places.find((candidate) => candidate.id === chosen) ?? places[0]
  const choose = (id: string) => {
    setChosen(id)
    try {
      localStorage.setItem(CHOSEN, id)
    } catch {
      // Storage is full or switched off: the choice holds until the page is closed.
    }
  }
  return [place, choose]
}

// ---- forecasts (kept on this device, so the last one shows when offline) ----

export type ForecastState = { forecast: Forecast | null; loading: boolean; failed: boolean }

const CACHE = 'void.forecast.'
const FRESH_FOR = 15 * 60_000
const entries = new Map<string, ForecastState>()
const listeners = new Set<() => void>()

function forgetForecastsExcept(kept: Set<string>): void {
  for (const id of entries.keys()) {
    if (!kept.has(id)) entries.delete(id)
  }
  try {
    const stale = Object.keys(localStorage).filter((key) => key.startsWith(CACHE) && !kept.has(key.slice(CACHE.length)))
    for (const key of stale) localStorage.removeItem(key)
  } catch {
    // Storage is switched off: nothing was kept, so there is nothing to forget.
  }
}

function cached(id: string): Forecast | null {
  try {
    const stored = JSON.parse(localStorage.getItem(CACHE + id) ?? 'null') as Forecast | null
    return stored && typeof stored.fetchedAt === 'number' && Array.isArray(stored.hours) && Array.isArray(stored.days) ? stored : null
  } catch {
    return null
  }
}

function stateOf(id: string): ForecastState {
  let state = entries.get(id)
  if (!state) {
    state = { forecast: cached(id), loading: false, failed: false }
    entries.set(id, state)
  }
  return state
}

function set(id: string, state: ForecastState): void {
  entries.set(id, state)
  for (const listener of listeners) listener()
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(15_000)
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/** Fetches a place's forecast unless a recent one is already here. */
export async function refreshForecast(place: Place, force = false): Promise<void> {
  const state = stateOf(place.id)
  if (state.loading) return
  if (!force && state.forecast && Date.now() - state.forecast.fetchedAt < FRESH_FOR) return
  set(place.id, { ...state, loading: true })
  let forecast: Forecast | null = null
  try {
    forecast = parseForecast(await fetchJson(forecastUrl(place.latitude, place.longitude)), Date.now())
  } catch {
    // Offline, or the service is down: the last forecast stays on screen.
  }
  // The place may have been removed while its forecast was on the way.
  if (!entries.has(place.id)) return
  if (forecast) {
    try {
      localStorage.setItem(CACHE + place.id, JSON.stringify(forecast))
    } catch {
      // Storage is full: the forecast still shows, it just will not survive a restart.
    }
    set(place.id, { forecast, loading: false, failed: false })
  } else {
    set(place.id, { forecast: state.forecast, loading: false, failed: true })
  }
}

const NOTHING: ForecastState = { forecast: null, loading: false, failed: false }

/** A place's forecast, kept fresh while it is on screen. */
export function useForecast(place: Place | undefined): ForecastState {
  const id = place?.id
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => (id ? stateOf(id) : NOTHING),
  )

  useEffect(() => {
    if (!place) return
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshForecast(place)
    }
    refresh()
    const timer = setInterval(refresh, 5 * 60_000)
    document.addEventListener('visibilitychange', refresh)
    addEventListener('online', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      removeEventListener('online', refresh)
    }
    // The place's coordinates never change, so its id says it all.
  }, [id])

  return state
}

/** Looks a place up by name. Needs the network. */
export async function searchPlaces(name: string, signal: AbortSignal): Promise<FoundPlace[]> {
  return parsePlaces(await fetchJson(searchUrl(name), signal))
}
