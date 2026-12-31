/** Dates and times, always in English with a 24-hour clock. */

const LOCALE = 'en-GB'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { hourCycle: 'h23', ...options })

const dayFormat = part({ weekday: 'short', day: 'numeric', month: 'short' })
const dayYearFormat = part({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const shortDayFormat = part({ day: 'numeric', month: 'short' })
const shortDayYearFormat = part({ day: 'numeric', month: 'short', year: 'numeric' })
const timeFormat = part({ hour: '2-digit', minute: '2-digit' })
const secondsFormat = part({ hour: '2-digit', minute: '2-digit', second: '2-digit' })

const noComma = (text: string) => text.replace(/,/g, '')

/** "Mon 28 Dec" */
export const formatDay = (at: number | Date): string => noComma(dayFormat.format(at))
/** "Mon 28 Dec 2026" */
export const formatDayYear = (at: number | Date): string => noComma(dayYearFormat.format(at))
/** "13:48" */
export const formatTime = (at: number | Date): string => timeFormat.format(at)
/** "13:48:05" */
export const formatSeconds = (at: number | Date): string => secondsFormat.format(at)
/** "Mon 28 Dec, 13:48" */
export const formatDayTime = (at: number | Date): string => `${formatDay(at)}, ${formatTime(at)}`

/** "28 Dec", with the year when it is not this one: "28 Dec 2025". */
export function formatDate(at: number, now: number): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return (sameYear ? shortDayFormat : shortDayYearFormat).format(at)
}

/** How long ago, as briefly as possible: "now", "12m", "3h", "2d", then the date. */
export function formatAge(at: number, now: number): string {
  const age = now - at
  if (age < MINUTE) return 'now'
  if (age < HOUR) return `${Math.floor(age / MINUTE)}m`
  if (age < DAY) return `${Math.floor(age / HOUR)}h`
  if (age < 7 * DAY) return `${Math.floor(age / DAY)}d`
  return formatDate(at, now)
}

/** "just now", "12 min ago", "3 h ago", or the day and time. For "as of" lines. */
export function formatSince(at: number, now: number): string {
  const age = now - at
  if (age < 2 * MINUTE) return 'just now'
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`
  return formatDayTime(at)
}
