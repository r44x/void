/** Reading Open-Meteo's answers. Nothing here touches the network or the clock. */

export type Forecast = {
  fetchedAt: number
  /** The place's own time zone: its hours and days are shown in its local time, not this device's. */
  timezone: string
  current: { at: number; temperature: number; feels: number; code: number; wind: number; humidity: number | null }
  hours: { at: number; temperature: number; code: number; rainChance: number | null }[]
  days: {
    at: number
    code: number
    high: number
    low: number
    rainChance: number | null
    rain: number | null
    sunrise: number | null
    sunset: number | null
  }[]
}

export type FoundPlace = { name: string; region: string; latitude: number; longitude: number }

const HOUR = 3_600_000

/** Coordinates are rounded to about a kilometre: plenty for a forecast, and no more precise than it needs to be. */
const coordinate = (value: number) => value.toFixed(2)

export function forecastUrl(latitude: number, longitude: number): string {
  const query = new URLSearchParams({
    latitude: coordinate(latitude),
    longitude: coordinate(longitude),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m',
    hourly: 'temperature_2m,weather_code,precipitation_probability',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset',
    timezone: 'auto',
    timeformat: 'unixtime',
    forecast_hours: '25',
    forecast_days: '7',
  })
  return `https://api.open-meteo.com/v1/forecast?${query}`
}

