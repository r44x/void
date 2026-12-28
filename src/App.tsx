import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { useInstall, useLocalWrites, useOnline, useServerCheck } from './hooks.ts'
import { useOfflineCopy } from './pwa.ts'

type View = 'home' | 'feeds' | 'todos'

const VIEWS: { id: View; path: string }[] = [
  { id: 'home', path: '/' },
  { id: 'feeds', path: '/feeds' },
  { id: 'todos', path: '/todos' },
]

function viewFromPath(pathname: string): View {
  return VIEWS.find((v) => v.path !== '/' && pathname.startsWith(v.path))?.id ?? 'home'
}

const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function App() {
  const [view, setView] = useState<View>(() => viewFromPath(location.pathname))
  const online = useOnline()

  useEffect(() => {
    const onPop = () => setView(viewFromPath(location.pathname))
    addEventListener('popstate', onPop)
    return () => removeEventListener('popstate', onPop)
  }, [])

  const links = VIEWS.map(({ id, path }) => (
    <a
      key={id}
      href={path}
      aria-current={view === id ? 'page' : undefined}
      onClick={(e: MouseEvent) => {
        e.preventDefault()
        if (view !== id) history.pushState(null, '', path)
        setView(id)
      }}
    >
      {id}
    </a>
  ))

  return (
    <div className="app">
      <header className="top">
        <h1>VOID</h1>
        <nav className="top-nav" aria-label="Sections">
          {links}
        </nav>
        <p className="top-status">
          {dateFormat.format(new Date())} · <span className={online ? 'ok' : 'warn'}>{online ? 'online' : 'offline'}</span>
        </p>
      </header>

      <main>
        {view === 'home' && <Home />}
        {view === 'feeds' && <Placeholder title="Feeds" note="The feed reader is not built yet." />}
        {view === 'todos' && <Placeholder title="Todos" note="The todo lists are not built yet." />}
      </main>

      <nav className="tabs" aria-label="Sections">
        {links}
      </nav>
    </div>
  )
}

function Placeholder({ title, note }: { title: string; note: string }) {
  return (
    <section>
      <h2>{title}</h2>
      <p className="dim">{note}</p>
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function Home() {
  const online = useOnline()
  const server = useServerCheck()
  const offlineCopy = useOfflineCopy()
  const install = useInstall()
  const [writes, addWrite] = useLocalWrites()

  return (
    <>
      <section>
        <h2>
          <span>Shell check</span>
          <span>v{__APP_VERSION__}</span>
        </h2>
        <dl>
          <Row label="network">
            <span className={online ? 'ok' : 'warn'}>{online ? 'online' : 'offline'}</span>
          </Row>
          <Row label="server">
            {server.reachable === null && <span className="dim">checking</span>}
            {server.reachable === true && <span className="ok">reachable</span>}
            {server.reachable === false && <span className="warn">out of reach</span>}
            {server.lastReachedAt && (
              <span className="dim"> · last answer {timeFormat.format(new Date(server.lastReachedAt))}</span>
            )}
          </Row>
          <Row label="secure (https)">
            {isSecureContext ? <span className="ok">yes</span> : <span className="warn">no, offline cannot work here</span>}
          </Row>
          <Row label="offline copy">
            {offlineCopy === 'ready' && <span className="ok">ready on this device</span>}
            {offlineCopy === 'preparing' && <span className="dim">preparing</span>}
            {offlineCopy === 'unsupported' && <span className="warn">not available in this browser</span>}
          </Row>
          <Row label="installed">
            {install.installed ? (
              <span className="ok">yes</span>
            ) : install.canPrompt ? (
              <button type="button" className="action" onClick={install.prompt}>
                install VOID
              </button>
            ) : (
              <span className="dim">no · use the browser menu, "Install app"</span>
            )}
          </Row>
          <Row label="saved on device">
            <span>{writes}</span>{' '}
            <button type="button" className="action" onClick={addWrite}>
              +1
            </button>
          </Row>
        </dl>
      </section>

      <section>
        <h2>
          <span>Server</span>
          <span>{server.last ? `boot #${server.last.boots}` : 'never reached'}</span>
        </h2>
        <dl>
          <Row label="version">{server.last?.version ?? <span className="dim">unknown</span>}</Row>
          <Row label="running since">
            {server.last ? dateTimeFormat.format(new Date(server.last.startedAt)) : <span className="dim">unknown</span>}
          </Row>
          <Row label="app built">{dateTimeFormat.format(new Date(__BUILD_TIME__))}</Row>
        </dl>
      </section>

      <section>
        <h2>Offline test</h2>
        <ol className="steps">
          <li>Wait for "offline copy" to say ready.</li>
          <li>Turn on airplane mode, then close VOID completely.</li>
          <li>Open VOID again. It should load, and say offline.</li>
          <li>Press +1. The number should survive closing and reopening.</li>
        </ol>
      </section>
    </>
  )
}
