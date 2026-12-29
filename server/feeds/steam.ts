import { plainText } from './parse.ts'

/**
 * Steam gives every developer, publisher, franchise and curator a page on its store, and each such
 * page a news feed of its own posts. The page does not advertise that feed, and the feed does not
 * know its own name ("4 RSS Feed"), so both are worked out here.
 */

const CREATOR_PAGE = /^\/(developer|publisher|franchise|curator)\/[^/]+/i

/** The feed behind a Steam creator page, and the creator's name, or null for any other page. */
export function steamCreatorFeed(pageUrl: string, html: string): { url: string; name: string | null } | null {
  let page: URL
  try {
    page = new URL(pageUrl)
  } catch {
    return null
  }
  if (page.hostname !== 'store.steampowered.com' || !CREATOR_PAGE.test(page.pathname)) return null
  // The page carries its group's number in the data it hands its own scripts.
  const group = /clanAccountID(?:&quot;|["'])?\s*:\s*(\d{1,12})\b/.exec(html)?.[1]
  if (!group) return null
  const title = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html)?.[1]
  const name = title ? plainText(title).replace(/^Steam (Developer|Publisher|Franchise|Curator):\s*/i, '').trim() : ''
  return { url: `https://store.steampowered.com/feeds/news/group/${group}/`, name: name || null }
}

/** Steam titles its feeds with a bare number ("440 RSS Feed"): not a name worth replacing a real one with. */
export function isSteamPlaceholderTitle(title: string): boolean {
  return /^\d+ RSS Feed$/.test(title.trim())
}
