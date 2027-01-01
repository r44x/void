import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react'
import { MAX_TEXT } from '../../shared/schema.ts'
import { Icon } from '../icons.tsx'
import { textParts } from '../links.ts'
import { Link } from '../router.tsx'
import type { CatalogId } from '../../shared/catalogs.ts'
import { isSeveralLines, pastedEntries } from '../pasted.ts'
import { addPicture, addTodo, addTodos, type Todo } from '../todos.ts'
import { fileUrl, smallUrl } from '../vision/item.ts'
import { addPictures } from '../vision/uploads.ts'
import { Uploads } from '../vision/Uploads.tsx'

/** A text field that saves on Enter or when focus leaves, and cancels on Escape. */
export function InlineEdit(props: { initial: string; label: string; onCommit: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(props.initial)
  const commit = () => {
    const text = value.trim()
    if (text && text !== props.initial) props.onCommit(text)
    else props.onCancel()
  }
  return (
    <input
      className="edit"
      aria-label={props.label}
      value={value}
      maxLength={MAX_TEXT}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') props.onCancel()
      }}
    />
  )
}

/**
 * A label that turns bold when it is the one chosen. It always takes the room its bold form needs,
 * so choosing it moves nothing beside it. The second copy is never seen or read out: it only holds the room.
 */
export function Steady({ children, className }: { children: string; className?: string }) {
  return (
    <span className={className ? `steady ${className}` : 'steady'}>
      <span>{children}</span>
      <span className="steady-room" aria-hidden="true">
        {children}
      </span>
    </span>
  )
}

/** What Lists holds besides the lists themselves: sub views, each a page of its own under /lists. */
const SUB_VIEWS = [
  { id: 'lists', to: '/lists', label: 'lists' },
  { id: 'hardware', to: '/lists/hardware', label: 'hardware' },
  { id: 'games', to: '/lists/games', label: 'games' },
  { id: 'gym', to: '/lists/gym', label: 'gym' },
  { id: 'recipes', to: '/lists/recipes', label: 'recipes' },
  { id: 'wardrobe', to: '/lists/wardrobe', label: 'wardrobe' },
] as const satisfies readonly { id: 'lists' | CatalogId; to: string; label: string }[]
export type SubView = (typeof SUB_VIEWS)[number]['id']
/** The words after /lists/ that are a sub view and so can never be the id of a list. */
export const isSubView = (word: string | undefined): word is Exclude<SubView, 'lists'> => SUB_VIEWS.some((view) => view.id === word && view.id !== 'lists')

/** The row of links at the top of Lists that goes from one sub view to another. */
export function ListsSwitch({ current }: { current: SubView }) {
  const nav = useRef<HTMLElement>(null)
  // On a phone the links run past the edge: the one for the page that shows is brought whole into sight.
  useLayoutEffect(() => {
    const show = () => {
      const link = nav.current?.querySelector('[aria-current]')
      if (!nav.current || !link) return
      const [box, at] = [nav.current.getBoundingClientRect(), link.getBoundingClientRect()]
      if (at.right > box.right) nav.current.scrollLeft += at.right - box.right
      else if (at.left < box.left) nav.current.scrollLeft -= box.left - at.left
    }
    show()
    // The words are wider once the app's own font has arrived.
    void document.fonts?.ready.then(show)
  }, [current])
  return (
    <nav className="subviews" ref={nav} aria-label="Lists and its sub views">
      {SUB_VIEWS.map((view) => (
        <Link key={view.id} to={view.to} replace aria-current={view.id === current ? 'page' : undefined}>
          <Steady>{view.label}</Steady>
        </Link>
      ))}
    </nav>
  )
}

/** The box before a task: empty while it is to do, ticked once it is done. */
export function Tick({ done }: { done: boolean }) {
  return <Icon name={done ? 'checkbox-on' : 'checkbox'} />
}

/**
 * The picture of a line that is one: its small copy, in a frame of the picture's own shape so that nothing
 * moves when it arrives. Without the server a picture this device has not kept shows as a word instead.
 */
