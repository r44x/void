import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import type { FeedInfo } from '../../shared/protocol.ts'
import { checkSummary } from '../feeds/check.ts'
import { addFeed, checkFeedsNow, importOpml, removeFeed, renameFeed, useArticles, useFeeds, type Outcome } from '../feeds/store.ts'
import { formatSince } from '../format.ts'
import { useNow } from '../hooks.ts'
import { Link } from '../router.tsx'
import { Icon } from '../icons.tsx'
import { InlineEdit } from './parts.tsx'

type Note = { kind: 'ok' | 'warn'; text: string }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Adding, renaming and removing feeds, and moving the whole list in or out as an OPML file. */
export function ManageFeeds() {
  const feeds = useFeeds()
  const articles = useArticles()
  const now = useNow()
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const held = useMemo(() => {
    const counts = new Map<number, number>()
    for (const article of articles) counts.set(article.feedId, (counts.get(article.feedId) ?? 0) + 1)
    return counts
  }, [articles])

  /** Runs one request at a time and reports how it went. */
  async function run<T>(label: string, request: () => Promise<Outcome<T>>, done: (value: T) => string): Promise<boolean> {
    setBusy(label)
    setNote(null)
    const outcome = await request()
    setBusy(null)
    setNote(outcome.ok ? { kind: 'ok', text: done(outcome.value) } : { kind: 'warn', text: outcome.error })
    return outcome.ok
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!address.trim() || busy) return
    const added = await run(
      'Looking for a feed at that address…',
      () => addFeed(address),
      ({ feed, added }) => (added ? `Added "${feed.title}".` : `You already follow "${feed.title}".`),
    )
    if (added) setAddress('')
  }

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    if (file.size > 2_000_000) {
      setNote({ kind: 'warn', text: 'That file is too large to be a list of feeds.' })
      return
    }
    const xml = await file.text()
    await run(
      'Reading the file…',
      () => importOpml(xml),
      ({ added, existing }) =>
        added === 0
          ? `Nothing new: you already follow all ${plural(existing, 'feed')} in that file.`
          : `Added ${plural(added, 'feed')}${existing > 0 ? `, ${existing} already followed` : ''}. Their articles are being fetched now.`,
    )
  }

  return (
    <div className="manage">
      <section>
        <h2>
          <span>Add a feed</span>
          <Link to="/feeds">‹ back to articles</Link>
        </h2>
        <form className="add" onSubmit={submit}>
          <Icon name="plus" className="mark dim" />
          <input
            aria-label="Address of a feed or website"
            placeholder="address of a feed or a website"
            value={address}
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="go"
            disabled={busy !== null}
            onChange={(event) => setAddress(event.currentTarget.value)}
          />
          <button type="submit" className="action" disabled={busy !== null || !address.trim()}>
            add
          </button>
        </form>
        {/* With nothing to report, the line says what else the field takes. */}
        <p className={`note ${busy || !note ? 'dim' : note.kind === 'warn' ? 'warn' : ''}`} role="status">
          {busy ?? note?.text ?? 'A Steam developer or publisher page works too, such as store.steampowered.com/developer/valve'}
        </p>
      </section>

      <section>
        <h2>
          <span>Feeds</span>
          <span>{feeds.length}</span>
        </h2>
        {feeds.length === 0 && <p className="dim empty">You follow no feeds yet. Add one above, or import a list from another reader below.</p>}
        <ul>
          {feeds.map((feed) => (
            <FeedRow key={feed.id} feed={feed} held={held.get(feed.id) ?? 0} now={now} run={run} />
          ))}
        </ul>
        <div className="list-actions">
          <button type="button" disabled={busy !== null} onClick={() => fileInput.current?.click()}>
            import OPML
          </button>
          <input ref={fileInput} type="file" accept=".opml,.xml,text/xml,application/xml,text/x-opml" hidden onChange={importFile} />
          {feeds.length > 0 && (
            <>
              <a href="/api/opml" download="void-feeds.opml">
                export OPML
              </a>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void run('Checking your feeds…', checkFeedsNow, (check) => checkSummary(check).long)}
              >
                check for new articles now
              </button>
            </>
          )}
        </div>
        <p className="dim hint">Feeds are checked every half hour. OPML is the file other feed readers use to export and import their list of feeds.</p>
      </section>
    </div>
  )
}

type Run = <T>(label: string, request: () => Promise<Outcome<T>>, done: (value: T) => string) => Promise<boolean>

function FeedRow({ feed, held, now, run }: { feed: FeedInfo; held: number; now: number; run: Run }) {
  const [renaming, setRenaming] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // A second tap on "yes, remove" would ask for a feed that is already gone.
  const [removing, setRemoving] = useState(false)
  const remove = async () => {
    if (removing) return
    setRemoving(true)
    if (!(await run('Removing…', () => removeFeed(feed.id), () => `Removed "${feed.title}".`))) setRemoving(false)
  }
  return (
    <li className="feed-row">
      <div className="feed-main">
        {renaming ? (
          <InlineEdit
            initial={feed.title}
            label="Feed name"
            onCommit={(title) => {
              setRenaming(false)
              void run('Renaming…', () => renameFeed(feed.id, title), () => `Renamed to "${title}".`)
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <Link to={`/feeds?feed=${feed.id}`} className="feed-title">
            {feed.title}
          </Link>
        )}
        <p className="feed-meta dim">
          {host(feed.url)} · {feed.fetchedAt === null ? 'fetching…' : `${plural(held, 'article')} on this device`}
        </p>
        {feed.error && (
          <p className="feed-meta warn">
            Failing since {feed.fetchedAt === null ? 'it was added' : formatSince(feed.fetchedAt, now)}: {feed.error}.
          </p>
        )}
      </div>
      <div className="feed-actions">
        {confirming ? (
          <>
            <span className="warn">remove with its articles?</span>
            <button type="button" className="warn" disabled={removing} onClick={() => void remove()}>
              yes, remove
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              keep
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setRenaming(true)}>
              rename
            </button>
            <button type="button" onClick={() => setConfirming(true)}>
              remove
            </button>
          </>
        )}
      </div>
    </li>
  )
}
