import { useEffect, useState } from 'react'
import { formatDayTime, formatTime } from '../format.ts'
import { useNow, useOnline } from '../hooks.ts'
import { Icon } from '../icons.tsx'
import { Link } from '../router.tsx'
import {
  daysAhead,
  degrees,
  everyNth,
  hoursAhead,
  isNight,
  placeHour,
  placeTime,
  placeWeekday,
  sky,
  skyIcon,
  skyWord,
  type Forecast,
  type FoundPlace,
} from '../weather/forecast.ts'
import { SkyBackground } from '../weather/SkyBackground.tsx'
import { addPlace, refreshForecast, removePlace, searchPlaces, useChosenPlace, useForecast, usePlaces, type ForecastState, type Place } from '../weather/store.ts'
import { Steady } from './parts.tsx'

const HOUR = 3_600_000
/** From this chance of rain up, an hour or a day is marked as wet; from the second, as very likely wet. */
const WET = 40
const VERY_WET = 70

const percentOf = (value: number | null) => (value === null ? 0 : Math.round(value))

/** A likely chance of rain, filled so that wet hours and days are what the eye finds. */
function RainBadge({ percent, word = false }: { percent: number; word?: boolean }) {
  return (
    <span className={percent >= VERY_WET ? 'badge hot' : 'badge'}>
      {word && <span className="rain-word">rain </span>}
      {percent}%
    </span>
  )
}

/** The chance of rain: nothing when there is none, small print when it is slight, a badge when it is likely. */
function Rain({ value, word = false }: { value: number | null; word?: boolean }) {
  const percent = percentOf(value)
  if (percent >= WET) {
    return (
      <span className="w-rain">
        <RainBadge percent={percent} word={word} />
      </span>
    )
  }
  // An empty place keeps the columns in line.
  return (
    <span className="w-rain dim">
      {percent > 0 && word && 'rain '}
      {percent > 0 && `${percent}%`}
    </span>
  )
}

/** "as of 14:05", or with the day once the forecast is from another day. */
function AsOf({ forecast, now }: { forecast: Forecast; now: number }) {
  const sameDay = new Date(forecast.fetchedAt).toDateString() === new Date(now).toDateString()
  const old = now - forecast.fetchedAt > 2 * HOUR
  return <span className={old ? 'warn' : 'dim'}>as of {sameDay ? formatTime(forecast.fetchedAt) : formatDayTime(forecast.fetchedAt)}</span>
}

/**
 * The picture for a sky. A sky we have no picture for leaves its place empty, so columns stay in line.
 * It is given a label only where no words beside it already name the sky.
 */
function Sky({ code, night = false, size = 18, label }: { code: number; night?: boolean; size?: number; label?: string }) {
  const name = skyIcon(code, night)
  if (!name) return <span className="icon" style={{ width: size, height: size }} />
  return <Icon name={name} size={size} label={label} />
}

/** An hour is day or night by its middle, so the hour the sun sets in is not dark from its first minute. */
const hourIsNight = (forecast: Forecast, at: number) => isNight(forecast, at + HOUR / 2)

/** The sky, the big temperature and the line of words beside it. */
function Now({ forecast }: { forecast: Forecast }) {
  const { current } = forecast
  return (
    <div className="now">
      <Sky code={current.code} night={isNight(forecast, current.at)} size={36} />
      <p className="now-temp">{degrees(current.temperature)}</p>
      <div>
        <p>{sky(current.code)}</p>
        {/* Two pieces, so that in a narrow column the line breaks between them and not inside one. */}
        <p className="dim now-more">
          <span>feels {degrees(current.feels)}</span>
          <span>wind {Math.round(current.wind)} km/h</span>
        </p>
      </div>
    </div>
  )
}

function Days({ forecast, now, full = false }: { forecast: Forecast; now: number; full?: boolean }) {
  const days = daysAhead(forecast, now)
  return (
    <ul className="wrows">
      {days.map((day, i) => {
        // Home has no column for rain: on a wet day the badge takes the place of the sky's word, which the picture already gives.
        const wetOnHome = !full && percentOf(day.rainChance) >= WET
        return (
          <li key={day.at}>
            <span className="w-when dim">{i === 0 ? 'Today' : placeWeekday(forecast.timezone, day.at + 12 * HOUR)}</span>
            <Sky code={day.code} />
            {wetOnHome ? (
              <span className="w-sky">
                <RainBadge percent={percentOf(day.rainChance)} word />
              </span>
            ) : (
              <span className="w-sky dim">{full ? sky(day.code) : skyWord(day.code)}</span>
            )}
            {full && <Rain value={day.rainChance} />}
            <span className="w-num">{degrees(day.high)}</span>
            <span className="w-num dim">{degrees(day.low)}</span>
          </li>
        )
      })}
    </ul>
  )
}

