import { Link } from '../router.tsx'
import { setTodoDone, useLists, useMainListId, useTodosByList } from '../todos.ts'
import { AddTodo } from './parts.tsx'

export function HomeView() {
  const lists = useLists()
  const todosByList = useTodosByList()
  const mainId = useMainListId(lists)
  const main = lists.find((list) => list.id === mainId)
  const openCount = (listId: string) => (todosByList.get(listId) ?? []).filter((todo) => !todo.done).length

  if (!main) {
    return (
      <section>
        <h2>Todos</h2>
        <p className="dim">No lists yet.</p>
        <p>
          <Link className="action" to="/todos">
            create a list
          </Link>
        </p>
      </section>
    )
  }

  const todos = todosByList.get(main.id) ?? []
  const others = lists.filter((list) => list.id !== main.id)

  return (
    <>
      <section>
        <h2>
          <Link to={`/todos/${main.id}`}>{main.name}</Link>
          <span>{openCount(main.id)} open</span>
        </h2>
        {todos.length === 0 && <p className="dim empty">Nothing on this list.</p>}
        <ul className="todo-list">
          {todos.map((todo) => (
            <li key={todo.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={todo.done}
                className="todo-tick"
                onClick={() => setTodoDone(todo.id, !todo.done)}
              >
                <span className={todo.done ? 'mark ok' : 'mark dim'} aria-hidden="true">
                  {todo.done ? '[x]' : '[ ]'}
                </span>
                <span className={todo.done ? 'todo-label done' : 'todo-label'}>{todo.text}</span>
              </button>
            </li>
          ))}
        </ul>
        <AddTodo listId={main.id} />
      </section>

      {others.length > 0 && (
        <section>
          <h2>Other lists</h2>
          <nav aria-label="Other lists">
            {others.map((list) => (
              <Link key={list.id} className="list-row" to={`/todos/${list.id}`}>
                <span>{list.name}</span>
                <span className="dim">{openCount(list.id)} open</span>
              </Link>
            ))}
          </nav>
        </section>
      )}
    </>
  )
}
