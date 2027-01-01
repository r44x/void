import { currentClips, currentIconSmalls } from '../catalogs.ts'
import { currentListSmalls } from '../todos.ts'
import type { LocalDb } from '../sync/localDb.ts'
import { onStoreChange } from '../sync/store.ts'
import { dropShared, readInbox } from './inbox.ts'
import { whatWasShared } from './item.ts'
import { addLink, addNote, currentItems } from './items.ts'
import { startLinks } from './links.ts'
import { startPosters } from './posters.ts'
import { keepClips, keepSmalls } from './smalls.ts'
import { addFiles, startUploads } from './uploads.ts'

/** Shares already taken up in this visit: a file stays in the inbox until the server has it. */
const taken = new Set<string>()

/**
 * Puts what other apps shared to VOID on the wall. Words go on at once, even offline. A file is sent
 * to the server first, and stays in the inbox until it is sent or given up on, so closing VOID does not lose it.
 *
 * The share sheet only ever opens the installed app. The same address can be posted to by any web
 * page the user visits, though, and the service worker cannot tell the two apart; that lands in a
 * browser tab, never in the installed app's window. So what arrives in a browser tab is thrown away.
 */
export async function takeShared(db: LocalDb, installed = !matchMedia('(display-mode: browser)').matches): Promise<void> {
  for (const { key, shared } of await readInbox(db)) {
    if (taken.has(key)) continue
    if (!installed) {
      await dropShared(db, key)
      continue
    }
    taken.add(key)
    if (shared.file) {
      addFiles([new File([shared.file], shared.name ?? 'file', { type: shared.file.type })], () => void dropShared(db, key))
      continue
    }
    const what = whatWasShared(shared.words ?? {})
    if (what?.kind === 'link') addLink(what.url, true)
    else if (what) addNote(what.text, true)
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
    soon = setTimeout(() => {
      const clips = currentClips()
      void keepSmalls([...currentItems().map((item) => item.small), ...currentListSmalls(), ...clips.map((clip) => clip.small), ...currentIconSmalls()])
      void keepClips(clips.map((clip) => clip.file))
    }, 2_000)
  }
  onStoreChange(keep)
  addEventListener('online', keep)
  keep()
}
