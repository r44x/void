import type { AnyNode, Element } from 'domhandler'
import { DomUtils, parseDocument } from 'htmlparser2'

/**
 * Reads RSS 2.0, RSS 1.0 (RDF) and Atom into one shape.
 * Only what VOID shows is kept: who, when, a link, the body, and a picture if the feed names one.
 */

export type ParsedItem = {
  /** Identifies the article within its feed across fetches. */
  guid: string
  url: string | null
  title: string
  author: string | null
  /** Milliseconds since 1970, or null when the feed gives no usable date. */
  publishedAt: number | null
  /** The body as untrusted HTML. It must be sanitised before it is stored or shown. */
  html: string
  /** A picture the feed attaches to the item (not one found inside the body). */
  image: string | null
}

export type ParsedFeed = {
  title: string
  siteUrl: string | null
  items: ParsedItem[]
  /** How long the feed itself asks readers to leave between visits, in milliseconds, or null if it does not say. */
  everyMs: number | null
}

const isElement = (node: AnyNode): node is Element => node.type === 'tag'
const kids = (el: Element, name: string): Element[] => el.children.filter((n): n is Element => isElement(n) && n.name === name)
const kid = (el: Element, ...names: string[]): Element | undefined => {
  for (const name of names) {
    const found = el.children.find((n): n is Element => isElement(n) && n.name === name)
    if (found) return found
  }
  return undefined
}
const text = (el: Element | undefined): string => (el ? DomUtils.textContent(el).trim() : '')

