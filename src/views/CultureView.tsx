import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as InputKey, type MouseEvent, type ReactNode } from 'react'
import { MAX_QUERY, SHELVES, sourcePage, type Found, type Shelf } from '../../shared/culture.ts'
import { FEED_LAYOUTS } from '../appearance.ts'
import { changeAppearance, useAppearance } from '../appearanceStore.ts'
import { MIN_SEARCH, addFound, addTyped, keepTyped, posterUrl, rematch, removeItem, setDone, tryAgain, useCulture, useSearch, useTmdbKey, type Search } from '../culture.ts'
import { SHELF_WORDS, byYear, dateWords, findOwn, lengthWords, listShelf, lookingUntil, ownedResult, ownedTitle, type CultureItem } from '../cultureItems.ts'
import { formatDate } from '../format.ts'
import { useHeld } from '../hold.ts'
import { useMediaQuery, useNow, useStoredChoice } from '../hooks.ts'
import { Icon, type IconName } from '../icons.tsx'
import { Link, navigate, useQuery } from '../router.tsx'
import { useSyncStatus } from '../sync/store.ts'
import { Sheet, Steady } from './parts.tsx'

/** The two sides of a shelf: what is waiting, and what has been watched or read. */
const SIDES = ['todo', 'done'] as const
type Side = (typeof SIDES)[number]
/** Marks a history step as "an item opened from the shelf", so closing it can simply go back. */
const FROM_LIST = { fromList: true }

function shelfUrl(shelf: Shelf, itemId?: string | null, fix = false): string {
  const query = new URLSearchParams()
  if (itemId) query.set('i', itemId)
  if (itemId && fix) query.set('fix', '1')
  const search = query.toString()
  return `/culture/${shelf}${search ? `?${search}` : ''}`
}

const iconOf = (item: { kind: string; shelf?: Shelf }): IconName => (item.kind === 'series' ? 'series' : item.kind === 'book' || item.shelf === 'books' ? 'book' : 'film')

/** Films and series to watch, books to read. `section` names the shelf; without one, the shelf last looked at opens. */
export function CultureView({ section }: { section?: string }) {
  const [last, setLast] = useStoredChoice('void.culture.shelf', SHELVES, 'watch')
  const shelf = SHELVES.find((name) => name === section)
  useEffect(() => {
    if (!shelf) navigate(`/culture/${last}${location.search}`, { replace: true })
    else if (shelf !== last) setLast(shelf)
  }, [shelf, last, setLast])
  if (!shelf) return null
  // Each shelf is a screen of its own: nothing typed or opened on one carries over to the other.
  return <ShelfView key={shelf} shelf={shelf} />
}

/** One line of what typing brings up: an item already on the shelf, something the source found, or the words themselves. */
type Option = { is: 'own'; item: CultureItem } | { is: 'found'; found: Found; owned: CultureItem | undefined } | { is: 'typed'; title: string }

const itemUnder = (target: EventTarget): string | null => (target as Element).closest?.<HTMLElement>('[data-item]')?.dataset.item ?? null

