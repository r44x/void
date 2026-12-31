import { useCallback, useEffect, useMemo, useState } from 'react'
import { useOnline } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { navigate, useQuery } from '../router.tsx'
import { AddBox } from '../vision/AddBox.tsx'
import { cleanTag, KIND_WORDS, KINDS, matches, tagCounts, type Filter, type Item, type Kind } from '../vision/item.ts'
import { addText, useItems } from '../vision/items.ts'
import { ItemPanel } from '../vision/ItemPanel.tsx'
import { Lightbox } from '../vision/Lightbox.tsx'
import { NoteEditor } from '../vision/NoteEditor.tsx'
import { stopPlaying, usePlaying } from '../vision/player.ts'
import { addFiles, dropUpload, useUploads } from '../vision/uploads.ts'
import { Wall, type MenuAsk } from '../vision/Wall.tsx'
import { Steady } from './parts.tsx'

/**
 * Vision: one wall of things worth keeping. Notes, links, pictures, music, video and any other file,
 * arranged by hand, the newest first until it is moved.
 */

function filterUrl(filter: Filter): string {
  const query = new URLSearchParams()
  if (filter.kind) query.set('kind', filter.kind)
  for (const tag of filter.tags) query.append('tag', tag)
  const text = query.toString()
  return text ? `/vision?${text}` : '/vision'
}

