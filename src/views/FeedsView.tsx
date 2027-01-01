import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type SyntheticEvent } from 'react'
import type { FeedInfo } from '../../shared/protocol.ts'
import { FEED_LAYOUTS } from '../appearance.ts'
import { changeAppearance, useAppearance } from '../appearanceStore.ts'
import type { Mark } from '../feeds/articleSync.ts'
import { checkSummary } from '../feeds/check.ts'
import { setRead, setSaved, useMarks } from '../feeds/marks.ts'
import { checkFeedsNow, loadBody, useArticles, useFeeds, useFeedsStatus } from '../feeds/store.ts'
import { cardUrl, thumbUrl } from '../feeds/thumbs.ts'
import { formatAge, formatDayTime } from '../format.ts'
import { useMediaQuery, useNow, useStoredChoice } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { Link, navigate, useQuery } from '../router.tsx'
import type { ArticleMeta } from '../sync/localDb.ts'
import { ManageFeeds } from './ManageFeeds.tsx'
import { Steady } from './parts.tsx'

type Mode = 'unread' | 'all' | 'saved'
const SHOWN = ['unread', 'all'] as const
const NO_IDS: ReadonlySet<number> = new Set()
/** Marks a history step as "an article opened from the list", so closing it can simply go back. */
const FROM_LIST = { fromList: true }

function streamUrl(mode: Mode, feedId: number | null, articleId?: number | null): string {
  const query = new URLSearchParams()
  if (feedId) query.set('feed', String(feedId))
  if (articleId) query.set('a', String(articleId))
  const search = query.toString()
  return `${mode === 'saved' ? '/feeds/saved' : '/feeds'}${search ? `?${search}` : ''}`
}

export function FeedsView({ section }: { section?: string }) {
  if (section === 'manage') return <ManageFeeds />
  return <Stream saved={section === 'saved'} />
}

type CheckNote = { text: string; title: string; kind: 'ok' | 'warn' | 'plain' }

/**
 * Checking every feed on request. The server answers once the feeds have been read;
 * what came of it is then shown for a few seconds where the button's word was.
 */
function useFeedCheck(): { busy: boolean; note: CheckNote | null; run: () => void } {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<CheckNote | null>(null)
  const running = useRef(false)
  const run = useCallback(() => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setNote(null)
    void checkFeedsNow().then((outcome) => {
      running.current = false
      setBusy(false)
      if (!outcome.ok) return setNote({ text: 'out of reach', title: outcome.error, kind: 'warn' })
      const { short, long, trouble } = checkSummary(outcome.value)
      setNote({ text: short, title: long, kind: trouble ? 'warn' : outcome.value.added > 0 ? 'ok' : 'plain' })
    })
  }, [])
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), 6_000)
    return () => clearTimeout(timer)
  }, [note])
  return { busy, note, run }
}

/** How long a finger rests on an article before its menu opens. */
const HOLD = 450
/** A finger that has moved this far is scrolling, not holding. */
const HOLD_SLACK = 10

const articleUnder = (target: EventTarget): number | null =>
  Number((target as Element).closest?.<HTMLElement>('[data-article]')?.dataset.article) || null

/** Which article's menu is asked for, and where the mouse was when it was: a held finger has no such place. */
type MenuAsk = { id: number; at: { x: number; y: number } | null }

/**
 * A finger held on an article asks for its menu, and so does a right click. The handlers go on the
 * list, not on each article. The browser's own long-press (the link menu, or dragging the link away)
 * is turned off for fingers, and its right-click menu gives way to VOID's; with Shift held, a browser
 * that allows it shows its own.
 */