function ShelfView({ shelf }: { shelf: Shelf }) {
  const words = SHELF_WORDS[shelf]
  const query = useQuery()
  const openId = query.get('i')
  const fixing = query.get('fix') === '1'
  const all = useCulture()
  const now = useNow()
  const wide = useMediaQuery('(min-width: 1024px)')
  const cards = useAppearance().cultureLayout === 'cards'
  const [side, setSide] = useStoredChoice<Side>(`void.culture.${shelf}.side`, SIDES, 'todo')
  const key = useTmdbKey()
  const needsKey = shelf === 'watch' && key?.tmdb.set === false
  const { state: syncState } = useSyncStatus()
  const waits: Waits = needsKey ? 'key' : syncState === 'unreachable' ? 'server' : null

  const listed = useMemo(() => listShelf(all, shelf, side === 'done'), [all, shelf, side])
  // What is done is a journal with a heading for each year; what waits is one run.
  const groups = useMemo(() => (side === 'done' ? byYear(listed) : [{ year: 0, items: listed }]), [listed, side])
  const open = openId ? all.find((item) => item.id === openId && item.shelf === shelf) : undefined
  // An item marked while it is open leaves the side on show but stays open; stepping then starts from the top.
  const position = open ? listed.indexOf(open) : -1
  const previous = position > 0 ? listed[position - 1] : undefined
  const next = position >= 0 ? listed[position + 1] : listed[0]

  // --- finding and adding -----------------------------------------------------------------

  const [typed, setTyped] = useState('')
  const [active, setActive] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const search = useSearch(shelf, typed)
  const clean = typed.trim().replace(/\s+/g, ' ')
  const finding = clean !== ''
  const options = useMemo(() => {
    if (!finding) return []
    const own = findOwn(all, shelf, clean)
    const shown = new Set(own.map((item) => item.id))
    const list: Option[] = own.map((item) => ({ is: 'own', item }))
    for (const found of search.results) {
      const owned = ownedResult(all, shelf, found)
      // Already listed above, as an item of the shelf.
      if (!owned || !shown.has(owned.id)) list.push({ is: 'found', found, owned })
    }
    // The words themselves can always be added once the source has had its say, unless the shelf has that title.
    if (search.phase !== 'searching' && !ownedTitle(all, shelf, clean)) list.push({ is: 'typed', title: clean })
    return list
  }, [all, shelf, finding, clean, search])
  const at = Math.min(active, options.length - 1)

  const show = useCallback(
    (item: CultureItem, fix = false) => {
      if (item.done !== (side === 'done')) setSide(item.done ? 'done' : 'todo')
      // On a phone the item takes the place of the shelf: the keyboard has no business staying up.
      if (!wide) field.current?.blur()
      navigate(shelfUrl(shelf, item.id, fix), { replace: openId !== null, state: openId !== null ? undefined : FROM_LIST })
    },
    [shelf, side, setSide, openId, wide],
  )
  const act = (option: Option) => {
    setTyped('')
    setActive(0)
    if (option.is === 'own') return show(option.item)
    if (option.is === 'found' && option.owned) return show(option.owned)
    if (option.is === 'found') addFound(shelf, option.found)
    else addTyped(shelf, option.title)
    // What was just added is at the top of what waits.
    if (side !== 'todo') setSide('todo')
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const option = options[at]
    if (option) act(option)
  }
  const onFieldKey = (event: InputKey<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return
      event.preventDefault()
      setActive((at + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
    } else if (event.key === 'Escape' && typed !== '') {
      // The first escape empties the field; it is not also a wish to close what is open beside it.
      event.stopPropagation()
      setTyped('')
      setActive(0)
    }
  }

  // --- opening, closing, stepping ---------------------------------------------------------

  const close = useCallback(() => {
    if ((history.state as { fromList?: boolean } | null)?.fromList) history.back()
    else navigate(shelfUrl(shelf), { replace: true })
  }, [shelf])
  const step = useCallback((to: CultureItem | undefined) => to && show(to), [show])

  // On a phone the details take the place of the shelf, so the shelf's scroll position is kept by hand.
  const listScroll = useRef(0)
  const wasOpen = useRef<string | null>(null)
  const detailsRef = useRef<HTMLElement>(null)
  const streamRef = useRef<HTMLElement>(null)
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
        detailsRef.current?.scrollTo(0, 0)
        if (document.activeElement === document.body) detailsRef.current?.focus({ preventScroll: true })
      }
      // Cards have the whole width until one is opened, then stand in fewer columns beside it: the one opened or closed is brought back into view.
      if (cards && (before === null) !== (openId === null)) {
        streamRef.current?.querySelector(`[data-item="${CSS.escape(openId ?? before ?? '')}"]`)?.scrollIntoView({ block: 'center' })
      }
      return
    }
    window.scrollTo(0, openId ? 0 : listScroll.current)
  }, [openId, wide])
  useEffect(() => {
    const stream = streamRef.current
    if (!wide || !openId || !stream) return
    stream.style.scrollPaddingTop = `${stream.querySelector<HTMLElement>('.stream-head')?.offsetHeight ?? 0}px`
    stream.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [openId, wide])

  const [menuId, setMenuId] = useState<string | null>(null)
  const heldHandlers = useHeld(itemUnder, setMenuId)
  const menuItem = menuId ? listed.find((item) => item.id === menuId) : undefined

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input, textarea, select, [contenteditable]')) return
      const key = event.key.toLowerCase()
      const stepping = key === 'j' || key === 'n' || key === 'k' || key === 'p'
      // What was clicked last (an item, a switch) would otherwise keep its focus ring while the selection moves on.
      if (stepping && document.activeElement instanceof HTMLElement && document.activeElement.matches('.a-row, .a-card, .modes button')) document.activeElement.blur()
      const page = open ? sourcePage(open.source, open.ref) : null
      if (key === 'j' || key === 'n') step(next)
      else if (key === 'k' || key === 'p') step(previous)
      else if (key === '/') field.current?.focus()
      else if (!open) return
      else if (key === 'escape') close()
      else if (key === 'm') setDone(open.id, !open.done)
      else if (key === 'v' && page) window.open(page, '_blank', 'noopener,noreferrer')
      else return
      event.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [open, next, previous, step, close])

  const choose = (to: Side) => {
    setSide(to)
    // The item that is open belongs to the side it was opened from.
    if (openId) navigate(shelfUrl(shelf), { replace: true })
  }

  return (
    <div className={`feeds culture${cards ? ' as-cards' : ''}${openId ? ' reading' : ''}`}>
      <section className="stream" ref={streamRef} aria-label={shelf === 'watch' ? 'Films and series' : 'Books'}>
        <div className="stream-head">
          <div className="modes" role="group" aria-label="Shelf">
            {SHELVES.map((name) => (
              <Link key={name} to={shelfUrl(name)} replace aria-current={name === shelf ? 'true' : undefined}>
                <Steady>{name}</Steady>
              </Link>
            ))}
          </div>
          <div className="modes" role="group" aria-label="Layout">
            {FEED_LAYOUTS.map((cultureLayout) => (
              <button key={cultureLayout} type="button" aria-pressed={(cards ? 'cards' : 'list') === cultureLayout} onClick={() => changeAppearance({ cultureLayout })}>
                <Steady>{cultureLayout}</Steady>
              </button>
            ))}
          </div>
          <div className="scope">
            <div className="modes" role="group" aria-label="Show">
              {SIDES.map((name) => (
                <button key={name} type="button" aria-pressed={side === name} onClick={() => choose(name)}>
                  <Steady>{words[name]}</Steady>
                </button>
              ))}
            </div>
          </div>
          <form className="add find" role="search" onSubmit={submit}>
            <Icon name="search" className="mark dim" />
            <input
              ref={field}
              role="combobox"
              aria-label={words.find}
              aria-expanded={finding}
              aria-controls="culture-found"
              aria-autocomplete="list"
              aria-activedescendant={finding && options.length > 0 ? `culture-option-${at}` : undefined}
              placeholder={words.find.toLowerCase()}
              value={typed}
              maxLength={MAX_QUERY}
              enterKeyHint="search"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => {
                setTyped(event.currentTarget.value)
                setActive(0)
              }}
              onKeyDown={onFieldKey}
            />
            {typed !== '' && (
              <button type="button" className="find-clear dim" aria-label="Clear" onClick={() => (setTyped(''), field.current?.focus())}>
                <Icon name="close" />
              </button>
            )}
          </form>
        </div>

        {finding ? (
          <Finder shelf={shelf} options={options} active={at} search={search} typed={clean} now={now} onAct={act} onHover={setActive} />
        ) : (
          <>
            {needsKey && (
              <p className="notice">
                Films and series are looked up at TMDB, which asks for a key of your own.{' '}
                <Link className="ok" to="/settings/culture">
                  add it in Settings
                </Link>
              </p>
            )}
            {listed.length === 0 ? (
              <p className="dim empty">
                {side === 'todo'
                  ? `Nothing ${words.todo} yet. Type a title above to find it`
                  : `Nothing ${words.done} yet. Open a ${words.thing} and choose "mark ${words.done}"`}
              </p>
            ) : (
              <div {...heldHandlers}>
                {groups.map((group) => (
                  <Fragment key={group.year}>
                    {group.year !== 0 && <h3 className="year">{group.year}</h3>}
                    <div className={cards ? 'cards' : 'rows'}>
                      {group.items.map((item) =>
                        cards ? (
                          <ItemCard key={item.id} item={item} selected={item.id === openId} href={shelfUrl(shelf, item.id)} replace={openId !== null} date={dateWords(item, now)} waits={waits} />
                        ) : (
                          <ItemRow key={item.id} item={item} selected={item.id === openId} href={shelfUrl(shelf, item.id)} replace={openId !== null} date={dateWords(item, now)} waits={waits} />
                        ),
                      )}
                    </div>
                  </Fragment>
                ))}
              </div>
            )}
          </>
        )}

        {menuItem && (
          <Sheet
            label={`This ${words.thing}`}
            title={menuItem.title}
            sub={[menuItem.year || '', dateWords(menuItem, now)].filter(Boolean).join(' · ')}
            onClose={() => setMenuId(null)}
            actions={[
              {
                icon: menuItem.done ? 'checkbox' : 'checkbox-on',
                label: menuItem.done ? `put back ${words.todo}` : `mark ${words.done}`,
                act: () => setDone(menuItem.id, !menuItem.done),
              },
              { icon: 'search', label: menuItem.ref ? 'wrong match' : 'choose a match', act: () => show(menuItem, true) },
              { icon: 'trash', label: 'remove', confirm: 'tap again to remove it', act: () => removeItem(menuItem.id) },
            ]}
          />
        )}
      </section>

      {openId === null && wide && !cards && listed.length > 0 && (
        <aside className="reader reader-idle">
          <p>Choose a {words.thing} to see it here</p>
          <dl className="keys">
            <dt>/</dt>
            <dd>find or add</dd>
            <dt>j / k</dt>
            <dd>next, previous</dd>
            <dt>m</dt>
            <dd>mark {words.done}, or put back</dd>
            <dt>v</dt>
            <dd>open at {words.source}</dd>
            <dt>esc</dt>
            <dd>close</dd>
          </dl>
        </aside>
      )}

      {openId !== null && (
        <article className="reader" ref={detailsRef} tabIndex={-1}>
          {open ? (
            <Details
              key={open.id}
              item={open}
              all={all}
              now={now}
              beside={wide}
              fixing={fixing}
              waitsForKey={needsKey}
              onFix={(fix) => navigate(shelfUrl(shelf, open.id, fix), { replace: true })}
              onClose={close}
            />
          ) : (
            <div className="reader-inner">
              <DetailsTop beside={wide} onClose={close} />
              <p className="dim empty">This is not on the shelf any more</p>
            </div>
          )}
        </article>
      )}
    </div>
  )
}

