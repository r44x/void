import { Link, usePath } from './router.tsx'
import { useSyncStatus } from './sync/store.ts'
import { formatDay } from './format.ts'
import { Icon, type IconName } from './icons.tsx'
import { FeedsView } from './views/FeedsView.tsx'
import { HomeView } from './views/HomeView.tsx'
import { StatusView } from './views/StatusView.tsx'
import { TodosView } from './views/TodosView.tsx'
import { WeatherView } from './views/WeatherView.tsx'

type View = 'home' | 'feeds' | 'todos' | 'weather' | 'status'

// The lists live at /todos, as they always have, but the tab reads "lists".
const TABS: { id: View; path: string; label: string; icon: IconName }[] = [
  { id: 'home', path: '/', label: 'home', icon: 'home' },
  { id: 'feeds', path: '/feeds', label: 'feeds', icon: 'rss' },
  { id: 'todos', path: '/todos', label: 'lists', icon: 'list-box' },
]

function viewFromPath(path: string): View {
  const first = path.split('/')[1]
  return first === 'feeds' || first === 'todos' || first === 'weather' || first === 'status' ? first : 'home'
}

function SyncBadge() {
  const { state, pending } = useSyncStatus()
  if (state === 'refused') return <span className="warn">sync refused</span>
  if (state === 'unreachable') return <span className="warn">{pending > 0 ? `offline · ${pending} waiting` : 'offline'}</span>
  if (state === 'syncing') return <span className="dim">syncing</span>
  return <span className="dim">synced</span>
}

export function App() {
  const path = usePath()
  const view = viewFromPath(path)

  const tabs = TABS.map(({ id, path: to, label, icon }) => (
    <Link key={id} to={to} aria-current={view === id || (id === 'home' && view === 'weather') ? 'page' : undefined}>
      <Icon name={icon} />
      {label}
    </Link>
  ))

  return (
    <div className={`app on-${view}`}>
      <header className="top">
        <h1>
          <Link to="/">VOID</Link>
        </h1>
        <nav className="top-nav" aria-label="Sections">
          {tabs}
        </nav>
        <p className="top-status">
          {formatDay(new Date())} ·{' '}
          <Link to="/status" aria-label="Sync and device status">
            <SyncBadge />
          </Link>
        </p>
      </header>

      <main className={`view-${view}`}>
        {view === 'home' && <HomeView />}
        {view === 'feeds' && <FeedsView section={path.split('/')[2]} />}
        {view === 'todos' && <TodosView listId={path.split('/')[2]} />}
        {view === 'weather' && <WeatherView />}
        {view === 'status' && <StatusView />}
      </main>

      <nav className="tabs" aria-label="Sections">
        {tabs}
      </nav>
    </div>
  )
}
