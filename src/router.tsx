import { useMemo, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react'

/** A very small router: the address bar is the state, and links change it without a reload. */

const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  addEventListener('popstate', listener)
  return () => {
    listeners.delete(listener)
    removeEventListener('popstate', listener)
  }
}

/** The path of the current address, without the part after "?". */
export function usePath(): string {
  return useSyncExternalStore(subscribe, () => location.pathname)
}

/** The "?name=value" part of the current address. */
export function useQuery(): URLSearchParams {
  const search = useSyncExternalStore(subscribe, () => location.search)
  return useMemo(() => new URLSearchParams(search), [search])
}

export type NavigateOptions = {
  /** Change the address without adding a step to the back button's history. */
  replace?: boolean
  /** A note kept with this step of history, readable later as history.state. */
  state?: unknown
}

export function navigate(to: string, options: NavigateOptions = {}): void {
  if (to === location.pathname + location.search) return
  const from = location.pathname
  if (options.replace) history.replaceState(options.state ?? history.state, '', to)
  else history.pushState(options.state ?? null, '', to)
  notify()
  // A different screen starts at its top. (Going back is left to the browser, which restores the old position.)
  if (location.pathname !== from) scrollTo(0, 0)
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & NavigateOptions & { to: string }

export function Link({ to, replace, state, onClick, ...rest }: LinkProps) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event)
        // Leave modified clicks alone so "open in new tab" still works.
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(to, { replace, state })
      }}
    />
  )
}