/** The poster, or where there is none a blank of the same shape, so every item keeps its place. */
function Poster({ item, className }: { item: Pick<CultureItem, 'id' | 'picture' | 'kind' | 'shelf'>; className: string }) {
  const url = posterUrl(item)
  const [broken, setBroken] = useState<string | null>(null)
  if (!url || broken === url) {
    return (
      <span className={`${className} none`}>
        <Icon name={iconOf(item)} size={20} />
      </span>
    )
  }
  return <img className={className} src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(url)} />
}

/** Why a typed title is not being looked up right now, when it is not: the server has no TMDB key, or cannot be reached. */
type Waits = 'key' | 'server' | null

/**
 * Where a typed title stands with being matched, for the shelf: said only when there is something to do
 * or to wait for. `short` is for a card, which is no wider than a poster.
 */
function MatchTag({ item, waits, short = false }: { item: CultureItem; waits: Waits; short?: boolean }) {
  if (item.ref) return null
  if (item.match === 'choose') return <span className="tag ok">{short ? 'which one?' : 'choose a match'}</span>
  if (item.match === 'none') return <span className="tag">{short ? 'no match' : 'no match yet'}</span>
  if (item.match !== 'wait') return null
  if (waits === 'key') return <span className="tag">{short ? 'needs a key' : 'waits for a key'}</span>
  if (waits === 'server') return <span className="tag">{short ? 'offline' : 'waits for the server'}</span>
  return <span className="tag">{short ? 'looking…' : 'looking it up'}</span>
}

