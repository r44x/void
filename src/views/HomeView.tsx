import { useMemo, useState } from 'react'
import { useMarks } from '../feeds/marks.ts'
import { useArticles, useFeeds } from '../feeds/store.ts'
import { thumbUrl } from '../feeds/thumbs.ts'
import { formatAge } from '../format.ts'
import { useMediaQuery, useNow } from '../hooks.ts'
import { Link } from '../router.tsx'
import type { ArticleMeta } from '../sync/localDb.ts'
import { pinList, setTodoDone, useLists, useMainListId, useTodosByList } from '../todos.ts'
import { AddTodo, taskCount } from './parts.tsx'
import { WeatherPanel } from './WeatherView.tsx'

const HEADLINES = 10

/**
 * Home. On a large screen: weather, the newest unread headlines in the centre, and todos.
 * On a phone: weather and todos only, since headlines have the Feeds tab to themselves.
 */
export function HomeView() {
  const wide = useMediaQuery('(min-width: 1024px)')
  return (
    <div className="home">
      <WeatherPanel rows={wide} />
      {wide && <Headlines />}
      <Todos />
    </div>
  )
}

function Headlines() {
  const feeds = useFeeds()
  const articles = useArticles()
  const marks = useMarks()
  const now = useNow()
  const feedTitles = useMemo(() => new Map(feeds.map((feed) => [feed.id, feed.title])), [feeds])
  const unread = useMemo(() => articles.filter((article) => !marks.get(article.id)?.read), [articles, marks])
  const shown = unread.slice(0, HEADLINES)

  return (
    <section className="headlines">
      <h2>
        <Link to="/feeds">Unread</Link>
        <span>{unread.length > shown.length ? `${shown.length} of ${unread.length}` : unread.length}</span>
      </h2>
      {feeds.length === 0 ? (
        <div className="empty">
          <p className="dim">No feeds yet</p>
          <p>
            <Link className="action" to="/feeds/manage">
              add your first feed
            </Link>
          </p>
        </div>
      ) : shown.length === 0 ? (
        <p className="dim empty">Nothing unread</p>
      ) : (
        <>
          {shown.map((article) => (
            <Headline key={article.id} article={article} source={feedTitles.get(article.feedId) ?? ''} age={formatAge(article.publishedAt, now)} />
          ))}
          {unread.length > shown.length && (
            <Link className="more" to="/feeds">
              {unread.length - shown.length} more unread ›
            </Link>
          )}
        </>
      )}
    </section>
  )
}

function Headline({ article, source, age }: { article: ArticleMeta; source: string; age: string }) {
  const [broken, setBroken] = useState(false)
  return (
    <Link className="headline" to={`/feeds?a=${article.id}`}>
      <span className="row-text">
        <span className="headline-title">{article.title}</span>
        <span className="row-meta">
          {source} · {age}
        </span>
      </span>
      {article.thumb && !broken && (
        <img className="thumb" src={thumbUrl(article.id)} alt="" width={48} height={48} loading="lazy" decoding="async" onError={() => setBroken(true)} />
      )}
    </Link>
  )
}

function Todos() {
  const lists = useLists()
  const todosByList = useTodosByList()
  const mainId = useMainListId(lists)
  const main = lists.find((list) => list.id === mainId)
  const openCount = (listId: string) => (todosByList.get(listId) ?? []).filter((todo) => !todo.done).length

  if (!main) {
    return (
      <section className="home-todos">
        <h2>Lists</h2>
        <p className="dim">No lists yet</p>
        <p>
          <Link className="action" to="/todos">
            create a list
          </Link>
        </p>
      </section>
    )
  }

  const todos = todosByList.get(main.id) ?? []

  return (
    <section className="home-todos">
      <h2>
        <Link to={`/todos/${main.id}`}>{main.name}</Link>
        <span>{taskCount(openCount(main.id))}</span>
      </h2>
      {todos.length === 0 && <p className="dim empty">Nothing on this list.</p>}
      <ul className="todo-list">
        {todos.map((todo) => (
          <li key={todo.id}>
            <button type="button" role="checkbox" aria-checked={todo.done} className="todo-tick" onClick={() => setTodoDone(todo.id, !todo.done)}>
              <span className="mark dim" aria-hidden="true">
                {todo.done ? '[x]' : '[ ]'}
              </span>
              <span className={todo.done ? 'todo-label done' : 'todo-label'}>{todo.text}</span>
            </button>
          </li>
        ))}
      </ul>
      <AddTodo listId={main.id} />

      {/* Every list keeps its place here, so the one to press is always where it was. */}
      {lists.length > 1 && (
        <>
          <h2 className="sub others-head">Lists</h2>
          <div className="others" role="group" aria-label="List shown on Home">
            {lists.map((list) => (
              <button key={list.id} type="button" aria-pressed={list.id === main.id} onClick={() => pinList(list.id)}>
                <span className="other-name">{list.name}</span>
                <span className="other-count">
                  {openCount(list.id)}
                  <span className="other-open"> {openCount(list.id) === 1 ? 'task' : 'tasks'}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
