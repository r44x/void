import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core'
import {
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useEffect, useRef, useState, type CSSProperties, type FocusEvent, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useMediaQuery } from '../hooks.ts'
import { Link, navigate, useQuery } from '../router.tsx'
import {
  clearCompleted,
  createList,
  deleteList,
  deleteTodo,
  moveList,
  moveTodo,
  pinList,
  renameList,
  setListKind,
  setTodoDone,
  setTodoNote,
  setTodoText,
  todoName,
  useLists,
  useMainListId,
  useTodosByList,
  type List,
  type Todo,
} from '../todos.ts'
import { Icon } from '../icons.tsx'
import { MAX_TEXT } from '../../shared/schema.ts'
import { AddTodo, InlineEdit, ListsSwitch, pressedByKey, Steady, Tick, TodoPicture, TodoText, useFollowAdded } from './parts.tsx'
import { Lightbox } from '../vision/Lightbox.tsx'

const NO_TODOS: Todo[] = []

/** Dragging only ever moves a row up or down. */
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })

export function TodosView({ listId }: { listId?: string }) {
  const lists = useLists()
  const todosByList = useTodosByList()
  const mainId = useMainListId(lists)
  const selected = lists.find((list) => list.id === listId) ?? lists.find((list) => list.id === mainId)
  // "/lists?add" is where the app's "Add task" shortcut leads: the list shown on Home, ready for typing.
  const adding = useQuery().has('add')
  // With room for it, every list is on the page at once, side by side. A phone shows one at a time, picked from a row of names.
  const board = useMediaQuery('(min-width: 768px)')

  if (board) {
    return (
      <div className="lists-page">
        <ListsSwitch current="lists" />
        <Board lists={lists} todosByList={todosByList} mainId={mainId} wantedId={listId ?? (adding ? selected?.id : undefined)} adding={adding} />
      </div>
    )
  }

  return (
    <div className="todos">
      <ListsSwitch current="lists" />
      <ListTabs lists={lists} selectedId={selected?.id} todosByList={todosByList} />

      {selected ? (
        <ListPanel
          key={selected.id}
          list={selected}
          todos={todosByList.get(selected.id) ?? NO_TODOS}
          isMain={selected.id === mainId}
          index={lists.indexOf(selected)}
          listCount={lists.length}
          adding={adding}
        />
      ) : (
        <p className="dim empty">No lists yet. Name your first one to begin.</p>
      )}
    </div>
  )
}

/** Dragging a list only ever moves it along the row. */
const alongRow: Modifier = ({ transform }) => ({ ...transform, y: 0 })

type BoardProps = { lists: List[]; todosByList: Map<string, Todo[]>; mainId: string | undefined; wantedId: string | undefined; adding: boolean }

/**
 * Every list side by side, each a column with its own tasks. The columns stand in one row, which scrolls
 * sideways when there are more than fit, and are dragged into a new order by the grip in their heading.
 */
function Board({ lists, todosByList, mainId, wantedId, adding }: BoardProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const toIndex = lists.findIndex((list) => list.id === over.id)
    if (toIndex >= 0) moveList(String(active.id), toIndex)
  }
  // A list asked for by its address (from Home, or one just made) is brought into view.
  const row = useRef<HTMLDivElement>(null)
  const wantedHere = wantedId !== undefined && lists.some((list) => list.id === wantedId)
  useEffect(() => {
    if (wantedHere) row.current?.querySelector(`[data-list="${wantedId}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [wantedId, wantedHere])

  return (
    <div className="board" ref={row}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[alongRow]} onDragEnd={onDragEnd}>
        <SortableContext items={lists.map((list) => list.id)} strategy={horizontalListSortingStrategy}>
          {lists.map((list, index) => (
            <ListColumn
              key={list.id}
              list={list}
              todos={todosByList.get(list.id) ?? NO_TODOS}
              isMain={list.id === mainId}
              index={index}
              listCount={lists.length}
              adding={adding && list.id === wantedId}
            />
          ))}
        </SortableContext>
      </DndContext>
      <div className="list-column new">
        <NewList />
        {lists.length === 0 && <p className="dim empty">No lists yet. Name your first one to begin.</p>}
      </div>
    </div>
  )
}

/** One list on the board. Its heading carries the grip it is dragged by. */
function ListColumn(props: Omit<PanelProps, 'column'>) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: props.list.id })
  return (
    <ListPanel
      {...props}
      column={{
        ref: setNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        dragging: isDragging,
        grip: (
          <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder list: ${props.list.name}`}>
            ::
          </button>
        ),
      }}
    />
  )
}