function useHeldArticle(onAsk: (ask: MenuAsk) => void) {
  const hold = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const finger = useRef(false)
  const held = useRef(false)
  const letGo = () => {
    if (hold.current) clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => letGo, [])
  const open = (id: number) => {
    letGo()
    if (held.current) return
    held.current = true
    // A short buzz where the device has one. The browser refuses it before the first tap on the page, so it is not asked then.
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8)
    onAsk({ id, at: null })
  }
  return {
    onPointerDown(event: PointerEvent) {
      letGo()
      held.current = false
      finger.current = event.pointerType !== 'mouse'
      const id = finger.current && event.isPrimary ? articleUnder(event.target) : null
      if (id) hold.current = { x: event.clientX, y: event.clientY, timer: setTimeout(() => open(id), HOLD) }
    },
    onPointerMove(event: PointerEvent) {
      const start = hold.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > HOLD_SLACK) letGo()
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
    // A right click, the menu key, and where the browser has a long-press of its own, how it announces it.
    onContextMenu(event: MouseEvent) {
      const id = articleUnder(event.target)
      if (!id || event.shiftKey) return
      event.preventDefault()
      if (finger.current) return open(id)
      // The menu key gives no place: the menu then opens at the article itself.
      const box = (event.target as Element).closest('[data-article]')!.getBoundingClientRect()
      const keyed = event.clientX === 0 && event.clientY === 0
      onAsk({ id, at: keyed ? { x: box.left + 16, y: box.top + 16 } : { x: event.clientX, y: event.clientY } })
    },
    onDragStart(event: SyntheticEvent) {
      if (finger.current) event.preventDefault()
    },
    // Lifting the finger afterwards must not open the article as well.
    onClickCapture(event: MouseEvent) {
      const afterHold = held.current && event.detail !== 0
      held.current = false
      if (!afterHold) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}

function Stream({ saved }: { saved: boolean }) {
  const query = useQuery()
  const feedId = Number(query.get('feed')) || null
  const openId = Number(query.get('a')) || null
  const feeds = useFeeds()
  const articles = useArticles()
  const marks = useMarks()
  const status = useFeedsStatus()
  const now = useNow()
  const wide = useMediaQuery('(min-width: 1024px)')
  const cards = useAppearance().feedLayout === 'cards'
  const Item = cards ? Card : Row
  const [shown, setShown] = useStoredChoice('void.feeds.show', SHOWN, 'unread')
  const mode: Mode = saved ? 'saved' : shown
  const [picking, setPicking] = useState(false)
  const [undo, setUndo] = useState<number[] | null>(null)
  const check = useFeedCheck()
  const runCheck = check.run

  // In the unread view an article is read the moment it is opened. It stays listed, dimmed,
  // until the view changes, so the list does not shift under the reader. The same goes for an
  // article un-saved while reading the saved ones.
  const scope = `${mode}|${feedId ?? ''}`
  const [kept, setKept] = useState<{ scope: string; ids: ReadonlySet<number> }>({ scope, ids: NO_IDS })
  // Forgotten as soon as the view changes, so coming back to a view shows it afresh.
  if (kept.scope !== scope) setKept({ scope, ids: NO_IDS })
  const keptIds = kept.scope === scope ? kept.ids : NO_IDS

  const feedTitles = useMemo(() => new Map(feeds.map((feed) => [feed.id, feed.title])), [feeds])
  const unreadByFeed = useMemo(() => {
    const counts = new Map<number, number>()
    for (const article of articles) {
      if (!marks.get(article.id)?.read) counts.set(article.feedId, (counts.get(article.feedId) ?? 0) + 1)
    }
    return counts
  }, [articles, marks])
  const unreadTotal = useMemo(() => [...unreadByFeed.values()].reduce((sum, n) => sum + n, 0), [unreadByFeed])

  // What is unread is read in the order it came out, oldest first. Everything, and what was saved, is looked
  // through from the newest, which is how the store holds them.
  const oldestFirst = mode === 'unread'
  const ordered = useMemo(() => (oldestFirst ? [...articles].reverse() : articles), [articles, oldestFirst])
  const listed = useMemo(
    () =>
      ordered.filter((article) => {
        // The open article is always listed, so stepping to the next one works from anywhere.
        if (article.id === openId) return true
        if (feedId && article.feedId !== feedId) return false
        if (mode === 'all' || keptIds.has(article.id)) return true
        const mark = marks.get(article.id)
        return mode === 'saved' ? mark?.saved === true : !mark?.read
      }),
    [ordered, marks, mode, feedId, keptIds, openId],
  )
  const unreadListed = useMemo(() => listed.filter((article) => !marks.get(article.id)?.read).map((article) => article.id), [listed, marks])

  const open = openId ? articles.find((article) => article.id === openId) : undefined
  const position = open ? listed.indexOf(open) : -1
  const previous = position > 0 ? listed[position - 1] : undefined
  const next = position >= 0 ? listed[position + 1] : undefined

  // Reading on open.
  useEffect(() => {
    if (!open) return
    setKept((before) => ({ scope, ids: new Set(before.scope === scope ? before.ids : NO_IDS).add(open.id) }))
    if (!marks.get(open.id)?.read) setRead([open.id], true)
    // Runs only when a different article is opened, so that marking it unread again sticks.
  }, [open?.id])

  const close = useCallback(() => {
    if ((history.state as { fromList?: boolean } | null)?.fromList) history.back()
    else navigate(streamUrl(mode, feedId), { replace: true })
  }, [mode, feedId])
  const step = useCallback(
    (to: ArticleMeta | undefined) => {
      if (to) navigate(streamUrl(mode, feedId, to.id), { replace: openId !== null, state: openId !== null ? undefined : FROM_LIST })
    },
    [mode, feedId, openId],
  )

  // On a phone the reader takes the place of the list, so the list's scroll position is kept by hand.
  const listScroll = useRef(0)
  const wasOpen = useRef<number | null>(null)
  const readerRef = useRef<HTMLElement>(null)
  const streamRef = useRef<HTMLElement>(null)
  // The position is noted while the list is on screen. Once the reader has replaced the list
  // the page is short, and asking then would only give the top.
  useEffect(() => {
    const note = () => {
      if (wasOpen.current === null) listScroll.current = window.scrollY
    }
    addEventListener('scroll', note, { passive: true })
    return () => removeEventListener('scroll', note)
  }, [])
  useLayoutEffect(() => {
    const before = wasOpen.current
    wasOpen.current = openId
    if (wide) {
      if (openId) {
        readerRef.current?.scrollTo(0, 0)
        // Stepping with j and k leaves nothing focused. The article takes the focus then, so that the
        // arrow keys, space and page up and down scroll what is being read.
        if (document.activeElement === document.body) readerRef.current?.focus({ preventScroll: true })
      }
      // Cards fill the whole width until one is opened, then stand in fewer columns beside the reader.
      // Either way they move, so the one just opened or closed is brought back to the middle.
      if (cards && (before === null) !== (openId === null)) {
        streamRef.current?.querySelector(`[data-article="${openId ?? before}"]`)?.scrollIntoView({ block: 'center' })
      }
      return
    }
    window.scrollTo(0, openId ? 0 : listScroll.current)
  }, [openId, wide])
  useEffect(() => {
    const stream = streamRef.current
    if (!wide || !openId || !stream) return
    // The list's heading stays at the top of the pane, over the rows: a row brought into view must stop below it.
    stream.style.scrollPaddingTop = `${stream.querySelector<HTMLElement>('.stream-head')?.offsetHeight ?? 0}px`
    stream.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [openId, wide])

  const [menu, setMenu] = useState<MenuAsk | null>(null)
  const heldHandlers = useHeldArticle(setMenu)
  const menuArticle = menu ? listed.find((article) => article.id === menu.id) : undefined
  // Marked from its menu an article stays where it is, dimmed, like one that was opened: a slip can be taken back on the spot.
  const keep = (id: number) => setKept((before) => ({ scope, ids: new Set(before.scope === scope ? before.ids : NO_IDS).add(id) }))

  const openMark = open ? marks.get(open.id) : undefined
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input, textarea, select, [contenteditable]')) return
      const key = event.key.toLowerCase()
      const stepping = key === 'j' || key === 'n' || key === 'k' || key === 'p'
      // The row that was clicked would otherwise keep its focus ring while the selection moves away from it.
      if (stepping && document.activeElement instanceof HTMLElement && document.activeElement.matches('.a-row, .a-card')) document.activeElement.blur()
      if (key === 'j' || key === 'n') step(open ? next : listed[0])
      else if (key === 'k' || key === 'p') step(previous)
      else if (key === 'r') runCheck()
      else if (!open) return
      else if (key === 'escape') close()
      else if (key === 's') setSaved(open.id, !openMark?.saved)
      else if (key === 'm') setRead([open.id], !openMark?.read)
      else if (key === 'v' && open.url) window.open(open.url, '_blank', 'noopener,noreferrer')
      else return
      event.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [open, openMark, next, previous, listed, step, close, runCheck])

  const choose = (to: Mode) => {
    setUndo(null)
    if (to !== 'saved') setShown(to)
    navigate(streamUrl(to, feedId), { replace: true })
  }
  const markAll = () => {
    if (unreadListed.length === 0) return
    setRead(unreadListed, true)
    setUndo(unreadListed)
  }
  const undoMarkAll = () => {
    if (undo) setRead(undo, false)
    setUndo(null)
  }
  // The offer to undo lasts while it is still plainly about the last tap.
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), 12_000)
    return () => clearTimeout(timer)
  }, [undo])

  const currentFeed = feedId ? feeds.find((feed) => feed.id === feedId) : undefined
  // A filter on a feed that has since been removed (an old link, or removed on another device) falls back to all feeds.
  const feedGone = feedId !== null && !currentFeed && status.everSynced
  useEffect(() => {
    if (feedGone) navigate(streamUrl(mode, null, openId), { replace: true })
  }, [feedGone, mode, openId])

  return (
    <div className={`feeds${cards ? ' as-cards' : ''}${openId ? ' reading' : ''}`}>
      <section className={mode === 'unread' ? 'stream all-unread' : 'stream'} ref={streamRef} aria-label="Articles">
        <div className="stream-head">
          <div className="modes" role="group" aria-label="Show">
            {(['unread', 'all', 'saved'] as const).map((choice) => (
              <button key={choice} type="button" aria-pressed={mode === choice} onClick={() => choose(choice)}>
                <Steady>{choice}</Steady>
              </button>
            ))}
          </div>
          {/* The same choice as in Settings, at hand where its effect shows. */}
          <div className="modes" role="group" aria-label="Layout">
            {FEED_LAYOUTS.map((feedLayout) => (
              <button key={feedLayout} type="button" aria-pressed={(cards ? 'cards' : 'list') === feedLayout} onClick={() => changeAppearance({ feedLayout })}>
                <Steady>{feedLayout}</Steady>
              </button>
            ))}
          </div>
          <div className="scope">
            <button type="button" aria-expanded={picking} onClick={() => setPicking(!picking)}>
              <span className="dim">feed:</span> {currentFeed?.title ?? (feedId ? 'removed feed' : 'all feeds')}
            </button>
            {feeds.length > 0 && (
              <button
                type="button"
                className={check.note && check.note.kind !== 'plain' ? `refresh ${check.note.kind}` : 'refresh'}
                aria-busy={check.busy}
                disabled={check.busy}
                title={check.note?.title ?? 'Check every feed for new articles now (r)'}
                onClick={runCheck}
              >
                <Icon name="refresh" />
                <span aria-live="polite">{check.busy ? 'checking…' : (check.note?.text ?? 'refresh')}</span>
              </button>
            )}
          </div>
        </div>

        {picking && (
          <FeedPicker feeds={feeds} unreadByFeed={unreadByFeed} unreadTotal={unreadTotal} mode={mode} feedId={feedId} onPick={() => setPicking(false)} />
        )}

        {listed.length === 0 ? (
          <EmptyStream mode={mode} hasFeeds={feeds.length > 0} filtered={feedId !== null} everSynced={status.everSynced} syncing={status.syncing} onShowAll={() => choose('all')} />
        ) : (
          <div className={cards ? 'cards' : 'rows'} {...heldHandlers}>
            {listed.map((article) => (
              <Item
                key={article.id}
                article={article}
                feedTitle={feedTitles.get(article.feedId) ?? ''}
                read={marks.get(article.id)?.read === true}
                saved={marks.get(article.id)?.saved === true}
                selected={article.id === openId}
                href={streamUrl(mode, feedId, article.id)}
                replace={openId !== null}
                age={formatAge(article.publishedAt, now)}
              />
            ))}
          </div>
        )}

        {menuArticle && (
          <ArticleMenu
            article={menuArticle}
            feedTitle={feedTitles.get(menuArticle.feedId) ?? ''}
            mark={marks.get(menuArticle.id)}
            at={menu?.at ?? null}
            onChange={() => keep(menuArticle.id)}
            onClose={() => setMenu(null)}
          />
        )}

        {/* At the end of the list, where reading it ends. It stays, as the way back, after it has emptied the list. */}
        {(undo || unreadListed.length > 0) && (
          <p className="stream-foot">
            {undo ? (
              <button type="button" className="action" onClick={undoMarkAll}>
                undo ({undo.length} marked read)
              </button>
            ) : (
              <button type="button" className="action" onClick={markAll}>
                mark all read
              </button>
            )}
          </p>
        )}
      </section>

      {openId === null && wide && !cards && listed.length > 0 && (
        <aside className="reader reader-idle">
          <p>Choose an article to read it here</p>
          <dl className="keys">
            <dt>j / k</dt>
            <dd>next, previous</dd>
            <dt>s</dt>
            <dd>save</dd>
            <dt>m</dt>
            <dd>mark read or unread</dd>
            <dt>v</dt>
            <dd>open the original</dd>
            <dt>r</dt>
            <dd>check for new articles</dd>
            <dt>esc</dt>
            <dd>close</dd>
          </dl>
        </aside>
      )}

      {openId !== null && (
        <article className="reader" ref={readerRef} tabIndex={-1}>
          {open ? (
            // A new article is a new reader: nothing of the one before, pictures least of all, is carried over.
            <Reader
              key={open.id}
              article={open}
              feedTitle={feedTitles.get(open.feedId) ?? ''}
              mark={openMark}
              next={next}
              nextHref={next ? streamUrl(mode, feedId, next.id) : undefined}
              beside={wide}
              onClose={close}
            />
          ) : (
            <div className="reader-inner">
              <ReaderTop beside={wide} onClose={close} />
              <p className="dim empty">This article is not on this device any more</p>
            </div>
          )}
        </article>
      )}
    </div>
  )
}