type ItemProps = { item: CultureItem; selected: boolean; href: string; replace: boolean; date: string; waits: Waits }

const ItemRow = memo(function ItemRow({ item, selected, href, replace, date, waits }: ItemProps) {
  const facts = [item.year || '', item.by, date].filter(Boolean).join(' · ')
  return (
    <Link to={href} replace={replace} state={replace ? undefined : FROM_LIST} className="a-row c-row" aria-current={selected ? 'true' : undefined} data-item={item.id}>
      <span className="row-text">
        <span className="row-title">{item.title}</span>
        <span className="row-meta">
          {item.kind === 'series' && <span className="tag src">series</span>}
          <MatchTag item={item} waits={waits} /> {facts}
        </span>
      </span>
      <Poster item={item} className="thumb" />
    </Link>
  )
})

const ItemCard = memo(function ItemCard({ item, selected, href, replace, date, waits }: ItemProps) {
  return (
    <Link to={href} replace={replace} state={replace ? undefined : FROM_LIST} className="a-card c-card" aria-current={selected ? 'true' : undefined} data-item={item.id}>
      <Poster item={item} className="card-pic" />
      <span className="card-title">{item.title}</span>
      <span className="row-meta">
        {item.kind === 'series' && <span className="tag src">series</span>}
        {item.ref ? item.year || '' : <MatchTag item={item} waits={waits} short />}
      </span>
      <span className="row-meta">{date}</span>
    </Link>
  )
})

