import type { ReactNode } from 'react'
import { useInstall, useOnline, useServerCheck } from '../hooks.ts'
import { useOfflineCopy } from '../pwa.ts'
import { syncNow, useSyncStatus } from '../sync/store.ts'

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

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
} as const

/** Everything needed to tell whether this device is installed, offline-ready and in sync. */
export function StatusView() {
  const online = useOnline()
  const server = useServerCheck()
  const offlineCopy = useOfflineCopy()
  const install = useInstall()
  const sync = useSyncStatus()

  return (
    <>
      <section>
        <h2>
          <span>Sync</span>
          <span>{sync.pending} waiting</span>
        </h2>
        <dl>
          <Row label="state">
            <span className={sync.state === 'synced' ? 'ok' : sync.state === 'syncing' ? 'dim' : 'warn'}>{SYNC_WORDS[sync.state]}</span>{' '}
            <button type="button" className="action" onClick={() => void syncNow()}>
              sync now
            </button>
          </Row>
          <Row label="waiting to send">
            {sync.pending === 0 ? <span className="dim">nothing</span> : <span className="warn">{sync.pending} changes, kept on this device</span>}
          </Row>
          <Row label="last synced">
            {sync.lastSyncedAt ? dateTimeFormat.format(new Date(sync.lastSyncedAt)) : <span className="dim">never</span>}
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
            <span className={online ? 'ok' : 'warn'}>{online ? 'online' : 'offline'}</span>
          </Row>
          <Row label="server">
            {server.reachable === null && <span className="dim">checking</span>}
            {server.reachable === true && <span className="ok">reachable</span>}
            {server.reachable === false && <span className="warn">out of reach</span>}
            {server.lastReachedAt && <span className="dim"> · last answer {timeFormat.format(new Date(server.lastReachedAt))}</span>}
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
          <Row label="app built">{dateTimeFormat.format(new Date(__BUILD_TIME__))}</Row>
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
        </dl>
      </section>

      <section>
        <h2>Offline test</h2>
        <ol className="steps">
          <li>Wait for "offline copy" to say ready.</li>
          <li>Turn on airplane mode, then close VOID completely.</li>
          <li>Open VOID again and tick or add a task. The top bar should count it as waiting.</li>
          <li>Turn airplane mode off. The count should drop to "synced" and the change appear on your other devices.</li>
        </ol>
      </section>
    </>
  )
}
