import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type Modifier } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ClipboardEvent, type FocusEvent, type FormEvent, type KeyboardEvent } from 'react'
import type { CatalogId } from '../../shared/catalogs.ts'
import { LONG_TEXT, MAX_TEXT } from '../../shared/schema.ts'
import {
  addRows,
  addStep,
  createEntry,
  deleteEntry,
  deleteRow,
  deleteStep,
  FLAG_WORDS,
  FLAGS,
  knownLabels,
  MAX_COUNT,
  MAX_ENTRY_NAME,
  MAX_LABEL,
  moveEntry,
  moveRow,
  renameEntry,
  setEntryNote,
  setRow,
  setRowClip,
  setStep,
  useEntries,
  useRowsByEntry,
  useStepsByEntry,
  type Entry,
  type Order,
  type Row,
  type Step,
} from '../catalogs.ts'
import { useMediaQuery } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { fileUrl } from '../vision/item.ts'
import { Lightbox } from '../vision/Lightbox.tsx'
import { addClip, dropUpload, useUploads } from '../vision/uploads.ts'
import { EntryIcon } from './EntryIcon.tsx'
import { isSeveralLines, pastedCatalogEntry, pastedRecipeTable, pastedRows, pastedWardrobe, type PasteRules } from '../pasted.ts'
import { tableFromHtml } from '../pastedTable.ts'
import { Link, navigate } from '../router.tsx'
import { layoutSteps } from '../steps.ts'
import { InlineEdit, ListsSwitch, Steady } from './parts.tsx'

/**
 * A catalogue, one of the sub views of Lists: its entries on the left and the one that is open on the right,
 * as rows of two texts with a note under them. A phone shows one or the other. Hardware, Games, Gym and
 * Recipes are all this page; what tells them apart is said once, in KINDS.
 */
type Kind = {
  /** The entries on the left, and the rows of one: in the user's own order, set by dragging, or by name. */
  entryOrder: Order
  rowOrder: Order
  /** "table": the label is a dimmed column of one width and the detail the text. "titled": the label is the text, and the detail a dimmed word after it. */
  layout: 'table' | 'titled'
  /** Whether an entry shows its number of rows in the list. */
  count: boolean
  /** Whether labels already in use are offered while one is typed. */
  suggest: boolean
  /** Whether a row may carry a clip: a moving picture or a short video, looping beside it (an exercise's movement). */
  clips: boolean
  split: PasteRules['split']
  /** Whether a whole entry pasted may bring its note with it (a recipe's method). */
  method: boolean
  /** Whether the rows have steps beside them, each as tall as the rows it brings together (a recipe's). */
  steps: boolean
  /** Whether a row is counted and may be flagged (an item of the wardrobe): an entry then shows how many things it holds, and the list their total. */
  counted: boolean
  /** Whether, with room for it, every entry is on the page at once, one under another as in a spreadsheet, and the list is the way to one of them. */
  sheet: boolean
  maxNote: number
  words: {
    /** What one entry is called. */
    thing: string
    label: string
    detail: string
    /** One row, and several, as counted. */
    row: [string, string]
    noEntries: string
    noRows: string
    /** What the empty note says. Nothing: the entries of this catalogue have no note. */
    note: string
    /** A word over the note, where the note is a part of the entry in its own right. */
    noteHeading?: string
  }
}