/** What the source could not do, in words, with the way out where there is one. Null when the results say it all. */
function searchNote(shelf: Shelf, search: Search, typed: string): ReactNode {
  const source = SHELF_WORDS[shelf].source
  if (search.phase === 'idle') return typed.length < MIN_SEARCH ? <>One more letter and {source} is searched</> : null
  if (search.phase === 'searching') return <>Searching {source}…</>
  if (search.phase === 'unreachable') return <>The server is out of reach, so {source} cannot be searched. A title added as typed is matched once the server is back.</>
  if (search.problem === 'no_key' || search.problem === 'bad_key') {
    return (
      <>
        {search.problem === 'no_key' ? 'Films and series are looked up at TMDB, which asks for a key of your own.' : 'TMDB no longer takes the key it was given.'}{' '}
        <Link className="ok" to="/settings/culture">
          {search.problem === 'no_key' ? 'add it in Settings' : 'change it in Settings'}
        </Link>
      </>
    )
  }
  if (search.problem === 'busy') {
    const wait = search.waitSeconds ?? 60
    return (
      <>
        {source} asked to be left alone for {wait < 90 ? `${wait} seconds` : `${Math.round(wait / 60)} minutes`}. A title added as typed is matched afterwards.
      </>
    )
  }
  if (search.problem === 'down') return <>{source} did not answer. A title added as typed is matched once it does.</>
  if (search.results.length === 0) return <>{source} has nothing by that name</>
  return null
}

function Finder(props: { shelf: Shelf; options: Option[]; active: number; search: Search; typed: string; now: number; onAct: (option: Option) => void; onHover: (index: number) => void }) {
  const { shelf, options, active, search, typed, now, onAct, onHover } = props
  const words = SHELF_WORDS[shelf]
  const list = useRef<HTMLDivElement>(null)
  // Stepping with the arrow keys keeps the chosen line in view.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const firstFound = options.findIndex((option) => option.is === 'found')
  const firstOwn = options.findIndex((option) => option.is === 'own')
  const note = searchNote(shelf, search, typed)
  return (
    <div className="finds" id="culture-found" role="listbox" aria-label="What was found" aria-busy={search.phase === 'searching'} ref={list}>
      {options.map((option, index) => {
        const common = {
          id: `culture-option-${index}`,
          role: 'option',
          'aria-selected': index === active,
          onClick: () => onAct(option),
          // The caret stays in the field, so the next title can be typed straight away.
          onMouseDown: (event: MouseEvent) => event.preventDefault(),
          onPointerMove: () => index !== active && onHover(index),
        } as const
        if (option.is === 'typed') {
          return (
            <div key="typed" {...common} className="f-row as-typed">
              <Icon name="plus" className="mark" />
              <span className="row-text">
                <span className="row-title">add "{option.title}" as typed</span>
                <span className="row-meta">{words.source} is asked later what it is</span>
              </span>
            </div>
          )
        }
        const item = option.is === 'own' ? option.item : option.owned
        const thing = option.is === 'own' ? option.item : option.found
        const facts = [thing.year || '', thing.by].filter(Boolean).join(' · ')
        return (
          <Fragment key={option.is === 'own' ? option.item.id : `${option.found.source}:${option.found.ref}`}>
            {index === firstOwn && <p className="finds-label">on your shelf</p>}
            {index === firstFound && <p className="finds-label">at {words.source}</p>}
            <div {...common} className="f-row">
              <span className="row-text">
                <span className="row-title">{thing.title}</span>
                <span className="row-meta">
                  {thing.kind === 'series' && <span className="tag src">series</span>}
                  {facts}
                  {item && <span className="ok"> · {item.done ? dateWords(item, now) : words.todo}</span>}
                </span>
                {option.is === 'found' && option.found.summary && <span className="f-summary">{option.found.summary}</span>}
              </span>
              {option.is === 'own' ? (
                <Poster item={option.item} className="thumb" />
              ) : option.found.preview ? (
                <Preview src={option.found.preview} kind={option.found.kind} />
              ) : (
                <span className="thumb none">
                  <Icon name={iconOf(option.found)} size={20} />
                </span>
              )}
            </div>
          </Fragment>
        )
      })}
      <p className="finds-note dim" aria-live="polite">
        {note}
      </p>
    </div>
  )
}

