import { useSyncExternalStore } from 'react'
import { MAX_VISION_FILE, UPLOAD_PIECE } from '../../shared/limits.ts'
import type { VisionFile } from '../../shared/protocol.ts'
import { newId } from '../sync/store.ts'
import { addFile } from './items.ts'

/**
 * Files on their way to the server. A file goes up in pieces, one after another, and becomes an item
 * of the wall, or a picture in a list, once the server has all of it. The queue lives in memory: closing VOID gives up on
 * what was not sent, and a file that fails part-way starts from where the server says it got to, or
 * from the start. Without the server, files wait here.
 */

export type Upload = {
  id: string
  /** Where it is going: '' for the wall, or the id of a list, of a row that takes it as its clip, or of an entry that takes it as its icon. */
  where: string
  name: string
  size: number
  sent: number
  /** 'waiting': for its turn, or for the server to be reached again. */
  state: 'waiting' | 'sending' | 'failed'
  /** Why it failed, in words. */
  error: string | null
}

type Job = Upload & {
  file: Blob
  type: string
  stop: AbortController
  tries: number
  /** Puts the file where it was going, once the server has it. Words in return say why it could not be. */
  done: (file: VisionFile) => string | void
  gone?: () => void
}

const RETRY_AFTER_MS = [3_000, 10_000, 30_000]
let jobs: Job[] = []
let view = new Map<string, Upload[]>()
const NONE: Upload[] = []
const listeners = new Set<() => void>()
let running = false
let failures = 0
let retry: ReturnType<typeof setTimeout> | undefined

function emit() {
  view = new Map()
  for (const { id, where, name, size, sent, state, error } of jobs) {
    const there = view.get(where) ?? []
    there.push({ id, where, name, size, sent, state, error })
    view.set(where, there)
  }
  for (const listener of listeners) listener()
}

/** The files on their way to one place: the wall, or a list by its id. */
export function useUploads(where = ''): Upload[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => view.get(where) ?? NONE,
  )
}

/** One piece may take this long, on a slow line. After that the request is taken for dead and made again. */
const PIECE_MS = 5 * 60_000

/** Queues files for the server. `gone` is called for each once it is on the wall, or will never be: refused, or taken off the queue. */
export function addFiles(files: (Blob & { name?: string })[], gone?: () => void): void {
  // Each file goes to the top of the wall as it arrives, so the last of them is sent first: the first then ends up first.
  queue([...files].reverse(), '', (file) => void addFile(file), gone)
}

/** Queues pictures for a list, in the order given. `done` is called for each with what the server kept, to put it in the list. */
export function addPictures(listId: string, files: (Blob & { name?: string })[], done: (file: VisionFile) => string | void): void {
  queue(files, listId, done)
}

/** Queues a file to become the clip of a row. `done` is called with what the server kept, to give it to the row. */
export function addClip(rowId: string, file: Blob & { name?: string }, done: (file: VisionFile) => string | void): void {
  queue([file], rowId, done)
}

/** Queues a picture to become the icon of an entry of a catalogue. `done` is called with what the server kept, to give it to the entry. */
export function addIcon(entryId: string, file: Blob & { name?: string }, done: (file: VisionFile) => string | void): void {
  queue([file], entryId, done)
}

function queue(files: (Blob & { name?: string })[], where: string, done: Job['done'], gone?: () => void): void {
  for (const file of files) {
    const tooLarge = file.size > MAX_VISION_FILE
    jobs.push({
      id: newId(),
      where,
      name: file.name || 'file',
      size: file.size,
      sent: 0,
      state: tooLarge || file.size === 0 ? 'failed' : 'waiting',
      error: tooLarge ? 'over 500 MB, which is more than is kept' : file.size === 0 ? 'the file is empty' : null,
      file,
      type: file.type,
      stop: new AbortController(),
      tries: 0,
      done,
      gone,
    })
    if (tooLarge || file.size === 0) gone?.()
  }
  emit()
  void run()
}

