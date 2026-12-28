/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { syncAll } from './sync/engine.ts'
import { openLocalDb } from './sync/localDb.ts'

declare const self: ServiceWorkerGlobalScope

// Must match SYNC_TAG and CHANNEL in sync/store.ts. They are repeated here because that
// module is page code (it uses React and localStorage) and cannot be loaded in a worker.
const SYNC_TAG = 'void-sync'
const CHANNEL = 'void'

// Take over as soon as a new version is installed; the page reloads itself to match.
void self.skipWaiting()
clientsClaim()

// The whole app is stored on the device at install time, so it opens with no network.
cleanupOutdatedCaches()
precacheAndRoute(self.__WB_MANIFEST)
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api\//] }))

/**
 * Background sync: when a page could not reach the server it asks the browser to wake
 * this worker once the network is back, even if VOID has been closed since. Throwing
 * here makes the browser try again later.
 */
async function syncFromWorker(): Promise<void> {
  const db = await openLocalDb()
  try {
    const fetchFn = (url: string, init: RequestInit) => fetch(url, init)
    await self.navigator.locks.request('void-sync', () => syncAll(db, fetchFn))
    new BroadcastChannel(CHANNEL).postMessage('changed')
  } finally {
    db.close()
  }
}

type SyncEvent = ExtendableEvent & { tag: string }

self.addEventListener('sync', (event) => {
  const sync = event as SyncEvent
  if (sync.tag === SYNC_TAG) sync.waitUntil(syncFromWorker())
})