/** The small picture of a search result. It comes by way of the server, and may not come at all. */
function Preview({ src, kind }: { src: string; kind: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) {
    return (
      <span className="thumb none">
        <Icon name={iconOf({ kind })} size={20} />
      </span>
    )
  }
  return <img className="thumb" src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
}

function DetailsTop({ beside, onClose }: { beside: boolean; onClose: () => void }) {
  return (
    <div className="reader-top">
      <button type="button" onClick={onClose} title={beside ? 'Close (esc)' : undefined}>
        <Icon name={beside ? 'close' : 'arrow-left'} />
        {beside ? 'close' : 'back'}
      </button>
    </div>
  )
}

type DetailsProps = {
  item: CultureItem
  all: CultureItem[]
  now: number
  /** Whether the details stand beside the shelf (a large screen) or in its place. */
  beside: boolean
  /** Whether the match is being chosen or changed. */
  fixing: boolean
  /** True when the server has no TMDB key, so a typed film cannot be looked up. */
  waitsForKey: boolean
  onFix: (fixing: boolean) => void
  onClose: () => void
}

function Details({ item, all, now, beside, fixing, waitsForKey, onFix, onClose }: DetailsProps) {
  const words = SHELF_WORDS[item.shelf]
  const { state } = useSyncStatus()
  const page = sourcePage(item.source, item.ref)
  const matched = item.ref !== ''
  // A title that could be several things opens with the choice already up.
  const choosing = fixing || (!matched && item.match === 'choose')
  const facts = [item.kind || (item.shelf === 'books' ? 'book' : ''), item.year || '', lengthWords(item)].filter(Boolean).join(' · ')
  const until = lookingUntil(item, now)

  const [asked, setAsked] = useState(false)
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => setAsked(false), 5_000)
    return () => clearTimeout(timer)
  }, [asked])
  const remove = () => {
    if (!asked) return setAsked(true)
    removeItem(item.id)
    onClose()
  }

  return (
    <div className="reader-inner">
      <DetailsTop beside={beside} onClose={onClose} />
      <div className="c-head">
        {matched && <Poster item={item} className="c-poster" />}
        <div className="c-facts">
          {facts && <p className="dim">{facts}</p>}
          <h2 className="reader-title">{item.title}</h2>
          {item.by && <p className="c-by">{item.by}</p>}
          {item.genres && <p className="dim">{item.genres}</p>}
          <p className="dim">{dateWords(item, now)}</p>
        </div>
      </div>

      <div className="reader-actions">
        <button type="button" aria-pressed={item.done} className={item.done ? 'ok' : undefined} onClick={() => setDone(item.id, !item.done)} title={item.done ? `Put back ${words.todo} (m)` : `Mark ${words.done} (m)`}>
          <Icon name={item.done ? 'checkbox-on' : 'checkbox'} />
          {item.done ? words.done : `mark ${words.done}`}
        </button>
        {page && (
          <a href={page} target="_blank" rel="noopener noreferrer">
            <Icon name="external-link" />
            open at {words.source}
          </a>
        )}
        {matched && (
          <button type="button" aria-expanded={choosing} onClick={() => onFix(!fixing)}>
            <Icon name="search" />
            wrong match
          </button>
        )}
        <button type="button" className={asked ? 'warn' : undefined} onClick={remove}>
          <Icon name="trash" />
          <span aria-live="polite">{asked ? 'remove it for good' : 'remove'}</span>
        </button>
      </div>

      {!matched && !choosing && (
        <div className="c-note">
          {item.match === 'wait' && (
            <p className="dim">
              {waitsForKey ? (
                <>
                  It is looked up once TMDB has a key.{' '}
                  <Link className="ok" to="/settings/culture">
                    add it in Settings
                  </Link>
                </>
              ) : state === 'unreachable' ? (
                `It is looked up at ${words.source} once this device reaches the server`
              ) : (
                `Looking it up at ${words.source}…`
              )}
            </p>
          )}
          {item.match === 'none' && (
            <p className="dim">
              {words.source} has nothing by this name.{' '}
              {until ? `It is asked again once a day until ${formatDate(until, now)}.` : 'It is no longer asked.'}
            </p>
          )}
          {item.match === 'typed' && <p className="dim">Kept as typed, with nothing looked up</p>}
          <p className="c-note-actions">
            {item.match === 'none' && (
              <button type="button" className="action" onClick={() => tryAgain(item.id)}>
                {until ? 'ask now' : 'try again'}
              </button>
            )}
            <button type="button" className="action" onClick={() => onFix(true)}>
              {item.match === 'typed' ? 'look for a match' : 'search with other words'}
            </button>
          </p>
        </div>
      )}

      {choosing && <Matcher key={`${item.source}:${item.ref}`} item={item} all={all} canCancel={fixing} onDone={() => onFix(false)} />}

      {matched && !choosing && (
        <>
          {item.summary ? <p className="c-summary">{item.summary}</p> : <p className="dim c-summary">{words.source} gives no summary</p>}
          {item.typed && item.match === 'auto' && <p className="dim hint">Matched to what you typed: "{item.typed}"</p>}
        </>
      )}
    </div>
  )
}

