import type { LocalDb } from '../sync/localDb.ts'
import { onStoreChange } from '../sync/store.ts'
import { dropShared, readInbox } from './inbox.ts'
import { whatWasShared } from './item.ts'
import { addLink, addNote, currentItems } from './items.ts'
import { startLinks } from './links.ts'
import { startPosters } from './posters.ts'
import { keepSmalls } from './smalls.ts'
import { addFiles, startUploads } from './uploads.ts'

/** Shares already taken up in this visit: a file stays in the inbox until the server has it. */
const taken = new Set<string>()

/**
 * Puts what other apps shared to VOID on the wall. Words go on at once, even offline. A file is sent
 * to the server first, and stays in the inbox until that is done, so closing VOID does not lose it.
 */
export async function takeShared(db: LocalDb): Promise<void> {
  for (const { key, shared } of await readInbox(db)) {
    if (taken.has(key)) continue
    taken.add(key)
    if (shared.file) {
      addFiles([new File([shared.file], shared.name ?? 'file', { type: shared.file.type })], () => void dropShared(db, key))
      continue
    }
    const what = whatWasShared(shared.words ?? {})
    if (what?.kind === 'link') addLink(what.url)
    else if (what) addNote(what.text)
    await dropShared(db, key)
  }
}

/** Everything Vision does behind the wall. Call once, after the store has loaded. */
export function startVision(db: LocalDb): void {
  startUploads()
  startLinks()
  startPosters()
  void takeShared(db).catch((error: unknown) => console.error('VOID could not take in what was shared', error))
  let soon: ReturnType<typeof setTimeout> | undefined
  const keep = () => {
    clearTimeout(soon)
    soon = setTimeout(() => void keepSmalls(currentItems()), 2_000)
  }
  onStoreChange(keep)
  addEventListener('online', keep)
  keep()
}
