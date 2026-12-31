import { useRef, useState, type FormEvent } from 'react'
import { useMediaQuery } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { MAX_NOTE } from './item.ts'
import { addText } from './items.ts'
import { addFiles } from './uploads.ts'

/**
 * The one way in for everything: words become a note, a web address alone becomes a link, and the
 * button beside it takes files. Pasting and dropping, which need no box, are in VisionView.
 */
export function AddBox() {
  const [text, setText] = useState('')
  const files = useRef<HTMLInputElement>(null)
  // A phone's keyboard has no Shift: there Enter starts a new line and the button adds.
  const fingers = useMediaQuery('(pointer: coarse)')
  const add = () => {
    if (addText(text)) setText('')
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    add()
  }
  return (
    <form className="v-add" onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <textarea
        rows={1}
        aria-label="Add a note or a link"
        placeholder="add a note or a link"
        value={text}
        maxLength={MAX_NOTE}
        enterKeyHint={fingers ? 'enter' : 'done'}
        autoComplete="off"
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || fingers || event.nativeEvent.isComposing) return
          event.preventDefault()
          add()
        }}
      />
      {text.trim() !== '' && (
        <button type="submit" className="v-add-go">
          add
        </button>
      )}
      <button type="button" className="v-add-files" onClick={() => files.current?.click()}>
        <Icon name="upload" />
        files
      </button>
      <input
        ref={files}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(event) => {
          addFiles([...(event.currentTarget.files ?? [])])
          event.currentTarget.value = ''
        }}
      />
    </form>
  )
}
