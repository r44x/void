import { useMemo, useState } from 'react'
import { useMarks } from '../feeds/marks.ts'
import { useArticles, useFeeds } from '../feeds/store.ts'
import { thumbUrl } from '../feeds/thumbs.ts'
import { formatAge } from '../format.ts'
import { useMediaQuery, useNow } from '../hooks.ts'
import { Link, navigate } from '../router.tsx'
import type { ArticleMeta } from '../sync/localDb.ts'
import { setTodoDone, todoName, useLists, useMainListId, useTodosByList } from '../todos.ts'
import { AddTodo, pressedByKey, Tick, TodoText, useFollowAdded } from './parts.tsx'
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
  // The store holds them newest first. What is unread is shown oldest first, as it is in Feeds.
  const unread = useMemo(() => articles.filter((article) => !marks.get(article.id)?.read).reverse(), [articles, marks])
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

  const { listRef, onAdded } = useFollowAdded(todos)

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
            // A note has nothing to tick: pressing it opens the list, where it can be changed. Neither kind of
            // line is a link or a button, since its text may hold links of its own.
            <li key={todo.id}>
              <div
                role="link"
                tabIndex={0}
                className={todo.note || todo.file ? 'todo-tick tall' : 'todo-tick'}
                aria-label={todo.text ? undefined : todoName(todo)}
                onClick={() => navigate(`/lists/${main.id}`)}
                onKeyDown={pressedByKey(() => navigate(`/lists/${main.id}`))}
              >
                <span className="bullet dim" aria-hidden="true" />
                <span className="todo-label">
                  <TodoText todo={todo} lines={3} />
                </span>
              </div>
            </li>
          ) : (
            <li key={todo.id}>
              <div
                role="checkbox"
                tabIndex={0}
                aria-checked={todo.done}
                aria-label={todo.text ? undefined : todoName(todo)}
                className={todo.note || todo.file ? 'todo-tick tall' : 'todo-tick'}
                onClick={() => setTodoDone(todo.id, !todo.done)}
                onKeyDown={pressedByKey(() => setTodoDone(todo.id, !todo.done))}
              >
                <span className="mark dim">
                  <Tick done={todo.done} />
                </span>
                <span className={todo.done ? 'todo-label done' : 'todo-label'}>
                  <TodoText todo={todo} lines={2} />
                </span>
              </div>
            </li>
          ),
        )}
      </ul>
      <AddTodo listId={main.id} notes={notes} onAdded={onAdded} />
    </section>
  )
}
