/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { ExpirationPlugin } from 'workbox-expiration'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { syncAll } from './sync/engine.ts'
import { openLocalDb } from './sync/localDb.ts'

declare const self: ServiceWorkerGlobalScope

// Must match SYNC_TAG and CHANNEL in sync/store.ts. They are repeated here because that
// module is page code (it uses React and localStorage) and cannot be loaded in a worker.
const SYNC_TAG = 'void-sync'
const CHANNEL = 'void'

// Take over as soon as a new version is installed. The page loads itself again to match, once
// that will not disturb anyone (see pwa.ts).
void self.skipWaiting()
clientsClaim()

// The whole app is stored on the device at install time, so it opens with no network.
cleanupOutdatedCaches()
precacheAndRoute(self.__WB_MANIFEST)
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api\//] }))

// Thumbnails never change once made. The page fills and trims this cache itself
// (feeds/thumbs.ts), so every article kept for offline reading has its picture.
registerRoute(({ url }) => url.pathname.startsWith('/api/thumb/'), new CacheFirst({ cacheName: 'void-thumbs' }))

// The wide pictures of the card layout are kept once seen, up to a limit. Offline, a card that
// was never seen falls back to its thumbnail.
registerRoute(
  ({ url }) => url.pathname.startsWith('/api/card/'),
  new CacheFirst({
    cacheName: 'void-cards',
    plugins: [new ExpirationPlugin({ maxEntries: 500, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true })],
  }),
)

// The posters of Culture. A poster's address changes when the picture does, and the page fills and trims
// this cache itself (culture.ts), so every film and book on the shelves has its picture offline.
registerRoute(({ url }) => url.pathname.startsWith('/api/culture/picture/'), new CacheFirst({ cacheName: 'void-posters' }))

// Pictures inside articles are kept once seen, up to a limit.
registerRoute(
  ({ url }) => url.pathname.startsWith('/api/img/'),
  new CacheFirst({
    cacheName: 'void-images',
    plugins: [new ExpirationPlugin({ maxEntries: 300, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true })],
  }),
)

/**
 * Background sync: when a page could not reach the server it asks the browser to wake
 * this worker once the network is back, even if VOID has been closed since. Throwing
 * here makes the browser try again later.
 */
async function syncFromWorker(): Promise<void> {
  const db = await openLocalDb()
  try {
    const fetchFn = (url: string, init: RequestInit) => fetch(url, init)
    const { reset } = await self.navigator.locks.request('void-sync', () => syncAll(db, fetchFn))
    new BroadcastChannel(CHANNEL).postMessage(reset ? 'reset' : 'changed')
  } finally {
    db.close()
  }
}

type SyncEvent = ExtendableEvent & { tag: string }

self.addEventListener('sync', (event) => {
  const sync = event as SyncEvent
  if (sync.tag === SYNC_TAG) sync.waitUntil(syncFromWorker())
})
