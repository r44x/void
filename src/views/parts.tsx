import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { MAX_TEXT } from '../../shared/schema.ts'
import { Icon } from '../icons.tsx'
import { addTodo } from '../todos.ts'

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

/** "1 task", "3 tasks": how a list's count of tasks still to do is worded. */
export function taskCount(open: number): string {
  return open === 1 ? '1 task' : `${open} tasks`
}

/** The box before a task: empty while it is to do, ticked once it is done. */
export function Tick({ done }: { done: boolean }) {
  return <Icon name={done ? 'checkbox-on' : 'checkbox'} />
}

/** The "add a task" line under a list. Focus stays in it, so several tasks can be typed in a row. */
export function AddTodo({ listId }: { listId: string }) {
  const [text, setText] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = text.trim()
    if (!clean) return
    addTodo(listId, clean)
    setText('')
  }
  return (
    <form className="add" onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <input
        aria-label="Add a task"
        placeholder="add a task"
        value={text}
        maxLength={MAX_TEXT}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setText(event.currentTarget.value)}
      />
    </form>
  )
}
