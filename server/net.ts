import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Agent, fetch as pinnedFetch } from 'undici'

/**
 * Outbound HTTP. Everything the server downloads goes through open(), usually by way of get(),
 * which caps the size and time of a download and, for addresses that come from feed or page
 * content rather than from the user, refuses to talk to machines on the home network.
 */

/** The two things get() needs from the outside world. Tests swap them for fakes. */
export type Net = {
  /** Fetches a URL by connecting to one of `addresses`, which get() has already looked up and checked. */
  fetch: (url: string, init: RequestInit, addresses: string[]) => Promise<Response>
  lookup: (host: string) => Promise<string[]>
}

type LookupCallback = (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void

/** How long a connection to a site is kept for the next request to it. */
const AGENT_IDLE_MS = 30_000
const agents = new Map<string, { agent: Agent; timer?: ReturnType<typeof setTimeout> }>()

/**
 * The connections to one site at the addresses that were checked for it. They are kept open for a
 * short while, so a feed, its articles' pages and their pictures do not each start from nothing.
 * A name that later answers with other addresses gets connections of its own, checked afresh.
 */
function agentFor(url: string, addresses: string[]): Agent {
  const key = `${new URL(url).origin} ${addresses.join(',')}`
  let entry = agents.get(key)
  if (!entry) {
    const entries = addresses.map((address) => ({ address, family: isIP(address) }))
    entry = {
      agent: new Agent({
        connections: 4,
        connect: {
          lookup: (_host: string, options: { all?: boolean }, callback: LookupCallback) =>
            options.all ? callback(null, entries) : callback(null, entries[0]!.address, entries[0]!.family),
        },
      }),
    }
    agents.set(key, entry)
  }
  const { agent } = entry
  clearTimeout(entry.timer)
  entry.timer = setTimeout(() => {
    agents.delete(key)
    // Lets an answer in progress finish, then closes the connections.
    void agent.close().catch(() => {})
  }, AGENT_IDLE_MS)
  entry.timer.unref()
  return agent
}

export const realNet: Net = {
  // The connection goes to the addresses that were checked, never to a second lookup of the name.
  // Otherwise a name could answer with a public address for the check and a home-network one for the fetch.
  async fetch(url, init, addresses) {
    return (await pinnedFetch(url, { ...init, dispatcher: agentFor(url, addresses) } as Parameters<typeof pinnedFetch>[1])) as unknown as Response
  },
  lookup: async (host) => (await dnsLookup(host, { all: true })).map((entry) => entry.address),
}

/** A download that failed for a reason worth showing to the user. */
export class FetchError extends Error {
  /** True when the same request may well work later: the site did not answer, or was too busy. */
  temporary: boolean
  constructor(message: string, temporary = false) {
    super(message)
    this.temporary = temporary
  }
}

export type GetOptions = {
  maxBytes: number
  timeoutMs?: number
  headers?: Record<string, string>
  /**
   * True only for an address the user gave. Such an address may be on the home network, and
   * may redirect within it. Nothing else may: feed content must never reach the home network,
   * and neither may a public address that redirects to a private one.
   */
  allowPrivate?: boolean
  /** Text after which nothing more is needed (matched without regard to case): the download stops there. */
  until?: string
}

type Answer = {
  status: number
  url: string
  headers: Headers
  /** True when the answer came from a machine on the home network. */
  private: boolean
  /** Where the address has moved for good: set when every redirect on the way said it was permanent. */
  movedTo: string | null
}

export type GetResult = Answer & { body: Uint8Array }

/** An answer whose body has not been read yet. Whoever opened it reads the body or cancels it. */
export type Opened = Answer & {
  body: ReadableStream<Uint8Array> | null
  /** Replaces the time limit: the rest of the download gets this long from now. */
  allow(ms: number): void
  /** Stops the download and its clock. Safe to call more than once, and after the body was read. */
  cancel(): void
  /** Turns whatever went wrong while reading the body into a FetchError. */
  explain(error: unknown): FetchError
}

const USER_AGENT = 'VOID/1 (personal feed reader)'
const MAX_REDIRECTS = 5

export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number]
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    )
  }
  const lower = address.toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
  if (mapped) return isPrivateAddress(mapped[1]!)
  return lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith('::ffff:')
}

