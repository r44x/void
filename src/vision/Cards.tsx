import { memo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Icon } from '../icons.tsx'
import { fileUrl, saveUrl, siteOf, sizeWords, smallUrl, timeWords, type Item } from './item.ts'
import { playVideo, seekTrack, stopPlaying, toggleTrack, type Playing } from './player.ts'

/**
 * How each kind of thing looks on the wall. A card has no caption and no buttons of its own beyond
 * what plays it: pressing it does the one thing its kind is for, and everything else is in its menu.
 */

/** The tallest a picture stands on the wall, as width over height: anything taller is cut, from its top. */
const TALLEST = 0.4

const ADDRESS = /(https?:\/\/[^\s<>"]+)/g

/** A note's text with its web addresses made into links. */
function NoteText({ text }: { text: string }) {
  const out: ReactNode[] = []
  for (const [index, part] of text.split(ADDRESS).entries()) {
    if (index % 2 === 0) {
      out.push(part)
      continue
    }
    // A full stop or bracket after an address belongs to the sentence, not to the address.
    const tail = /[.,;:!?)\]]+$/.exec(part)?.[0] ?? ''
    const address = tail ? part.slice(0, -tail.length) : part
    out.push(
      <a key={index} href={address} target="_blank" rel="noopener noreferrer" draggable={false} onClick={(event) => event.stopPropagation()}>
        {address}
      </a>,
      tail,
    )
  }
  return <>{out}</>
}

function Picture({ id, w, h, tallest = TALLEST, original }: { id: string; w: number; h: number; tallest?: number; original?: string }) {
  const ratio = w > 0 && h > 0 ? Math.max(w / h, tallest) : undefined
  return (
    <img
      className="v-pic"
      src={id ? smallUrl(id) : original}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      style={ratio ? { aspectRatio: String(ratio) } : undefined}
    />
  )
}

function Video({ item, playing, onOpen }: { item: Item; playing: boolean; onOpen: () => void }) {
  const [failed, setFailed] = useState(false)
  const ratio = item.w > 0 && item.h > 0 ? Math.max(item.w / item.h, 0.5) : 16 / 9
  if (playing && !failed) {
    return (
      <div className="v-face v-video playing" data-nodrag>
        <video
          src={fileUrl(item.file)}
          poster={item.small ? smallUrl(item.small) : undefined}
          controls
          autoPlay
          playsInline
          style={{ aspectRatio: String(ratio) }}
          onEnded={stopPlaying}
          onError={() => setFailed(true)}
        />
        <button type="button" className="v-stop" aria-label="Close the video" onClick={stopPlaying}>
          <Icon name="close" size={16} />
        </button>
      </div>
    )
  }
  if (failed) {
    // This device cannot play it, or the server is out of reach: it can still be saved.
    return (
      <a className="v-face v-file" href={saveUrl(item.file)} download={item.name} draggable={false}>
        <Icon name="video" size={22} />
        <span className="v-words">
          <span className="v-title">{item.name}</span>
          <span className="v-meta">cannot play here · {sizeWords(item.size)}</span>
        </span>
      </a>
    )
  }
  return (
    <button type="button" className="v-face v-video" aria-label={`Play ${item.name}`} onClick={onOpen}>
      {item.small ? (
        <Picture id={item.small} w={item.w} h={item.h} tallest={0.5} />
      ) : (
        <span className="v-blank" style={{ aspectRatio: String(ratio) }}>
          <span className="v-blank-name">{item.name}</span>
        </span>
      )}
      <span className="v-glyph">
        <Icon name="play" size={20} />
      </span>
      {item.secs > 0 && <span className="v-length">{timeWords(item.secs)}</span>}
    </button>
  )
}

