import { useEffect, useRef, useState } from 'react'
import { MAX_NOTE, type Item } from './item.ts'
import { setNoteText } from './items.ts'

/** A note, open to be read in full and changed. What was typed is kept when it closes; an emptied note stays as it was. */
export function NoteEditor({ item, onClose }: { item: Item; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  // The text as it was when the note was opened. It may change underneath, from another device, and closing an untouched note must not undo that.
  const opened = useRef(item.text)
  const [left, setLeft] = useState(MAX_NOTE - item.text.length)
  // The on-screen keyboard covers the bottom of the window: the note keeps to what is left above it.
  const [room, setRoom] = useState(() => window.visualViewport?.height ?? window.innerHeight)
  useEffect(() => {
    dialog.current?.showModal()
    const view = window.visualViewport
    if (!view) return
    const read = () => setRoom(view.height)
    view.addEventListener('resize', read)
    return () => view.removeEventListener('resize', read)
  }, [])
  const close = () => {
    const text = field.current?.value.trim() ?? ''
    if (text && text !== opened.current.trim()) setNoteText(item.id, text)
    onClose()
  }
  return (
    <dialog
      ref={dialog}
      className="sheet v-note-edit"
      aria-label="Note"
      style={{ maxHeight: Math.max(160, room - 16) }}
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close()
      }}
    >
      <div className="v-note-body">
        <textarea ref={field} aria-label="Note" defaultValue={item.text} maxLength={MAX_NOTE} autoFocus onChange={(event) => setLeft(MAX_NOTE - event.currentTarget.value.length)} />
        <p className="v-note-foot">
          <span className="dim">{left < 500 ? `${left} characters left` : ''}</span>
          <button type="button" className="action" onClick={() => dialog.current?.close()}>
            done
          </button>
        </p>
      </div>
    </dialog>
  )
}
