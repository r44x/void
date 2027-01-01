import { fileUrl, smallUrl } from './item.ts'

/**
 * Keeps files of the server on this device, so that they show offline: the small picture of every item of
 * the wall and of every picture in a list, and the clips of exercises, whole. A keeper is handed the ids of
 * all there is to keep, and lets go of the others. The service worker answers from these same caches (see sw.ts).
 */

export const SMALL_CACHE = 'void-vision'
export const CLIP_CACHE = 'void-clips'
/** A clip larger than this is not kept: it plays with the server in reach only. */
const MAX_CLIP = 30 * 1024 * 1024

function keeper(cacheName: string, urlOf: (id: string) => string, most = Infinity) {
  let running = false
  let again: string[] | null = null
  return async function keep(ids: string[]): Promise<void> {
    if (!('caches' in globalThis)) return
    if (running) {
      again = ids
      return
    }
    running = true
    try {
      const cache = await caches.open(cacheName)
      const wanted = new Set(ids.filter(Boolean).map((id) => new URL(urlOf(id), location.origin).href))
      const held = new Set<string>()
      for (const request of await cache.keys()) {
        if (wanted.has(request.url)) held.add(request.url)
        else void cache.delete(request)
      }
      // On a metered connection the pictures are fetched as they come on screen instead.
      const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
      if (saveData || !navigator.onLine) return
      const missing = [...wanted].filter((url) => !held.has(url))
      let next = 0
      const worker = async () => {
        while (next < missing.length) {
          const url = missing[next++]!
          try {
            const res = await fetch(url)
            if (res.ok && Number(res.headers.get('Content-Length') ?? 0) <= most) await cache.put(url, res)
            else await res.body?.cancel()
          } catch {
            return // Offline or out of space: stop quietly, the next change tries again.
          }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
    } finally {
      running = false
      if (again) {
        const queued = again
        again = null
        void keep(queued)
      }
    }
  }
}

export const keepSmalls = keeper(SMALL_CACHE, smallUrl)
export const keepClips = keeper(CLIP_CACHE, fileUrl, MAX_CLIP)
