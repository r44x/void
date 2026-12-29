import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { MAX_TEXT } from '../../shared/schema.ts'
import { Icon } from '../icons.tsx'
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
