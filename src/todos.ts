import { useMemo } from 'react'
import { byPosition, planMove, positionAtEnd } from '../shared/order.ts'
import { getCollection, newId, useCollection, write, writeMany, type Change } from './sync/store.ts'
import type { VisionFile } from '../shared/protocol.ts'
import type { SyncRecord } from '../shared/records.ts'

/** A list is a checklist ("tasks") or, without checkboxes, a place for notes. */
export type ListKind = 'tasks' | 'notes'
export type List = { id: string; name: string; position: string; kind: ListKind }
/**
 * `note` is the free text kept under a task, empty when it has none. A line that is a picture has `file`,
 * the picture's id on the server, `small`, the id of its small copy, and its size; its `text` is then a
 * caption and may be empty.
 */
export type Todo = { id: string; listId: string; text: string; note: string; done: boolean; position: string; file: string; small: string; w: number; h: number }

/** What to call a line where its text is wanted and a picture may have none. */
export const todoName = (todo: Todo): string => todo.text || (todo.file ? 'picture' : '')

const PINNED = 'pinnedList'

// A record can arrive half-formed (say, an edit to something this device never saw created).
// Such records are skipped rather than shown broken.

function toLists(records: SyncRecord[]): List[] {
  const lists: List[] = []
  for (const { id, data } of records) {
    if (typeof data.name === 'string' && typeof data.position === 'string') {
      lists.push({ id, name: data.name, position: data.position, kind: data.kind === 'notes' ? 'notes' : 'tasks' })
    }
  }
  return lists.sort(byPosition)
}

function toTodos(records: SyncRecord[]): Todo[] {
  const todos: Todo[] = []
  for (const { id, data } of records) {
    if (typeof data.listId === 'string' && typeof data.text === 'string' && typeof data.position === 'string') {
      const note = typeof data.note === 'string' ? data.note : ''
      const size = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)
      todos.push({
        id,
        listId: data.listId,
        text: data.text,
        note,
        done: data.done === true,
        position: data.position,
        file: typeof data.file === 'string' ? data.file : '',
        small: typeof data.small === 'string' ? data.small : '',
        w: size(data.w),
        h: size(data.h),
      })
    }
  }
  return todos.sort(byPosition)
}

const currentLists = () => toLists(getCollection('lists'))
const currentTodos = (listId: string) => toTodos(getCollection('todos')).filter((todo) => todo.listId === listId)

/** All lists, in order. */
export function useLists(): List[] {
  const records = useCollection('lists')
  return useMemo(() => toLists(records), [records])
}

/** Every list's todos, in order, keyed by list id. */
export function useTodosByList(): Map<string, Todo[]> {
  const records = useCollection('todos')
  return useMemo(() => {
    const byList = new Map<string, Todo[]>()
    for (const todo of toTodos(records)) {
      const todos = byList.get(todo.listId)
      if (todos) todos.push(todo)
      else byList.set(todo.listId, [todo])
    }
    return byList
  }, [records])
}

/** How many tasks are still to do, over all checklists. Notes are never "to do". */
export function useOpenTaskCount(): number {
  const lists = useLists()
  const todosByList = useTodosByList()
  return useMemo(
    () =>
      lists.reduce((count, list) => (list.kind === 'notes' ? count : count + (todosByList.get(list.id) ?? []).filter((todo) => !todo.done).length), 0),
    [lists, todosByList],
  )
}

/** The list shown on Home: the one the user pinned, or else the first. */
export function useMainListId(lists: List[]): string | undefined {
  const settings = useCollection('settings')
  const pinned = settings.find((record) => record.id === PINNED)?.data.value
  return lists.some((list) => list.id === pinned) ? (pinned as string) : lists[0]?.id
}

export function createList(name: string): string {
  const id = newId()
  write('lists', id, { fields: { name, position: positionAtEnd(currentLists()) } })
  return id
}

export function renameList(id: string, name: string): void {
  write('lists', id, { fields: { name } })
}

/** Turns a checklist into notes or back. Ticks are kept out of sight meanwhile, not lost. */
export function setListKind(id: string, kind: ListKind): void {
  write('lists', id, { fields: { kind } })
}

export function deleteList(id: string): void {
  for (const todo of currentTodos(id)) write('todos', todo.id, { deleted: true })
  write('lists', id, { deleted: true })
}

export function pinList(id: string): void {
  write('settings', PINNED, { fields: { value: id } })
}

export function moveList(id: string, toIndex: number): void {
  for (const change of planMove(currentLists(), id, toIndex)) {
    write('lists', change.id, { fields: { position: change.position } })
  }
}

export function addTodo(listId: string, text: string): string {
  const id = newId()
  write('todos', id, { fields: { listId, text, done: false, position: positionAtEnd(currentTodos(listId)) } })
  return id
}

/** Adds a picture the server has kept, at the end of a list. Null when the list has gone meanwhile. */
export function addPicture(listId: string, file: VisionFile): string | null {
  if (!currentLists().some((list) => list.id === listId)) return null
  const id = newId()
  const fields = { listId, text: '', done: false, position: positionAtEnd(currentTodos(listId)), file: file.id, small: file.small ?? '', w: file.w ?? 0, h: file.h ?? 0 }
  write('todos', id, { fields })
  return id
}

/** The small pictures the lists show, as ids, for keeping on this device. */
export function currentListSmalls(): string[] {
  return toTodos(getCollection('todos')).flatMap((todo) => (todo.small ? [todo.small] : []))
}

/** Adds several at once, at the end and in the order given. Gives back their ids. */
export function addTodos(listId: string, entries: { text: string; done: boolean }[]): string[] {
  const after = currentTodos(listId).map(({ id, position }) => ({ id, position }))
  const changes: Change[] = entries.map(({ text, done }) => {
    const id = newId()
    const position = positionAtEnd(after)
    after.push({ id, position })
    return { collection: 'todos', id, fields: { listId, text, done, position } }
  })
  writeMany(changes)
  return changes.map((change) => change.id)
}

export function setTodoDone(id: string, done: boolean): void {
  write('todos', id, { fields: { done } })
}

export function setTodoText(id: string, text: string): void {
  write('todos', id, { fields: { text } })
}

/** An empty note takes the note away. */
export function setTodoNote(id: string, note: string): void {
  write('todos', id, { fields: { note } })
}

export function deleteTodo(id: string): void {
  write('todos', id, { deleted: true })
}

export function moveTodo(listId: string, id: string, toIndex: number): void {
  for (const change of planMove(currentTodos(listId), id, toIndex)) {
    write('todos', change.id, { fields: { position: change.position } })
  }
}

export function clearCompleted(listId: string): void {
  for (const todo of currentTodos(listId)) {
    if (todo.done) write('todos', todo.id, { deleted: true })
  }
}
