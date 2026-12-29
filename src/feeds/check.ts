import type { FeedCheck } from '../../shared/protocol.ts'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What to say after every feed was checked on request: a few words for beside the button, and the whole of it. */
export function checkSummary(check: FeedCheck): { short: string; long: string; trouble: boolean } {
  const { checked, added, failed, pending } = check
  if (checked === 0) return { short: 'no feeds yet', long: 'There are no feeds to check yet.', trouble: false }
  const noneAnswered = failed === checked
  const short = added > 0 ? `${added} new` : pending > 0 ? 'still checking' : noneAnswered ? 'none answered' : 'nothing new'
  const found = added > 0 ? plural(added, 'new article') : 'nothing new'
  const parts = [noneAnswered ? checked === 1 ? 'Your feed could not be read.' : `None of your ${checked} feeds could be read.` : `Checked ${plural(checked, 'feed')}: ${found}.`]
  if (failed > 0 && !noneAnswered) parts.push(`${plural(failed, 'feed')} could not be read.`)
  if (pending > 0) parts.push(`${plural(pending, 'feed')} had not answered yet and ${pending === 1 ? 'is' : 'are'} still being read.`)
  return { short, long: parts.join(' '), trouble: noneAnswered }
}