function Uploads() {
  const uploads = useUploads()
  const online = useOnline()
  if (uploads.length === 0) return null
  return (
    <ul className="v-uploads" aria-label="Files on their way to the server">
      {uploads.map((upload) => (
        <li key={upload.id} className={upload.state === 'failed' ? 'failed' : undefined}>
          <Icon name="upload" className="dim" />
          <span className="v-up-name">{upload.name}</span>
          <span className={upload.state === 'failed' ? 'v-up-state warn' : 'v-up-state dim'}>
            {upload.state === 'failed'
              ? upload.error
              : upload.state === 'sending'
                ? `${Math.floor((upload.sent / Math.max(1, upload.size)) * 100)}%`
                : online
                  ? 'waiting'
                  : 'waiting for the server'}
          </span>
          <button type="button" onClick={() => dropUpload(upload.id)}>
            {upload.state === 'failed' ? 'dismiss' : 'cancel'}
          </button>
          {upload.state !== 'failed' && (
            <span className="v-up-line">
              <span style={{ transform: `scaleX(${upload.size > 0 ? upload.sent / upload.size : 0})` }} />
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

/** Stops what is playing once its item is no longer on the wall: deleted here, or on another device. */
function StopWhenGone({ items }: { items: Item[] }) {
  const playing = usePlaying()
  const gone = playing !== null && !items.some((item) => item.id === playing.id)
  useEffect(() => {
    if (gone) stopPlaying()
  }, [gone])
  return null
}

/** What is being dragged over the window, if it is something the wall can take. */
function carries(event: DragEvent): boolean {
  const types = event.dataTransfer?.types ?? []
  return types.includes('Files') || types.includes('text/uri-list') || types.includes('text/plain')
}

export function VisionView() {
  const items = useItems()
  const query = useQuery()
  const uploads = useUploads()
  const [menu, setMenu] = useState<MenuAsk | null>(null)
  const [open, setOpen] = useState<{ id: string; as: 'picture' | 'note' } | null>(null)
  const [dropping, setDropping] = useState(false)

  const tags = useMemo(() => tagCounts(items), [items])
  const known = useMemo(() => tags.map((entry) => entry.tag), [tags])
  const kinds = useMemo(() => KINDS.filter((kind) => items.some((item) => item.kind === kind)), [items])
  // The filter lives in the address. A kind or a tag nothing carries any more is dropped from it.
  const asked = useMemo<Filter>(() => {
    const kind = query.get('kind') as Kind | null
    return { kind: kind && KINDS.includes(kind) ? kind : null, tags: [...new Set(query.getAll('tag').map(cleanTag).filter(Boolean))] }
  }, [query])
  const filter = useMemo<Filter>(
    () => ({ kind: asked.kind && kinds.includes(asked.kind) ? asked.kind : null, tags: asked.tags.filter((tag) => known.includes(tag)) }),
    [asked, kinds, known],
  )
  const filtering = filter.kind !== null || filter.tags.length > 0
  useEffect(() => {
    if (filterUrl(filter) !== filterUrl(asked) && items.length > 0) navigate(filterUrl(filter), { replace: true })
  }, [filter, asked, items.length])
  const shown = useMemo(() => (filtering ? items.filter((item) => matches(item, filter)) : items), [items, filter, filtering])
  const choose = (next: Filter) => navigate(filterUrl(next), { replace: true })

  // Music and video stop when Vision is left.
  useEffect(() => stopPlaying, [])

  // Pasting anywhere on the page adds what was pasted. In a text field, text is left to the field.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const data = event.clipboardData
      if (!data || document.querySelector('dialog[open]')) return
      if (data.files.length > 0) {
        event.preventDefault()
        addFiles([...data.files])
      } else if (!(event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]'))) {
        if (addText(data.getData('text/plain'))) event.preventDefault()
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [])

  // So does dropping files, text or a link from another window.
  useEffect(() => {
    let depth = 0
    const onEnter = (event: DragEvent) => {
      if (!carries(event)) return
      depth++
      setDropping(true)
    }
    const onLeave = (event: DragEvent) => {
      if (!carries(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDropping(false)
    }
    const onOver = (event: DragEvent) => {
      if (!carries(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDrop = (event: DragEvent) => {
      if (!carries(event)) return
      event.preventDefault()
      depth = 0
      setDropping(false)
      const data = event.dataTransfer!
      // A folder cannot be sent; the files in it can, one by one.
      const files = [...data.items].filter((entry) => entry.kind === 'file' && !entry.webkitGetAsEntry?.()?.isDirectory).map((entry) => entry.getAsFile())
      if (files.length > 0) addFiles(files.filter((file): file is File => file !== null))
      else if (data.files.length === 0) addText(data.getData('text/uri-list').split('\n').find((line) => line && !line.startsWith('#')) || data.getData('text/plain'))
    }
    addEventListener('dragenter', onEnter)
    addEventListener('dragleave', onLeave)
    addEventListener('dragover', onOver)
    addEventListener('drop', onDrop)
    return () => {
      removeEventListener('dragenter', onEnter)
      removeEventListener('dragleave', onLeave)
      removeEventListener('dragover', onOver)
      removeEventListener('drop', onDrop)
    }
  }, [])

  const menuItem = menu ? items.find((item) => item.id === menu.id) : undefined
  const openItem = open ? items.find((item) => item.id === open.id) : undefined
  // The same function every time, so the cards are not all drawn again when anything on the page changes.
  const onOpen = useCallback((item: Item) => {
    if (item.kind === 'note') setOpen({ id: item.id, as: 'note' })
    else if (item.kind === 'image') setOpen({ id: item.id, as: 'picture' })
  }, [])
  const step = (by: -1 | 1) => {
    const pictures = shown.filter((item) => item.kind === 'image')
    const next = pictures[pictures.findIndex((item) => item.id === open?.id) + by]
    if (next) setOpen({ id: next.id, as: 'picture' })
  }

  return (
    <div className={dropping ? 'vision dropping' : 'vision'}>
      <AddBox />
      {(kinds.length > 1 || tags.length > 0) && (
        <nav className="v-filter" aria-label="Show">
          <button type="button" aria-pressed={!filtering} onClick={() => choose({ kind: null, tags: [] })}>
            <Steady>all</Steady>
          </button>
          {kinds.length > 1 &&
            kinds.map((kind) => (
              <button key={kind} type="button" aria-pressed={filter.kind === kind} onClick={() => choose({ ...filter, kind: filter.kind === kind ? null : kind })}>
                <Steady>{KIND_WORDS[kind]}</Steady>
              </button>
            ))}
          {tags.map(({ tag }) => {
            const on = filter.tags.includes(tag)
            return (
              <button
                key={tag}
                type="button"
                className="v-filter-tag"
                aria-pressed={on}
                onClick={() => choose({ ...filter, tags: on ? filter.tags.filter((other) => other !== tag) : [...filter.tags, tag] })}
              >
                <Steady>{`#${tag}`}</Steady>
              </button>
            )
          })}
        </nav>
      )}
      <Uploads />
      <StopWhenGone items={items} />
      {items.length === 0 && uploads.length === 0 ? (
        <div className="empty">
          <p className="dim">Nothing kept yet</p>
          <p className="dim">Type a note or paste a link above, or add files. Pasting and dropping onto the page work too.</p>
        </div>
      ) : (
        <Wall items={shown} canDrag={!filtering} lifted={menuItem?.id ?? null} onMenu={setMenu} onOpen={onOpen} />
      )}
      {menu && menuItem && (
        <ItemPanel key={menuItem.id} item={menuItem} at={menu.touch ? null : menu} known={known} onOpen={onOpen} onClose={() => setMenu(null)} />
      )}
      {openItem && open?.as === 'picture' && <Lightbox item={openItem} onClose={() => setOpen(null)} onStep={step} />}
      {openItem && open?.as === 'note' && <NoteEditor key={openItem.id} item={openItem} onClose={() => setOpen(null)} />}
      {dropping && <p className="v-drop">drop to keep it here</p>}
    </div>
  )
}
