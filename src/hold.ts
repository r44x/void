import { useEffect, useRef, type MouseEvent, type PointerEvent, type SyntheticEvent } from 'react'

/** How long a finger rests on an item before its menu opens. */
const HOLD = 450
/** A finger that has moved this far is scrolling, not holding. */
const HOLD_SLACK = 10

/**
 * A finger held on an item of a list asks for its menu. The handlers go on the list, not on each item:
 * `under` says which item, if any, a touch is on. The browser's own long-press (the link menu, or
 * dragging the link away) is turned off for fingers only: a mouse keeps its right-click menu.
 */
export function useHeld<T>(under: (target: EventTarget) => T | null, onHeld: (item: T) => void) {
  const hold = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const finger = useRef(false)
  const held = useRef(false)
  const letGo = () => {
    if (hold.current) clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => letGo, [])
  const open = (item: T) => {
    letGo()
    if (held.current) return
    held.current = true
    // A short buzz where the device has one. The browser refuses it before the first tap on the page, so it is not asked then.
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8)
    onHeld(item)
  }
  return {
    onPointerDown(event: PointerEvent) {
      letGo()
      held.current = false
      finger.current = event.pointerType !== 'mouse'
      const item = finger.current && event.isPrimary ? under(event.target) : null
      if (item !== null) hold.current = { x: event.clientX, y: event.clientY, timer: setTimeout(() => open(item), HOLD) }
    },
    onPointerMove(event: PointerEvent) {
      const start = hold.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > HOLD_SLACK) letGo()
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
    // Where the browser has a long-press of its own, this is how it announces it.
    onContextMenu(event: MouseEvent) {
      const item = finger.current ? under(event.target) : null
      if (item === null) return
      event.preventDefault()
      open(item)
    },
    onDragStart(event: SyntheticEvent) {
      if (finger.current) event.preventDefault()
    },
    // Lifting the finger afterwards must not open the item as well.
    onClickCapture(event: MouseEvent) {
      const afterHold = held.current && event.detail !== 0
      held.current = false
      if (!afterHold) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}
