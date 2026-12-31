import { useSyncExternalStore } from 'react'
import { registerSW } from 'virtual:pwa-register'

/** Whether a copy of the app is stored on this device, so it opens with no network. */
export type OfflineCopy = 'unsupported' | 'preparing' | 'ready'

let state: OfflineCopy = 'serviceWorker' in navigator ? 'preparing' : 'unsupported'
const listeners = new Set<() => void>()

function set(next: OfflineCopy) {
  if (state === next) return
  state = next
  for (const listener of listeners) listener()
}

const HOUR = 3_600_000

/**
 * A copy served from the machine it is being worked on. There the newest build is the one to look at,
 * and nothing typed into it is worth keeping: it looks for a new build every few seconds and loads it at once.
 */
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
const LOCAL_LOOK_MS = 4_000

/**
 * A new version has taken over behind the page, which must be loaded again to match it. Doing that
 * under someone's hands would throw away what they are typing or reading, so it waits until they
 * look away. Only a page nobody has touched yet (VOID was just opened) is reloaded at once.
 */
function reloadWhenHarmless() {
  if (LOCAL || !touched || document.visibilityState === 'hidden') return window.location.reload()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') window.location.reload()
  })
}

let touched = false

/**
 * A browser looks for a new version only when a page is loaded, and VOID can stay open for days.
 * So it is asked to look whenever VOID comes back into view, at most once an hour.
 */
function lookForUpdates(registration: ServiceWorkerRegistration | undefined) {
  if (!registration) return
  const look = () => void registration.update().catch(() => {})
  if (LOCAL) {
    setInterval(() => document.visibilityState === 'visible' && look(), LOCAL_LOOK_MS)
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && look())
    return
  }
  let lookedAt = Date.now()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - lookedAt < HOUR) return
    lookedAt = Date.now()
    look()
  })
}

export function startServiceWorker() {
  if (state === 'unsupported') return
  for (const kind of ['pointerdown', 'keydown'] as const) addEventListener(kind, () => (touched = true), { once: true, capture: true })
  registerSW({
    immediate: true,
    onOfflineReady: () => set('ready'),
    onNeedReload: reloadWhenHarmless,
    onRegisteredSW: (_url, registration) => lookForUpdates(registration),
  })
  // On later visits the worker is already active, and it only activates after caching the app.
  void navigator.serviceWorker.ready.then(() => set('ready'))
}

export function useOfflineCopy(): OfflineCopy {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}