export function searchUrl(name: string): string {
  const query = new URLSearchParams({ name, count: '8', language: 'en', format: 'json' })
  return `https://geocoding-api.open-meteo.com/v1/search?${query}`
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** The forecast in an answer from Open-Meteo, or null when the answer is not one. */
export function parseForecast(json: unknown, fetchedAt: number): Forecast | null {
  if (!isRecord(json) || !isRecord(json.current) || !isRecord(json.hourly) || !isRecord(json.daily)) return null
  const { current, hourly, daily } = json

  const at = number(current.time)
  const temperature = number(current.temperature_2m)
  const code = number(current.weather_code)
  if (at === null || temperature === null || code === null) return null

  const hours: Forecast['hours'] = []
  const hourTemps = list(hourly.temperature_2m)
  const hourCodes = list(hourly.weather_code)
  const hourChances = list(hourly.precipitation_probability)
  list(hourly.time).forEach((time, i) => {
    const when = number(time)
    const temp = number(hourTemps[i])
    if (when === null || temp === null) return
    hours.push({ at: when * 1000, temperature: temp, code: number(hourCodes[i]) ?? 0, rainChance: number(hourChances[i]) })
  })

  const days: Forecast['days'] = []
  const highs = list(daily.temperature_2m_max)
  const lows = list(daily.temperature_2m_min)
  const dayCodes = list(daily.weather_code)
  const dayChances = list(daily.precipitation_probability_max)
  const sums = list(daily.precipitation_sum)
  const sunrises = list(daily.sunrise)
  const sunsets = list(daily.sunset)
  const seconds = (value: unknown) => {
    const n = number(value)
    return n === null ? null : n * 1000
  }
  list(daily.time).forEach((time, i) => {
    const when = number(time)
    const high = number(highs[i])
    const low = number(lows[i])
    if (when === null || high === null || low === null) return
    days.push({
      at: when * 1000,
      code: number(dayCodes[i]) ?? 0,
      high,
      low,
      rainChance: number(dayChances[i]),
      rain: number(sums[i]),
      sunrise: seconds(sunrises[i]),
      sunset: seconds(sunsets[i]),
    })
  })

  return {
    fetchedAt,
    timezone: typeof json.timezone === 'string' ? json.timezone : 'UTC',
    current: {
      at: at * 1000,
      temperature,
      feels: number(current.apparent_temperature) ?? temperature,
      code,
      wind: number(current.wind_speed_10m) ?? 0,
      humidity: number(current.relative_humidity_2m),
    },
    hours,
    days,
  }
}

/** The places in an answer from Open-Meteo's place search. */
export function parsePlaces(json: unknown): FoundPlace[] {
  if (!isRecord(json)) return []
  const found: FoundPlace[] = []
  const results = list(json.results).filter(isRecord)
  // The search also knows airports, parks and stations. Towns and cities come first; the rest only if there are none.
  const towns = results.filter((result) => typeof result.feature_code === 'string' && result.feature_code.startsWith('PPL'))
  for (const result of towns.length > 0 ? towns : results) {
    const latitude = number(result.latitude)
    const longitude = number(result.longitude)
    if (typeof result.name !== 'string' || !result.name || latitude === null || longitude === null) continue
    const region = [result.admin1, result.country].filter((part): part is string => typeof part === 'string' && part !== result.name)
    found.push({ name: result.name, region: region.join(', '), latitude, longitude })
  }
  return found
}

/** The hours still ahead: an old forecast, shown offline, must not present hours that have passed as coming. */
export function hoursAhead(forecast: Forecast, now: number): Forecast['hours'] {
  return forecast.hours.filter((hour) => hour.at > now - HOUR)
}

/** Today and the days after it. */
export function daysAhead(forecast: Forecast, now: number): Forecast['days'] {
  return forecast.days.filter((day) => day.at > now - 24 * HOUR)
}

/** Every `step`th entry, at most `count` of them. */
export function everyNth<T>(items: T[], step: number, count: number): T[] {
  return items.filter((_, i) => i % step === 0).slice(0, count)
}

// WMO weather interpretation codes, as Open-Meteo reports them.
const SKIES: Record<number, [long: string, short: string]> = {
  0: ['Clear', 'clear'],
  1: ['Mostly clear', 'clear'],
  2: ['Partly cloudy', 'cloud'],
  3: ['Overcast', 'cloud'],
  45: ['Fog', 'fog'],
  48: ['Freezing fog', 'fog'],
  51: ['Light drizzle', 'drizzle'],
  53: ['Drizzle', 'drizzle'],
  55: ['Heavy drizzle', 'drizzle'],
  56: ['Freezing drizzle', 'drizzle'],
  57: ['Freezing drizzle', 'drizzle'],
  61: ['Light rain', 'rain'],
  63: ['Rain', 'rain'],
  65: ['Heavy rain', 'rain'],
  66: ['Freezing rain', 'rain'],
  67: ['Freezing rain', 'rain'],
  71: ['Light snow', 'snow'],
  73: ['Snow', 'snow'],
  75: ['Heavy snow', 'snow'],
  77: ['Snow grains', 'snow'],
  80: ['Light showers', 'showers'],
  81: ['Showers', 'showers'],
  82: ['Heavy showers', 'showers'],
  85: ['Snow showers', 'snow'],
  86: ['Heavy snow showers', 'snow'],
  95: ['Thunderstorm', 'storm'],
  96: ['Thunderstorm with hail', 'storm'],
  99: ['Thunderstorm with hail', 'storm'],
}

/** "Partly cloudy" */
export const sky = (code: number): string => SKIES[code]?.[0] ?? 'Unknown'
/** One word for tight rows: "cloud" */
export const skyWord = (code: number): string => SKIES[code]?.[1] ?? '—'

/** "4°". Never "-0°". */
export function degrees(value: number): string {
  const rounded = Math.round(value)
  return `${rounded === 0 ? 0 : rounded}°`
}

const formats = new Map<string, Intl.DateTimeFormat>()

function format(timezone: string, kind: 'hour' | 'time' | 'weekday', at: number): string {
  const id = `${kind}|${timezone}`
  let made = formats.get(id)
  if (!made) {
    const options: Intl.DateTimeFormatOptions =
      kind === 'weekday' ? { weekday: 'short' } : kind === 'hour' ? { hour: '2-digit' } : { hour: '2-digit', minute: '2-digit' }
    try {
      made = new Intl.DateTimeFormat('en-GB', { hourCycle: 'h23', timeZone: timezone, ...options })
    } catch {
      // A time zone this browser does not know: the device's own is better than nothing.
      made = new Intl.DateTimeFormat('en-GB', { hourCycle: 'h23', ...options })
    }
    formats.set(id, made)
  }
  return made.format(at)
}

/** "14" */
export const placeHour = (timezone: string, at: number): string => format(timezone, 'hour', at)
/** "14:05" */
export const placeTime = (timezone: string, at: number): string => format(timezone, 'time', at)
/** "Mon" */
export const placeWeekday = (timezone: string, at: number): string => format(timezone, 'weekday', at)
