import { Link, usePath } from './router.tsx'
import { useSyncStatus } from './sync/store.ts'
import { HomeView } from './views/HomeView.tsx'
import { StatusView } from './views/StatusView.tsx'
import { TodosView } from './views/TodosView.tsx'

type View = 'home' | 'feeds' | 'todos' | 'status'

const TABS: { id: View; path: string }[] = [
  { id: 'home', path: '/' },
  { id: 'feeds', path: '/feeds' },
  { id: 'todos', path: '/todos' },
]

function viewFromPath(path: string): View {
  const first = path.split('/')[1]
  return first === 'feeds' || first === 'todos' || first === 'status' ? first : 'home'
}

const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

function SyncBadge() {
  const { state, pending } = useSyncStatus()
  if (state === 'refused') return <span className="warn">sync refused</span>
  if (state === 'unreachable') return <span className="warn">{pending > 0 ? `offline · ${pending} waiting` : 'offline'}</span>
  if (state === 'syncing') return <span className="dim">syncing</span>
  return <span className="ok">synced</span>
}

export function App() {
  const path = usePath()
  const view = viewFromPath(path)

  const tabs = TABS.map(({ id, path: to }) => (
    <Link key={id} to={to} aria-current={view === id ? 'page' : undefined}>
      {id}
    </Link>
  ))

  return (
    <div className="app">
      <header className="top">
        <h1>
          <Link to="/">VOID</Link>
        </h1>
        <nav className="top-nav" aria-label="Sections">
          {tabs}
        </nav>
        <p className="top-status">
          {dateFormat.format(new Date())} ·{' '}
          <Link to="/status" aria-label="Sync and device status">
            <SyncBadge />
          </Link>
        </p>
      </header>

      <main className={`view-${view}`}>
        {view === 'home' && <HomeView />}
        {view === 'feeds' && (
          <section>
            <h2>Feeds</h2>
            <p className="dim">The feed reader is not built yet.</p>
          </section>
        )}
        {view === 'todos' && <TodosView listId={path.split('/')[2]} />}
        {view === 'status' && <StatusView />}
      </main>

      <nav className="tabs" aria-label="Sections">
        {tabs}
      </nav>
    </div>
  )
}
