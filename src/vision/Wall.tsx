import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Card } from './Cards.tsx'
import type { Item } from './item.ts'
import { moveItem } from './items.ts'
import { columnsFor, layOut, slotAt, type Slot } from './layout.ts'

/**
 * The wall: every item as a card, in columns (see layout.ts), and the gestures on a card.
 *
 * With a mouse, a card is dragged to another place, and the right button opens its menu.
 * With a finger, holding a card opens its menu; moving the finger after that, without lifting it,
 * closes the menu again and drags the card. A short touch that moves is the page being scrolled.
 *
 * While a card is dragged the others make room where it would land, and letting go puts it there.
 */

/** Where an item's menu was asked for: at a point by the mouse or keyboard, or by a held finger. */
export type MenuAsk = { id: string; x: number; y: number; touch: boolean }

type Props = {
  items: Item[]
  /** False while a filter hides part of the wall: a place among some of the items is not a place among all. */
  canDrag: boolean
  /** The item whose menu is open, which stands out while it is. */
  lifted: string | null
  onMenu: (ask: MenuAsk | null) => void
  onOpen: (item: Item) => void
}

/** The card being dragged, and the place among all the items where it would land. */
type Drag = { id: string; to: number }

type Gesture = {
  id: string
  el: HTMLElement
  touch: number | null
  phase: 'pressed' | 'held' | 'dragging'
  startX: number
  startY: number
  x: number
  y: number
  /** Where in the card it was taken hold of. */
  grabX: number
  grabY: number
  /** Where on the wall the pointer was when the cards last made room. */
  movedX: number
  movedY: number
  timer?: ReturnType<typeof setTimeout>
}

/** How long a finger rests on a card before its menu opens. Shorter than the phone's own long press. */
const HOLD_MS = 380
/** A finger that travels this far before then is scrolling. No more than the browser's own allowance, or it would start scrolling first. */
const SCROLL_SLACK = 8
/** How far a held finger, or a pressed mouse, travels before the card comes along. */
const DRAG_AFTER = { touch: 8, mouse: 4 }
/** The pointer travels this far between two rearrangements, so cards of unequal height cannot swap back and forth under it. */
const SETTLE = 12
/** Dragging this close to the top or bottom edge scrolls the wall. */
const EDGE = 72
const ESTIMATE = 160

function moved<T>(list: T[], from: number, to: number): T[] {
  const out = list.slice()
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}