type RowProps = {
  article: ArticleMeta
  feedTitle: string
  read: boolean
  saved: boolean
  selected: boolean
  href: string
  replace: boolean
  age: string
}

const Row = memo(function Row({ article, feedTitle, read, saved, selected, href, replace, age }: RowProps) {
  const [broken, setBroken] = useState(false)
  return (
    <Link
      to={href}
      replace={replace}
      state={replace ? undefined : FROM_LIST}
      className={read ? 'a-row read' : 'a-row'}
      aria-current={selected ? 'true' : undefined}
      data-article={article.id}
    >
      <span className="row-text">
        <span className="row-title">{article.title}</span>
        <span className="row-meta">
          {saved && <Icon name="bookmark" size={12} label="Saved" className="ok" />}
          {feedTitle && <span className="tag src">{feedTitle}</span>}
          {age}
        </span>
      </span>
      {article.thumb && !broken && (
        <img className="thumb" src={thumbUrl(article.id)} alt="" width={64} height={64} loading="lazy" decoding="async" onError={() => setBroken(true)} />
      )}
    </Link>
  )
})

/**
 * The same article as a card: its picture large, then the title, where it is from and how the text starts.
 * An article with no picture gets a blank of the same size, so every card in a row keeps the same shape.
 */
const Card = memo(function Card({ article, feedTitle, read, saved, selected, href, replace, age }: RowProps) {
  // The wide picture first; if there is none (an older article whose picture has gone, or no network), the small one; then the blank.
  const [failed, setFailed] = useState(0)
  const picture = !article.thumb || failed > 1 ? null : failed === 0 ? cardUrl(article.id) : thumbUrl(article.id)
  return (
    <Link
      to={href}
      replace={replace}
      state={replace ? undefined : FROM_LIST}
      className={read ? 'a-card read' : 'a-card'}
      aria-current={selected ? 'true' : undefined}
      data-article={article.id}
    >
      {picture ? (
        <img className="card-pic" src={picture} alt="" loading="lazy" decoding="async" onError={() => setFailed(failed + 1)} />
      ) : (
        <span className="card-pic none">
          <Icon name="feeds" size={20} />
        </span>
      )}
      <span className="card-title">{article.title}</span>
      <span className="row-meta">
        {saved && <Icon name="bookmark" size={12} label="Saved" className="ok" />}
        {feedTitle && <span className="tag src">{feedTitle}</span>}
        {age}
      </span>
      {article.excerpt && <span className="card-excerpt">{article.excerpt}</span>}
    </Link>
  )
})

