import type { ReactNode } from 'react'
import { formatDayTime, formatSeconds } from '../format.ts'
import { useInstall, useOnline, useServerCheck } from '../hooks.ts'
import { useOfflineCopy } from '../pwa.ts'
import { dropRefused, syncNow, useSyncStatus } from '../sync/store.ts'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

const SYNC_WORDS = {
  synced: 'up to date',
  syncing: 'syncing',
  unreachable: 'server out of reach',
  refused: 'refused by the server',
  unsaved: 'could not save on this device',
} as const

/**
 * Everything needed to tell whether this device is installed, offline-ready and in sync.
 * These are the last sections of the settings screen; the first carries the id that links to them scroll to.
 */
export function StatusSections() {
  const online = useOnline()
  const server = useServerCheck()
  const offlineCopy = useOfflineCopy()
  const install = useInstall()
  const sync = useSyncStatus()

  return (
    <>
      <section id="status">
        <h2>
          <span>Sync</span>
          <span>{sync.pending} waiting</span>
        </h2>
        <dl>
          <Row label="state">
            <span className="with-action">
              <span className={sync.state === 'synced' ? undefined : sync.state === 'syncing' ? 'dim' : 'warn'}>{SYNC_WORDS[sync.state]}</span>
              <button type="button" className="action" onClick={() => void syncNow()}>
                sync now
              </button>
            </span>
          </Row>
          {sync.state === 'unsaved' && (
            <Row label="what to do">
              <span className="warn">Your last changes are on screen but not saved here, so keep VOID open. The device's storage may be full; reloading VOID may help, but loses them.</span>
            </Row>
          )}
          {sync.refused > 0 && (
            <Row label="refused">
              <span className="with-action">
                <span className="warn">
                  {sync.refused === 1 ? 'The server would not take 1 change' : `The server would not take ${sync.refused} changes`}
                  {sync.refusedWhy ? ` (${sync.refusedWhy})` : ''}. Everything else is synced. {sync.refused === 1 ? 'It stays' : 'They stay'} on this device and{' '}
                  {sync.refused === 1 ? 'is' : 'are'} tried again each time VOID is opened.
                </span>
                <button type="button" className="action" onClick={() => void dropRefused()}>
                  give up on {sync.refused === 1 ? 'it' : 'them'}
                </button>
              </span>
            </Row>
          )}
          <Row label="waiting to send">
            {sync.pending === 0 ? <span className="dim">nothing</span> : <span className="warn">{sync.pending} changes, kept on this device</span>}
          </Row>
          <Row label="last synced">
            {sync.lastSyncedAt ? formatDayTime(new Date(sync.lastSyncedAt)) : <span className="dim">never</span>}
          </Row>
        </dl>
      </section>

      <section>
        <h2>
          <span>This device</span>
          <span>v{__APP_VERSION__}</span>
        </h2>
        <dl>
          <Row label="network">
            <span className={online ? undefined : 'warn'}>{online ? 'online' : 'offline'}</span>
          </Row>
          <Row label="server">
            {server.reachable === null && <span className="dim">checking</span>}
            {server.reachable === true && <span>reachable</span>}
            {server.reachable === false && <span className="warn">out of reach</span>}
            {server.lastReachedAt && <span className="dim"> · last answer {formatSeconds(new Date(server.lastReachedAt))}</span>}
          </Row>
          <Row label="secure (https)">
            {isSecureContext ? <span>yes</span> : <span className="warn">no, offline cannot work here</span>}
          </Row>
          <Row label="offline copy">
            {offlineCopy === 'ready' && <span>ready on this device</span>}
            {offlineCopy === 'preparing' && <span className="dim">preparing</span>}
            {offlineCopy === 'unsupported' && <span className="warn">not available in this browser</span>}
          </Row>
          <Row label="installed">
            {install.installed ? (
              <span>yes</span>
            ) : install.canPrompt ? (
              <button type="button" className="action" onClick={install.prompt}>
                install VOID
              </button>
            ) : (
              <span className="dim">no · use the browser menu, "Install app"</span>
            )}
          </Row>
          <Row label="app built">{formatDayTime(new Date(__BUILD_TIME__))}</Row>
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
            {server.last ? formatDayTime(new Date(server.last.startedAt)) : <span className="dim">unknown</span>}
          </Row>
          {server.last?.feeds !== undefined && (
            <Row label="holding">
              {server.last.feeds} {server.last.feeds === 1 ? 'feed' : 'feeds'} · {server.last.articles ?? 0} articles
            </Row>
          )}
          {server.last?.resizing === false && (
            <Row label="pictures">
              <span className="warn">cannot be shrunk on this server, so they are sent at full size</span>
            </Row>
          )}
        </dl>
      </section>

      <section>
        <h2>
          <span>Backup and export</span>
          <span>7 nights kept</span>
        </h2>
        <dl>
          <Row label="last backup">
            {server.last?.lastBackupAt ? formatDayTime(new Date(server.last.lastBackupAt)) : <span className="dim">none yet</span>}
          </Row>
          <Row label="your feeds">
            <a className="action" href="/api/opml" download="void-feeds.opml">
              download OPML
            </a>
          </Row>
          <Row label="your lists">
            <a className="action" href="/api/export/todos.json" download="void-todos.json">
              download JSON
            </a>
          </Row>
          <Row label="your culture">
            <a className="action" href="/api/export/culture.json" download="void-culture.json">
              download JSON
            </a>
          </Row>
        </dl>
        {server.reachable === false && <p className="dim hint">Downloads need the server, which is out of reach right now.</p>}
      </section>

      <p className="dim hint">
        Icons are Solar by 480 Design, under CC BY 4.0. The fonts are under the SIL Open Font License:{' '}
        <a href="/third-party-notices.txt" target="_blank" rel="noopener">
          read the notices
        </a>
        .
      </p>
      <p className="dim hint">
        {/* TMDB asks that its logo stand by what comes from it, as its file gives it. */}
        <a className="source-logo" href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer">
          <img src="/tmdb.svg" alt="TMDB" width="77" height="10" />
        </a>
        What Culture shows of films and series, pictures included, comes from{' '}
        <a href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer">
          TMDB
        </a>
        . This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB. Books come from{' '}
        <a href="https://openlibrary.org/" target="_blank" rel="noopener noreferrer">
          Open Library
        </a>
        .
      </p>
    </>
  )
}
