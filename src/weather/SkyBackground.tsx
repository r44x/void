import { useEffect, useRef } from 'react'
import { isNight, type Forecast } from './forecast.ts'
import { NAMED_SKIES, paintSky, skyLook, skyWind, type SkyLook, type SkyWind } from './sky.ts'

/** Redraws a second. Characters that change ten times a second read as weather; more would read as noise. */
const FPS = 10
/** How strongly the drawing shows: faint enough that the forecast over it reads as if nothing were there. */
const STRENGTH = 0.11
const SIZE = 13
const ROW = 15
/** The drawing covers the top of a tall section only: a sky, not a wallpaper. */
const MAX_HEIGHT = 620
/** The moment shown to someone who asked their device for less motion. */
const STILL_AT = 41.3
const MONO = `'JetBrains Mono', ui-monospace, 'Cascadia Mono', Consolas, monospace`

/**
 * A sky named in the address, to look at one that is not outside right now: `/weather?sky=storm`, and
 * `&wind=50` for the wind speed. The names are those of NAMED_SKIES.
 */
function askedFor(): { look: SkyLook | null; wind: number | null } | null {
  const asked = new URLSearchParams(window.location.search)
  const named = NAMED_SKIES[asked.get('sky') ?? '']
  if (!named) return null
  const wind = Number(asked.get('wind') ?? NaN)
  return { look: skyLook(...named), wind: Number.isFinite(wind) ? wind : null }
}

/**
 * The current weather of a forecast, drawn in characters behind the section it is put in (see sky.ts).
 * It fills the top of its parent, which must be positioned; see `.sky` in styles.css.
 */
export function SkyBackground({ forecast, now }: { forecast: Forecast; now: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const asked = askedFor()
  const look = asked ? asked.look : skyLook(forecast.current.code, isNight(forecast, now))
  const wind = skyWind(asked?.wind ?? forecast.current.wind, forecast.current.windFrom)
  // The drawing loop reads the newest sky from here, so a new forecast does not restart it.
  const scene = useRef<{ look: SkyLook | null; wind: SkyWind }>({ look, wind })
  scene.current = { look, wind }
  const repaint = useRef<() => void>(() => {})
  const drawn = look !== null

  useEffect(() => {
    const element = canvas.current
    const host = element?.parentElement?.parentElement
    const context = element?.getContext('2d')
    if (!element || !host || !context) return
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    let width = 0
    let height = 0
    let ratio = 1
    let seen = true

    const measure = () => {
      width = host.clientWidth
      height = Math.min(host.clientHeight, MAX_HEIGHT)
      ratio = Math.min(2, window.devicePixelRatio || 1)
      element.width = Math.round(width * ratio)
      element.height = Math.round(height * ratio)
      element.style.width = `${width}px`
      element.style.height = `${height}px`
    }

    const paint = (t: number) => {
      const { look, wind } = scene.current
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)
      if (!look || width === 0 || height === 0) return
      // Read on every redraw: the theme, the accent and the font can all change under it.
      const style = getComputedStyle(element)
      const ink = style.color
      const accent = style.getPropertyValue('--accent').trim() || ink
      context.font = `${SIZE}px ${/mono/i.test(style.fontFamily) ? style.fontFamily : MONO}`
      context.textBaseline = 'top'
      const colW = context.measureText('M').width || 8
      const grid = { cols: Math.ceil(width / colW), rows: Math.ceil(height / ROW), colW, rowH: ROW }
      let colour = ''
      paintSky(
        (glyph, col, row, alpha, warm) => {
          context.globalAlpha = Math.min(1, alpha * STRENGTH)
          const wanted = warm ? accent : ink
          if (wanted !== colour) context.fillStyle = colour = wanted
          context.fillText(glyph, col * colW, row * ROW)
        },
        grid,
        t,
        look,
        wind,
      )
    }
    repaint.current = () => paint(still.matches ? STILL_AT : performance.now() / 1000)

    let frame = 0
    let last = 0
    // The browser stops calling this while the page is hidden, so a hidden VOID draws nothing.
    const tick = (at: number) => {
      frame = requestAnimationFrame(tick)
      if (still.matches || !seen || at - last < 1000 / FPS - 2) return
      last = at
      paint(at / 1000)
    }

    const resized = new ResizeObserver(() => {
      measure()
      repaint.current()
    })
    resized.observe(host)
    const inView = new IntersectionObserver(([entry]) => (seen = entry?.isIntersecting ?? true))
    inView.observe(element)
    // What a still drawing would otherwise miss: a change of theme or accent, and its typeface arriving.
    const restyled = new MutationObserver(() => repaint.current())
    restyled.observe(document.documentElement, { attributes: true })
    const onStill = () => repaint.current()
    still.addEventListener('change', onStill)
    void document.fonts?.load(`${SIZE}px 'JetBrains Mono'`).then(() => repaint.current())

    measure()
    repaint.current()
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      resized.disconnect()
      inView.disconnect()
      restyled.disconnect()
      still.removeEventListener('change', onStill)
      repaint.current = () => {}
    }
  }, [drawn])

  // A still drawing follows a new forecast; a moving one picks it up at its next redraw.
  useEffect(() => repaint.current(), [JSON.stringify(look), wind.drift, wind.lean])

  if (!drawn) return null
  return (
    <div className="sky" aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  )
}
