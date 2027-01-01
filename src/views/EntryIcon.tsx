import { useLayoutEffect, useRef, useState } from 'react'
import { iconOf, type CatalogId } from '../../shared/catalogs.ts'
import { setEntryIcon, type Entry } from '../catalogs.ts'
import { fileUrl, smallUrl } from '../vision/item.ts'
import { addIcon, dropUpload, useUploads } from '../vision/uploads.ts'

/**
 * The icons offered for each catalogue, its own kind first. Any other character can be typed: the field
 * under them takes whatever the keyboard of the device gives, which is where every emoji is.
 */
const OFFERED: Record<CatalogId, string[]> = {
  hardware: ['🖥️', '💻', '📱', '📺', '🖨️', '⌨️', '🖱️', '🎧', '📷', '📡', '💾', '🔌', '🔋', '🕹️', '⌚', '🏠'],
  games: ['🎮', '🕹️', '👾', '🎲', '🃏', '♟️', '🏆', '💿', '📀', '💾', '🖥️', '📱', '📺', '🧩', '🏁', '⚔️'],
  gym: ['🏋️', '💪', '🏃', '🚴', '🤸', '🧘', '🥊', '🏊', '⚽', '🏀', '🦵', '🔥', '❤️', '⏱️', '🥇', '🧗'],
  recipes: ['🍳', '🍲', '🍝', '🍕', '🍔', '🥗', '🍜', '🍣', '🥘', '🥖', '🍰', '🍪', '🧁', '🥞', '☕', '🍷'],
  wardrobe: ['🧥', '👖', '👕', '👔', '🩳', '🩲', '🧦', '👟', '👞', '🥾', '🧢', '🧣', '🧤', '🤵', '🏋️', '🩱'],
}
const OTHERS = ['⭐', '❤️', '🔥', '✨', '📦', '🧰', '📚', '🎵', '✈️', '🚗', '🌙', '☀️', '🌿', '💡', '🔒', '📌']

/** The side, in pixels, a picture is cut down to before it is sent: an icon is drawn at a sixth of that. */
const SIDE = 128

/** A picture as a small square: its middle, no larger than an icon needs. Null for what cannot be drawn as a picture. */
async function squared(file: Blob): Promise<Blob | null> {
  const address = URL.createObjectURL(file)
  try {
    const picture = new Image()
    picture.src = address
    await picture.decode()
    // A drawing without a size of its own (some SVG) is taken as a square.
    const [w, h] = [picture.naturalWidth || SIDE, picture.naturalHeight || SIDE]
    const from = Math.min(w, h)
    const side = Math.min(SIDE, from)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = side
    const pen = canvas.getContext('2d')
    if (!pen) return null
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(picture, (w - from) / 2, (h - from) / 2, from, from, 0, 0, side, side)
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(address)
  }
}

/**
 * The small square before an entry's name: its icon, or an empty frame where it has none. Pressing it opens
 * the picker. A picture on its way to the server shows as a dot, and one that failed as a mark that says why.
 */
export function EntryIcon({ catalog, entry }: { catalog: CatalogId; entry: Entry }) {
  const [picking, setPicking] = useState(false)
  const [refused, setRefused] = useState(false)
  const sending = useUploads(entry.id)[0]
  const send = async (file: File) => {
    const square = await squared(file)
    if (!square) {
      setRefused(true)
      return
    }
    setRefused(false)
    addIcon(entry.id, new File([square], 'icon.png', { type: 'image/png' }), (kept) => {
      if (kept.kind !== 'image') return 'not a picture'
      setEntryIcon(catalog, entry.id, { file: kept.id, small: kept.small ?? '' })
    })
  }
  const failed = sending?.state === 'failed' ? (sending.error ?? 'it could not be sent') : refused ? 'that file is not a picture' : null
  return (
    <>
      <button
        type="button"
        className="cat-icon"
        aria-label={`Icon of ${entry.name}${failed ? `: ${failed}` : ''}`}
        title={failed ?? 'Choose an icon'}
        onClick={() => {
          if (sending?.state === 'failed') dropUpload(sending.id)
          setRefused(false)
          setPicking(true)
        }}
      >
        <span className={entry.icon || entry.file || sending || failed ? 'cat-icon-box' : 'cat-icon-box empty'}>
          {failed ? <span className="warn">!</span> : sending ? <span className="dim">·</span> : entry.file ? <img src={entry.small ? smallUrl(entry.small) : fileUrl(entry.file)} alt="" draggable={false} /> : entry.icon}
        </span>
      </button>
      {picking && (
        <IconPicker
          catalog={catalog}
          entry={entry}
          onClose={() => setPicking(false)}
          onIcon={(icon) => setEntryIcon(catalog, entry.id, icon ? { icon } : null)}
          onFile={(file) => void send(file)}
        />
      )}
    </>
  )
}

/** Where every emoji is, on a keyboard with keys: said beside the field, since nothing on a page can open it. */
function keysForEmoji(): string | null {
  const device = navigator.userAgent
  if (/Windows/.test(device)) return 'Win + . for all of them'
  if (/Macintosh/.test(device)) return 'Ctrl + Cmd + Space for all of them'
  return null
}

/**
 * Chooses an entry's icon: one of those offered, any character typed into the field, or a picture from the
 * device. A choice is taken at once and closes the picker. A sheet from the bottom on a phone, a panel elsewhere.
 */
function IconPicker(props: { catalog: CatalogId; entry: Entry; onClose: () => void; onIcon: (icon: string) => void; onFile: (file: File) => void }) {
  const { catalog, entry, onClose, onIcon, onFile } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    dialog.current?.showModal()
    // With keys under the hands the field is where typing goes; on a phone that would raise the keyboard over the icons.
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) field.current?.focus()
    else dialog.current?.focus()
  }, [])
  const choose = (icon: string) => {
    onIcon(icon)
    onClose()
  }
  const offered = [...OFFERED[catalog], ...OTHERS.filter((one) => !OFFERED[catalog].includes(one))]
  const keys = keysForEmoji()
  return (
    <dialog
      ref={dialog}
      className="sheet icon-picker"
      tabIndex={-1}
      aria-label={`Icon of ${entry.name}`}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sheet-body">
        <p className="sheet-title">
          <span>{entry.name}</span>
          <span className="dim">icon</span>
        </p>
        <div className="icon-grid">
          {offered.map((icon) => (
            <button key={icon} type="button" aria-pressed={entry.icon === icon} onClick={() => choose(icon)}>
              {icon}
            </button>
          ))}
        </div>
        <label className="icon-typed">
          <input
            ref={field}
            aria-label="Any emoji or character"
            placeholder="or type any emoji"
            autoComplete="off"
            onChange={(event) => {
              const icon = iconOf(event.currentTarget.value)
              if (icon) choose(icon)
            }}
          />
          {keys && <span className="dim">{keys}</span>}
        </label>
        <input
          ref={files}
          type="file"
          hidden
          accept="image/*"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            if (file) onFile(file)
            onClose()
          }}
        />
        <button type="button" onClick={() => files.current?.click()}>
          upload a picture
        </button>
        {(entry.icon || entry.file) && (
          <button type="button" onClick={() => choose('')}>
            no icon
          </button>
        )}
      </div>
    </dialog>
  )
}