/** The room kept between the menu and the window's edge. */
const MENU_EDGE = 8

/**
 * What a held finger or a right click brings up: the two marks an article can carry, without opening it.
 * A sheet at the foot of a phone's screen, a small panel at the mouse after a right click; a tap
 * beside it, or going back, puts it away.
 */
function ArticleMenu(props: {
  article: ArticleMeta
  feedTitle: string
  mark: Mark | undefined
  at: { x: number; y: number } | null
  onChange: () => void
  onClose: () => void
}) {
  const { article, feedTitle, mark, at, onChange, onClose } = props
  const dialog = useRef<HTMLDialogElement>(null)
  // Before the place is worked out, so that it is measured as it will be shown.
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  // At the mouse, moved back inside the window where it would run over the edge.
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!at || !dialog.current) return
    const box = dialog.current.getBoundingClientRect()
    setPlace({
      left: Math.max(MENU_EDGE, Math.min(at.x, innerWidth - box.width - MENU_EDGE)),
      top: Math.max(MENU_EDGE, Math.min(at.y, innerHeight - box.height - MENU_EDGE)),
    })
  }, [at])
  // The finger that opened the sheet is still down. Lifting it must not count as a tap on whatever
  // the sheet has put under it, so a tap only counts once it has begun on the sheet.
  const begun = useRef(false)
  const meant = (event: MouseEvent) => begun.current || event.detail === 0
  const choose = (event: MouseEvent, act: () => void) => {
    if (!meant(event)) return
    act()
    onChange()
    onClose()
  }
  const read = mark?.read === true
  const saved = mark?.saved === true
  return (
    <dialog
      ref={dialog}
      className={at ? 'sheet at-point' : 'sheet'}
      style={at ? (place ?? { left: at.x, top: at.y, visibility: 'hidden' }) : undefined}
      aria-label="This article"
      onClose={onClose}
      onPointerDown={() => (begun.current = true)}
      // A right click beside the menu puts it away, as a click does, and brings up nothing else.
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (event.target === event.currentTarget) onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && meant(event)) onClose()
      }}
    >
      <div className="sheet-body">
        <p className="sheet-title">
          <span>{article.title}</span>
          {feedTitle && <span className="dim">{feedTitle}</span>}
        </p>
        <button type="button" onClick={(event) => choose(event, () => setRead([article.id], !read))}>
          <Icon name={read ? 'unread' : 'read'} />
          {read ? 'mark unread' : 'mark read'}
        </button>
        <button type="button" onClick={(event) => choose(event, () => setSaved(article.id, !saved))}>
          <Icon name="bookmark" />
          {saved ? 'remove from saved' : 'save for later'}
        </button>
      </div>
    </dialog>
  )
}

