import { useEffect, useState, type ReactNode } from 'react'
import { appEntry, codeCommand } from '../mcpEntry.ts'

type State = { on: boolean; token: string | null }

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** Something to paste elsewhere, shown whole, with a button that copies it where the browser allows (https, or this device itself). */
function Copyable({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="copyable">
      <pre aria-label={label}>{text}</pre>
      {navigator.clipboard && (
        <button type="button" className="action" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>
          {copied ? 'copied' : 'copy'}
        </button>
      )}
    </div>
  )
}

/**
 * The door an assistant comes in by: VOID as an MCP server (see server/mcp.ts). It is a setting of the
 * server, not of this device, so it needs the server in reach; closed until it is turned on here.
 */
export function McpSection() {
  const [state, setState] = useState<State | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const ask = async (init?: RequestInit) => {
    setBusy(true)
    try {
      const res = await fetch('/api/mcp', { cache: 'no-store', signal: AbortSignal.timeout(8000), ...init })
      if (!res.ok) throw new Error(`status ${res.status}`)
      setState((await res.json()) as State)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const turn = (on: boolean) => void ask({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) })
  useEffect(() => {
    void ask()
  }, [])

  const address = `${location.origin}/mcp`
  const token = state?.token ?? ''
  return (
    <section>
      <h2>
        <span>Claude</span>
        {state && <span>{state.on ? 'on' : 'off'}</span>}
      </h2>
      <p className="dim hint">Lets Claude read and change your lists, catalogues and feed marks from a chat, over MCP. It can add and edit, never delete.</p>
      {failed && <p className="warn hint">The server is out of reach. This is set on the server, so it needs it.</p>}
      {state?.on && (
        <>
          <dl>
            <Row label="address">{address}</Row>
            <Row label="token">
              <span className="mcp-token">{token}</span>
            </Row>
          </dl>
          <h3 className="mcp-for">for the Claude app: add to "mcpServers" in its config file, then restart it</h3>
          <Copyable label="Entry for the Claude app's config file" text={appEntry(address, token, /Win/.test(navigator.userAgent))} />
          <h3 className="mcp-for">for Claude Code in a terminal</h3>
          <Copyable label="Command for Claude Code" text={codeCommand(address, token)} />
        </>
      )}
      {state && (
        <div className="list-actions settings-more">
          {state.on ? (
            <>
              <button type="button" disabled={busy} onClick={() => turn(true)}>
                new token
              </button>
              <button type="button" disabled={busy} onClick={() => turn(false)}>
                turn off
              </button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => turn(true)}>
              turn on
            </button>
          )}
        </div>
      )}
      {state?.on && <p className="dim hint">Whoever holds the token can read and change what is here. A new token shuts the old one out.</p>}
    </section>
  )
}
