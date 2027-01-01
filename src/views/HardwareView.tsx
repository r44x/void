import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type Modifier } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FocusEvent, type FormEvent, type KeyboardEvent } from 'react'
import { MAX_TEXT } from '../../shared/schema.ts'
import {
  addParts,
  createMachine,
  deleteMachine,
  deletePart,
  knownLabels,
  MAX_LABEL,
  MAX_MACHINE_NAME,
  moveMachine,
  movePart,
  renameMachine,
  setMachineNote,
  setPart,
  useMachines,
  usePartsByMachine,
  type Machine,
  type Part,
} from '../hardware.ts'
import { useMediaQuery } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { isSeveralLines, pastedMachine, pastedRows } from '../pasted.ts'
import { Link, navigate } from '../router.tsx'
import { InlineEdit, ListsSwitch, Steady } from './parts.tsx'

/**
 * Hardware, a sub view of Lists: the machines on the left, in the user's own order, and the one that is
 * open on the right, as rows that say which part is which model. A phone shows one or the other.
 */

const NO_PARTS: Part[] = []
const LABELS = 'hw-labels'
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })
const machineUrl = (id: string) => `/lists/hardware/${id}`
/** Kept with a machine's step of history when it was opened from the list, so going back to the list is one step back. */
const FROM_LIST = { fromList: true }

