/** An emoji with what it is called: its name first, then other words for it. */
export type Named = { emoji: string; name: string; inName: Set<string>; inOthers: Set<string> }

const PICTOGRAPH = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u

/** The first emoji in a text, whole even when it is made of several characters. Null when there is none: letters and digits are not emoji. */
export function emojiIn(text: string): string | null {
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (PICTOGRAPH.test(segment)) return segment
  }
  return null
}

const wordsOf = (text: string) => text.toLowerCase().split(/[\s_\-:,.]+/).filter(Boolean)

/** Prepares the emojilib data, a list of words by emoji, for searching. */
export function nameEmoji(data: Record<string, string[]>): Named[] {
  return Object.entries(data).map(([emoji, [name = '', ...others]]) => ({
    emoji,
    name: name.replaceAll('_', ' '),
    inName: new Set(wordsOf(name)),
    inOthers: new Set(others.flatMap(wordsOf)),
  }))
}

/** How far a word is from what an emoji is called, 0 being closest. Null when it is not called that at all. */
function distance(word: string, one: Named): number | null {
  // "jackets" finds the jacket, and "shoe" the shoes by being the start of it.
  const forms = word.length > 3 && word.endsWith('s') ? [word, word.slice(0, -1)] : [word]
  if (forms.some((form) => one.inName.has(form))) return 0
  if (forms.some((form) => one.inOthers.has(form))) return 1
  const starts = (words: Set<string>) => [...words].some((known) => forms.some((form) => known.startsWith(form)))
  if (starts(one.inName)) return 2
  if (starts(one.inOthers)) return 3
  return null
}

/** The emoji called what was typed, closest first, in the usual order of emoji among equals. Every word typed has to fit. */
export function searchEmoji(all: Named[], typed: string, most = 64): Named[] {
  const words = wordsOf(typed)
  if (words.length === 0) return []
  const whole = words.join(' ')
  const found: { one: Named; far: number }[] = []
  for (const one of all) {
    let far = one.name === whole ? -1 : 0
    for (const word of words) {
      const step = distance(word, one)
      if (step === null) {
        far = Infinity
        break
      }
      far += step
    }
    if (far !== Infinity) found.push({ one, far })
  }
  return found.sort((a, b) => a.far - b.far).slice(0, most).map(({ one }) => one)
}