const KINDS: Record<CatalogId, Kind> = {
  hardware: {
    entryOrder: 'own',
    rowOrder: 'own',
    layout: 'table',
    count: true,
    suggest: true,
    clips: false,
    split: 'colon',
    method: false,
    steps: false,
    counted: false,
    sheet: false,
    maxNote: MAX_TEXT,
    words: {
      thing: 'hardware',
      label: 'part',
      detail: 'model',
      row: ['row', 'rows'],
      noEntries: 'No hardware yet. Name the first one below, or paste a block copied from a spreadsheet: its first line becomes the name.',
      noRows: 'No rows yet. Add one below, or paste rows copied from a spreadsheet.',
      note: 'add a note',
    },
  },
  games: {
    entryOrder: 'own',
    rowOrder: 'name',
    layout: 'titled',
    count: true,
    suggest: false,
    clips: false,
    split: 'none',
    method: false,
    steps: false,
    counted: false,
    sheet: false,
    maxNote: MAX_TEXT,
    words: {
      thing: 'platform',
      label: 'game',
      detail: 'note',
      row: ['game', 'games'],
      noEntries: 'No platforms yet. Name the first one below (Game Boy, PC), or paste a list: its first line becomes the platform and the others its games.',
      noRows: 'No games yet. Add one below, or paste a list of titles.',
      note: 'add a note',
    },
  },
  gym: {
    entryOrder: 'own',
    rowOrder: 'own',
    layout: 'titled',
    count: false,
    suggest: true,
    clips: true,
    split: 'sets',
    method: false,
    steps: false,
    counted: false,
    sheet: false,
    maxNote: MAX_TEXT,
    words: {
      thing: 'program',
      label: 'exercise',
      detail: 'sets and reps',
      row: ['line', 'lines'],
      noEntries: 'No programs yet. Name the first one below, or paste one: its first line becomes the name and the others its exercises.',
      noRows: 'No exercises yet. Add one below. Open an exercise to give it a clip of the movement: a GIF or a short video.',
      note: 'add a note',
    },
  },
  recipes: {
    entryOrder: 'name',
    rowOrder: 'own',
    layout: 'titled',
    count: false,
    suggest: true,
    clips: false,
    split: 'colon',
    method: true,
    steps: true,
    counted: false,
    sheet: false,
    maxNote: LONG_TEXT['recipes.note']!,
    words: {
      thing: 'recipe',
      label: 'ingredient',
      detail: 'amount',
      row: ['ingredient', 'ingredients'],
      noEntries: 'No recipes yet. Name the first one below, or paste a whole recipe: its first line becomes the name, the lines after "Method" its method, and the others its ingredients.',
      noRows: 'No ingredients yet. Add one below, or paste a list of them.',
      note: 'notes, or the method in words',
      noteHeading: 'notes',
    },
  },
  wardrobe: {
    entryOrder: 'own',
    rowOrder: 'own',
    layout: 'titled',
    count: true,
    suggest: false,
    clips: false,
    split: 'none',
    method: false,
    steps: false,
    counted: true,
    sheet: true,
    maxNote: MAX_TEXT,
    words: {
      thing: 'category',
      label: 'item',
      detail: 'size',
      row: ['item', 'items'],
      noEntries: 'No categories yet. Name the first one below (Jackets, Shoes), or paste a wardrobe copied from a spreadsheet: category, count, item, size and flag.',
      noRows: 'Nothing here yet. Add an item below, or paste rows copied from a spreadsheet.',
      note: '',
    },
  },
}

/** How many things a set of rows stands for: the sum of their counts where rows are counted, their number elsewhere. */
const sumOf = (rows: Row[], counted: boolean) => (counted ? rows.reduce((sum, row) => sum + row.count, 0) : rows.length)
/** A count as typed: a whole number from 0, or what it was when nothing usable was typed. */
function typedCount(typed: string, fallback: number): number {
  const clean = typed.trim()
  return /^\d+$/.test(clean) ? Math.min(MAX_COUNT, Number(clean)) : fallback
}

/** The catalogue the page is showing, for every part of the page. */
const Shown = createContext<Kind & { id: CatalogId }>({ id: 'hardware', ...KINDS.hardware })
const useShown = () => useContext(Shown)

const NO_ROWS: Row[] = []
const NO_STEPS: Step[] = []
const LABELS = 'cat-labels'
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
/** Kept with an entry's step of history when it was opened from the list, so going back to the list is one step back. */
const FROM_LIST = { fromList: true }
const cameFromList = () => (history.state as { fromList?: boolean } | null)?.fromList === true

function pasteRules(kind: Kind): PasteRules {
  return { maxName: MAX_ENTRY_NAME, maxLabel: MAX_LABEL, maxDetail: MAX_TEXT, maxNote: kind.maxNote, split: kind.split, method: kind.method }
}

