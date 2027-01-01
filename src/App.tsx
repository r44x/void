import { useEffect } from 'react'
import { Link, navigate, usePath } from './router.tsx'
import { useAppearanceOnPage } from './appearanceStore.ts'
import { useUnreadCount } from './feeds/unread.ts'
import { useOpenTaskCount } from './todos.ts'
import { useSyncStatus } from './sync/store.ts'
import { formatDay, formatTime } from './format.ts'
import { useMinute } from './hooks.ts'
import { Icon, type IconName } from './icons.tsx'
import { FeedsView } from './views/FeedsView.tsx'
import { CatalogView } from './views/CatalogView.tsx'
import { HomeView } from './views/HomeView.tsx'
import { SettingsView } from './views/SettingsView.tsx'
import { TodosView } from './views/TodosView.tsx'
import { VisionView } from './views/VisionView.tsx'
import { WeatherView } from './views/WeatherView.tsx'
import { isSubView, Steady } from './views/parts.tsx'

type View = 'home' | 'feeds' | 'lists' | 'vision' | 'weather' | 'settings'

const TABS: { id: View; path: string; label: string; icon: IconName }[] = [
  { id: 'home', path: '/', label: 'home', icon: 'home' },
  { id: 'feeds', path: '/feeds', label: 'feeds', icon: 'feeds' },
  { id: 'lists', path: '/lists', label: 'lists', icon: 'lists' },
  { id: 'vision', path: '/vision', label: 'vision', icon: 'vision' },
]

function viewFromPath(path: string): View {
  const first = path.split('/')[1]
  // Status was a screen of its own once; its old address is settings, and App sends it on to that part.
  if (first === 'status') return 'settings'
  // The lists lived at /todos once; App sends those addresses on to /lists.
  if (first === 'todos') return 'lists'
  return first === 'feeds' || first === 'lists' || first === 'vision' || first === 'weather' || first === 'settings' ? first : 'home'
}

/** The day and the time, in the top bar. */
function Clock() {
  const now = useMinute()
  return (
    <span className="top-when">
      <span className="top-date">{formatDay(now)} </span>
      <time className="top-clock">{formatTime(now)}</time> ·{' '}
    </span>
  )
}

function SyncBadge() {
  const { state, pending } = useSyncStatus()
  if (state === 'unsaved') return <span className="badge bad">not saved</span>
  if (state === 'refused') return <span className="badge bad">sync refused</span>
  if (state === 'unreachable') return <span className="badge bad">{pending > 0 ? `offline · ${pending} waiting` : 'offline'}</span>
  if (state === 'syncing') return <span className="dim">syncing</span>
  return <span className="dim">synced</span>
}

export function App() {
  const path = usePath()
  const view = viewFromPath(path)
  const oldStatus = path.split('/')[1] === 'status'
  useEffect(() => {
    if (oldStatus) navigate('/settings/status', { replace: true })
  }, [oldStatus])
  // An old bookmark or app shortcut to /todos keeps its list and its "?add".
  const oldLists = path.split('/')[1] === 'todos'
  useEffect(() => {
    if (oldLists) navigate(`/lists${location.pathname.slice('/todos'.length)}${location.search}`, { replace: true })
  }, [oldLists])
  // Trouble is spelled out in the top bar, which on a phone leaves no room for the day and time as well.
  const { state } = useSyncStatus()
  const troubled = state === 'unreachable' || state === 'refused' || state === 'unsaved'
  useAppearanceOnPage()
  // What is waiting behind each tab: articles not read, tasks not done.
  const unread = useUnreadCount()
  const openTasks = useOpenTaskCount()
  // Lists holds pages that are not lists, each under a word of its own: /lists/hardware.
  const second = path.split('/')[2]
  const subView = view === 'lists' && isSubView(second) ? second : null
  const waiting = { home: 0, feeds: unread, lists: openTasks, vision: 0, weather: 0, settings: 0 } satisfies Record<View, number>

  const tabs = TABS.map(({ id, path: to, label, icon }) => (
    <Link key={id} to={to} aria-current={view === id || (id === 'home' && view === 'weather') ? 'page' : undefined}>
      <Icon name={icon} />
      <Steady>{label}</Steady>
      {waiting[id] > 0 && (
        <span className={id === 'feeds' ? 'badge hot tab-count' : 'badge tab-count'} title={id === 'feeds' ? `${waiting[id]} unread` : `${waiting[id]} to do`}>
          {waiting[id] > 999 ? '999+' : waiting[id]}
        </span>
      )}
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
        <p className={troubled ? 'top-status troubled' : 'top-status'}>
          <Clock />
          <Link to="/settings/status" aria-label="Sync and device status" onClick={() => document.getElementById('status')?.scrollIntoView()}>
            <SyncBadge />
          </Link>
        </p>
        <Link className="top-settings" to="/settings" aria-label="Settings" aria-current={view === 'settings' ? 'page' : undefined}>
          <Icon name="settings" />
        </Link>
      </header>

      <main className={view === 'settings' || view === 'weather' || view === 'vision' ? `view-${view} scroll-page` : subView ? 'view-catalog' : `view-${view}`}>
        {view === 'home' && <HomeView />}
        {view === 'feeds' && <FeedsView section={path.split('/')[2]} />}
        {view === 'lists' && !subView && <TodosView listId={path.split('/')[2]} />}
        {subView && <CatalogView key={subView} catalog={subView} openId={path.split('/')[3]} />}
        {view === 'vision' && <VisionView />}
        {view === 'weather' && <WeatherView />}
        {view === 'settings' && <SettingsView toStatus={path.split('/')[2] === 'status'} />}
      </main>

      <nav className="tabs" aria-label="Sections">
        {tabs}
      </nav>
    </div>
  )
}
