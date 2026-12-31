import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daysAhead, degrees, everyNth, forecastUrl, hoursAhead, parseForecast, isNight, parsePlaces, placeHour, placeWeekday, sky, skyIcon, skyWord } from './forecast.ts'

const HOUR = 3_600_000
const T0 = Date.UTC(2026, 11, 29, 12, 0, 0)

function answer() {
  const hours = Array.from({ length: 25 }, (_, i) => i)
  const days = Array.from({ length: 7 }, (_, i) => i)
  return {
    timezone: 'Asia/Tokyo',
    current: { time: T0 / 1000, temperature_2m: 4.4, apparent_temperature: 1.2, relative_humidity_2m: 80, weather_code: 3, wind_speed_10m: 14.2, wind_direction_10m: 270 },
    hourly: {
      time: hours.map((i) => (T0 + i * HOUR) / 1000),
      temperature_2m: hours.map((i) => 4 - i / 10),
      weather_code: hours.map(() => 61),
      precipitation_probability: hours.map((i) => i * 4),
    },
    daily: {
      time: days.map((i) => (T0 - 12 * HOUR + i * 24 * HOUR) / 1000),
      weather_code: days.map(() => 71),
      temperature_2m_max: days.map((i) => 5 + i),
      temperature_2m_min: days.map((i) => -1 - i),
      precipitation_probability_max: days.map(() => 30),
      precipitation_sum: days.map(() => 1.2),
      sunrise: days.map((i) => (T0 - 4 * HOUR + i * 24 * HOUR) / 1000),
      sunset: days.map((i) => (T0 + 4 * HOUR + i * 24 * HOUR) / 1000),
    },
  }
}

test('a forecast is read out of the answer', () => {
  const forecast = parseForecast(answer(), T0 + 5)
  assert.ok(forecast)
  assert.equal(forecast.fetchedAt, T0 + 5)
  assert.equal(forecast.timezone, 'Asia/Tokyo')
  assert.deepEqual(forecast.current, { at: T0, temperature: 4.4, feels: 1.2, code: 3, wind: 14.2, windFrom: 270, humidity: 80 })
  assert.equal(forecast.hours.length, 25)
  assert.deepEqual(forecast.hours[1], { at: T0 + HOUR, temperature: 3.9, code: 61, rainChance: 4 })
  assert.equal(forecast.days.length, 7)
  assert.equal(forecast.days[2]?.high, 7)
  assert.equal(forecast.days[2]?.low, -3)
  assert.equal(forecast.days[0]?.sunrise, T0 - 4 * HOUR)
})

test('answers that are not forecasts are refused, and gaps in good ones are survived', () => {
  assert.equal(parseForecast(null, T0), null)
  assert.equal(parseForecast({ error: true, reason: 'bad' }, T0), null)
  assert.equal(parseForecast({ current: {}, hourly: {}, daily: {} }, T0), null)

  const gappy = answer() as Record<string, any>
  gappy.hourly.precipitation_probability = undefined
  gappy.hourly.temperature_2m[3] = null
  gappy.daily.sunrise = 'soon'
  delete gappy.current.apparent_temperature
  const forecast = parseForecast(gappy, T0)
  assert.ok(forecast)
  assert.equal(forecast.hours.length, 24, 'the hour without a temperature is left out')
  assert.equal(forecast.hours[0]?.rainChance, null)
  assert.equal(forecast.days[0]?.sunrise, null)
  assert.equal(forecast.current.feels, 4.4)
})

test('an old forecast only offers the hours and days still ahead', () => {
  const forecast = parseForecast(answer(), T0)!
  assert.equal(hoursAhead(forecast, T0 + 30 * 60_000).length, 25)
  const later = hoursAhead(forecast, T0 + 5.5 * HOUR)
  assert.equal(later[0]?.at, T0 + 5 * HOUR, 'the hour in progress is the first one shown')
  assert.equal(daysAhead(forecast, T0 + 2 * 24 * HOUR).length, 5)
  assert.equal(hoursAhead(forecast, T0 + 3 * 24 * HOUR).length, 0)
})

test('eight three-hourly steps cover a day', () => {
  const forecast = parseForecast(answer(), T0)!
  const steps = everyNth(forecast.hours, 3, 8)
  assert.equal(steps.length, 8)
  assert.equal(steps[7]!.at - steps[0]!.at, 21 * HOUR)
})

