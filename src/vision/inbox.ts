import type { LocalDb, Shared } from '../sync/localDb.ts'

/**
 * What another app shared to VOID, between its arrival and the wall. The service worker receives
 * a share (see sw.ts) and can only put it down here; the page picks it up when it next runs, which
 * is at once, since a share opens VOID. Nothing here needs the page, so the worker can load it.
 */

const PREFIX = 'inbox:'
const all = () => IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`)

export async function putShared(db: LocalDb, shared: Shared[]): Promise<void> {
  const tx = db.transaction('meta', 'readwrite')
  for (const [index, item] of shared.entries()) {
    void tx.store.put(item, `${PREFIX}${String(item.at).padStart(15, '0')}-${index}-${Math.random().toString(36).slice(2, 10)}`)
  }
  await tx.done
}

/** Everything waiting, oldest first, each with the key to drop it by. */
export async function readInbox(db: LocalDb): Promise<{ key: string; shared: Shared }[]> {
  const tx = db.transaction('meta')
  const [keys, values] = await Promise.all([tx.store.getAllKeys(all()), tx.store.getAll(all())])
  await tx.done
  return keys.map((key, index) => ({ key, shared: values[index] as Shared })).filter((entry) => typeof entry.shared === 'object')
}

export function dropShared(db: LocalDb, key: string): Promise<void> {
  return db.delete('meta', key)
}
