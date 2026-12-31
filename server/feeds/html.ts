import type { Element } from 'domhandler'
import { DomUtils, parseDocument } from 'htmlparser2'
import sanitizeHtml from 'sanitize-html'

/** Everything that reads or cleans HTML from the outside world. */

function absolute(href: string | undefined, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href.trim(), base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'a', 'img', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'blockquote', 'pre', 'code', 'kbd', 'em', 'strong', 'i', 'b', 'u', 's', 'del', 'ins', 'mark', 'small',
  'sup', 'sub', 'cite', 'q', 'abbr', 'figure', 'figcaption', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

/** Smilies, avatars, share buttons and tracking pixels are not article pictures. */
const NOT_A_PICTURE = /\/emoji\/|gravatar\.com|avatar|feedburner|\/pixel|\bspacer\b|share|badge|\/smilies\//i

function imageSource(attribs: Record<string, string>): string | undefined {
  const lazy = attribs['data-src'] ?? attribs['data-lazy-src'] ?? attribs['data-original']
  const fromSet = attribs.srcset?.split(',')[0]?.trim().split(/\s+/)[0]
  const src = attribs.src && !attribs.src.startsWith('data:') ? attribs.src : undefined
  return lazy ?? src ?? fromSet
}

export type CleanArticle = {
  /** Safe to put on the page as it is. */
  html: string
  /** The opening words as plain text. */
  excerpt: string
  /** The first real picture in the body, as its original address. */
  firstImage: string | null
}

const MAX_HTML = 300_000
const EXCERPT_LENGTH = 240

/**
 * Makes a feed's HTML safe and self-contained: only plain formatting survives, links open
 * in a new tab, and every picture is re-pointed at our own image proxy via `proxy`.
 */
export function cleanArticle(dirty: string, baseUrl: string, proxy: (imageUrl: string) => string): CleanArticle {
  let firstImage: string | null = null
  let html = sanitizeHtml(dirty, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height', 'loading', 'decoding'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    // /api/img/... is ours; nothing else may be relative.
    allowProtocolRelative: false,
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'svg', 'form', 'button', 'select', 'template'],
    transformTags: {
      h1: 'h2',
      a: (_tag, attribs): sanitizeHtml.Tag => {
        const href = absolute(attribs.href, baseUrl)
        return href
          ? { tagName: 'a', attribs: { href, target: '_blank', rel: 'noopener noreferrer' } }
          : { tagName: 'span', attribs: {} }
      },
      img: (_tag, attribs): sanitizeHtml.Tag => {
        const src = absolute(imageSource(attribs), baseUrl)
        const width = Number(attribs.width)
        const height = Number(attribs.height)
        const tiny = (width > 0 && width < 3) || (height > 0 && height < 3)
        if (!src || tiny) return { tagName: 'img', attribs: {} }
        const icon = NOT_A_PICTURE.test(src) || (width > 0 && width < 80) || (height > 0 && height < 60)
        if (!icon) firstImage ??= src
        const out: Record<string, string> = { src: proxy(src), alt: attribs.alt ?? '', loading: 'lazy', decoding: 'async' }
        if (width > 0 && height > 0) {
          out.width = String(width)
          out.height = String(height)
        }
        return { tagName: 'img', attribs: out }
      },
      iframe: (_tag, attribs): sanitizeHtml.Tag => {
        const href = absolute(attribs.src, baseUrl)
        if (!href) return { tagName: 'span', attribs: {} }
        return {
          tagName: 'a',
          attribs: { href, target: '_blank', rel: 'noopener noreferrer' },
          text: `Embedded content from ${new URL(href).hostname}`,
        }
      },
    },
    exclusiveFilter: (frame) =>
      (frame.tag === 'img' && !frame.attribs.src) ||
      ((frame.tag === 'p' || frame.tag === 'a' || frame.tag === 'figure') && !frame.text.trim() && frame.mediaChildren.length === 0),
  })

  // A space after each block keeps the last word of one paragraph off the first word of the next.
  const spaced = html.replace(/<\/(p|li|h\d|blockquote|tr|td|th|dd|dt|figcaption|pre)>|<br\s*\/?>/g, (tag) => `${tag} `)
  const excerptSource = DomUtils.textContent(parseDocument(spaced)).replace(/\s+/g, ' ').trim()
  const excerpt = excerptSource.length > EXCERPT_LENGTH ? `${excerptSource.slice(0, EXCERPT_LENGTH).trimEnd()}…` : excerptSource
  if (html.length > MAX_HTML) html = `<p>${sanitizeHtml(excerpt, { allowedTags: [] })}</p><p>This article is too long to keep here. Open the original to read it.</p>`
  return { html, excerpt, firstImage }
}

/** A page's head is searched this far. Some sites put a megabyte of scripts before their title. */
const HEAD_CHARS = 600_000
const LONG_HEAD_CHARS = 2_500_000

function headElements(html: string, name: string, chars = HEAD_CHARS): Element[] {
  return DomUtils.getElementsByTagName(name, parseDocument(html.slice(0, chars)), true)
}

/** The feeds a web page advertises in its head, best first. */
export function findFeedLinks(html: string, pageUrl: string): string[] {
  const found: string[] = []
  for (const link of headElements(html, 'link')) {
    const { rel = '', type = '', href } = link.attribs
    if (!/\balternate\b/i.test(rel) || !/(rss|atom)\+xml/i.test(type)) continue
    const url = absolute(href, pageUrl)
    if (url && !found.includes(url)) found.push(url)
  }
  // Comment feeds are never what the user meant.
  return found.sort((a, b) => Number(/comment/i.test(a)) - Number(/comment/i.test(b)))
}

export type PagePreview = { title: string; about: string; by: string; image: string | null }

/** What a web page says of itself for link previews: its title, a description, the site's name and a picture. */
export function findPagePreview(html: string, pageUrl: string): PagePreview {
  const document = parseDocument(html.slice(0, LONG_HEAD_CHARS))
  const metas = DomUtils.getElementsByTagName('meta', document, true)
  const meta = (...keys: string[]) => {
    for (const key of keys) {
      const found = metas.find((m) => (m.attribs.property ?? m.attribs.name)?.toLowerCase() === key)?.attribs.content
      const text = found?.replace(/\s+/g, ' ').trim()
      if (text) return text
    }
    return ''
  }
  const titleTag = DomUtils.getElementsByTagName('title', document, true)[0]
  const title = meta('og:title', 'twitter:title') || (titleTag ? DomUtils.textContent(titleTag).replace(/\s+/g, ' ').trim() : '')
  return {
    title: title.slice(0, 300),
    about: meta('og:description', 'description', 'twitter:description').slice(0, 500),
    by: meta('og:site_name', 'application-name').slice(0, 100),
    image: pageImage(metas, DomUtils.getElementsByTagName('link', document, true), pageUrl),
  }
}

/** The picture a web page offers for link previews (og:image and its relatives). */
export function findPageImage(html: string, pageUrl: string): string | null {
  return pageImage(headElements(html, 'meta'), headElements(html, 'link'), pageUrl)
}

function pageImage(metas: Element[], links: Element[], pageUrl: string): string | null {
  const wanted = ['og:image:secure_url', 'og:image:url', 'og:image', 'twitter:image', 'twitter:image:src']
  for (const key of wanted) {
    const meta = metas.find((m) => (m.attribs.property ?? m.attribs.name)?.toLowerCase() === key)
    const url = absolute(meta?.attribs.content, pageUrl)
    if (url) return url
  }
  const link = links.find((l) => l.attribs.rel === 'image_src')
  return absolute(link?.attribs.href, pageUrl)
}