function FeedPicker(props: {
  feeds: FeedInfo[]
  unreadByFeed: Map<number, number>
  unreadTotal: number
  mode: Mode
  feedId: number | null
  onPick: () => void
}) {
  const { feeds, unreadByFeed, unreadTotal, mode, feedId, onPick } = props
  return (
    <nav className="picker" aria-label="Feeds">
      <Link to={streamUrl(mode, null)} replace aria-current={feedId === null ? 'true' : undefined} onClick={onPick}>
        <Steady>all feeds</Steady>
        <span className="dim">{unreadTotal}</span>
      </Link>
      {feeds.map((feed) => (
        <Link key={feed.id} to={streamUrl(mode, feed.id)} replace aria-current={feed.id === feedId ? 'true' : undefined} onClick={onPick}>
          <span className="picker-name">
            <Steady>{feed.title}</Steady>
            {feed.error && <span className="warn"> · failing</span>}
          </span>
          <span className="dim">{unreadByFeed.get(feed.id) ?? 0}</span>
        </Link>
      ))}
      <Link to="/feeds/manage" className="picker-manage">
        <span>add or manage feeds</span>
        <span aria-hidden="true">›</span>
      </Link>
    </nav>
  )
}

function EmptyStream(props: { mode: Mode; hasFeeds: boolean; filtered: boolean; everSynced: boolean; syncing: boolean; onShowAll: () => void }) {
  const { mode, hasFeeds, filtered, everSynced, syncing, onShowAll } = props
  if (!everSynced) {
    return <p className="dim empty">{syncing ? 'Fetching your articles…' : 'Articles will appear once this device has reached the server'}</p>
  }
  if (!hasFeeds) {
    return (
      <div className="empty">
        <p className="dim">No feeds yet</p>
        <p>
          <Link className="action" to="/feeds/manage">
            add your first feed
          </Link>
        </p>
      </div>
    )
  }
  if (mode === 'saved') return <p className="dim empty">Nothing saved{filtered ? ' from this feed' : ''}. Open an article and choose "save" to keep it here.</p>
  if (mode === 'all') return <p className="dim empty">No articles{filtered ? ' from this feed' : ''} yet. New ones are fetched every half hour.</p>
  return (
    <div className="empty">
      <p className="dim">Nothing unread{filtered ? ' in this feed' : ''}.</p>
      <p>
        <button type="button" className="action" onClick={onShowAll}>
          show all articles
        </button>
      </p>
    </div>
  )
}

