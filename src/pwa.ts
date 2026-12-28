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

export function startServiceWorker() {
  if (state === 'unsupported') return
  registerSW({ immediate: true, onOfflineReady: () => set('ready') })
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