function useRowSensors() {
  return useSensors(
    // A few pixels of travel before a drag starts, so a tap on the handle is not a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
}

export function CatalogView({ catalog, openId }: { catalog: CatalogId; openId?: string }) {
  const shown = useMemo(() => ({ id: catalog, ...KINDS[catalog] }), [catalog])
  const entries = useEntries(catalog, shown.entryOrder)
  const rowsByEntry = useRowsByEntry(catalog, shown.rowOrder)
  const stepsByEntry = useStepsByEntry()
  const wide = useMediaQuery('(min-width: 768px)')
  // With room for both sides, one entry is always open: the one asked for, or the first.
  const sheet = shown.sheet && wide
  const open = entries.find((entry) => entry.id === openId) ?? (wide && !sheet ? entries[0] : undefined)
  const labels = useMemo(() => (shown.suggest ? knownLabels(rowsByEntry) : []), [shown.suggest, rowsByEntry])
  const alone = open !== undefined && !wide

  return (
    <Shown.Provider value={shown}>
      <div className={`cat ${shown.layout}${shown.counted ? ' counted' : ''}${sheet ? ' spread' : ''}`}>
        {!alone && <ListsSwitch current={catalog} />}
        <div className="cat-panes">
          {!alone && <EntryList entries={entries} rowsByEntry={rowsByEntry} openId={sheet ? undefined : open?.id} wide={wide} sheet={sheet} />}
          {sheet ? (
            <Sheet entries={entries} rowsByEntry={rowsByEntry} openId={open?.id} />
          ) : (
            open && <EntryPanel key={open.id} entry={open} rows={rowsByEntry.get(open.id) ?? NO_ROWS} steps={(shown.steps && stepsByEntry.get(open.id)) || NO_STEPS} back={alone} />
          )}
        </div>
        <datalist id={LABELS}>
          {labels.map((label) => (
            <option key={label} value={label} />
          ))}
        </datalist>
      </div>
    </Shown.Provider>
  )
}

/**
 * Every entry on one page, one under another: the whole catalogue as a sheet. The entry asked for by the
 * address, which is the one pressed in the list, is brought to the top of what shows.
 */
function Sheet({ entries, rowsByEntry, openId }: { entries: Entry[]; rowsByEntry: Map<string, Row[]>; openId: string | undefined }) {
  useEffect(() => {
    if (openId) showInSheet(openId)
  }, [openId])
  return (
    <div className="cat-sheet">
      {entries.map((entry) => (
        <EntryPanel key={entry.id} entry={entry} rows={rowsByEntry.get(entry.id) ?? NO_ROWS} steps={NO_STEPS} back={false} />
      ))}
    </div>
  )
}

function EntryList(props: { entries: Entry[]; rowsByEntry: Map<string, Row[]>; openId: string | undefined; wide: boolean; sheet: boolean }) {
  const { entries, rowsByEntry, openId, wide, sheet } = props
  const { id: catalog, words, counted } = useShown()
  const sensors = useRowSensors()
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const toIndex = entries.findIndex((entry) => entry.id === over.id)
    if (toIndex >= 0) moveEntry(catalog, String(active.id), toIndex)
  }
  const total = counted ? entries.reduce((sum, entry) => sum + sumOf(rowsByEntry.get(entry.id) ?? NO_ROWS, true), 0) : 0
  return (
    <nav className="cat-list" aria-label={capital(catalog)}>
      {entries.length === 0 && <p className="dim empty">{words.noEntries}</p>}
      {counted && entries.length > 0 && (
        <p className="cat-total">
          <span>total</span>
          <span className="count">{total}</span>
        </p>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
        <SortableContext items={entries.map((entry) => entry.id)} strategy={verticalListSortingStrategy}>
          <ul>
            {entries.map((entry) => (
              <EntryRow key={entry.id} entry={entry} rows={sumOf(rowsByEntry.get(entry.id) ?? NO_ROWS, counted)} current={entry.id === openId} wide={wide} sheet={sheet} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <NewEntry wide={wide} />
    </nav>
  )
}

/** Beside a sheet every entry is already on the page: pressing one brings it to the top of what shows, again if it has moved away since. */
const showInSheet = (id: string) => document.getElementById(`cat-${id}`)?.scrollIntoView({ block: 'start' })

function EntryRow({ entry, rows, current, wide, sheet }: { entry: Entry; rows: number; current: boolean; wide: boolean; sheet: boolean }) {
  const { id: catalog, count, entryOrder, words } = useShown()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: entry.id, disabled: entryOrder !== 'own' })
  return (
    <li ref={setNodeRef} className={isDragging ? 'cat-entry dragging' : 'cat-entry'} style={{ transform: CSS.Translate.toString(transform), transition }}>
      <EntryIcon catalog={catalog} entry={entry} />
      {/* Beside the list, going from one entry to the next leaves no trail of steps for "back" to walk through. */}
      <Link to={`/lists/${catalog}/${entry.id}`} replace={wide} state={wide ? undefined : FROM_LIST} aria-current={current ? 'true' : undefined} draggable={false} onClick={sheet ? () => showInSheet(entry.id) : undefined}>
        <Steady className="cat-name">{entry.name}</Steady>
        {count && rows > 0 && (
          <span className="count" title={`${rows} ${words.row[rows === 1 ? 0 : 1]}`}>
            {rows}
          </span>
        )}
      </Link>
      {entryOrder === 'own' && (
        <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder: ${entry.name}`}>
          ::
        </button>
      )}
    </li>
  )
}

/** The field a new entry is named in. A whole block pasted into it, as copied from a spreadsheet or a page, is an entry with its rows. */
function NewEntry({ wide }: { wide: boolean }) {
  const shown = useShown()
  const [name, setName] = useState('')
  const made = (id: string) => {
    setName('')
    navigate(`/lists/${shown.id}/${id}`, { replace: wide, state: wide ? undefined : FROM_LIST })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = name.trim()
    if (clean) made(createEntry(shown.id, clean))
  }
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text/plain')
    if (!isSeveralLines(pasted)) return
    if (shown.counted) {
      // A whole wardrobe copied from a spreadsheet: every category it names, with its items.
      const categories = pastedWardrobe(pasted, pasteRules(shown)).filter((category) => category.name)
      if (categories.length > 0) {
        event.preventDefault()
        const ids = categories.map((category) => createEntry(shown.id, category.name, category.rows))
        setName('')
        // Beside the sheet the first of them is brought into sight; a phone stays on the list, which now shows them all.
        if (wide) navigate(`/lists/${shown.id}/${ids[0]}`, { replace: true })
        return
      }
    }
    // A spreadsheet also puts its table on the clipboard, which alone says which cells were merged: the steps of a recipe.
    const table = shown.steps ? tableFromHtml(event.clipboardData.getData('text/html')) : null
    const entry = (table && pastedRecipeTable(table, pasteRules(shown))) || { ...pastedCatalogEntry(pasted, pasteRules(shown)), steps: [] }
    if (!entry.name) return
    event.preventDefault()
    made(createEntry(shown.id, entry.name, entry.rows, entry.note, entry.steps))
  }
  return (
    <form className="add" onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <input
        aria-label={`New ${shown.words.thing} name`}
        placeholder={`new ${shown.words.thing}`}
        value={name}
        maxLength={MAX_ENTRY_NAME}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
        onPaste={paste}
      />
    </form>
  )
}

function EntryPanel({ entry, rows, steps, back }: { entry: Entry; rows: Row[]; steps: Step[]; back: boolean }) {
  const { id: catalog, rowOrder, words, steps: stepped, counted } = useShown()
  const table = useMemo(() => layoutSteps(rows.map((row) => row.id), steps), [rows, steps])
  /** The step whose text and rows are open for changing, under the table. */
  const [editingStep, setEditingStep] = useState<string | null>(null)
  const stepOpen = steps.find((step) => step.id === editingStep) ?? null
  const [renaming, setRenaming] = useState(false)
  const [unfolded, setUnfolded] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const sensors = useRowSensors()
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const toIndex = rows.findIndex((row) => row.id === over.id)
    if (toIndex >= 0) moveRow(catalog, entry.id, String(active.id), toIndex)
  }
  return (
    <section className="cat-detail" id={`cat-${entry.id}`} aria-label={entry.name}>
      {back && (
        <Link
          className="cat-back"
          to={`/lists/${catalog}`}
          replace
          onClick={(event) => {
            // Opened from the list: the list is one step back, and going there leaves no second copy of it behind.
            if (!cameFromList()) return
            event.preventDefault()
            history.back()
          }}
        >
          <Icon name="arrow-left" />
          {catalog}
        </Link>
      )}
      <h2>
        {renaming ? (
          <InlineEdit
            initial={entry.name}
            label={`${capital(words.thing)} name`}
            onCommit={(name) => {
              renameEntry(catalog, entry.id, name.slice(0, MAX_ENTRY_NAME).trim())
              setRenaming(false)
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <button type="button" className="cat-title" title="Rename" onClick={() => setRenaming(true)}>
            {entry.name}
          </button>
        )}
        {counted && !renaming && <span className="count">{sumOf(rows, true)}</span>}
        {!renaming && (
          <button type="button" className="cat-fold" aria-expanded={unfolded} title={unfolded ? 'Fold the actions away' : `Rename or delete this ${words.thing}`} onClick={() => setUnfolded(!unfolded)}>
            {unfolded ? 'done' : 'edit'}
          </button>
        )}
      </h2>

      <div className="list-actions cat-actions" hidden={!unfolded}>
        <button type="button" onClick={() => setRenaming(true)}>
          rename
        </button>
        {confirmingDelete ? (
          <span className="confirm">
            <span className="warn">
              delete this {words.thing}
              {rows.length === 0 ? '' : ` and its ${rows.length === 1 ? `1 ${words.row[0]}` : `${rows.length} ${words.row[1]}`}`}?
            </span>
            <button
              type="button"
              className="warn"
              onClick={() => {
                deleteEntry(catalog, entry.id)
                if (cameFromList()) history.back()
                else navigate(`/lists/${catalog}`, { replace: true })
              }}
            >
              yes, delete
            </button>
            <button type="button" onClick={() => setConfirmingDelete(false)}>
              keep
            </button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirmingDelete(true)}>
            delete {words.thing}
          </button>
        )}
      </div>

      {rows.length === 0 && <p className="dim empty">{words.noRows}</p>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
        <SortableContext items={rows.map((row) => row.id)} strategy={verticalListSortingStrategy}>
          {table.heads.length > 0 && (
            <ul className="cat-heads">
              {table.heads.map((head) => (
                <li key={head.id}>
                  <button type="button" aria-pressed={head.id === editingStep} aria-label={`Edit step: ${head.text}`} onClick={() => setEditingStep(head.id)}>
                    {head.text}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {/* With steps, the rows are the first column of a table and each step a cell of it, as tall as the rows it covers. */}
          <ul
            className={table.columns > 0 ? 'cat-rows stepped' : 'cat-rows'}
            style={table.columns > 0 ? { gridTemplateColumns: `minmax(var(--cat-first), 1fr) repeat(${table.columns}, fit-content(12ch))` } : undefined}
          >
            {rows.map((row, at) => (
              <RowLine key={row.id} row={row} line={table.columns > 0 ? at + 1 : undefined} />
            ))}
            {table.cells.map((cell) => (
              <li key={cell.id} className="cat-step" style={{ gridRow: `${cell.from + 1} / ${cell.to + 2}`, gridColumn: cell.column + 2 }}>
                <button type="button" aria-pressed={cell.id === editingStep} aria-label={`Edit step: ${cell.text}`} onClick={() => setEditingStep(cell.id)}>
                  {cell.text}
                </button>
              </li>
            ))}
            {/* The room no step takes is empty cells, so the lines of the table all join, as in a spreadsheet. */}
            {table.gaps.map((gap) => (
              <li key={`${gap.row}-${gap.column}`} className="cat-gap" aria-hidden="true" style={{ gridRow: gap.row + 1, gridColumn: `${gap.column + 2} / span ${gap.span}` }} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <AddRow entryId={entry.id} count={rows.length} follow={rowOrder === 'own'} />
      {stepped && (rows.length > 0 || stepOpen) && <StepForm key={stepOpen?.id ?? 'new'} entryId={entry.id} rows={rows} step={stepOpen} onClose={() => setEditingStep(null)} />}
      {words.noteHeading && <h3 className="cat-sub">{words.noteHeading}</h3>}
      {words.note && <EntryNote entry={entry} />}
    </section>
  )
}

/** The part of a row that was pressed, where the caret goes when it opens. */
type Part = 'count' | 'label' | 'detail'

/** What a clip may be: a picture that moves, or a short video. A still picture is taken too. */
const CLIP_TYPES = 'image/gif,image/webp,image/apng,image/png,image/jpeg,image/avif,video/webm,video/mp4'

/**
 * A row's clip, looping without sound. A picture that moves does so by itself; a video plays while it is in
 * sight and rests otherwise. Without the server a clip this device has not kept shows as a word instead.
 */
function Clip({ row }: { row: Row }) {
  const [broken, setBroken] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const player = video.current
    if (!player) return
    const seen = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void player.play().catch(() => undefined)
      else player.pause()
    })
    seen.observe(player)
    return () => seen.disconnect()
  }, [row.file, broken])
  if (broken) return <span className="dim">needs the server</span>
  return row.clip === 'video' ? (
    <video ref={video} key={row.file} src={fileUrl(row.file)} loop muted playsInline preload="metadata" disablePictureInPicture onError={() => setBroken(true)} />
  ) : (
    <img key={row.file} src={fileUrl(row.file)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
  )
}

/**
 * One row of an entry. Pressing it opens its two texts for editing, with the caret in the one that was pressed.
 * Where rows carry clips, the clip loops before the texts and opens large when pressed; a file dropped on
 * the row, or chosen while it is open, becomes its clip once the server has it.
 */
function RowLine({ row, line }: { row: Row; line?: number }) {
  const { id: catalog, layout, clips, rowOrder, counted } = useShown()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: row.id, disabled: rowOrder !== 'own' })
  const [editing, setEditing] = useState<Part | null>(null)
  const [large, setLarge] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const sending = useUploads(row.id)[0]
  const take = (file: File | undefined) => {
    if (!file) return
    addClip(row.id, file, (kept) => {
      if (kept.kind !== 'image' && kept.kind !== 'video') return 'neither a picture nor a video'
      setRowClip(catalog, row.id, { file: kept.id, small: kept.small ?? '', w: kept.w ?? 0, h: kept.h ?? 0, clip: kept.kind })
    })
  }
  return (
    <li
      ref={setNodeRef}
      className={`cat-row${isDragging ? ' dragging' : ''}${counted && row.count === 0 ? ' none' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition, gridRow: line }}
      onDragOver={clips ? (event) => event.dataTransfer.types.includes('Files') && event.preventDefault() : undefined}
      onDrop={
        clips
          ? (event) => {
              if (event.dataTransfer.files.length === 0) return
              event.preventDefault()
              take(event.dataTransfer.files[0])
            }
          : undefined
      }
    >
      {clips && (
        <input
          ref={picker}
          type="file"
          hidden
          accept={CLIP_TYPES}
          onChange={(event) => {
            take(event.currentTarget.files?.[0])
            event.currentTarget.value = ''
          }}
        />
      )}
      {sending ? (
        <span className="cat-clip sending dim">
          {sending.state === 'failed' ? (
            <button type="button" onClick={() => dropUpload(sending.id)} title={sending.error ?? undefined}>
              failed
            </button>
          ) : (
            `${Math.round((100 * sending.sent) / Math.max(1, sending.size))}%`
          )}
        </span>
      ) : (
        row.file && (
          <button type="button" className="cat-clip" aria-label={`Show larger: ${row.label || 'clip'}`} onClick={() => setLarge(true)}>
            <Clip row={row} />
          </button>
        )
      )}
      {large && row.file && (
        <Lightbox item={{ id: row.id, file: row.file, small: row.small, w: row.w, h: row.h, name: row.label || 'clip', video: row.clip === 'video' }} onClose={() => setLarge(false)} />
      )}
      {editing ? (
        <RowEditor row={row} start={editing} onClose={() => setEditing(null)} onPick={clips ? () => picker.current?.click() : undefined} />
      ) : (
        <button
          type="button"
          className="cat-part"
          aria-label={`Edit: ${counted ? `${row.count} ` : ''}${row.label}${row.label && row.detail ? ', ' : ''}${row.detail}${row.flag ? `, ${FLAG_WORDS[row.flag]}` : ''}`}
          onClick={(event) => {
            const pressed = event.target as HTMLElement
            // Beside both texts, the press is for the one that is the row's text: the detail of a table, the label elsewhere.
            setEditing(pressed.closest('.cat-count') ? 'count' : pressed.closest('.cat-label') ? 'label' : pressed.closest('.cat-text') ? 'detail' : layout === 'table' ? 'detail' : 'label')
          }}
        >
          {counted && <span className="cat-count">{row.count}</span>}
          <span className={layout === 'table' ? 'cat-label dim' : 'cat-label'}>{row.label}</span>
          <span className={layout === 'table' ? 'cat-text' : 'cat-text dim'}>{row.detail}</span>
          {counted && <span className={`cat-flag ${row.flag}`}>{row.flag && FLAG_WORDS[row.flag]}</span>}
        </button>
      )}
      {rowOrder === 'own' && (
        <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder: ${row.label || row.detail}`}>
          ::
        </button>
      )}
    </li>
  )
}

/**
 * A row's two fields, with the way to delete it beside them. Saved once focus leaves them, or on Enter;
 * Escape saves nothing. Leaving the screen saves too. A row emptied of both keeps what it had.
 */
function RowEditor({ row, start, onClose, onPick }: { row: Row; start: Part; onClose: () => void; onPick?: () => void }) {
  const { id: catalog, layout, suggest, words, counted } = useShown()
  const [label, setLabel] = useState(row.label)
  const [detail, setDetail] = useState(row.detail)
  const [count, setCount] = useState(String(row.count))
  const [flag, setFlag] = useState(row.flag)
  const box = useRef<HTMLDivElement>(null)
  const acts = useRef<HTMLSpanElement>(null)
  const settled = useRef(false)
  const write = () => {
    const next = { label: label.trim(), detail: detail.trim(), count: typedCount(count, row.count), flag }
    const changed = next.label !== row.label || next.detail !== row.detail || (counted && (next.count !== row.count || next.flag !== row.flag))
    if ((next.label || next.detail) && changed) setRow(catalog, row.id, next)
  }
  const save = () => {
    if (!settled.current) write()
    settled.current = true
    onClose()
  }
  const drop = () => {
    settled.current = true
    onClose()
  }
  const latest = useRef(write)
  latest.current = write
  useEffect(
    () => () => {
      if (!settled.current) latest.current()
    },
    [],
  )
  const onBlur = (event: FocusEvent) => {
    const to = event.relatedTarget
    if (!box.current?.contains(to) && !acts.current?.contains(to)) save()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') drop()
    else if (event.key === 'Enter') {
      event.preventDefault()
      save()
    }
  }
  // The caret starts after the detail, where more is written ("GTX970 > RTX 3060").
  const detailField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = detailField.current
    field?.setSelectionRange(field.value.length, field.value.length)
  }, [])
  return (
    <>
      <div className="cat-edit" ref={box} onBlur={onBlur} onKeyDown={onKeyDown}>
        {counted && (
          <input
            className="edit cat-count"
            aria-label="How many"
            inputMode="numeric"
            value={count}
            maxLength={3}
            autoFocus={start === 'count'}
            autoComplete="off"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setCount(event.currentTarget.value.replace(/\D/g, ''))}
          />
        )}
        <input
          className="edit cat-label"
          aria-label={capital(words.label)}
          placeholder={words.label}
          list={suggest ? LABELS : undefined}
          value={label}
          maxLength={MAX_LABEL}
          autoFocus={start === 'label'}
          autoComplete="off"
          // A table's label is a word, replaced whole; a title is added to or corrected.
          onFocus={layout === 'table' ? (event) => event.currentTarget.select() : undefined}
          onChange={(event) => setLabel(event.currentTarget.value)}
        />
        {/* A detail can be long, and is shown whole while it is changed: the field grows with it. It stays one line of text. */}
        <textarea
          ref={detailField}
          className="edit cat-text"
          aria-label={capital(words.detail)}
          placeholder={words.detail}
          rows={1}
          value={detail}
          maxLength={MAX_TEXT}
          autoFocus={start === 'detail'}
          enterKeyHint="done"
          autoComplete="off"
          onChange={(event) => setDetail(event.currentTarget.value.replace(/\s*[\r\n]+\s*/g, ' '))}
        />
      </div>
      {/* A press with the mouse does not take the focus, so it does not first save the edit. */}
      <span className={onPick || counted ? 'cat-acts several' : 'cat-acts'} ref={acts} onMouseDown={(event) => event.preventDefault()} onBlur={onBlur} onKeyDown={(event) => event.key === 'Escape' && drop()}>
        {onPick && (
          <button
            type="button"
            className="del dim"
            onClick={() => {
              // The file is chosen, sent and given to the row on its own time: what was typed is saved first.
              onPick()
              save()
            }}
          >
            {row.file ? 'change clip' : 'add clip'}
          </button>
        )}
        {onPick && row.file && (
          <button
            type="button"
            className="del dim"
            onClick={() => {
              setRowClip(catalog, row.id, null)
              save()
            }}
          >
            no clip
          </button>
        )}
        {/* A flag is saved with the rest, when the row is left. Pressing the one that is set takes it away. */}
        {counted &&
          FLAGS.map((one) => (
            <button key={one} type="button" className={`del cat-flag ${one}`} aria-pressed={flag === one} onClick={() => setFlag(flag === one ? '' : one)}>
              {FLAG_WORDS[one]}
            </button>
          ))}
        <button
          type="button"
          className="del warn"
          onClick={() => {
            settled.current = true
            deleteRow(catalog, row.entryId, row.id)
          }}
        >
          delete
        </button>
      </span>
    </>
  )
}

/**
 * The two fields a row is added with. Enter adds it and puts the caret back in the first, so rows can be
 * typed one after another. Rows pasted from a spreadsheet, or several lines of any text, are added at once.
 */
function AddRow({ entryId, count, follow }: { entryId: string; count: number; follow: boolean }) {
  const shown = useShown()
  const { words } = shown
  const [label, setLabel] = useState('')
  const [detail, setDetail] = useState('')
  const [howMany, setHowMany] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const first = useRef<HTMLInputElement>(null)
  // A row added at the end pushes these fields down, out of sight in a long entry: follow them.
  const added = useRef(false)
  useEffect(() => {
    if (!added.current) return
    added.current = false
    if (follow) form.current?.scrollIntoView({ block: 'nearest' })
  }, [count, follow])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const row = { label: label.trim(), detail: detail.trim(), count: typedCount(howMany, 1) }
    if (!row.label && !row.detail) return
    added.current = true
    addRows(shown.id, entryId, [row])
    setLabel('')
    setDetail('')
    setHowMany('')
    first.current?.focus()
  }
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text/plain')
    if (!isSeveralLines(pasted) && !pasted.trim().includes('\t')) return
    // Into a category, the items of everything pasted go, whatever categories the block names.
    const rows = shown.counted ? pastedWardrobe(pasted, pasteRules(shown)).flatMap((category) => category.rows) : pastedRows(pasted, pasteRules(shown))
    if (rows.length === 0) return
    event.preventDefault()
    added.current = true
    addRows(shown.id, entryId, rows)
  }
  return (
    <form className="add cat-add" ref={form} onSubmit={submit}>
      {/* Where rows are counted the plus stands in the column of the counts, until a number is typed over it. */}
      {!shown.counted && <Icon name="plus" className="mark dim" />}
      {shown.counted && (
        <input
          className="cat-count"
          aria-label="How many"
          placeholder="+"
          inputMode="numeric"
          value={howMany}
          maxLength={3}
          enterKeyHint="next"
          autoComplete="off"
          onChange={(event) => setHowMany(event.currentTarget.value.replace(/\D/g, ''))}
        />
      )}
      <input
        ref={first}
        className="cat-label"
        aria-label={capital(words.label)}
        placeholder={words.label}
        list={shown.suggest ? LABELS : undefined}
        value={label}
        maxLength={MAX_LABEL}
        enterKeyHint="next"
        autoComplete="off"
        onChange={(event) => setLabel(event.currentTarget.value)}
        onPaste={paste}
      />
      <input
        className="cat-text"
        aria-label={capital(words.detail)}
        placeholder={words.detail}
        value={detail}
        maxLength={MAX_TEXT}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setDetail(event.currentTarget.value)}
        onPaste={paste}
      />
      {/* Two fields do not send a form on Enter by themselves. */}
      <button type="submit" hidden />
    </form>
  )
}

/**
 * The fields a step of a recipe is given with: what is done, and the first and the last ingredient it is done
 * to. Under the table it adds a step on Enter; for a step pressed in the table it changes that one, saved when
 * focus leaves the fields or on Enter, with the way to delete it beside them. Escape saves nothing.
 */
function StepForm({ entryId, rows, step, onClose }: { entryId: string; rows: Row[]; step: Step | null; onClose: () => void }) {
  const [text, setText] = useState(step?.text ?? '')
  // null stands for the recipe's own end, so a new step covers all the ingredients there are when it is added.
  const [from, setFrom] = useState<string | null>(step ? step.from || (step.to ? null : '') : null)
  const [to, setTo] = useState<string | null>(step ? step.to || null : null)
  const box = useRef<HTMLFormElement>(null)
  const settled = useRef(false)
  const at = (id: string | null) => rows.findIndex((row) => row.id === id)
  const above = from === '' || rows.length === 0
  const first = above ? '' : (rows[Math.max(0, at(from))]?.id ?? '')
  const last = above ? '' : (rows[at(to) < 0 ? rows.length - 1 : at(to)]?.id ?? '')
  const value = () => {
    const clean = text.trim()
    if (!clean) return null
    return at(first) <= at(last) ? { text: clean, from: first, to: last } : { text: clean, from: last, to: first }
  }
  const write = () => {
    const next = value()
    if (step && next && (next.text !== step.text || next.from !== step.from || next.to !== step.to)) setStep(step.id, next)
  }
  const close = (save: boolean) => {
    if (save && !settled.current) write()
    settled.current = true
    onClose()
  }
  const latest = useRef(write)
  latest.current = write
  useEffect(
    () => () => {
      if (!settled.current) latest.current()
    },
    [],
  )
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (step) return close(true)
    const next = value()
    if (!next) return
    addStep(entryId, next)
    setText('')
    setFrom(null)
    setTo(null)
  }
  const name = (row: Row) => row.label || row.detail
  return (
    <form
      className={step ? 'add cat-add-step changing' : 'add cat-add-step'}
      ref={box}
      onSubmit={submit}
      onBlur={(event) => step && !box.current?.contains(event.relatedTarget) && close(true)}
      onKeyDown={(event) => step && event.key === 'Escape' && close(false)}
    >
      <Icon name={step ? 'edit' : 'plus'} className="mark dim" />
      <input
        aria-label="Step"
        placeholder="step: mix, bake 20 min"
        value={text}
        maxLength={MAX_LABEL}
        autoFocus={step !== null}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <span className="cat-span">
        <select aria-label="From ingredient" value={first} onChange={(event) => setFrom(event.currentTarget.value)}>
          <option value="">before the ingredients</option>
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {name(row)}
            </option>
          ))}
        </select>
        {!above && (
          <>
            <span className="dim">to</span>
            <select aria-label="To ingredient" value={last} onChange={(event) => setTo(event.currentTarget.value)}>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {name(row)}
                </option>
              ))}
            </select>
          </>
        )}
      </span>
      {step && (
        <button
          type="button"
          className="del warn"
          onClick={() => {
            settled.current = true
            deleteStep(step.id)
            onClose()
          }}
        >
          delete
        </button>
      )}
      {/* Fields of more than one kind do not send a form on Enter by themselves. */}
      <button type="submit" hidden />
    </form>
  )
}

/** Whatever does not fit a row; for a recipe, its notes or its method in words. Saved when the field is left, or the screen is. */
function EntryNote({ entry }: { entry: Entry }) {
  const { id: catalog, maxNote, words } = useShown()
  const [note, setNote] = useState(entry.note)
  const field = useRef<HTMLTextAreaElement>(null)
  // A change made on another device shows here, unless this one is being written in.
  useEffect(() => {
    if (document.activeElement !== field.current) setNote(entry.note)
  }, [entry.note])
  const write = () => {
    const clean = note.trim()
    if (clean !== entry.note) setEntryNote(catalog, entry.id, clean)
  }
  const latest = useRef(write)
  latest.current = write
  useEffect(() => () => latest.current(), [])
  return (
    <textarea
      ref={field}
      className={words.noteHeading ? 'cat-note main' : 'cat-note'}
      aria-label={capital(words.noteHeading ?? 'note')}
      placeholder={words.note}
      rows={2}
      value={note}
      maxLength={maxNote}
      onChange={(event) => setNote(event.currentTarget.value)}
      onBlur={write}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setNote(entry.note)
          requestAnimationFrame(() => field.current?.blur())
        }
      }}
    />
  )
}