/** Takes a file off the queue: one that failed, or one the user no longer wants sent. */
export function dropUpload(id: string): void {
  const job = jobs.find((candidate) => candidate.id === id)
  if (!job) return
  job.stop.abort()
  jobs = jobs.filter((candidate) => candidate !== job)
  job.gone?.()
  emit()
}

/** The server said no to this file, and would again; or the file cannot be read at all, as with a folder. */
class Refused extends Error {}
/** The server was reached and failed. A few of these in a row and the file is given up on, so it does not hold up the others. */
class Failed extends Error {}
const MAX_TRIES = 3

async function words(res: Response): Promise<{ error?: string; have?: number; done?: boolean }> {
  try {
    return (await res.json()) as { error?: string; have?: number; done?: boolean }
  } catch {
    return {}
  }
}

async function send(job: Job): Promise<VisionFile> {
  const stopped = job.stop.signal
  const within = () => (typeof AbortSignal.any === 'function' ? AbortSignal.any([stopped, AbortSignal.timeout(PIECE_MS)]) : stopped)
  try {
    await job.file.slice(0, 1).arrayBuffer()
  } catch {
    throw new Refused('it could not be read')
  }
  for (;;) {
    while (job.sent < job.size) {
      const piece = job.file.slice(job.sent, job.sent + UPLOAD_PIECE)
      const res = await fetch(`/api/vision/upload/${job.id}?at=${job.sent}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: piece, signal: within() })
      const answer = await words(res)
      if (res.status === 409 && answer.done) break
      // The server holds less than we thought, after a restart say: go on from what it has.
      if (res.status === 409 && typeof answer.have === 'number') job.sent = Math.min(answer.have, job.size)
      else if (res.status === 400 || res.status === 413) throw new Refused(answer.error ?? 'the server would not take it')
      else if (!res.ok || typeof answer.have !== 'number') throw new Failed(`the server failed (status ${res.status})`)
      else job.sent = answer.have
      emit()
    }
    const res = await fetch(`/api/vision/upload/${job.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: job.name, type: job.type, size: job.size }),
      signal: within(),
    })
    if (res.ok) return (await res.json()) as VisionFile
    const answer = await words(res)
    if ((res.status === 409 || res.status === 404) && typeof answer.have === 'number' && answer.have < job.size) {
      job.sent = answer.have
      continue
    }
    if (res.status >= 400 && res.status < 500) throw new Refused(answer.error ?? 'the server would not take it')
    throw new Failed(`the server failed (status ${res.status})`)
  }
}

async function run(): Promise<void> {
  if (running) return
  running = true
  clearTimeout(retry)
  try {
    for (;;) {
      const job = jobs.find((candidate) => candidate.state === 'waiting')
      if (!job) return
      job.state = 'sending'
      emit()
      try {
        const file = await send(job)
        failures = 0
        // Dropped while its last request was on the way: the file is on the server, where nothing points at it, and is cleared in time.
        if (!jobs.includes(job)) continue
        const problem = job.done(file)
        if (problem) throw new Refused(problem)
        jobs = jobs.filter((candidate) => candidate !== job)
        job.gone?.()
      } catch (error) {
        if (!jobs.includes(job)) continue
        if (error instanceof Failed) job.tries++
        if (error instanceof Refused || job.tries >= MAX_TRIES) {
          job.state = 'failed'
          job.error = (error as Error).message.replace(/\.$/, '')
          // Trying again would change nothing, so it is not kept for another visit either.
          if (error instanceof Refused) job.gone?.()
        } else {
          // The server is out of reach. Everything waits, and is tried again after a while or when the network returns.
          job.state = 'waiting'
          emit()
          retry = setTimeout(() => void run(), RETRY_AFTER_MS[Math.min(failures, RETRY_AFTER_MS.length - 1)])
          failures++
          return
        }
      }
      emit()
    }
  } finally {
    running = false
  }
}

/** Call once at start: files that were waiting for the server go as soon as it can be reached. */
export function startUploads(): void {
  addEventListener('online', () => void run())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void run()
  })
}