function Track({ item, playing }: { item: Item; playing: Playing }) {
  const mine = playing?.kind === 'audio' && playing.id === item.id ? playing : null
  const length = mine && mine.length > 0 ? mine.length : item.secs
  const time = mine ? mine.time : 0
  const going = mine !== null && !mine.paused
  const toggle = () => toggleTrack(item.id, item.file, item.secs)
  const seekTo = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width > 0) seekTrack((event.clientX - box.left) / box.width)
  }
  const onKey = (event: KeyboardEvent) => {
    if (!mine || !(length > 0) || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    seekTrack((time + (event.key === 'ArrowLeft' ? -5 : 5)) / length)
  }
  return (
    <div className={mine ? 'v-face v-track current' : 'v-face v-track'}>
      <button type="button" className="v-track-main" aria-label={going ? `Pause ${item.title || item.name}` : `Play ${item.title || item.name}`} onClick={toggle}>
        {item.small && <Picture id={item.small} w={1} h={1} />}
        <span className="v-track-row">
          <span className="v-play">
            <Icon name={going ? 'pause' : 'play'} size={16} />
          </span>
          <span className="v-words">
            <span className="v-title">{item.title || item.name}</span>
            {item.by && <span className="v-meta">{item.by}</span>}
          </span>
        </span>
      </button>
      <div
        className="v-seek"
        data-nodrag
        role="slider"
        aria-label="Position in the track"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(time)}
        aria-valuetext={`${timeWords(time)} of ${timeWords(length)}`}
        aria-disabled={mine ? undefined : true}
        tabIndex={mine ? 0 : -1}
        onKeyDown={onKey}
        onPointerDown={(event) => {
          if (!mine) return
          event.currentTarget.setPointerCapture(event.pointerId)
          seekTo(event)
        }}
        onPointerMove={(event) => {
          if (mine && event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event)
        }}
      >
        <span className="v-seek-line">
          <span style={{ transform: `scaleX(${length > 0 ? Math.min(1, time / length) : 0})` }} />
        </span>
      </div>
      <p className="v-times">
        <span>{mine?.failed ? 'cannot play here' : timeWords(time)}</span>
        <span>{length > 0 ? timeWords(length) : ''}</span>
      </p>
    </div>
  )
}

function Link({ item }: { item: Item }) {
  const site = item.by || siteOf(item.url)
  const bare = item.url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')
  return (
    <a className="v-face v-link" href={item.url} target="_blank" rel="noopener noreferrer" draggable={false}>
      {item.small && <Picture id={item.small} w={item.w} h={item.h} tallest={0.8} />}
      <span className="v-words">
        <span className={item.title ? 'v-title' : 'v-title v-address'}>{item.title || bare}</span>
        {item.about && <span className="v-about">{item.about}</span>}
        <span className="v-meta v-site">
          <Icon name="link" size={14} />
          <span>{item.fetched === '' ? `${site} · reading` : site}</span>
        </span>
      </span>
    </a>
  )
}

type CardProps = {
  item: Item
  /** What is playing, when it is this item; null otherwise. */
  playing: Playing
  onOpen: (item: Item) => void
}

export const Card = memo(function Card({ item, playing, onOpen }: CardProps) {
  switch (item.kind) {
    case 'note':
      return (
        <div
          className="v-face v-note"
          role="button"
          tabIndex={0}
          aria-label="Edit this note"
          onClick={() => onOpen(item)}
          onKeyDown={(event) => {
            // Enter on a link inside the note follows the link instead.
            if ((event.key !== 'Enter' && event.key !== ' ') || event.target !== event.currentTarget) return
            event.preventDefault()
            onOpen(item)
          }}
        >
          <p>
            <NoteText text={item.text} />
          </p>
        </div>
      )
    case 'image':
      return (
        <button type="button" className="v-face v-image" aria-label={`Open ${item.name}`} onClick={() => onOpen(item)}>
          <Picture id={item.small} w={item.w} h={item.h} original={fileUrl(item.file)} />
        </button>
      )
    case 'video':
      return <Video item={item} playing={playing?.kind === 'video' && playing.id === item.id} onOpen={() => playVideo(item.id)} />
    case 'audio':
      return <Track item={item} playing={playing} />
    case 'link':
      return <Link item={item} />
    case 'file':
      return (
        <a className="v-face v-file" href={saveUrl(item.file)} download={item.name} draggable={false}>
          <Icon name="file" size={22} />
          <span className="v-words">
            <span className="v-title">{item.name}</span>
            <span className="v-meta">{sizeWords(item.size)}</span>
          </span>
        </a>
      )
  }
})
