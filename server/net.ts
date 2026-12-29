import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Agent, fetch as pinnedFetch } from 'undici'

/**
 * Outbound HTTP for the feed reader. Everything the server downloads goes through get(),
 * which caps the size and time of a download and, for addresses that come from feed
 * content rather than from the user, refuses to talk to machines on the home network.
 */

/** The two things get() needs from the outside world. Tests swap them for fakes. */
export type Net = {
  /** Fetches a URL by connecting to one of `addresses`, which get() has already looked up and checked. */
  fetch: (url: string, init: RequestInit, addresses: string[]) => Promise<Response>
  lookup: (host: string) => Promise<string[]>
}

type LookupCallback = (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void

export const realNet: Net = {
  // The connection goes to the addresses that were checked, never to a second lookup of the name.
  // Otherwise a name could answer with a public address for the check and a home-network one for the fetch.
  async fetch(url, init, addresses) {
    const entries = addresses.map((address) => ({ address, family: isIP(address) }))
    const agent = new Agent({
      connect: {
        lookup: (_host: string, options: { all?: boolean }, callback: LookupCallback) =>
          options.all ? callback(null, entries) : callback(null, entries[0]!.address, entries[0]!.family),
      },
    })
    try {
      return (await pinnedFetch(url, { ...init, dispatcher: agent } as Parameters<typeof pinnedFetch>[1])) as unknown as Response
    } finally {
      // Lets the answer in progress finish, then closes the connection.
      void agent.close().catch(() => {})
    }
  },
  lookup: async (host) => (await dnsLookup(host, { all: true })).map((entry) => entry.address),
}

/** A download that failed for a reason worth showing to the user. */
export class FetchError extends Error {}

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
}

export type GetResult = {
  status: number
  url: string
  headers: Headers
  body: Uint8Array
  /** True when the answer came from a machine on the home network. */
  private: boolean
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
  if (addresses.length === 0) throw new FetchError(`cannot find ${url.hostname}`)
  return addresses
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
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
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

/** Downloads a URL, following redirects by hand so every hop is checked. */
export async function get(net: Net, address: string, options: GetOptions): Promise<GetResult> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 20_000)
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new FetchError('that is not a web address')
  }
  try {
    let privateAllowed = options.allowPrivate === true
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
        continue
      }
      return { status: res.status, url: url.href, headers: res.headers, body: await readCapped(res, options.maxBytes), private: isPrivate }
    }
    throw new FetchError('too many redirects')
  } catch (error) {
    if (error instanceof FetchError) throw error
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') throw new FetchError(`${url.hostname} took too long to answer`)
    throw new FetchError(`could not reach ${url.hostname}`)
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