test('hours and days are told in the place’s own time', () => {
  assert.equal(placeHour('Asia/Tokyo', T0), '21')
  assert.equal(placeHour('America/New_York', T0), '07')
  assert.equal(placeWeekday('Asia/Tokyo', T0 + 4 * HOUR), 'Wed')
  assert.equal(placeHour('Not/AZone', T0).length, 2)
})

test('a sky gets an icon, and a clear one follows the sun', () => {
  assert.equal(skyIcon(0), 'sun')
  assert.equal(skyIcon(1, true), 'moon')
  assert.equal(skyIcon(2), 'cloud-sun')
  assert.equal(skyIcon(2, true), 'cloud-moon')
  assert.equal(skyIcon(3, true), 'cloud')
  assert.equal(skyIcon(48), 'fog')
  assert.equal(skyIcon(55), 'rain')
  assert.equal(skyIcon(81, true), 'rain')
  assert.equal(skyIcon(86), 'snow')
  assert.equal(skyIcon(96), 'storm')
  assert.equal(skyIcon(1234), null)
})

test('night is whenever the sun is not up at the place', () => {
  // In the answer above the sun is up from four hours before T0 to four hours after, every day.
  const forecast = parseForecast(answer(), T0)
  assert.ok(forecast)
  assert.equal(isNight(forecast, T0), false)
  assert.equal(isNight(forecast, T0 - 4 * HOUR), false, 'sunrise itself is day')
  assert.equal(isNight(forecast, T0 - 4 * HOUR - 1), true)
  assert.equal(isNight(forecast, T0 + 4 * HOUR), true, 'sunset itself is night')
  assert.equal(isNight(forecast, T0 + 12 * HOUR), true)
  assert.equal(isNight(forecast, T0 + 24 * HOUR), false, 'tomorrow at noon')

  const sunless = { ...forecast, days: forecast.days.map((day) => ({ ...day, sunrise: null, sunset: null })) }
  assert.equal(isNight(sunless, T0 + 12 * HOUR), false, 'no sun times: taken as day')
  const polar = { ...forecast, days: forecast.days.map((day) => ({ ...day, sunset: day.sunrise })) }
  assert.equal(isNight(polar, T0 + 12 * HOUR), false, 'sun times that make no sense: taken as day')
})

test('words and numbers', () => {
  assert.equal(sky(3), 'Overcast')
  assert.equal(skyWord(63), 'rain')
  assert.equal(sky(1234), 'Unknown')
  assert.equal(degrees(-0.2), '0°')
  assert.equal(degrees(-3.6), '-4°')
  assert.equal(degrees(11.5), '12°')
})

test('requests carry coordinates rounded to about a kilometre', () => {
  const url = new URL(forecastUrl(38.725093, -9.149812))
  assert.equal(url.searchParams.get('latitude'), '38.73')
  assert.equal(url.searchParams.get('longitude'), '-9.15')
  assert.equal(url.searchParams.get('timezone'), 'auto')
})

test('found places are named with their region', () => {
  const found = parsePlaces({
    results: [
      { name: 'Lisbon', latitude: 38.7, longitude: -9.1, admin1: 'Lisbon District', country: 'Portugal' },
      { name: 'Luxembourg', latitude: 49.6, longitude: 6.1, admin1: 'Luxembourg', country: 'Luxembourg' },
      { name: 'Nowhere' },
      'junk',
    ],
  })
  const mixed = parsePlaces({
    results: [
      { name: 'Tokyo', latitude: 35.7, longitude: 139.7, feature_code: 'PPLC', country: 'Japan' },
      { name: 'Tokyo Heliport', latitude: 35.6, longitude: 139.8, feature_code: 'AIRH', country: 'Japan' },
    ],
  })
  assert.deepEqual(mixed.map((place) => place.name), ['Tokyo'], 'towns are preferred over other features')
  assert.equal(parsePlaces({ results: [{ name: 'Ben Nevis', latitude: 56.8, longitude: -5, feature_code: 'MT' }] }).length, 1)
  assert.deepEqual(found, [
    { name: 'Lisbon', region: 'Lisbon District, Portugal', latitude: 38.7, longitude: -9.1 },
    { name: 'Luxembourg', region: '', latitude: 49.6, longitude: 6.1 },
  ])
  assert.deepEqual(parsePlaces({}), [])
})
