import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type CatalogId } from '../../shared/catalogs.ts'
import { setEntryIcon, type Entry } from '../catalogs.ts'
import { emojiIn, nameEmoji, searchEmoji, type Named } from '../emoji.ts'
import { useKeyboardInset } from '../vision/ItemPanel.tsx'
import { fileUrl, smallUrl } from '../vision/item.ts'
import { addIcon, dropUpload, useUploads } from '../vision/uploads.ts'

/**
 * The icons offered for each catalogue before anything is searched for, its own kind first.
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

/** Every emoji with its names, fetched the first time a picker opens: too much to load with the app. */
let named: Promise<Named[]> | undefined
function loadNamed(): Promise<Named[]> {
  named ??= import('emojilib').then((data) => nameEmoji(data.default))
  // A failed fetch is tried again by the next picker.
  named.catch(() => (named = undefined))
  return named
}

/**
 * Chooses an entry's icon: one of those offered, one found by its name, an emoji typed or pasted into the
 * field, or a picture from the device. A choice is taken at once and closes the picker. A sheet from the bottom on a phone, a panel elsewhere.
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
  const [typed, setTyped] = useState('')
  const [all, setAll] = useState<Named[] | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    let open = true
    loadNamed().then(
      (names) => open && setAll(names),
      () => open && setMissing(true),
    )
    return () => void (open = false)
  }, [])
  const inset = useKeyboardInset()
  const searching = typed.trim() !== ''
  const shown: { emoji: string; name?: string }[] = searching
    ? searchEmoji(all ?? [], typed)
    : [...OFFERED[catalog], ...OTHERS.filter((one) => !OFFERED[catalog].includes(one))].map((emoji) => ({ emoji }))
  return (
    <dialog
      ref={dialog}
      className="sheet icon-picker"
      style={inset ? { marginBottom: inset } : undefined}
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
        {/* Words search; an emoji, from the device's own panel or pasted, is taken as it is. */}
        <input
          ref={field}
          className="icon-typed"
          aria-label="Search emoji by name"
          placeholder="search by name, or type an emoji"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="done"
          value={typed}
          onChange={(event) => {
            const emoji = emojiIn(event.currentTarget.value)
            if (emoji) choose(emoji)
            else setTyped(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (searching && shown[0]) choose(shown[0].emoji)
          }}
        />
        <div className="icon-grid">
          {shown.map(({ emoji, name }) => (
            <button key={emoji} type="button" title={name} aria-label={name} aria-pressed={entry.icon === emoji} onClick={() => choose(emoji)}>
              {emoji}
            </button>
          ))}
          {searching && shown.length === 0 && (all || missing) && <p className="dim">{all ? 'no emoji by that name' : 'the names could not be loaded'}</p>}
        </div>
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