function useRowSensors() {
  return useSensors(
    // A few pixels of travel before a drag starts, so a tap on the handle is not a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
}

export function HardwareView({ machineId }: { machineId?: string }) {
  const machines = useMachines()
  const partsByMachine = usePartsByMachine()
  const wide = useMediaQuery('(min-width: 768px)')
  // With room for both sides, one machine is always open: the one asked for, or the first.
  const open = machines.find((machine) => machine.id === machineId) ?? (wide ? machines[0] : undefined)
  const labels = useMemo(() => knownLabels(partsByMachine), [partsByMachine])
  const alone = open !== undefined && !wide

  return (
    <div className="hw">
      {!alone && <ListsSwitch current="hardware" />}
      <div className="hw-panes">
        {!alone && <MachineList machines={machines} partsByMachine={partsByMachine} openId={open?.id} wide={wide} />}
        {open && <MachinePanel key={open.id} machine={open} parts={partsByMachine.get(open.id) ?? NO_PARTS} back={alone} />}
      </div>
      <datalist id={LABELS}>
        {labels.map((label) => (
          <option key={label} value={label} />
        ))}
      </datalist>
    </div>
  )
}

function MachineList(props: { machines: Machine[]; partsByMachine: Map<string, Part[]>; openId: string | undefined; wide: boolean }) {
  const { machines, partsByMachine, openId, wide } = props
  const sensors = useRowSensors()
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const toIndex = machines.findIndex((machine) => machine.id === over.id)
    if (toIndex >= 0) moveMachine(String(active.id), toIndex)
  }
  return (
    <nav className="hw-list" aria-label="Hardware">
      {machines.length === 0 && <p className="dim empty">No hardware yet. Name the first one below, or paste a block copied from a spreadsheet: its first line becomes the name.</p>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
        <SortableContext items={machines.map((machine) => machine.id)} strategy={verticalListSortingStrategy}>
          <ul>
            {machines.map((machine) => (
              <MachineRow key={machine.id} machine={machine} rows={(partsByMachine.get(machine.id) ?? NO_PARTS).length} current={machine.id === openId} wide={wide} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <NewMachine wide={wide} />
    </nav>
  )
}

function MachineRow({ machine, rows, current, wide }: { machine: Machine; rows: number; current: boolean; wide: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: machine.id })
  return (
    <li ref={setNodeRef} className={isDragging ? 'hw-machine dragging' : 'hw-machine'} style={{ transform: CSS.Translate.toString(transform), transition }}>
      {/* Beside the list, going from one machine to the next leaves no trail of steps for "back" to walk through. */}
      <Link to={machineUrl(machine.id)} replace={wide} state={wide ? undefined : FROM_LIST} aria-current={current ? 'true' : undefined} draggable={false}>
        <Steady className="hw-name">{machine.name}</Steady>
        {rows > 0 && (
          <span className="count" title={rows === 1 ? '1 row' : `${rows} rows`}>
            {rows}
          </span>
        )}
      </Link>
      <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder: ${machine.name}`}>
        ::
      </button>
    </li>
  )
}

/** The field a new machine is named in. A whole block pasted into it, as copied from a spreadsheet, is a machine with its rows. */
function NewMachine({ wide }: { wide: boolean }) {
  const [name, setName] = useState('')
  const made = (id: string) => {
    setName('')
    navigate(machineUrl(id), { replace: wide, state: wide ? undefined : FROM_LIST })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const clean = name.trim()
    if (clean) made(createMachine(clean))
  }
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text/plain')
    if (!isSeveralLines(pasted)) return
    const machine = pastedMachine(pasted, MAX_MACHINE_NAME, MAX_LABEL, MAX_TEXT)
    if (!machine?.name) return
    event.preventDefault()
    made(createMachine(machine.name, machine.rows))
  }
  return (
    <form className="add" onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <input
        aria-label="New hardware name"
        placeholder="new hardware"
        value={name}
        maxLength={MAX_MACHINE_NAME}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
        onPaste={paste}
      />
    </form>
  )
}

function MachinePanel({ machine, parts, back }: { machine: Machine; parts: Part[]; back: boolean }) {
  const [renaming, setRenaming] = useState(false)
  const [unfolded, setUnfolded] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const sensors = useRowSensors()
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const toIndex = parts.findIndex((part) => part.id === over.id)
    if (toIndex >= 0) movePart(machine.id, String(active.id), toIndex)
  }
  return (
    <section className="hw-detail" aria-label={machine.name}>
      {back && (
        <Link
          className="hw-back"
          to="/lists/hardware"
          replace
          onClick={(event) => {
            // Opened from the list: the list is one step back, and going there leaves no second copy of it behind.
            if (!(history.state as { fromList?: boolean } | null)?.fromList) return
            event.preventDefault()
            history.back()
          }}
        >
          <Icon name="arrow-left" />
          hardware
        </Link>
      )}
      <h2>
        {renaming ? (
          <InlineEdit
            initial={machine.name}
            label="Hardware name"
            onCommit={(name) => {
              renameMachine(machine.id, name.slice(0, MAX_MACHINE_NAME).trim())
              setRenaming(false)
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <button type="button" className="hw-title" title="Rename" onClick={() => setRenaming(true)}>
            {machine.name}
          </button>
        )}
        {!renaming && (
          <button type="button" className="hw-fold" aria-expanded={unfolded} title={unfolded ? 'Fold the actions away' : 'Rename or delete this hardware'} onClick={() => setUnfolded(!unfolded)}>
            {unfolded ? 'done' : 'edit'}
          </button>
        )}
      </h2>

      <div className="list-actions hw-actions" hidden={!unfolded}>
        <button type="button" onClick={() => setRenaming(true)}>
          rename
        </button>
        {confirmingDelete ? (
          <span className="confirm">
            <span className="warn">delete this hardware{parts.length === 0 ? '' : parts.length === 1 ? ' and its 1 row' : ` and its ${parts.length} rows`}?</span>
            <button
              type="button"
              className="warn"
              onClick={() => {
                deleteMachine(machine.id)
                if ((history.state as { fromList?: boolean } | null)?.fromList) history.back()
                else navigate('/lists/hardware', { replace: true })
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
            delete hardware
          </button>
        )}
      </div>

      {parts.length === 0 && <p className="dim empty">No rows yet. Add one below, or paste rows copied from a spreadsheet.</p>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
        <SortableContext items={parts.map((part) => part.id)} strategy={verticalListSortingStrategy}>
          <ul className="hw-rows">
            {parts.map((part) => (
              <PartRow key={part.id} part={part} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <AddPart machineId={machine.id} count={parts.length} />
      <MachineNote machine={machine} />
    </section>
  )
}

/** One row of a machine: the part, dimmed, and its model. Pressing it opens both for editing, with the caret where it was pressed. */
function PartRow({ part }: { part: Part }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: part.id })
  const [editing, setEditing] = useState<'label' | 'model' | null>(null)
  const name = part.label || part.model
  return (
    <li ref={setNodeRef} className={isDragging ? 'hw-row dragging' : 'hw-row'} style={{ transform: CSS.Translate.toString(transform), transition }}>
      {editing ? (
        <PartEditor part={part} start={editing} onClose={() => setEditing(null)} />
      ) : (
        <button
          type="button"
          className="hw-part"
          aria-label={`Edit: ${part.label}${part.label && part.model ? ', ' : ''}${part.model}`}
          onClick={(event) => setEditing((event.target as HTMLElement).closest('.hw-label') ? 'label' : 'model')}
        >
          <span className="hw-label dim">{part.label}</span>
          <span className="hw-model">{part.model}</span>
        </button>
      )}
      <button type="button" className="handle dim" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder: ${name}`}>
        ::
      </button>
    </li>
  )
}

/**
 * A row's two fields, with the way to delete it beside them. Saved once focus leaves them, or on Enter;
 * Escape saves nothing. Leaving the screen saves too. A row emptied of both keeps what it had.
 */
function PartEditor({ part, start, onClose }: { part: Part; start: 'label' | 'model'; onClose: () => void }) {
  const [label, setLabel] = useState(part.label)
  const [model, setModel] = useState(part.model)
  const box = useRef<HTMLDivElement>(null)
  const del = useRef<HTMLButtonElement>(null)
  const settled = useRef(false)
  const write = () => {
    const row = { label: label.trim(), model: model.trim() }
    if ((row.label || row.model) && (row.label !== part.label || row.model !== part.model)) setPart(part.id, row)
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
    if (!box.current?.contains(to) && to !== del.current) save()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') drop()
    else if (event.key === 'Enter') {
      event.preventDefault()
      save()
    }
  }
  // The caret starts after the model, where an upgrade is written ("GTX970 > RTX 3060").
  const modelField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = modelField.current
    field?.setSelectionRange(field.value.length, field.value.length)
  }, [])
  return (
    <>
      <div className="hw-edit" ref={box} onBlur={onBlur} onKeyDown={onKeyDown}>
        <input
          className="edit hw-label"
          aria-label="Part"
          placeholder="part"
          list={LABELS}
          value={label}
          maxLength={MAX_LABEL}
          autoFocus={start === 'label'}
          autoComplete="off"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setLabel(event.currentTarget.value)}
        />
        {/* A model can be long, and is shown whole while it is changed: the field grows with it. It stays one line of text. */}
        <textarea
          ref={modelField}
          className="edit hw-model"
          aria-label="Model"
          placeholder="model"
          rows={1}
          value={model}
          maxLength={MAX_TEXT}
          autoFocus={start === 'model'}
          enterKeyHint="done"
          autoComplete="off"
          onChange={(event) => setModel(event.currentTarget.value.replace(/\s*[\r\n]+\s*/g, ' '))}
        />
      </div>
      {/* A press with the mouse does not take the focus, so it does not first save the edit. */}
      <button
        ref={del}
        type="button"
        className="del warn"
        onMouseDown={(event) => event.preventDefault()}
        onBlur={onBlur}
        onKeyDown={(event) => event.key === 'Escape' && drop()}
        onClick={() => {
          settled.current = true
          deletePart(part.id)
        }}
      >
        delete
      </button>
    </>
  )
}