/** Choosing what an item is: a search of its source, starting from its title, and the way to keep the bare words. */
function Matcher({ item, all, canCancel, onDone }: { item: CultureItem; all: CultureItem[]; canCancel: boolean; onDone: () => void }) {
  const words = SHELF_WORDS[item.shelf]
  const [typed, setTyped] = useState(item.typed || item.title)
  const search = useSearch(item.shelf, typed)
  const pick = (found: Found) => {
    rematch(item.id, found)
    onDone()
  }
  const canGiveUp = item.ref !== '' || item.match !== 'typed'
  return (
    <section className="matcher" aria-label="Choose a match">
      <h3 className="finds-label">{item.ref ? 'what is it instead?' : `which ${words.thing} is it?`}</h3>
      <form className="add find" role="search" onSubmit={(event) => event.preventDefault()}>
        <Icon name="search" className="mark dim" />
        <input
          aria-label={`Search ${words.source}`}
          value={typed}
          maxLength={MAX_QUERY}
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => setTyped(event.currentTarget.value)}
        />
      </form>
      <div className="finds" aria-busy={search.phase === 'searching'}>
        {search.results.map((found) => {
          const owned = ownedResult(all, item.shelf, found)
          const facts = [found.year || '', found.by].filter(Boolean).join(' · ')
          return (
            <button key={`${found.source}:${found.ref}`} type="button" className="f-row" disabled={owned !== undefined} onClick={() => pick(found)}>
              <span className="row-text">
                <span className="row-title">{found.title}</span>
                <span className="row-meta">
                  {found.kind === 'series' && <span className="tag src">series</span>}
                  {facts}
                  {owned && <span className="ok"> · {owned.id === item.id ? 'the match now' : 'on your shelf'}</span>}
                </span>
                {found.summary && <span className="f-summary">{found.summary}</span>}
              </span>
              {found.preview ? (
                <Preview src={found.preview} kind={found.kind} />
              ) : (
                <span className="thumb none">
                  <Icon name={iconOf(found)} size={20} />
                </span>
              )}
            </button>
          )
        })}
        <p className="finds-note dim" aria-live="polite">
          {searchNote(item.shelf, search, typed.trim())}
        </p>
      </div>
      <p className="c-note-actions">
        {canGiveUp && (
          <button
            type="button"
            className="action"
            onClick={() => {
              keepTyped(item)
              onDone()
            }}
          >
            keep it as typed
          </button>
        )}
        {canCancel && (
          <button type="button" className="action" onClick={onDone}>
            cancel
          </button>
        )}
      </p>
    </section>
  )
}
