import { smallUrl } from './item.ts'

/**
 * Keeps the small picture of every item on this device, so the wall and the lists show their pictures offline.
 * It is handed the ids of all the small pictures there are, and lets go of the others.
 * The service worker serves /api/vision/small/ from this same cache (see sw.ts).
 */

export const SMALL_CACHE = 'void-vision'

let running = false
let again: string[] | null = null

export async function keepSmalls(ids: string[]): Promise<void> {
  if (!('caches' in globalThis)) return
  if (running) {
    again = ids
    return
  }
  running = true
  try {
    const cache = await caches.open(SMALL_CACHE)
    const wanted = new Set(ids.filter(Boolean).map((id) => new URL(smallUrl(id), location.origin).href))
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
          if (res.ok) await cache.put(url, res)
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
      void keepSmalls(queued)
    }
  }
}
