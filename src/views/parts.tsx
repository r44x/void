import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { MAX_TEXT } from '../../shared/schema.ts'
import { Icon, type IconName } from '../icons.tsx'
import { addTodo, type Todo } from '../todos.ts'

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

/** The box before a task: empty while it is to do, ticked once it is done. */
export function Tick({ done }: { done: boolean }) {
  return <Icon name={done ? 'checkbox-on' : 'checkbox'} />
}

/** A task's text with its note under it, the note cut short after a few lines. */
export function TodoText({ todo, lines }: { todo: Todo; lines: number }) {
  return (
    <>
      <span className="todo-text">{todo.text}</span>
      {todo.note && (
        <span className="todo-note" style={{ WebkitLineClamp: lines }}>
          {todo.note}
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

/** The "add a task" line under a list ("add a note" under a notes list). Focus stays in it, so several tasks can be typed in a row. */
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
  return (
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
      />
    </form>
  )
}

export type SheetAction = {
  icon: IconName
  label: string
  act: () => void
  /** For an action that cannot be taken back: the first tap changes the words to these, the second acts. */
  confirm?: string
}

/**
 * What a held finger brings up: the things that can be done to one item of a list, without opening it.
 * A sheet at the foot of a phone's screen; a tap beside it, or going back, puts it away.
 */
export function Sheet(props: { label: string; title: string; sub?: string; actions: SheetAction[]; onClose: () => void }) {
  const { label, title, sub, actions, onClose } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [asking, setAsking] = useState<number | null>(null)
  // The finger that opened the sheet is still down. Lifting it must not count as a tap on whatever
  // the sheet has put under it, so a tap only counts once it has begun on the sheet.
  const begun = useRef(false)
  const meant = (event: MouseEvent) => begun.current || event.detail === 0
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const choose = (event: MouseEvent, index: number) => {
    if (!meant(event)) return
    const action = actions[index]!
    if (action.confirm && asking !== index) return setAsking(index)
    action.act()
    onClose()
  }
  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-label={label}
      onClose={onClose}
      onPointerDown={() => (begun.current = true)}
      onClick={(event) => {
        if (event.target === event.currentTarget && meant(event)) onClose()
      }}
    >
      <div className="sheet-body">
        <p className="sheet-title">
          <span>{title}</span>
          {sub && <span className="dim">{sub}</span>}
        </p>
        {actions.map((action, index) => (
          <button key={action.label} type="button" className={asking === index ? 'warn' : undefined} onClick={(event) => choose(event, index)}>
            <Icon name={action.icon} />
            {asking === index ? action.confirm : action.label}
          </button>
        ))}
      </div>
    </dialog>
  )
}
