import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

function subscribeOnline(listener: () => void) {
  addEventListener('online', listener)
  addEventListener('offline', listener)
  return () => {
    removeEventListener('online', listener)
    removeEventListener('offline', listener)
  }
}

/** The browser's own view of the network. It can say "online" while the server is out of reach. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine)
}

export type ServerStatus = {
  version: string
  startedAt: string
  boots: number
  now: string
  feeds?: number
  articles?: number
  /** False when the server cannot shrink pictures and serves them at their original size. */
  resizing?: boolean
  lastBackupAt?: string | null
  /** The files of the Vision wall: how many the server keeps, and the room they take with their small pictures. */
  vision?: { files: number; bytes: number }
}
export type ServerCheck = {
  /** null until the first check finishes. */
  reachable: boolean | null
  /** Last answer the server gave, kept on the device so it still shows offline. */
  last: ServerStatus | null
  /** When the server last answered, as an ISO time. */
  lastReachedAt: string | null
}

const STATUS_KEY = 'void.serverStatus'
const CHECK_EVERY_MS = 30_000

function readStored(): Pick<ServerCheck, 'last' | 'lastReachedAt'> {
  try {
    const raw = localStorage.getItem(STATUS_KEY)
    if (raw) return JSON.parse(raw) as Pick<ServerCheck, 'last' | 'lastReachedAt'>
  } catch {
    // Unreadable storage is the same as nothing stored.
  }
  return { last: null, lastReachedAt: null }
}

export function useServerCheck(): ServerCheck {
  const [check, setCheck] = useState<ServerCheck>(() => ({ reachable: null, ...readStored() }))

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        const res = await fetch('/api/status', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
        if (!res.ok) throw new Error(`status ${res.status}`)
        const stored = { last: (await res.json()) as ServerStatus, lastReachedAt: new Date().toISOString() }
        localStorage.setItem(STATUS_KEY, JSON.stringify(stored))
        if (!cancelled) setCheck({ reachable: true, ...stored })
      } catch {
        if (!cancelled) setCheck((prev) => ({ ...prev, reachable: false }))
      }
    }
    const runIfVisible = () => {
      if (document.visibilityState === 'visible') void run()
    }
    void run()
    const timer = setInterval(runIfVisible, CHECK_EVERY_MS)
    addEventListener('online', run)
    addEventListener('offline', run)
    document.addEventListener('visibilitychange', runIfVisible)
    return () => {
      cancelled = true
      clearInterval(timer)
      removeEventListener('online', run)
      removeEventListener('offline', run)
      document.removeEventListener('visibilitychange', runIfVisible)
    }
  }, [])

  return check
}

export type Install = { installed: boolean; canPrompt: boolean; prompt: () => void }

export function useInstall(): Install {
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches)
  const [event, setEvent] = useState<BeforeInstallPromptEvent | null>(null)

  useEffect(() => {
    const onPrompt = (e: BeforeInstallPromptEvent) => {
      e.preventDefault()
      setEvent(e)
    }
    const onInstalled = () => {
      setInstalled(true)
      setEvent(null)
    }
    addEventListener('beforeinstallprompt', onPrompt)
    addEventListener('appinstalled', onInstalled)
    return () => {
      removeEventListener('beforeinstallprompt', onPrompt)
      removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  const prompt = useCallback(() => {
    void event?.prompt()
  }, [event])

  return { installed, canPrompt: event !== null, prompt }
}

/** Whether a CSS media query matches right now, for layouts that differ in more than style. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = matchMedia(query)
      media.addEventListener('change', listener)
      return () => media.removeEventListener('change', listener)
    },
    () => matchMedia(query).matches,
  )
}

/** The current time, refreshed every so often so that "12m ago" stays true. */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, everyMs)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [everyMs])
  return now
}

/** The current time for a clock that shows minutes: it changes as each minute begins. */
export function useMinute(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      setNow(Date.now())
      // A little past the minute, so a timer that fires early cannot show the old one again.
      timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50)
    }
    const wake = () => {
      clearTimeout(timer)
      tick()
    }
    tick()
    document.addEventListener('visibilitychange', wake)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [])
  return now
}

/** A choice remembered on this device between visits. */
export function useStoredChoice<T extends string>(key: string, choices: readonly T[], fallback: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key) as T | null
      return stored !== null && choices.includes(stored) ? stored : fallback
    } catch {
      return fallback
    }
  })
  const choose = useCallback(
    (next: T) => {
      setValue(next)
      try {
        localStorage.setItem(key, next)
      } catch {
        // Storage is full or switched off: the choice holds until the page is closed.
      }
    },
    [key],
  )
  return [value, choose]
}
