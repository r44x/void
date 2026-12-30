import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppearance } from '../appearanceStore.ts'
import { useMarks } from '../feeds/marks.ts'
import { useArticles, useFeeds } from '../feeds/store.ts'
import { thumbUrl } from '../feeds/thumbs.ts'
import { formatAge } from '../format.ts'
import { useMediaQuery, useNow } from '../hooks.ts'
import { Link } from '../router.tsx'
import type { ArticleMeta } from '../sync/localDb.ts'
import { setTodoDone, useLists, useMainListId, useTodosByList } from '../todos.ts'
import { AddTodo, Tick, TodoText } from './parts.tsx'
import { WeatherPanel } from './WeatherView.tsx'

/** More than a window shows at once: the column scrolls. */
const HEADLINES = 30

/**
 * Home. On a large screen: weather, the first unread headlines in the centre (or, with nothing
 * left to read, the newest ones already read), and todos.
 * On a phone: weather and todos only, since headlines have the Feeds tab to themselves.
 *
 * On a large screen the page is exactly as tall as the window: a column with more than fits
 * scrolls on its own (the `home-scroll` parts), under its heading, and the page never does.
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
  const oldestFirst = useAppearance().feedOrder === 'oldest'
  // The store holds them newest first. What is unread follows the chosen order, as it does in Feeds.
  const unread = useMemo(() => {
    const left = articles.filter((article) => !marks.get(article.id)?.read)
    return oldestFirst ? left.reverse() : left
  }, [articles, marks, oldestFirst])
  // With nothing left to read the column shows the latest articles anyway, as read, so it never stands empty.
  const caughtUp = unread.length === 0 && articles.length > 0
  const shown = (caughtUp ? articles : unread).slice(0, HEADLINES)

  return (
    <section className="headlines">
      <h2>
        <Link to="/feeds">{caughtUp ? 'Latest' : 'Unread'}</Link>
        <span>{caughtUp ? 'all read' : unread.length > shown.length ? `${shown.length} of ${unread.length}` : unread.length}</span>
      </h2>
      <div className="home-scroll">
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
          <p className="dim empty">No articles yet</p>
        ) : (
          <>
            {shown.map((article) => (
              <Headline
                key={article.id}
                article={article}
                read={caughtUp}
                source={feedTitles.get(article.feedId) ?? ''}
                age={formatAge(article.publishedAt, now)}
              />
            ))}
            {unread.length > shown.length && (
              <Link className="more" to="/feeds">
                {unread.length - shown.length} more unread ›
              </Link>
            )}
          </>
        )}
      </div>
    </section>
  )
}

function Headline({ article, read, source, age }: { article: ArticleMeta; read: boolean; source: string; age: string }) {
  const [broken, setBroken] = useState(false)
  return (
    <Link className={read ? 'headline read' : 'headline'} to={`/feeds?a=${article.id}`}>
      <span className="row-text">
        <span className="headline-title">{article.title}</span>
        <span className="row-meta">
          {source && <span className="tag src">{source}</span>}
          {age}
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
  const todos = main ? (todosByList.get(main.id) ?? []) : []
  const notes = main?.kind === 'notes'

  // A task added here goes to the end of the list, which may be scrolled out of sight: follow it.
  const listRef = useRef<HTMLUListElement>(null)
  const added = useRef<string | null>(null)
  useEffect(() => {
    if (!added.current || !todos.some((todo) => todo.id === added.current)) return
    added.current = null
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [todos])

  if (!main) {
    return (
      <section className="home-todos">
        <h2>Lists</h2>
        <p className="dim">No lists yet</p>
        <p>
          <Link className="action" to="/lists">
            create a list
          </Link>
        </p>
      </section>
    )
  }

  return (
    <section className="home-todos">
      <h2>
        <Link to={`/lists/${main.id}`}>{main.name}</Link>
      </h2>
      {todos.length === 0 && <p className="dim empty">{notes ? 'No notes here yet.' : 'Nothing on this list.'}</p>}
      <ul className="todo-list home-scroll" ref={listRef}>
        {todos.map((todo) =>
          notes ? (
            // A note has nothing to tick: pressing it opens the list, where it can be changed.
            <li key={todo.id}>
              <Link className={todo.note ? 'todo-tick tall' : 'todo-tick'} to={`/lists/${main.id}`}>
                <span className="bullet dim" aria-hidden="true" />
                <span className="todo-label">
                  <TodoText todo={todo} lines={3} />
                </span>
              </Link>
            </li>
          ) : (
            <li key={todo.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={todo.done}
                className={todo.note ? 'todo-tick tall' : 'todo-tick'}
                onClick={() => setTodoDone(todo.id, !todo.done)}
              >
                <span className="mark dim">
                  <Tick done={todo.done} />
                </span>
                <span className={todo.done ? 'todo-label done' : 'todo-label'}>
                  <TodoText todo={todo} lines={2} />
                </span>
              </button>
            </li>
          ),
        )}
      </ul>
      <AddTodo listId={main.id} notes={notes} onAdded={(id) => (added.current = id)} />
    </section>
  )
}