/**
 * The lists, as tabs that can be dragged into a new order: straight away with a mouse,
 * after a short hold with a finger, so that a moving finger still scrolls the row.
 */
function ListTabs({ lists, selectedId, todosByList }: { lists: List[]; selectedId?: string; todosByList: Map<string, Todo[]> }) {
  const [sorting, setSorting] = useState(false)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setSorting(false)
    if (!over || active.id === over.id) return
    const toIndex = lists.findIndex((list) => list.id === over.id)
    if (toIndex >= 0) moveList(String(active.id), toIndex)
  }
  return (
    <nav className={sorting ? 'lists sorting' : 'lists'} aria-label="Lists">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[alongRow]}
        onDragStart={() => setSorting(true)}
        onDragEnd={onDragEnd}
        onDragCancel={() => setSorting(false)}
      >
        <SortableContext items={lists.map((list) => list.id)} strategy={horizontalListSortingStrategy}>
          {lists.map((list) => (
            <ListTab
              key={list.id}
              list={list}
              current={list.id === selectedId}
              done={(todosByList.get(list.id) ?? NO_TODOS).filter((todo) => todo.done).length}
              total={(todosByList.get(list.id) ?? NO_TODOS).length}
            />
          ))}
        </SortableContext>
      </DndContext>
      <NewList />
    </nav>
  )
}

function ListTab({ list, current, done, total }: { list: List; current: boolean; done: number; total: number }) {
  const notes = list.kind === 'notes'
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: list.id })
  return (
    <div
      ref={setNodeRef}
      className={isDragging ? 'list-tab dragging' : 'list-tab'}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...listeners}
      // A held finger is the start of a drag here, not a request for the link menu.
      onContextMenu={(event) => {
        if ((event.nativeEvent as PointerEvent).pointerType !== 'mouse') event.preventDefault()
      }}
    >
      {/* Not draggable in the browser's own sense, which would cut our drag short. */}
      <Link to={`/lists/${list.id}`} replace draggable={false} aria-current={current ? 'page' : undefined}>
        <Steady className="list-name">{list.name}</Steady>
        <Progress notes={notes} done={done} total={total} />
      </Link>
    </div>
  )
}

/** How far along a checklist is ("2/6"), or how many notes there are ("6"). Nothing for an empty list. */
function Progress({ notes, done, total }: { notes: boolean; done: number; total: number }) {
  if (total === 0) return null
  return notes ? (
    <span className="count" title={total === 1 ? '1 note' : `${total} notes`}>
      {total}
    </span>
  ) : (
    <span className={done === total ? 'count all-done' : 'count'} title={`${done} of ${total} done`}>
      {done}/{total}
    </span>
  )
}

function NewList() {
  const [name, setName] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = name.trim()
    if (!clean) return
    setName('')
    navigate(`/lists/${createList(clean)}`, { replace: true })
  }
  return (
    <form className="new-list" onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <input
        aria-label="New list name"
        placeholder="new list"
        value={name}
        maxLength={80}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
      />
    </form>
  )
}

type PanelProps = {
  list: List
  todos: Todo[]
  isMain: boolean
  index: number
  listCount: number
  adding: boolean
  /** Set when the list is one column of the board: what makes it draggable there. */
  column?: { ref: (element: HTMLElement | null) => void; style: CSSProperties; dragging: boolean; grip: ReactNode }
}

/**
 * A list with its tasks. Alone on a phone's screen, everything that can be done to the list is spelled out
 * under it. As a column of the board those actions stay folded behind "edit", so several lists read side by side.
 */
