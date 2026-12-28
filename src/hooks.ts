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

export type ServerStatus = { version: string; startedAt: string; boots: number; now: string }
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

const WRITES_KEY = 'void.localWrites'

/** A number kept only on this device. Raising it with no network proves local saving works. */
export function useLocalWrites(): [number, () => void] {
  const [count, setCount] = useState(() => Number(localStorage.getItem(WRITES_KEY) ?? 0))
  const add = useCallback(() => {
    const next = count + 1
    localStorage.setItem(WRITES_KEY, String(next))
    setCount(next)
  }, [count])
  return [count, add]
}
