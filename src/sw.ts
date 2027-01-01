/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { ExpirationPlugin } from 'workbox-expiration'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { syncAll } from './sync/engine.ts'
import { openLocalDb, type Shared } from './sync/localDb.ts'
import { putShared } from './vision/inbox.ts'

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

// Pictures inside articles are kept once seen, up to a limit.
registerRoute(
  ({ url }) => url.pathname.startsWith('/api/img/'),
  new CacheFirst({
    cacheName: 'void-images',
    plugins: [new ExpirationPlugin({ maxEntries: 300, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true })],
  }),
)

// The small pictures of the Vision wall. The page fills and trims this cache itself (vision/smalls.ts).
registerRoute(({ url }) => url.pathname.startsWith('/api/vision/small/'), new CacheFirst({ cacheName: 'void-vision' }))

/**
 * The clips of exercises, which the page keeps whole (vision/smalls.ts), play without the server. A player
 * asks for a video in parts, so a part is cut from the kept file. Any other file of Vision goes to the server as before.
 */
registerRoute(
  ({ url, request }) => request.method === 'GET' && url.pathname.startsWith('/api/vision/file/') && url.search === '',
  async ({ request }) => {
    const kept = await (await caches.open('void-clips')).match(request.url)
    if (!kept) return fetch(request)
    const asked = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? '')
    if (!asked) return kept
    const whole = await kept.blob()
    const start = Number(asked[1])
    const end = asked[2] ? Math.min(Number(asked[2]), whole.size - 1) : whole.size - 1
    if (start >= whole.size || end < start) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${whole.size}` } })
    return new Response(whole.slice(start, end + 1), {
      status: 206,
      headers: {
        'Content-Type': kept.headers.get('Content-Type') ?? 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${whole.size}`,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
      },
    })
  },
)

/**
 * What another app shares to VOID arrives as a form posted to /share (see share_target in vite.config.ts).
 * It is put down on the device, and VOID opens on the wall, where the page picks it up (vision/start.ts).
 * This works offline too: the words go on the wall at once, the files when the server is next in reach.
 * The page takes in only what arrives in the installed app's window, which is where a share leads (vision/start.ts).
 */
registerRoute(
  ({ url }) => url.pathname === '/share',
  async ({ request }) => {
    try {
      // A share comes from the device, with no page behind it. A form on some other site says where it is from, unless it hides it.
      if (request.referrer && new URL(request.referrer).origin !== self.location.origin) return Response.redirect('/vision', 303)
      const form = await request.formData()
      const word = (name: string) => {
        const value = form.get(name)
        return typeof value === 'string' && value.trim() ? value : undefined
      }
      const at = Date.now()
      const shared: Shared[] = []
      for (const file of form.getAll('files')) {
        if (file instanceof File && file.size > 0) shared.push({ at, file, name: file.name })
      }
      const words = { title: word('title'), text: word('text'), url: word('url') }
      // A file often comes with its name again as a title, which is not a note anybody wrote.
      if (words.url || words.text || (words.title && shared.length === 0)) shared.push({ at, words })
      if (shared.length > 0) {
        const db = await openLocalDb()
        try {
          await putShared(db, shared)
        } finally {
          db.close()
        }
      }
    } catch (error) {
      console.error('VOID could not keep what was shared', error)
    }
    return Response.redirect('/vision', 303)
  },
  'POST',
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
