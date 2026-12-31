import { onStoreChange } from '../sync/store.ts'
import { currentItems, setFields } from './items.ts'
import { fileUrl, type Item } from './item.ts'

/**
 * The picture a video shows on the wall before it plays. The server cannot open a video, a browser
 * can: so a device that can play it takes one frame, hands it to the server as the video's small
 * picture, and writes the video's size and length into the item. Each video is tried once per visit.
 */

const tried = new Set<string>()
let working = false

function once(target: EventTarget, name: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      target.removeEventListener(name, onEvent)
      target.removeEventListener('error', onError)
      resolve(ok)
    }
    const onEvent = () => finish(true)
    const onError = () => finish(false)
    const timer = setTimeout(() => finish(false), ms)
    target.addEventListener(name, onEvent)
    target.addEventListener('error', onError)
  })
}

async function picture(item: Item): Promise<void> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  try {
    const loaded = once(video, 'loadeddata', 30_000)
    video.src = fileUrl(item.file)
    if (!(await loaded) || !video.videoWidth || !video.videoHeight) return
    const size = { w: video.videoWidth, h: video.videoHeight, ...(Number.isFinite(video.duration) && video.duration > 0 ? { secs: Math.round(video.duration) } : {}) }
    // A frame a little way in: the very first is often black.
    const seeked = once(video, 'seeked', 8_000)
    video.currentTime = Math.min(1, (video.duration || 0) / 10)
    await seeked
    const canvas = document.createElement('canvas')
    canvas.width = Math.min(720, size.w)
    canvas.height = Math.round((canvas.width * size.h) / size.w)
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    const frame = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82))
    let small = ''
    if (frame) {
      const res = await fetch(`/api/vision/small/${item.file}`, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: frame })
      if (res.ok) small = ((await res.json()) as { small: string }).small
    }
    setFields(item.id, small ? { ...size, small } : size)
  } catch {
    // This device cannot play the video, or the server is out of reach: another visit, or another device, may do it.
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

async function look(): Promise<void> {
  if (working || !navigator.onLine) return
  working = true
  try {
    for (;;) {
      const item = currentItems().find((candidate) => candidate.kind === 'video' && candidate.file && !candidate.small && !tried.has(candidate.id))
      if (!item) return
      tried.add(item.id)
      await picture(item)
    }
  } finally {
    working = false
  }
}

/** Call once at start. */
export function startPosters(): void {
  let soon: ReturnType<typeof setTimeout> | undefined
  onStoreChange(() => {
    clearTimeout(soon)
    soon = setTimeout(() => void look(), 500)
  })
  void look()
}
