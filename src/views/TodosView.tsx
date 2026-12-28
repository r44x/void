import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useState, type FormEvent } from 'react'
import { Link, navigate } from '../router.tsx'
import {
  clearCompleted,
  createList,
  deleteList,
  deleteTodo,
  moveList,
  moveTodo,
  pinList,
  renameList,
  setTodoDone,
  setTodoText,
  useLists,
  useMainListId,
  useTodosByList,
  type List,
  type Todo,
} from '../todos.ts'
import { AddTodo, InlineEdit } from './parts.tsx'

const NO_TODOS: Todo[] = []

export function TodosView({ listId }: { listId?: string }) {
  const lists = useLists()
  const todosByList = useTodosByList()
  const mainId = useMainListId(lists)
  const selected = lists.find((list) => list.id === listId) ?? lists.find((list) => list.id === mainId)

  return (
    <div className="todos">
      <nav className="lists" aria-label="Lists">
        {lists.map((list) => (
          <Link key={list.id} to={`/todos/${list.id}`} replace aria-current={list.id === selected?.id ? 'page' : undefined}>
            <span className="list-name">{list.name}</span>
            <span className="count">{(todosByList.get(list.id) ?? NO_TODOS).filter((todo) => !todo.done).length}</span>
          </Link>
        ))}
        <NewList />
      </nav>

      {selected ? (
        <ListPanel
          key={selected.id}
          list={selected}
          todos={todosByList.get(selected.id) ?? NO_TODOS}
          isMain={selected.id === mainId}
          index={lists.indexOf(selected)}
          listCount={lists.length}
        />
      ) : (
        <p className="dim empty">No lists yet. Name your first one to begin.</p>
      )}
    </div>
  )
}

function NewList() {
  const [name, setName] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = name.trim()
    if (!clean) return
    setName('')
    navigate(`/todos/${createList(clean)}`, { replace: true })
  }
  return (
    <form className="new-list" onSubmit={submit}>
      <input
        aria-label="New list name"
        placeholder="+ new list"
        value={name}
        maxLength={80}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
      />
    </form>
  )
}

function ListPanel(props: { list: List; todos: Todo[]; isMain: boolean; index: number; listCount: number }) {
  const { list, todos, isMain, index, listCount } = props
  const [renaming, setRenaming] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const doneCount = todos.filter((todo) => todo.done).length

  return (
    <section className="list-panel">
      <h2>
        {renaming ? (
          <InlineEdit
            initial={list.name}
            label="List name"
            onCommit={(name) => {
              renameList(list.id, name)
              setRenaming(false)
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <span>{list.name}</span>
        )}
        <span>{todos.length - doneCount} open</span>
      </h2>

      {todos.length === 0 && <p className="dim empty">Nothing on this list.</p>}
      <SortableTodos listId={list.id} todos={todos} />
      <AddTodo listId={list.id} />

      <div className="list-actions">
        {doneCount > 0 && (
          <button type="button" onClick={() => clearCompleted(list.id)}>
            clear completed ({doneCount})
          </button>
        )}
        <button type="button" onClick={() => setRenaming(true)}>
          rename
        </button>
        {isMain ? (
          <span className="ok">main list</span>
        ) : (
          <button type="button" onClick={() => pinList(list.id)}>
            set as main
          </button>
        )}
        {index > 0 && (
          <button type="button" onClick={() => moveList(list.id, index - 1)}>
            move earlier
          </button>
        )}
        {index < listCount - 1 && (
          <button type="button" onClick={() => moveList(list.id, index + 1)}>
            move later
          </button>
        )}
        {confirmingDelete ? (
          <span className="confirm">
            <span className="warn">delete this list{todos.length === 0 ? '' : todos.length === 1 ? ' and its 1 task' : ` and its ${todos.length} tasks`}?</span>
            <button
              type="button"
              className="warn"
              onClick={() => {
                deleteList(list.id)
                navigate('/todos', { replace: true })
              }}
            >
              yes, delete
            </button>
            <button type="button" onClick={() => setConfirmingDelete(false)}>
              keep
            </button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirmingDelete(true)}>
            delete list
          </button>
        )}
      </div>
    </section>
  )
}

/** Dragging only ever moves a row up or down. */
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })

function SortableTodos({ listId, todos }: { listId: string; todos: Todo[] }) {
  const sensors = useSensors(
    // A few pixels of travel before a drag starts, so a tap on the handle is not a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const toIndex = todos.findIndex((todo) => todo.id === over.id)
    if (toIndex >= 0) moveTodo(listId, String(active.id), toIndex)
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
      <SortableContext items={todos.map((todo) => todo.id)} strategy={verticalListSortingStrategy}>
        <ul className="todo-list">
          {todos.map((todo) => (
            <TodoRow key={todo.id} todo={todo} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  )
}

function TodoRow({ todo }: { todo: Todo }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: todo.id })
  const [editing, setEditing] = useState(false)

  return (
    <li
      ref={setNodeRef}
      className={isDragging ? 'todo-row dragging' : 'todo-row'}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={todo.done}
        aria-label={todo.text}
        className={todo.done ? 'mark ok' : 'mark dim'}
        onClick={() => setTodoDone(todo.id, !todo.done)}
      >
        {todo.done ? '[x]' : '[ ]'}
      </button>
      {editing ? (
        <>
          <InlineEdit
            initial={todo.text}
            label="Task text"
            onCommit={(text) => {
              setTodoText(todo.id, text)
              setEditing(false)
            }}
            onCancel={() => setEditing(false)}
          />
          {/* Kept from stealing focus, so pressing it does not first save the edit. */}
          <button type="button" className="del warn" onMouseDown={(event) => event.preventDefault()} onClick={() => deleteTodo(todo.id)}>
            delete
          </button>
        </>
      ) : (
        <button type="button" className={todo.done ? 'todo-label done' : 'todo-label'} aria-label={`Edit: ${todo.text}`} onClick={() => setEditing(true)}>
          {todo.text}
        </button>
      )}
      <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder: ${todo.text}`}>
        ::
      </button>
    </li>
  )
}