/** What to say when there is no forecast to show. */
function Missing({ state, place }: { state: ForecastState; place: Place }) {
  if (state.loading || !state.failed) return <p className="dim empty">Fetching the forecast…</p>
  return (
    <div className="empty">
      <p className="dim">The forecast could not be fetched. It is tried again when the connection is back.</p>
      <p>
        <button type="button" className="action" onClick={() => void refreshForecast(place, true)}>
          try again
        </button>
      </p>
    </div>
  )
}

function PlaceTabs({ places, chosen, onChoose }: { places: Place[]; chosen: Place; onChoose: (id: string) => void }) {
  if (places.length < 2) return null
  return (
    <div className="modes place-tabs" role="group" aria-label="Place">
      {places.map((place) => (
        <button key={place.id} type="button" aria-pressed={place.id === chosen.id} onClick={() => onChoose(place.id)}>
          <Steady>{place.name}</Steady>
        </button>
      ))}
    </div>
  )
}

/** Weather on the Home page: now, the next 24 hours in eight steps, and seven days. */
export function WeatherPanel({ rows }: { rows: boolean }) {
  const places = usePlaces()
  const [place, choose] = useChosenPlace(places)
  const state = useForecast(place)
  const now = useNow()

  if (!place) {
    return (
      <section className="weather">
        <h2>Weather</h2>
        <p className="dim">No place chosen yet</p>
        <p>
          <Link className="action" to="/weather">
            add a place
          </Link>
        </p>
      </section>
    )
  }

  const { forecast } = state
  const steps = forecast ? everyNth(hoursAhead(forecast, now), 3, 8) : []
  return (
    <section className="weather">
      {forecast && <SkyBackground forecast={forecast} now={now} />}
      <h2>
        <Link to="/weather">Weather</Link>
        {places.length === 1 && <span>{place.name}</span>}
      </h2>
      <PlaceTabs places={places} chosen={place} onChoose={choose} />
      {!forecast ? (
        <Missing state={state} place={place} />
      ) : (
        <>
          <Now forecast={forecast} />
          {steps.length > 0 && (
            <ul className={rows ? 'wrows hours' : 'hour-grid'}>
              {steps.map((hour) => (
                <li key={hour.at}>
                  <span className="w-when dim">
                    {placeHour(forecast.timezone, hour.at)}
                    {rows ? ':00' : 'h'}
                  </span>
                  <Sky code={hour.code} night={hourIsNight(forecast, hour.at)} label={sky(hour.code)} />
                  <span className="w-num">{degrees(hour.temperature)}</span>
                  <Rain value={hour.rainChance} word={rows} />
                </li>
              ))}
            </ul>
          )}
          {rows ? <h2 className="sub">7 days</h2> : <hr className="rule" />}
          <Days forecast={forecast} now={now} />
          <p className="w-foot">
            <AsOf forecast={forecast} now={now} />
            <Link className="dim" to="/weather">
              every hour, places ›
            </Link>
          </p>
        </>
      )}
    </section>
  )
}