/**
 * The two fields a row is added with. Enter adds it and puts the caret back in the first, so rows can be
 * typed one after another. Rows pasted from a spreadsheet, or several lines of any text, are added at once.
 */
function AddPart({ machineId, count }: { machineId: string; count: number }) {
  const [label, setLabel] = useState('')
  const [model, setModel] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const first = useRef<HTMLInputElement>(null)
  // A row added pushes these fields down, out of sight in a long machine: follow them.
  const added = useRef(false)
  useEffect(() => {
    if (!added.current) return
    added.current = false
    form.current?.scrollIntoView({ block: 'nearest' })
  }, [count])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const row = { label: label.trim(), model: model.trim() }
    if (!row.label && !row.model) return
    added.current = true
    addParts(machineId, [row])
    setLabel('')
    setModel('')
    first.current?.focus()
  }
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text/plain')
    if (!isSeveralLines(pasted) && !pasted.trim().includes('\t')) return
    const rows = pastedRows(pasted, MAX_LABEL, MAX_TEXT)
    if (rows.length === 0) return
    event.preventDefault()
    added.current = true
    addParts(machineId, rows)
  }
  return (
    <form className="add hw-add" ref={form} onSubmit={submit}>
      <Icon name="plus" className="mark dim" />
      <input
        ref={first}
        className="hw-label"
        aria-label="Part"
        placeholder="part"
        list={LABELS}
        value={label}
        maxLength={MAX_LABEL}
        enterKeyHint="next"
        autoComplete="off"
        onChange={(event) => setLabel(event.currentTarget.value)}
        onPaste={paste}
      />
      <input
        className="hw-model"
        aria-label="Model"
        placeholder="model"
        value={model}
        maxLength={MAX_TEXT}
        enterKeyHint="done"
        autoComplete="off"
        onChange={(event) => setModel(event.currentTarget.value)}
        onPaste={paste}
      />
      {/* Two fields do not send a form on Enter by themselves. */}
      <button type="submit" hidden />
    </form>
  )
}

/** Whatever does not fit a row. Saved when the field is left, or the screen is. */
function MachineNote({ machine }: { machine: Machine }) {
  const [note, setNote] = useState(machine.note)
  const field = useRef<HTMLTextAreaElement>(null)
  // A change made on another device shows here, unless this one is being written in.
  useEffect(() => {
    if (document.activeElement !== field.current) setNote(machine.note)
  }, [machine.note])
  const write = () => {
    const clean = note.trim()
    if (clean !== machine.note) setMachineNote(machine.id, clean)
  }
  const latest = useRef(write)
  latest.current = write
  useEffect(() => () => latest.current(), [])
  return (
    <textarea
      ref={field}
      className="hw-note"
      aria-label="Note"
      placeholder="add a note"
      rows={2}
      value={note}
      maxLength={MAX_TEXT}
      onChange={(event) => setNote(event.currentTarget.value)}
      onBlur={write}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setNote(machine.note)
          requestAnimationFrame(() => field.current?.blur())
        }
      }}
    />
  )
}