export const Wall = memo(function Wall({ items, canDrag, lifted, onMenu, onOpen }: Props) {
  const wall = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const [width, setWidth] = useState(0)
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [drag, setDragState] = useState<Drag | null>(null)
  const dragNow = useRef<Drag | null>(null)
  /** Where the dragged card is, on the wall. Written straight to the page as the pointer moves. */
  const dragAt = useRef({ x: 0, y: 0 })
  /** Cards glide to a new place only once the wall has been laid out a first time. */
  const [settled, setSettled] = useState(false)

  const gap = width < 600 ? 8 : 12
  const { count, width: columnWidth } = columnsFor(width, gap)
  // Where the dragged card is now is looked up each time: the wall can change under a drag, when an upload lands or another device adds something.
  const order = useMemo(() => {
    const from = drag ? items.findIndex((item) => item.id === drag.id) : -1
    return drag && from >= 0 ? moved(items, from, Math.min(drag.to, items.length - 1)) : items
  }, [items, drag])
  const { slots, height } = useMemo(
    () => layOut(order.map((item) => heights.get(item.id) ?? ESTIMATE), count, columnWidth, gap),
    [order, heights, count, columnWidth, gap],
  )
  const slotOf = useMemo(() => new Map(order.map((item, index) => [item.id, slots[index]!])), [order, slots])

  const measure = useCallback(() => {
    setHeights((before) => {
      let next: Map<string, number> | null = null
      for (const [id, el] of cards.current) {
        const tall = el.offsetHeight
        if (before.get(id) !== tall) (next ??= new Map(before)).set(id, tall)
      }
      for (const id of before.keys()) if (!cards.current.has(id)) (next ??= new Map(before)).delete(id)
      return next ?? before
    })
  }, [])

  const sizes = useRef<ResizeObserver | null>(null)
  if (!sizes.current && typeof ResizeObserver !== 'undefined') sizes.current = new ResizeObserver(() => measure())
  useEffect(() => () => sizes.current?.disconnect(), [])
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const cardRef = (id: string) => {
    let ref = refs.current.get(id)
    if (!ref) {
      ref = (el) => {
        const before = cards.current.get(id)
        if (before && before !== el) sizes.current?.unobserve(before)
        if (el) {
          cards.current.set(id, el)
          sizes.current?.observe(el)
        } else {
          cards.current.delete(id)
          refs.current.delete(id)
        }
      }
      refs.current.set(id, ref)
    }
    return ref
  }

  useLayoutEffect(() => {
    const el = wall.current!
    const read = () => setWidth(el.clientWidth)
    read()
    const watcher = new ResizeObserver(read)
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [])
  // Before the wall is painted, so a card is never seen at a guessed place.
  useLayoutEffect(measure, [measure, items, columnWidth])
  useEffect(() => {
    if (width === 0 || settled) return
    const frame = requestAnimationFrame(() => setSettled(true))
    return () => cancelAnimationFrame(frame)
  }, [width, settled])

  // The dragged card was deleted on another device: there is nothing left to drop.
  const dragGone = drag !== null && !items.some((item) => item.id === drag.id)
  useEffect(() => {
    if (!dragGone) return
    dragNow.current = null
    setDragState(null)
  }, [dragGone])

  // What the gestures need of the latest render. They are bound once.
  const latest = useRef({ items, canDrag, slots, columnWidth, onMenu })
  latest.current = { items, canDrag, slots, columnWidth, onMenu }

  useEffect(() => {
    const el = wall.current!
    let gesture: Gesture | null = null
    let frame = 0
    let swallowClick = false
    let lastTouch = 0

    const setDrag = (next: Drag | null) => {
      dragNow.current = next
      setDragState(next)
    }
    const cardOf = (target: EventTarget | null, evenControls = false) => {
      if (!(target instanceof Element) || (!evenControls && target.closest('[data-nodrag]'))) return null
      return target.closest<HTMLElement>('[data-id]')
    }
    const begin = (card: HTMLElement, x: number, y: number, touch: number | null): Gesture => ({
      id: card.dataset.id!,
      el: card,
      touch,
      phase: 'pressed',
      startX: x,
      startY: y,
      x,
      y,
      grabX: 0,
      grabY: 0,
      movedX: 0,
      movedY: 0,
    })
    /** Above 768px the page itself does not scroll, its main part does (see styles.css). */
    const scroller = (): HTMLElement => {
      const main = el.closest('main')
      return main && getComputedStyle(main).overflowY === 'auto' ? main : (document.scrollingElement as HTMLElement)
    }

    /** Puts the dragged card under the pointer, and has the others make room where it now is. */
    const follow = () => {
      const current = dragNow.current
      if (!gesture || gesture.phase !== 'dragging' || !current) return
      const box = el.getBoundingClientRect()
      const [x, y] = [gesture.x - box.left, gesture.y - box.top]
      dragAt.current = { x: x - gesture.grabX, y: y - gesture.grabY }
      gesture.el.style.transform = `translate3d(${dragAt.current.x}px, ${dragAt.current.y}px, 0)`
      if (Math.hypot(x - gesture.movedX, y - gesture.movedY) < SETTLE) return
      const to = slotAt(latest.current.slots, latest.current.columnWidth, x, y)
      if (to < 0 || to === current.to) return
      gesture.movedX = x
      gesture.movedY = y
      setDrag({ ...current, to })
    }

    const scrollNearEdges = () => {
      frame = 0
      if (!gesture || gesture.phase !== 'dragging') return
      const pane = scroller()
      const whole = pane === document.scrollingElement
      const top = whole ? 0 : pane.getBoundingClientRect().top
      const bottom = whole ? innerHeight : pane.getBoundingClientRect().bottom
      const by = gesture.y < top + EDGE ? -(top + EDGE - gesture.y) / 5 : gesture.y > bottom - EDGE ? (gesture.y - (bottom - EDGE)) / 5 : 0
      if (by !== 0) {
        const before = pane.scrollTop
        pane.scrollTop += Math.max(-18, Math.min(18, by))
        if (pane.scrollTop !== before) follow()
      }
      frame = requestAnimationFrame(scrollNearEdges)
    }

    const startDrag = (): boolean => {
      if (!gesture) return false
      const from = latest.current.items.findIndex((item) => item.id === gesture!.id)
      if (!latest.current.canDrag || from < 0 || latest.current.items.length < 2) return false
      const box = el.getBoundingClientRect()
      const card = gesture.el.getBoundingClientRect()
      gesture.phase = 'dragging'
      gesture.grabX = gesture.startX - card.left
      gesture.grabY = gesture.startY - card.top
      gesture.movedX = gesture.x - box.left
      gesture.movedY = gesture.y - box.top
      dragAt.current = { x: gesture.x - box.left - gesture.grabX, y: gesture.y - box.top - gesture.grabY }
      document.documentElement.classList.add('v-dragging')
      setDrag({ id: gesture.id, to: from })
      frame = requestAnimationFrame(scrollNearEdges)
      return true
    }

    const end = (drop: boolean) => {
      cancelAnimationFrame(frame)
      frame = 0
      if (gesture?.timer) clearTimeout(gesture.timer)
      const current = dragNow.current
      if (current) {
        // Letting go of the mouse over a card is not a press on it.
        swallowClick = gesture?.touch === null
        setTimeout(() => (swallowClick = false), 60)
        setDrag(null)
        if (drop) moveItem(current.id, current.to)
      }
      gesture = null
      document.documentElement.classList.remove('v-dragging')
      removeEventListener('pointermove', onPointerMove)
      removeEventListener('pointerup', onPointerUp)
      removeEventListener('pointercancel', onPointerCancel)
      removeEventListener('keydown', onKeyDown, true)
    }

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !dragNow.current) return
      event.preventDefault()
      event.stopPropagation()
      end(false)
    }

    // ---- the mouse (and a pen) ----
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.button !== 0) return
      // A press whose release was never heard of (the button let go outside the window) is over by now.
      if (gesture?.touch === null) end(false)
      if (gesture) return
      const card = cardOf(event.target)
      if (!card) return
      gesture = begin(card, event.clientX, event.clientY, null)
      addEventListener('pointermove', onPointerMove)
      addEventListener('pointerup', onPointerUp)
      addEventListener('pointercancel', onPointerCancel)
      addEventListener('keydown', onKeyDown, true)
    }
    const onPointerMove = (event: PointerEvent) => {
      if (!gesture || gesture.touch !== null) return
      // The button was let go where the page could not see it.
      if (event.buttons === 0) return end(false)
      gesture.x = event.clientX
      gesture.y = event.clientY
      if (gesture.phase === 'pressed') {
        if (Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < DRAG_AFTER.mouse) return
        if (!startDrag()) return end(false)
      }
      follow()
    }
    const onPointerUp = () => end(true)
    const onPointerCancel = () => end(false)

    // ---- a finger ----
    const touchOf = (event: TouchEvent) => [...event.changedTouches].find((touch) => touch.identifier === gesture?.touch)
    const onTouchStart = (event: TouchEvent) => {
      lastTouch = Date.now()
      // A hold whose end was never heard of (its card left the page under the finger) is over by now.
      if (gesture && gesture.touch !== null && ![...event.touches].some((touch) => touch.identifier === gesture!.touch)) end(false)
      if (gesture) {
        // A second finger: this is no longer a hold. A drag under way goes on with the first.
        if (gesture.touch !== null && gesture.phase === 'pressed') end(false)
        return
      }
      const touch = event.touches[0]
      const card = event.touches.length === 1 && touch ? cardOf(event.target) : null
      if (!card || !touch) return
      gesture = begin(card, touch.clientX, touch.clientY, touch.identifier)
      gesture.timer = setTimeout(() => {
        if (!gesture || gesture.phase !== 'pressed') return
        gesture.phase = 'held'
        // A short buzz where the device has one. The browser refuses it before the first tap on the page.
        if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8)
        latest.current.onMenu({ id: gesture.id, x: gesture.x, y: gesture.y, touch: true })
      }, HOLD_MS)
      addEventListener('keydown', onKeyDown, true)
    }
    const onTouchMove = (event: TouchEvent) => {
      const touch = gesture && gesture.touch !== null ? touchOf(event) : undefined
      if (!gesture || !touch) return
      gesture.x = touch.clientX
      gesture.y = touch.clientY
      const far = Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY)
      if (gesture.phase === 'pressed') {
        if (far > SCROLL_SLACK) end(false)
        return
      }
      // From here on the finger moves the card, not the page. If the browser has begun to scroll all the
      // same, which it does not let a page stop, the hold is over; its menu stays.
      if (event.cancelable) event.preventDefault()
      else if (gesture.phase === 'held') return end(false)
      if (gesture.phase === 'held') {
        if (far < DRAG_AFTER.touch || !latest.current.canDrag) return
        latest.current.onMenu(null)
        if (!startDrag()) return
      }
      follow()
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (!gesture || gesture.touch === null || !touchOf(event)) return
      // After a hold, lifting the finger is not a tap on the card, nor on what the menu put under it.
      if (gesture.phase !== 'pressed' && event.cancelable) event.preventDefault()
      end(true)
    }
    const onTouchCancel = (event: TouchEvent) => {
      if (gesture && gesture.touch !== null && touchOf(event)) end(false)
    }

    // The browser's own menu never shows on a card. With a finger, the hold above has opened ours already.
    const onContextMenu = (event: MouseEvent) => {
      const card = cardOf(event.target, true)
      if (!card) return
      event.preventDefault()
      const byTouch = (event as PointerEvent).pointerType === 'touch' || Date.now() - lastTouch < 1500
      if (byTouch || dragNow.current) return
      // Asked for from the keyboard, there is no pointer: the menu opens at the card.
      const box = card.getBoundingClientRect()
      const fromKeys = event.clientX === 0 && event.clientY === 0
      latest.current.onMenu({ id: card.dataset.id!, x: fromKeys ? box.left + 24 : event.clientX, y: fromKeys ? box.top + 24 : event.clientY, touch: false })
    }
    const onClick = (event: MouseEvent) => {
      if (!swallowClick) return
      swallowClick = false
      event.preventDefault()
      event.stopPropagation()
    }
    const onDragStart = (event: Event) => event.preventDefault()

    el.addEventListener('pointerdown', onPointerDown)
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: false })
    el.addEventListener('touchcancel', onTouchCancel)
    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('click', onClick, true)
    el.addEventListener('dragstart', onDragStart)
    return () => {
      end(false)
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('click', onClick, true)
      el.removeEventListener('dragstart', onDragStart)
    }
  }, [])

  /** Alt with an arrow moves the card that has the focus one place earlier or later. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!event.altKey || !canDrag || !event.key.startsWith('Arrow')) return
    const id = (event.target as Element).closest<HTMLElement>('[data-id]')?.dataset.id
    const index = items.findIndex((item) => item.id === id)
    if (!id || index < 0) return
    event.preventDefault()
    const to = index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= items.length) return
    moveItem(id, to)
    // Moving a card within the page takes the focus off it; it gets it back.
    requestAnimationFrame(() => cards.current.get(id)?.querySelector<HTMLElement>('.v-face, .v-face button')?.focus())
  }

  return (
    <div ref={wall} className={settled ? 'wall settled' : 'wall'} style={{ height }} onKeyDown={onKeyDown}>
      {width > 0 &&
        items.map((item) => {
          const slot: Slot | undefined = slotOf.get(item.id)
          const dragged = drag?.id === item.id
          const at = dragged ? dragAt.current : (slot ?? { x: 0, y: 0 })
          return (
            <div
              key={item.id}
              ref={cardRef(item.id)}
              data-id={item.id}
              className={dragged ? 'v-card dragged' : lifted === item.id ? 'v-card lifted' : 'v-card'}
              style={{ width: columnWidth, transform: `translate3d(${at.x}px, ${at.y}px, 0)` }}
            >
              <Card item={item} onOpen={onOpen} />
            </div>
          )
        })}
    </div>
  )
})
