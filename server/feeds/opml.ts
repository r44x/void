import type { Element } from 'domhandler'
import { DomUtils, parseDocument } from 'htmlparser2'

/** OPML is the file format feed readers use to hand a list of subscriptions to one another. */

export type OpmlFeed = { url: string; title: string }

/** Every feed in the file. Folders are flattened, because VOID has none. */
export function parseOpml(xml: string): OpmlFeed[] {
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true })
  const feeds = new Map<string, OpmlFeed>()
  for (const outline of DomUtils.getElementsByTagName('outline', doc, true) as Element[]) {
    const attr = (name: string) => Object.entries(outline.attribs).find(([key]) => key.toLowerCase() === name)?.[1]?.trim()
    const raw = attr('xmlurl')
    if (!raw) continue
    try {
      const url = new URL(raw)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      if (!feeds.has(url.href)) feeds.set(url.href, { url: url.href, title: attr('title') || attr('text') || url.hostname })
    } catch {
      // Not an address; skip the line.
    }
  }
  return [...feeds.values()]
}

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function buildOpml(feeds: { url: string; title: string; siteUrl: string | null }[], now = new Date()): string {
  const lines = feeds.map((feed) => {
    const site = feed.siteUrl ? ` htmlUrl="${escapeXml(feed.siteUrl)}"` : ''
    return `    <outline type="rss" text="${escapeXml(feed.title)}" title="${escapeXml(feed.title)}" xmlUrl="${escapeXml(feed.url)}"${site}/>`
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    '    <title>VOID feeds</title>',
    `    <dateCreated>${now.toUTCString()}</dateCreated>`,
    '  </head>',
    '  <body>',
    ...lines,
    '  </body>',
    '</opml>',
    '',
  ].join('\n')
}
