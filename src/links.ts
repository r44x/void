/** A piece of a text: words as they are, or a web address among them with where it leads. */
export type TextPart = string | { text: string; href: string }

const ADDRESS = /\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+\.[^\s<>"]+/gi
/** What ends a sentence or closes a bracket around an address rather than the address itself. */
const TRAILING = /[.,;:!?'"’”»…)\]}]$/

/**
 * A text cut where it holds web addresses ("https://…", "http://…" or "www.…"), so each can be drawn as a
 * link. The mark that ends the sentence after an address is left out of it, and so is a closing bracket
 * that no bracket in the address opens. Only http and https lead anywhere.
 */
export function textParts(text: string): TextPart[] {
  if (!text.includes('://') && !/www\./i.test(text)) return text ? [text] : []
  const parts: TextPart[] = []
  let from = 0
  for (const found of text.matchAll(ADDRESS)) {
    let address = found[0]
    while (TRAILING.test(address)) {
      const last = address.at(-1)!
      const opener = last === ')' ? '(' : last === ']' ? '[' : last === '}' ? '{' : ''
      if (opener && address.split(opener).length > address.split(last).length - 1) break
      address = address.slice(0, -1)
    }
    let href: string
    try {
      const url = new URL(/^www\./i.test(address) ? `https://${address}` : address)
      if (!url.hostname.includes('.') && url.hostname !== 'localhost') continue
      href = url.href
    } catch {
      continue
    }
    if (found.index > from) parts.push(text.slice(from, found.index))
    parts.push({ text: address, href })
    from = found.index + address.length
  }
  if (from < text.length) parts.push(text.slice(from))
  return parts
}