/**
 * The way out of an open article, which stays at the top while the text scrolls. On a phone the article
 * has taken the place of the list, so it goes back; on a large screen it stands beside the list, so it closes.
 */
function ReaderTop({ beside, onClose }: { beside: boolean; onClose: () => void }) {
  return (
    <div className="reader-top">
      <button type="button" onClick={onClose} title={beside ? 'Close (esc)' : undefined}>
        <Icon name={beside ? 'close' : 'arrow-left'} />
        {beside ? 'close' : 'back'}
      </button>
    </div>
  )
}

type ReaderProps = {
  article: ArticleMeta
  feedTitle: string
  mark: Mark | undefined
  next: ArticleMeta | undefined
  nextHref: string | undefined
  /** Whether the article stands beside the list (a large screen) or in its place. */
  beside: boolean
  onClose: () => void
}

function Reader(props: ReaderProps) {
  const { article, feedTitle, mark, next, nextHref, beside, onClose } = props
  const [body, setBody] = useState<{ id: number; html: string | null } | null>(null)
  useEffect(() => {
    let current = true
    void loadBody(article.id).then((html) => {
      if (current) setBody({ id: article.id, html })
    })
    return () => {
      current = false
    }
  }, [article.id])
  const html = body?.id === article.id ? body.html : undefined
  // A picture that cannot be loaded (offline and never seen, or gone from its site) leaves no hole in the text.
  const inner = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = inner.current
    if (!node) return
    const hide = (event: Event) => {
      if (event.target instanceof HTMLImageElement) event.target.hidden = true
    }
    node.addEventListener('error', hide, true)
    return () => node.removeEventListener('error', hide, true)
  }, [])
  const saved = mark?.saved === true
  const read = mark?.read === true

  return (
    <div className="reader-inner" ref={inner}>
      <ReaderTop beside={beside} onClose={onClose} />
      <p className="dim">
        {feedTitle} · {formatDayTime(article.publishedAt)}
        {article.author && ` · ${article.author}`}
      </p>
      <h2 className="reader-title">{article.title}</h2>
      <div className="reader-actions">
        <button type="button" aria-pressed={saved} className={saved ? 'ok' : undefined} onClick={() => setSaved(article.id, !saved)}>
          <Icon name="bookmark" />
          {saved ? 'saved' : 'save'}
        </button>
        {article.url && (
          <a href={article.url} target="_blank" rel="noopener noreferrer">
            <Icon name="external-link" />
            open original
          </a>
        )}
        <button type="button" onClick={() => setRead([article.id], !read)}>
          <Icon name={read ? 'unread' : 'read'} />
          {read ? 'mark unread' : 'mark read'}
        </button>
      </div>
      {article.lead && <img className="lead" src={article.lead} alt="" decoding="async" />}
      {html === undefined ? null : html ? (
        <div className="article-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <p className="dim article-note">
          {html === null ? 'The text of this article is not on this device.' : 'This feed carries only the headline.'}
          {article.url && ' Open the original to read it.'}
        </p>
      )}
      <div className="reader-end">
        {next && nextHref ? (
          <Link to={nextHref} replace className="reader-next">
            <span className="dim">next</span>
            <span className="reader-next-title">{next.title}</span>
          </Link>
        ) : (
          <p className="dim">End of the list</p>
        )}
      </div>
    </div>
  )
}