/** Titles and names sometimes carry markup or doubly-escaped entities. This leaves plain text. */
export function plainText(html: string): string {
  if (!/[<&]/.test(html)) return html.replace(/\s+/g, ' ').trim()
  return DomUtils.textContent(parseDocument(html)).replace(/\s+/g, ' ').trim()
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function absolute(href: string | undefined, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href.trim(), base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

function parseDate(value: string): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

const IMAGE_FILE = /\.(jpe?g|png|webp|gif|avif)(\?|$)/i

/** media:thumbnail, media:content, an image enclosure or itunes:image, in that order. */
function attachedImage(item: Element, base: string): string | null {
  const scopes = [item, ...kids(item, 'media:group')]
  for (const scope of scopes) {
    const thumb = kid(scope, 'media:thumbnail')?.attribs.url
    if (thumb) return absolute(thumb, base)
  }
  for (const scope of scopes) {
    for (const media of kids(scope, 'media:content')) {
      const { url, medium, type } = media.attribs
      if (url && (medium === 'image' || type?.startsWith('image/') || (!medium && !type && IMAGE_FILE.test(url)))) {
        return absolute(url, base)
      }
      const nested = kid(media, 'media:thumbnail')?.attribs.url
      if (nested) return absolute(nested, base)
    }
  }
  for (const enclosure of kids(item, 'enclosure')) {
    if (enclosure.attribs.url && enclosure.attribs.type?.startsWith('image/')) return absolute(enclosure.attribs.url, base)
  }
  for (const link of kids(item, 'link')) {
    if (link.attribs.rel === 'enclosure' && link.attribs.type?.startsWith('image/')) return absolute(link.attribs.href, base)
  }
  return absolute(kid(item, 'itunes:image')?.attribs.href, base)
}

function finishItem(fields: Omit<ParsedItem, 'guid'> & { id: string }): ParsedItem | null {
  const { id, ...item } = fields
  if (!item.title && !item.html) return null
  const guid = (id || item.url || `${item.title}|${item.publishedAt ?? ''}`).slice(0, 500)
  return { ...item, guid, title: item.title || '(untitled)' }
}

function rssItem(item: Element, base: string): ParsedItem | null {
  const guidEl = kid(item, 'guid')
  const link = absolute(text(kid(item, 'link')), base) ?? (guidEl && guidEl.attribs.isPermaLink !== 'false' ? absolute(text(guidEl), base) : null)
  return finishItem({
    id: text(guidEl),
    url: link,
    title: plainText(text(kid(item, 'title'))),
    author: plainText(text(kid(item, 'dc:creator', 'author'))) || null,
    publishedAt: parseDate(text(kid(item, 'pubDate', 'dc:date', 'date'))),
    html: text(kid(item, 'content:encoded')) || text(kid(item, 'description')),
    image: attachedImage(item, link ?? base),
  })
}

/** Atom text constructs: type "xhtml" holds real markup, "html" holds escaped markup, anything else is plain text. */
function atomHtml(el: Element | undefined): string {
  if (!el) return ''
  const type = el.attribs.type ?? 'text'
  if (type === 'xhtml') return DomUtils.getInnerHTML(el, { xmlMode: false })
  if (type === 'html' || type === 'text/html') return text(el)
  return escapeHtml(text(el))
}

function atomLink(el: Element, base: string): string | null {
  const links = kids(el, 'link')
  const best = links.find((l) => l.attribs.rel === 'alternate') ?? links.find((l) => !l.attribs.rel)
  return absolute(best?.attribs.href, base)
}

function atomEntry(entry: Element, base: string): ParsedItem | null {
  const link = atomLink(entry, base)
  const titleEl = kid(entry, 'title')
  return finishItem({
    id: text(kid(entry, 'id')),
    url: link,
    title: plainText(titleEl?.attribs.type === 'xhtml' ? DomUtils.textContent(titleEl) : text(titleEl)),
    author: plainText(text(kid(kid(entry, 'author') ?? entry, 'name'))) || null,
    publishedAt: parseDate(text(kid(entry, 'published', 'updated'))),
    html: atomHtml(kid(entry, 'content')) || atomHtml(kid(entry, 'summary')),
    image: attachedImage(entry, link ?? base),
  })
}

const PERIODS: Record<string, number> = { hourly: 3_600_000, daily: 86_400_000, weekly: 7 * 86_400_000, monthly: 30 * 86_400_000, yearly: 365 * 86_400_000 }

/** RSS's <ttl> (minutes) and the syndication module's "so many times a period", whichever asks for more patience. */
function askedInterval(scope: Element): number | null {
  const ttl = Number(text(kid(scope, 'ttl'))) * 60_000
  const period = PERIODS[text(kid(scope, 'sy:updatePeriod')).toLowerCase()] ?? 0
  const times = Number(text(kid(scope, 'sy:updateFrequency'))) || 1
  const asked = [ttl, times > 0 ? period / times : 0].filter((ms) => Number.isFinite(ms) && ms > 0)
  return asked.length > 0 ? Math.round(Math.max(...asked)) : null
}

/** Returns null when the text is not a feed at all. */
export function parseFeed(xml: string, feedUrl: string): ParsedFeed | null {
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true })
  const root = doc.children.find(isElement)
  if (!root) return null
  const present = <T>(items: (T | null)[]) => items.filter((item): item is T => item !== null)

  if (root.name === 'feed') {
    const siteUrl = atomLink(root, feedUrl)
    return {
      title: plainText(text(kid(root, 'title'))),
      siteUrl,
      items: present(kids(root, 'entry').map((entry) => atomEntry(entry, siteUrl ?? feedUrl))),
      everyMs: askedInterval(root),
    }
  }
  if (root.name === 'rss' || root.name === 'rdf:RDF') {
    const channel = kid(root, 'channel')
    if (!channel) return null
    const siteUrl = absolute(text(kid(channel, 'link')), feedUrl)
    // RSS 2.0 nests items in the channel; RSS 1.0 puts them beside it.
    const items = [...kids(channel, 'item'), ...kids(root, 'item')]
    return {
      title: plainText(text(kid(channel, 'title'))),
      siteUrl,
      items: present(items.map((item) => rssItem(item, siteUrl ?? feedUrl))),
      everyMs: askedInterval(channel),
    }
  }
  return null
}