function ListPanel(props: PanelProps) {
  const { list, todos, isMain, index, listCount, adding, column } = props
  const [renaming, setRenaming] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [unfolded, setUnfolded] = useState(false)
  const notes = list.kind === 'notes'
  const doneCount = notes ? 0 : todos.filter((todo) => todo.done).length

  const { listRef, onAdded } = useFollowAdded(todos)

  const clear = doneCount > 0 && (
    <button type="button" onClick={() => clearCompleted(list.id)}>
      clear completed ({doneCount})
    </button>
  )

  return (
    <section
      className={`list-panel${column ? ' list-column' : ''}${column?.dragging ? ' dragging' : ''}`}
      ref={column?.ref}
      style={column?.style}
      data-list={list.id}
      aria-label={list.name}
    >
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
          <span className="list-title">
            <span className="list-name">{list.name}</span>
            {column && <Progress notes={notes} done={doneCount} total={todos.length} />}
          </span>
        )}
        {isMain && <span className="tag ok">on home</span>}
        {column && !renaming && (
          <span className="column-tools">
            <button type="button" className="fold" aria-expanded={unfolded} title={unfolded ? 'Fold the list\'s actions away' : 'Rename, move or delete this list'} onClick={() => setUnfolded(!unfolded)}>
              <Steady>{unfolded ? 'done' : 'edit'}</Steady>
            </button>
            {column.grip}
          </span>
        )}
      </h2>

      {todos.length === 0 && <p className="dim empty">{notes ? 'No notes here yet.' : 'Nothing on this list.'}</p>}
      <SortableTodos listId={list.id} todos={todos} notes={notes} listRef={listRef} />
      <AddTodo listId={list.id} notes={notes} focus={adding} onAdded={onAdded} />

      {/* Folded, a column still offers the one action that belongs to the tasks themselves. */}
      {column && !unfolded && clear && <div className="list-actions">{clear}</div>}
      <div className="list-actions" hidden={column !== undefined && !unfolded}>
        {clear}
        <button type="button" onClick={() => setRenaming(true)}>
          rename
        </button>
        <button
          type="button"
          title={notes ? 'Give every line a checkbox again' : 'Keep the lines as notes, without checkboxes'}
          onClick={() => setListKind(list.id, notes ? 'tasks' : 'notes')}
        >
          {notes ? 'turn into a checklist' : 'turn into notes'}
        </button>
        {!isMain && (
          <button type="button" onClick={() => pinList(list.id)}>
            show on home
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
                navigate('/lists', { replace: true })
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

function SortableTodos(props: { listId: string; todos: Todo[]; notes: boolean; listRef: RefObject<HTMLUListElement | null> }) {
  const { listId, todos, notes, listRef } = props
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
        <ul className="todo-list" ref={listRef}>
          {todos.map((todo) => (
            <TodoRow key={todo.id} todo={todo} notes={notes} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  )
}

/** One line of a list: a task with its checkbox, or in a notes list a note with a plain marker. */
function TodoRow({ todo, notes }: { todo: Todo; notes: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: todo.id })
  // Which of the task's two fields the caret starts in, or null while the task is only shown.
  const [editing, setEditing] = useState<'text' | 'note' | null>(null)
  // A picture is looked at large without going into the line.
  const [large, setLarge] = useState(false)
  const tall = editing !== null || todo.note !== '' || todo.file !== ''
  const name = todoName(todo)

  return (
    <li
      ref={setNodeRef}
      className={`todo-row${isDragging ? ' dragging' : ''}${tall ? ' tall' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {notes ? (
        <span className="bullet dim" aria-hidden="true" />
      ) : (
        <button
          type="button"
          role="checkbox"
          aria-checked={todo.done}
          aria-label={name}
          className="mark dim"
          onClick={() => setTodoDone(todo.id, !todo.done)}
        >
          <Tick done={todo.done} />
        </button>
      )}
      {editing ? (
        <TodoEditor todo={todo} notes={notes} start={editing} onClose={() => setEditing(null)} />
      ) : (
        // Not a button: its text may hold links, each pressed for itself.
        <div
          role="button"
          tabIndex={0}
          className={todo.done && !notes ? 'todo-label done' : 'todo-label'}
          aria-label={todo.note ? `Edit: ${name}. Note: ${todo.note}` : `Edit: ${name}`}
          onKeyDown={pressedByKey(() => setEditing('text'))}
          // A press on the note starts in the note, and one on a picture shows it large.
          onClick={(event) => {
            const on = event.target as HTMLElement
            if (on.closest('.todo-pic img')) setLarge(true)
            else setEditing(on.closest('.todo-note') ? 'note' : 'text')
          }}
        >
          <TodoText todo={todo} lines={notes ? 8 : 3} caption />
        </div>
      )}
      {large && <Lightbox item={{ id: todo.id, file: todo.file, small: todo.small, w: todo.w, h: todo.h, name }} onClose={() => setLarge(false)} />}
      <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder: ${name}`}>
        ::
      </button>
    </li>
  )
}

/**
 * A task's text and its note, edited together, with the way to delete it beside them. Both are saved
 * once focus leaves the three, or on Enter in the text (Ctrl+Enter in the note, where Enter starts a
 * new line). Escape saves nothing. Leaving the screen saves too: on a phone the back button does that
 * without the fields ever losing focus.
 */
function TodoEditor({ todo, notes, start, onClose }: { todo: Todo; notes: boolean; start: 'text' | 'note'; onClose: () => void }) {
  const [text, setText] = useState(todo.text)
  const [note, setNote] = useState(todo.note)
  const box = useRef<HTMLDivElement>(null)
  const del = useRef<HTMLButtonElement>(null)
  const noteField = useRef<HTMLTextAreaElement>(null)
  // Set once the edit has been saved, dropped, or the task deleted, so that leaving does not save it again.
  const settled = useRef(false)

  useEffect(() => {
    if (start !== 'note') return
    const field = noteField.current
    field?.focus()
    field?.setSelectionRange(field.value.length, field.value.length)
  }, [start])

  const write = () => {
    const cleanText = text.trim()
    const cleanNote = note.trim()
    // A task cannot lose its text: an emptied one keeps what it had. A picture needs none, and can lose its caption.
    if ((cleanText || todo.file) && cleanText !== todo.text) setTodoText(todo.id, cleanText)
    if (cleanNote !== todo.note) setTodoNote(todo.id, cleanNote)
  }
  const save = () => {
    if (!settled.current) write()
    settled.current = true
    onClose()
  }
  const drop = () => {
    settled.current = true
    onClose()
  }
  // What is in the fields when the editor is taken off the screen under the writer's hands.
  const latest = useRef(write)
  latest.current = write
  useEffect(
    () => () => {
      if (!settled.current) latest.current()
    },
    [],
  )

  const onBlur = (event: FocusEvent) => {
    const to = event.relatedTarget
    if (!box.current?.contains(to) && to !== del.current) save()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') drop()
    else if (event.key === 'Enter' && (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey)) save()
  }

  return (
    <>
    <div className="todo-edit" ref={box} onBlur={onBlur} onKeyDown={onKeyDown}>
      {todo.file && <TodoPicture todo={todo} />}
      <input
        className="edit"
        aria-label={todo.file ? 'Caption' : notes ? 'Note title' : 'Task text'}
        placeholder={todo.file ? 'add a caption' : undefined}
        value={text}
        maxLength={MAX_TEXT}
        autoFocus={start === 'text'}
        enterKeyHint="done"
        autoComplete="off"
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <textarea
        ref={noteField}
        className="edit note-edit"
        aria-label={notes ? 'Details' : 'Note'}
        placeholder={notes ? 'add details' : 'add a note'}
        rows={2}
        value={note}
        maxLength={MAX_TEXT}
        onChange={(event) => setNote(event.currentTarget.value)}
      />
    </div>
    {/* A press with the mouse does not take the focus, so it does not first save the edit. Reached with Tab, it is still part of the edit. */}
    <button
      ref={del}
      type="button"
      className="del warn"
      onMouseDown={(event) => event.preventDefault()}
      onBlur={onBlur}
      onKeyDown={(event) => event.key === 'Escape' && drop()}
      onClick={() => {
        settled.current = true
        deleteTodo(todo.id)
      }}
    >
      delete
    </button>
    </>
  )
}