/** The whole forecast for one place, and the list of saved places. */
export function WeatherView() {
  const places = usePlaces()
  const [place, choose] = useChosenPlace(places)
  const state = useForecast(place)
  const now = useNow()
  const { forecast } = state
  const hours = forecast ? hoursAhead(forecast, now).slice(0, 24) : []
  const today = forecast ? daysAhead(forecast, now)[0] : undefined

  return (
    <div className="weather-full">
      {forecast && <SkyBackground forecast={forecast} now={now} />}
      {place && (
        <section className="weather w-main">
          <h2>
            <span>{place.name}</span>
            {forecast && (
              <span className="w-asof">
                <AsOf forecast={forecast} now={now} />
                <button type="button" className="refresh" aria-busy={state.loading} disabled={state.loading} title="Fetch the newest forecast now" onClick={() => void refreshForecast(place, true)}>
                  <Icon name="refresh" />
                  {state.loading ? 'refreshing…' : 'refresh'}
                </button>
              </span>
            )}
          </h2>
          <PlaceTabs places={places} chosen={place} onChoose={choose} />
          {!forecast ? (
            <Missing state={state} place={place} />
          ) : (
            <>
              <Now forecast={forecast} />
              <p className="dim w-extra">
                {[
                  forecast.current.humidity !== null && `humidity ${Math.round(forecast.current.humidity)}%`,
                  today?.sunrise && today.sunset && `sun ${placeTime(forecast.timezone, today.sunrise)} to ${placeTime(forecast.timezone, today.sunset)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {state.failed && <p className="warn w-failed">The newest forecast could not be fetched, so this is the last one.</p>}
            </>
          )}
        </section>
      )}

      <div className="w-cols">
        {place && forecast && (
          <section className="weather">
            <h2>
              <span>Next 24 hours</span>
              <span>rain</span>
            </h2>
            {hours.length === 0 && <p className="dim empty">This forecast is too old to say.</p>}
            <ul className="wrows hours full">
              {hours.map((hour) => (
                <li key={hour.at}>
                  <span className="w-when dim">{placeHour(forecast.timezone, hour.at)}:00</span>
                  <Sky code={hour.code} night={hourIsNight(forecast, hour.at)} />
                  <span className="w-num">{degrees(hour.temperature)}</span>
                  <span className="w-sky dim">{sky(hour.code)}</span>
                  <Rain value={hour.rainChance} />
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="w-side">
          {place && forecast && (
            <section className="weather">
              <h2>
                <span>7 days</span>
                <span>rain · high · low</span>
              </h2>
              <Days forecast={forecast} now={now} full />
            </section>
          )}
          <Places places={places} chosen={place} onChoose={choose} />
        </div>
      </div>
    </div>
  )
}

type Search = { query: string; found: FoundPlace[] | null; failed: boolean }

function Places({ places, chosen, onChoose }: { places: Place[]; chosen: Place | undefined; onChoose: (id: string) => void }) {
  const online = useOnline()
  const [text, setText] = useState('')
  const [search, setSearch] = useState<Search | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const query = text.trim()

  // Searches a moment after the typing stops, and drops answers to questions no longer asked.
  useEffect(() => {
    if (query.length < 2) return
    const control = new AbortController()
    const timer = setTimeout(() => {
      searchPlaces(query, control.signal).then(
        (found) => setSearch({ query, found, failed: false }),
        () => {
          if (!control.signal.aborted) setSearch({ query, found: null, failed: true })
        },
      )
    }, 300)
    return () => {
      clearTimeout(timer)
      control.abort()
    }
  }, [query])

  const result = query.length >= 2 && search?.query === query ? search : null
  const saved = (found: FoundPlace) =>
    places.some((place) => Math.abs(place.latitude - found.latitude) < 0.01 && Math.abs(place.longitude - found.longitude) < 0.01)

  return (
    <section className="places">
      <h2>
        <span>Places</span>
        <span>{places.length}</span>
      </h2>
      {places.length === 0 && <p className="dim empty">Search for a town or city below to see its weather here and on Home.</p>}
      <ul>
        {places.map((place) => (
          <li key={place.id} className="place-row">
            <button type="button" className="place-name" aria-pressed={place.id === chosen?.id} onClick={() => onChoose(place.id)}>
              <Steady>{place.name}</Steady>
              {place.region && <span className="dim"> · {place.region}</span>}
            </button>
            {removing === place.id ? (
              <span className="place-actions">
                <button type="button" className="warn" onClick={() => removePlace(place.id)}>
                  yes, remove
                </button>
                <button type="button" className="dim" onClick={() => setRemoving(null)}>
                  keep
                </button>
              </span>
            ) : (
              <span className="place-actions">
                <button type="button" className="dim" onClick={() => setRemoving(place.id)}>
                  remove
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <form className="add" role="search" onSubmit={(event) => event.preventDefault()}>
        <Icon name="plus" className="mark dim" />
        <input
          aria-label="Search for a place to add"
          placeholder="add a place: type a town or city"
          value={text}
          maxLength={80}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          onChange={(event) => setText(event.currentTarget.value)}
        />
      </form>
      {query.length >= 2 && (
        <div className="found" role="status">
          {!result && <p className="dim">{online ? 'Searching…' : 'Searching for places needs a connection'}</p>}
          {result?.failed && <p className="warn">The search could not be reached. Check the connection and type again.</p>}
          {result?.found?.length === 0 && <p className="dim">No place by that name. Try the nearest larger town.</p>}
          {result?.found?.map((found) => {
            const already = saved(found)
            return (
              <button
                key={`${found.latitude},${found.longitude}`}
                type="button"
                className="found-row"
                disabled={already}
                onClick={() => {
                  onChoose(addPlace(found))
                  setText('')
                  setSearch(null)
                }}
              >
                <span className="found-name">
                  {found.name}
                  {found.region && <span className="dim"> · {found.region}</span>}
                </span>
                <span className={already ? 'dim' : 'ok'}>{already ? 'added' : 'add'}</span>
              </button>
            )
          })}
        </div>
      )}
      <p className="dim hint">
        Forecasts come from{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">
          Open-Meteo
        </a>
        , asked directly from this device with the place's coordinates rounded to about a kilometre.
      </p>
    </section>
  )
}