/** The addresses a host name stands for. */
async function resolve(net: Net, url: URL): Promise<string[]> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : await net.lookup(host).catch(() => [])
  if (addresses.length === 0) throw new FetchError(`cannot find ${url.hostname}`, true)
  return addresses
}

async function readCapped(stream: ReadableStream<Uint8Array> | null, maxBytes: number, until?: string): Promise<Uint8Array> {
  if (!stream) return new Uint8Array()
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  const marker = until?.toLowerCase()
  const latin1 = new TextDecoder('latin1')
  // The end of the text so far, in case the marker is split between two pieces.
  let tail = ''
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new FetchError('the download is too large')
    }
    chunks.push(value)
    if (marker) {
      const text = tail + latin1.decode(value).toLowerCase()
      if (text.includes(marker)) {
        await reader.cancel()
        break
      }
      tail = marker.length > 1 ? text.slice(1 - marker.length) : ''
    }
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

/** Asks for a URL, following redirects by hand so every hop is checked, and stops once the answer's headers are in. */
export async function open(net: Net, address: string, options: Omit<GetOptions, 'maxBytes' | 'until'>): Promise<Opened> {
  const stop = new AbortController()
  const { signal } = stop
  let timer: ReturnType<typeof setTimeout> | undefined
  const allow = (ms: number) => {
    clearTimeout(timer)
    timer = setTimeout(() => stop.abort(new DOMException('took too long', 'TimeoutError')), ms)
    timer.unref?.()
  }
  const cancel = () => {
    clearTimeout(timer)
    stop.abort(new DOMException('cancelled', 'AbortError'))
  }
  allow(options.timeoutMs ?? 20_000)
  let url: URL
  try {
    url = new URL(address)
  } catch {
    clearTimeout(timer)
    throw new FetchError('that is not a web address')
  }
  const explain = (error: unknown): FetchError => {
    if (error instanceof FetchError) return error
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') return new FetchError(`${url.hostname} took too long to answer`, true)
    return new FetchError(`could not reach ${url.hostname}`, true)
  }
  try {
    let privateAllowed = options.allowPrivate === true
    let moved = false
    let forGood = true
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchError('only http and https addresses work')
      const addresses = await resolve(net, url)
      const isPrivate = addresses.some(isPrivateAddress)
      if (isPrivate && !privateAllowed) throw new FetchError(`${url.hostname} is on a private network`)
      // A public address the user gave must not lead into the home network by redirecting.
      if (!isPrivate) privateAllowed = false
      const res = await net.fetch(
        url.href,
        { redirect: 'manual', signal, headers: { 'user-agent': USER_AGENT, accept: '*/*', ...options.headers } },
        addresses,
      )
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && res.status !== 304 && location) {
        await res.body?.cancel()
        url = new URL(location, url)
        moved = true
        if (res.status !== 301 && res.status !== 308) forGood = false
        continue
      }
      return {
        status: res.status,
        url: url.href,
        headers: res.headers,
        body: res.body as ReadableStream<Uint8Array> | null,
        private: isPrivate,
        movedTo: moved && forGood ? url.href : null,
        allow,
        cancel,
        explain,
      }
    }
    throw new FetchError('too many redirects')
  } catch (error) {
    clearTimeout(timer)
    throw explain(error)
  }
}

/** Downloads a URL into memory, up to a size. */
export async function get(net: Net, address: string, options: GetOptions): Promise<GetResult> {
  const { body: stream, allow: _allow, cancel, explain, ...answer } = await open(net, address, options)
  try {
    return { ...answer, body: await readCapped(stream, options.maxBytes, options.until) }
  } catch (error) {
    throw explain(error)
  } finally {
    cancel()
  }
}

/** Turns downloaded bytes into text, honouring the charset in the header or the XML declaration. */
export function decodeText(body: Uint8Array, contentType: string | null): string {
  const head = new TextDecoder('latin1').decode(body.subarray(0, 300))
  const charset =
    /charset\s*=\s*"?([\w-]+)/i.exec(contentType ?? '')?.[1] ??
    /<\?xml[^>]*encoding\s*=\s*["']([\w-]+)/i.exec(head)?.[1] ??
    /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ??
    'utf-8'
  try {
    return new TextDecoder(charset).decode(body)
  } catch {
    return new TextDecoder('utf-8').decode(body)
  }
}