export function TodoPicture({ todo }: { todo: Todo }) {
  const [broken, setBroken] = useState(false)
  const shape = todo.w > 0 && todo.h > 0 ? ({ '--ratio': todo.w / todo.h, '--w': `${todo.w}px` } as CSSProperties) : undefined
  return (
    <span className={shape ? 'todo-pic sized' : 'todo-pic'} style={shape}>
      {broken ? (
        <span className="dim">picture · needs the server</span>
      ) : (
        <img src={todo.small ? smallUrl(todo.small) : fileUrl(todo.file)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
      )}
    </span>
  )
}

/**
 * A text in which every web address is a link that opens in a tab of its own. The line around it is
 * pressed for something else (to change it, to tick it), so a press on the link stops at the link.
 */
export function Linked({ text }: { text: string }) {
  return textParts(text).map((part, index) =>
    typeof part === 'string' ? (
      part
    ) : (
      <a key={index} className="in-text" href={part.href} target="_blank" rel="noopener noreferrer" draggable={false} onClick={(event) => event.stopPropagation()}>
        {part.text}
      </a>
    ),
  )
}

/**
 * For a line that is pressed like a button and cannot be one, since a button may not hold the links that
 * are in its text: Enter and Space press it, unless the key was for a link inside it.
 */
export function pressedByKey(press: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    press()
  }
}

/**
 * A task's text with its note under it, the note cut short after a few lines. A line that is a picture
 * shows it first, with its text as a caption; `caption` holds the caption's place while there is none,
 * where pressing there is how the line is changed.
 */
export function TodoText({ todo, lines, caption = false }: { todo: Todo; lines: number; caption?: boolean }) {
  return (
    <>
      {todo.file && <TodoPicture todo={todo} />}
      {todo.file && !todo.text ? caption && <span className="todo-text dim">add a caption</span> : (
        <span className="todo-text">
          <Linked text={todo.text} />
        </span>
      )}
      {todo.note && (
        <span className="todo-note" style={{ WebkitLineClamp: lines }}>
          <Linked text={todo.note} />
        </span>
      )}
    </>
  )
}

/**
 * A task added goes to the end of its list, which may be out of sight: follow it. Where the list scrolls
 * by itself (a column, the Home page on a large screen) the list goes to its end. Where the page scrolls
 * (a phone) the new row pushes the field being typed in down, off the screen or under the keyboard, so the
 * page follows the field. Gives the ref for the list and what to hand to `AddTodo` as `onAdded`.
 */
export function useFollowAdded(todos: Todo[]) {
  const listRef = useRef<HTMLUListElement>(null)
  const added = useRef<string | null>(null)
  useEffect(() => {
    if (!added.current || !todos.some((todo) => todo.id === added.current)) return
    added.current = null
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
    const field = document.activeElement?.closest('form.add')
    field?.scrollIntoView({ block: 'nearest' })
  }, [todos])
  const onAdded = (id: string) => {
    added.current = id
  }
  return { listRef, onAdded }
}

/**
 * The "add a task" line under a list ("add a note" under a notes list). Focus stays in it, so several tasks can be typed in a row.
 * Several lines pasted into it become that many tasks at once, and a pasted picture becomes a line of its own,
 * once the server has it.
 */
export function AddTodo(props: { listId: string; onAdded?: (id: string) => void; focus?: boolean; notes?: boolean }) {
  const { listId, onAdded, focus = false, notes = false } = props
  const [text, setText] = useState('')
  // Arriving to add a task (the app's "Add task" shortcut) puts the caret in the field straight away.
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focus) input.current?.focus()
  }, [focus])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = text.trim()
    if (!clean) return
    onAdded?.(addTodo(listId, clean))
    setText('')
  }
  // A field of one line would join pasted lines into one task. Each line is a task of its own instead;
  // what was already typed goes with the first, where the caret was.
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text/plain')
    // A copied picture. Words copied from a document often bring a picture of themselves along: those stay words.
    const pictures = pasted.trim() ? [] : [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'))
    if (pictures.length > 0) {
      event.preventDefault()
      addPictures(listId, pictures, (file) => {
        if (file.kind !== 'image') return 'not a picture VOID can show'
        const id = addPicture(listId, file)
        if (!id) return 'its list is gone'
        onAdded?.(id)
      })
      return
    }
    if (!isSeveralLines(pasted)) return
    event.preventDefault()
    const field = event.currentTarget
    const before = text.slice(0, field.selectionStart ?? text.length)
    const after = text.slice(field.selectionEnd ?? text.length)
    const lines = pasted.split(/\r\n|\r|\n/).filter((line) => line.trim())
    lines[0] = before + lines[0]
    lines[lines.length - 1] += after
    const ids = addTodos(listId, pastedEntries(lines.join('\n'), MAX_TEXT))
    if (ids.length > 0) onAdded?.(ids.at(-1)!)
    setText('')
  }
  return (
    <>
    <Uploads where={listId} />
    <form className="add" onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <input
        ref={input}
        aria-label={notes ? 'Add a note' : 'Add a task'}
        placeholder={notes ? 'add a note' : 'add a task'}
        value={text}
        maxLength={MAX_TEXT}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setText(event.currentTarget.value)}
        onPaste={paste}
      />
    </form>
    </>
  )
}
