import type { ArticleMeta } from '../sync/localDb.ts'

/**
 * Keeps the thumbnails of every article on this device, so lists show their pictures
 * offline. The service worker serves /api/thumb/ from this same cache (see sw.ts).
 */

export const THUMB_CACHE = 'void-thumbs'
let database = ''
/**
 * Article ids are only unique within one server database, and thumbnails are cached for good.
 * Naming the database in the address keeps a picture from an earlier database off a new article.
 */
export function setThumbDatabase(epoch: string): void {
  database = epoch.slice(0, 8)
}
export const thumbUrl = (id: number) => `/api/thumb/${id}?v=${database}`
/** The wide picture of the card layout. Not every article has one: the thumbnail then stands in (see Card in FeedsView). */
export const cardUrl = (id: number) => `/api/card/${id}?v=${database}`

let running = false
let again: ArticleMeta[] | null = null

export async function keepThumbs(articles: ArticleMeta[]): Promise<void> {
  if (!('caches' in globalThis)) return
  if (running) {
    again = articles
    return
  }
  running = true
  try {
    const cache = await caches.open(THUMB_CACHE)
    const wanted = new Map(articles.filter((a) => a.thumb).map((a) => [new URL(thumbUrl(a.id), location.origin).href, a]))
    const held = new Set<string>()
    for (const request of await cache.keys()) {
      if (wanted.has(request.url)) held.add(request.url)
      else void cache.delete(request)
    }
    // On a metered connection the pictures are fetched as they come on screen instead.
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
    if (saveData || !navigator.onLine) return
    // Newest first: those are the ones most likely to be looked at.
    const missing = [...wanted.entries()].filter(([url]) => !held.has(url)).sort((a, b) => b[1].id - a[1].id)
    let next = 0
    const worker = async () => {
      while (next < missing.length) {
        const [url] = missing[next++]!
        try {
          const res = await fetch(url)
          if (res.ok) await cache.put(url, res)
        } catch {
          return // Offline or out of space: stop quietly, the next sync tries again.
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
  } finally {
    running = false
    if (again) {
      const queued = again
      again = null
      void keepThumbs(queued)
    }
  }
}
