import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { formatAge } from '../format.ts'
import { useMediaQuery } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { cleanTag, saveUrl, siteOf, sizeWords, timeWords, type Item } from './item.ts'
import { removeItem, setTags } from './items.ts'
import { readAgain } from './links.ts'
import { playVideo, toggleTrack, usePlaying } from './player.ts'

/**
 * An item's menu: its tags, what can be done with it, and deleting it. With a mouse it opens where
 * the right button was pressed; on a phone, or after a held finger, it comes up from the bottom.
 *
 * It is not a modal dialog on purpose. The finger that opened it may still be down, about to drag
 * the card away, and a modal dialog would take the page out from under that finger.
 */

const WHAT: Record<Item['kind'], string> = { note: 'note', image: 'image', link: 'link', audio: 'track', video: 'video', file: 'file' }

/** How much of the bottom of the window the on-screen keyboard covers, so the sheet can stand on top of it. */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const read = () => setInset(Math.max(0, Math.round(window.innerHeight - view.offsetTop - view.height)))
    read()
    view.addEventListener('resize', read)
    view.addEventListener('scroll', read)
    return () => {
      view.removeEventListener('resize', read)
      view.removeEventListener('scroll', read)
    }
  }, [])
  return inset
}

function Tags({ item, known }: { item: Item; known: string[] }) {
  const [typed, setTyped] = useState('')
  const wanted = cleanTag(typed)
  const add = (raw: string) => {
    const tag = cleanTag(raw)
    if (tag && !item.tags.includes(tag)) setTags(item.id, [...item.tags, tag])
    setTyped('')
  }
  const remove = (tag: string) => setTags(item.id, item.tags.filter((other) => other !== tag))
  const offers = known.filter((tag) => !item.tags.includes(tag) && (!wanted || tag.includes(wanted))).slice(0, 8)
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      add(typed)
    } else if (event.key === 'Backspace' && typed === '' && item.tags.length > 0) {
      remove(item.tags.at(-1)!)
    }
  }
  return (
    <div className="v-tags">
      <div className="v-tags-on">
        <Icon name="tag" />
        {item.tags.map((tag) => (
          <button key={tag} type="button" className="v-tag on" aria-label={`Remove the tag ${tag}`} onClick={() => remove(tag)}>
            {tag}
            <Icon name="close" size={12} />
          </button>
        ))}
        <input
          aria-label="Add a tag"
          placeholder="add a tag"
          value={typed}
          maxLength={32}
          enterKeyHint="done"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          onBlur={() => add(typed)}
        />
      </div>
      {offers.length > 0 && (
        <div className="v-tags-known">
          {offers.map((tag) => (
            // Before the field loses the focus, so the tag pressed is the one added and not what was half typed.
            <button key={tag} type="button" className="v-tag" onPointerDown={(event) => event.preventDefault()} onClick={() => add(tag)}>
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

type Props = {
  item: Item
  /** Where the mouse asked for it; null for the sheet at the bottom. */
  at: { x: number; y: number } | null
  /** Every tag in use, the most used first. */
  known: string[]
  onOpen: (item: Item) => void
  onClose: () => void
}

export function ItemPanel({ item, at, known, onOpen, onClose }: Props) {
  const playing = usePlaying()
  const narrow = useMediaQuery('(max-width: 599px)')
  const point = narrow ? null : at
  const panel = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const inset = useKeyboardInset()
  // The finger that opened the sheet may still be down. Lifting it must not count as a tap on whatever
  // the sheet has put under it, so a tap only counts once it has begun on the sheet.
  const begun = useRef(false)
  const meant = (event: MouseEvent) => begun.current || event.detail === 0

  useLayoutEffect(() => {
    if (!point || !panel.current) return setPlace(null)
    const box = panel.current.getBoundingClientRect()
    setPlace({
      left: Math.max(8, Math.min(point.x, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(point.y, window.innerHeight - box.height - 8)),
    })
  }, [point?.x, point?.y, item.id, item.tags.length, deleting])

  useEffect(() => {
    // Opened by the mouse or the keyboard, the menu takes the focus, and gives it back to the card after.
    const before = document.activeElement
    if (point) panel.current?.focus({ preventScroll: true })
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    addEventListener('keydown', onKey)
    return () => {
      removeEventListener('keydown', onKey)
      if (point && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  const act = (event: MouseEvent, what: () => void) => {
    if (!meant(event)) return
    what()
    onClose()
  }
  const name = item.kind === 'note' ? item.text.split('\n')[0]! : item.kind === 'link' ? item.title || item.url : item.title || item.name
  const facts = [
    WHAT[item.kind],
    item.kind === 'link' ? siteOf(item.url) : '',
    item.size > 0 ? sizeWords(item.size) : '',
    item.kind !== 'link' && item.w > 0 && item.h > 0 ? `${item.w}×${item.h}` : '',
    item.secs > 0 ? timeWords(item.secs) : '',
    item.addedAt > 0 ? `added ${formatAge(item.addedAt, Date.now())}` : '',
  ].filter(Boolean)
  const trackGoing = playing?.id === item.id && playing.kind === 'audio' && !playing.paused

  return (
    <>
      <div
        className={point ? 'v-panel-back clear' : 'v-panel-back'}
        onPointerDown={() => (begun.current = true)}
        onClick={(event) => meant(event) && onClose()}
        onContextMenu={(event) => {
          event.preventDefault()
          if (begun.current) onClose()
        }}
      />
      <div
        ref={panel}
        className={point ? 'v-panel at-point' : 'v-panel'}
        role="dialog"
        aria-label="This item"
        tabIndex={-1}
        style={point ? { left: place?.left ?? point.x, top: place?.top ?? point.y, visibility: place ? undefined : 'hidden' } : { bottom: inset }}
        onPointerDown={() => (begun.current = true)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <p className="sheet-title">
          <span>{name}</span>
          <span className="dim">{facts.join(' · ')}</span>
        </p>
        <Tags item={item} known={known} />
        {item.kind === 'note' && (
          <button type="button" onClick={(event) => act(event, () => onOpen(item))}>
            <Icon name="edit" />
            edit
          </button>
        )}
        {item.kind === 'image' && (
          <button type="button" onClick={(event) => act(event, () => onOpen(item))}>
            <Icon name="image" />
            open
          </button>
        )}
        {item.kind === 'video' && (
          <button type="button" onClick={(event) => act(event, () => playVideo(item.id))}>
            <Icon name="play" />
            play
          </button>
        )}
        {item.kind === 'audio' && (
          <button type="button" onClick={(event) => act(event, () => toggleTrack(item.id, item.file, item.secs))}>
            <Icon name={trackGoing ? 'pause' : 'play'} />
            {trackGoing ? 'pause' : 'play'}
          </button>
        )}
        {item.kind === 'link' && (
          <>
            <a href={item.url} target="_blank" rel="noopener noreferrer" onClick={(event) => (meant(event) ? onClose() : event.preventDefault())}>
              <Icon name="external-link" />
              open the site
            </a>
            <button type="button" onClick={(event) => act(event, () => readAgain(item.id))}>
              <Icon name="refresh" />
              read it again
            </button>
          </>
        )}
        {item.file && (
          <a href={saveUrl(item.file)} download={item.name} onClick={(event) => (meant(event) ? onClose() : event.preventDefault())}>
            <Icon name="download" />
            {item.kind === 'file' ? 'download' : 'download the original'}
          </a>
        )}
        {deleting ? (
          <p className="v-confirm">
            <span>{item.file ? 'Delete it and its file for good?' : 'Delete it for good?'}</span>
            <button type="button" className="warn" onClick={(event) => act(event, () => removeItem(item.id))}>
              delete
            </button>
            <button type="button" onClick={(event) => meant(event) && setDeleting(false)}>
              keep
            </button>
          </p>
        ) : (
          <button type="button" className="warn" onClick={(event) => meant(event) && setDeleting(true)}>
            <Icon name="trash" />
            delete
          </button>
        )}
      </div>
    </>
  )
}
