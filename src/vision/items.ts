import { useMemo } from 'react'
import type { VisionFile, VisionLink } from '../../shared/protocol.ts'
import { MAX_TEXT } from '../../shared/schema.ts'
import { planFirst, planMove } from '../../shared/order.ts'
import { getCollection, newId, useCollection, writeMany, type Change } from '../sync/store.ts'
import { MAX_NOTE, tagsOf, toItems, whatIs, type Item } from './item.ts'

/**
 * The Vision wall as this device holds it, and every change made to it. The items are synced records;
 * the files some of them show are kept by the server and only pointed at from here.
 */

export const currentItems = () => toItems(getCollection('vision'))

/** Everything on the wall, in its order. */
export function useItems(): Item[] {
  const records = useCollection('vision')
  return useMemo(() => toItems(records), [records])
}

/** Puts a new item before all the others: a new thing is always the first on the wall. */
function addFirst(fields: Record<string, string | number>): string {
  const id = newId()
  const { position, moves } = planFirst(currentItems())
  const changes: Change[] = moves.map((move) => ({ collection: 'vision', id: move.id, fields: { position: move.position } }))
  writeMany([...changes, { collection: 'vision', id, fields: { ...fields, position, addedAt: Date.now() } }])
  return id
}

export function addNote(text: string, shared = false): string {
  return addFirst({ kind: 'note', text: text.slice(0, MAX_NOTE), ...(shared ? { via: 'share' } : {}) })
}

/** The links added in this visit. This device is the one to have them read; the others hold back a while (see links.ts). */
export const linksAddedHere = new Set<string>()

/** The link shows as its bare address until the server has read it (see links.ts). */
export function addLink(url: string, shared = false): string {
  const id = addFirst({ kind: 'link', url, ...(shared ? { via: 'share' } : {}) })
  linksAddedHere.add(id)
  return id
}

/** Adds what was typed, pasted or shared. Returns the new item's id, or null when there was nothing. */
export function addText(typed: string): string | null {
  const what = whatIs(typed)
  if (!what) return null
  return what.kind === 'link' ? addLink(what.url) : addNote(what.text)
}

function fileFields(file: VisionFile): Record<string, string | number> {
  const fields: Record<string, string | number> = { kind: file.kind, file: file.id, name: file.name, type: file.type, size: file.size, small: file.small ?? '' }
  if (file.w && file.h) Object.assign(fields, { w: file.w, h: file.h })
  if (file.secs) fields.secs = file.secs
  if (file.title) fields.title = file.title
  if (file.by) fields.by = file.by
  return fields
}

/** Adds a file the server now keeps. */
export function addFile(file: VisionFile): string {
  return addFirst(fileFields(file))
}

/** Writes down what the server found behind a link: a page's title and picture, or a file, which the item then becomes. */
export function applyLink(id: string, found: VisionLink): void {
  const fields: Record<string, string | number> =
    found.is === 'file'
      ? { ...fileFields(found.file), fetched: 'yes' }
      : { fetched: 'yes', url: found.url.slice(0, MAX_TEXT), title: found.title, about: found.about, by: found.by, small: found.small ?? '', w: found.w ?? 0, h: found.h ?? 0 }
  writeMany([{ collection: 'vision', id, fields }])
}

export function setFields(id: string, fields: Record<string, string | number>): void {
  writeMany([{ collection: 'vision', id, fields }])
}

export function setNoteText(id: string, text: string): void {
  setFields(id, { text: text.slice(0, MAX_NOTE) })
}

export function setTags(id: string, tags: string[]): void {
  setFields(id, { tags: tagsOf(tags.join('\n')).join('\n') })
}

/** Deleting the item deletes its file from the server too, once this reaches it. */
export function removeItem(id: string): void {
  writeMany([{ collection: 'vision', id, deleted: true }])
}

/** Moves an item to `toIndex` in the order of the whole wall. */
export function moveItem(id: string, toIndex: number): void {
  writeMany(planMove(currentItems(), id, toIndex).map((move) => ({ collection: 'vision', id: move.id, fields: { position: move.position } })))
}

