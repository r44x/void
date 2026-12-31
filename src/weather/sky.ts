/**
 * The sky drawn in characters behind the weather: drifting patches of cloud, rain that leans with the
 * wind, snow, fog, the sun as rings in the accent colour, stars at night, lightning in a storm.
 * Nothing here touches the page or the clock. It says which character goes in which cell at a moment.
 */

/** What a drawing shows of the sky. `cloud`, `rain`, `snow` and `sun` run from 0 (none) to 1 (as much as there is). */
export type SkyLook = { cloud: number; rain: number; snow: number; fog: boolean; sun: number; stars: boolean; thunder: boolean }

// WMO weather codes, as in forecast.ts: how much cloud, rain and snow each one is drawn with.
const BY_CODE: Record<number, [cloud: number, rain: number, snow: number, also?: 'fog' | 'thunder']> = {
  0: [0.05, 0, 0],
  1: [0.18, 0, 0],
  2: [0.42, 0, 0],
  3: [0.92, 0, 0],
  45: [0.3, 0, 0, 'fog'],
  48: [0.3, 0, 0, 'fog'],
  51: [0.65, 0.14, 0],
  53: [0.7, 0.22, 0],
  55: [0.75, 0.3, 0],
  56: [0.7, 0.2, 0],
  57: [0.75, 0.3, 0],
  61: [0.75, 0.36, 0],
  63: [0.82, 0.55, 0],
  65: [0.95, 1, 0],
  66: [0.8, 0.45, 0],
  67: [0.95, 0.9, 0],
  71: [0.7, 0, 0.3],
  73: [0.8, 0, 0.6],
  75: [0.9, 0, 1],
  77: [0.7, 0, 0.3],
  80: [0.6, 0.4, 0],
  81: [0.75, 0.6, 0],
  82: [0.9, 1, 0],
  85: [0.75, 0, 0.5],
  86: [0.9, 0, 0.9],
  95: [1, 0.85, 0, 'thunder'],
  96: [1, 0.85, 0, 'thunder'],
  99: [1, 0.85, 0, 'thunder'],
}

/** How a weather code is drawn, or null for a code we do not know, which gets no drawing. */
export function skyLook(code: number, night: boolean): SkyLook | null {
  const known = BY_CODE[code]
  if (!known) return null
  const [cloud, rain, snow, also] = known
  // The sun and the stars show only where the sky can be seen between the clouds.
  const open = cloud < 0.6 && also !== 'fog'
  return { cloud, rain, snow, fog: also === 'fog', thunder: also === 'thunder', sun: !night && open ? 1 - cloud * 0.7 : 0, stars: night && open }
}

/** Skies by name, for looking at one that is not outside right now (see SkyBackground). */
export const NAMED_SKIES: Record<string, [code: number, night: boolean]> = {
  clear: [0, false],
  night: [0, true],
  partly: [2, false],
  overcast: [3, false],
  fog: [45, false],
  drizzle: [53, false],
  rain: [63, false],
  heavy: [65, false],
  snow: [73, false],
  storm: [95, false],
}

/**
 * What the wind does to the drawing. Positive is toward the right of the screen, taken as east.
 * `drift`: how fast the clouds move. `lean`: how far rain leans, -1 to 1. `push`: how fast snow is carried, in pixels a second.
 */
export type SkyWind = { drift: number; lean: number; push: number }

/** `speed` in km/h; `from` is the bearing the wind blows from, in degrees. With no bearing the sky drifts to the right. */
export function skyWind(speed: number, from: number | null | undefined): SkyWind {
  const kmh = Math.max(0, speed)
  const east = from === null || from === undefined ? 1 : -Math.sin((from * Math.PI) / 180)
  // A wind from the north or south still moves the clouds, only slowly across the screen.
  const across = Math.max(0.25, Math.abs(east))
  return { drift: (east < 0 ? -1 : 1) * (0.012 + kmh * 0.0011 * across), lean: Math.min(1, kmh / 70) * east, push: kmh * 0.9 * east }
}

// ---- noise ----

const fract = (x: number) => x - Math.floor(x)
const hash = (x: number, y: number) => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453)
const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

function noise(x: number, y: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  const u = xf * xf * (3 - 2 * xf)
  const v = yf * yf * (3 - 2 * yf)
  const a = hash(xi, yi)
  const b = hash(xi + 1, yi)
  const c = hash(xi, yi + 1)
  const d = hash(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** Three sizes of noise laid over each other: soft shapes with ragged edges. */
const cloudy = (x: number, y: number) => noise(x, y) * 0.55 + noise(x * 2.1 + 5.2, y * 2.1 + 1.3) * 0.3 + noise(x * 4.3 + 9.1, y * 4.3 + 7.7) * 0.15

// ---- the drawing ----

/** The cells to fill: how many across and down, and the size of one in pixels. */
export type SkyGrid = { cols: number; rows: number; colW: number; rowH: number }

/** Sets one character in a cell. `alpha` is how strongly, 0 to 1 and a little over; `warm` is the accent colour. */
export type PutGlyph = (glyph: string, col: number, row: number, alpha: number, warm: boolean) => void

const CLOUD = '.:-=+*#'
const FOG = '-~='
const SUN = '.:+*'
const FLAKES = '*+.*'
/** A storm flashes twice at the start of every such stretch of seconds. */
const STRIKE_EVERY = 6.5

/** Draws the sky as it is `t` seconds in. The same `t` always gives the same picture. */
export function paintSky(put: PutGlyph, grid: SkyGrid, t: number, look: SkyLook, wind: SkyWind): void {
  const { cols, rows, colW, rowH } = grid
  const height = rows * rowH
  const drift = t * wind.drift
  const low = 0.7 - look.cloud * 0.46
  // Under rain or snow the cloud steps back, so what falls can be seen.
  const thin = look.rain || look.snow ? 0.6 : 1
  const beat = t % STRIKE_EVERY
  const flash = look.thunder && (beat < 0.1 || (beat > 0.22 && beat < 0.3))
  const loud = flash ? 2.4 : 1
  const drops = look.rain ? (look.rain > 0.7 ? 3 : look.rain > 0.35 ? 2 : 1) : 0
  const lean = wind.lean * 1.1
  const stroke = lean > 0.4 ? '\\' : lean < -0.4 ? '/' : '|'
  // The sun sits in the top right corner, and in a narrow column its rings stay narrow too.
  const sun = { x: cols * colW * 0.84, y: Math.min(height * 0.2, 96), r: Math.min(cols * colW * 0.75, height * 0.6, 420) }

  for (let r = 0; r < rows; r++) {
    const y = r * rowH
    // The drawing fades out toward the bottom, so it ends without an edge.
    const fade = 1 - smooth(0.55, 1, r / rows)
    if (fade < 0.02) break
    for (let c = 0; c < cols; c++) {
      const x = c * colW
      let glyph = ''
      let alpha = 0
      let warm = false

      const cloud = smooth(low, low + 0.42, cloudy(x * 0.0062 - drift, y * 0.013 + t * 0.006)) * (0.6 + 0.4 * (1 - y / height)) * (0.6 + 0.4 * look.cloud) * thin
      const fog = look.fog ? smooth(0.36, 0.62, cloudy(x * 0.0016 - drift * 0.6, y * 0.035 + 4.2)) * 0.8 : 0
      // Not every cell is set: the thinner the cloud, the more of them stay empty.
      if (hash(c + 0.5, r + 0.5) < 0.3 + Math.max(cloud, fog) * 0.7) {
        if (fog > cloud && fog > 0.1) {
          glyph = FOG[Math.min(FOG.length - 1, Math.floor(fog * FOG.length))]!
          alpha = 0.3 + fog * 0.6
        } else if (cloud > 0.1) {
          glyph = CLOUD[Math.min(CLOUD.length - 1, Math.floor(cloud * CLOUD.length))]!
          alpha = 0.35 + cloud * 0.65
        }
      }

      if (look.sun > 0) {
        const d = Math.hypot(x - sun.x, y - sun.y) / sun.r
        if (d < 1) {
          // Rings that travel slowly outward from the disc.
          const s = (1 - d) * (1 - d) * (0.68 + 0.32 * Math.sin(d * 26 - t * 1.4)) * look.sun
          if (s > 0.07 && s > cloud * 0.9) {
            glyph = d < 0.045 ? '@' : SUN[Math.min(SUN.length - 1, Math.floor(s * SUN.length * 1.4))]!
            alpha = (0.3 + s) * 1.3
            warm = true
          }
        }
      }

      if (look.stars && !glyph && r < rows * 0.8) {
        const h = hash(c, r)
        if (h > 0.972) {
          glyph = '.+*.'[Math.floor(h * 1000) % 4]!
          alpha = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * (0.5 + fract(h * 37) * 1.5) + h * 90))
        }
      }

      // Rain runs down slanted columns: each has its own speed, length and gap.
      for (let k = 0; k < drops; k++) {
        const column = Math.floor(c - r * lean)
        const own = hash(column, k * 7.3 + 1)
        if (own > 0.25 + look.rain * 0.6) continue
        const period = rows * (1.3 + hash(column, k + 3))
        const back = ((hash(column, k + 9) * period + t * (16 + own * 14)) % period) - r
        const length = 2 + Math.floor(hash(column, k + 5) * 3)
        if (back >= 0 && back < length) {
          glyph = back < length - 1 ? stroke : "'"
          alpha = 1 - back / (length + 1)
          warm = false
        }
      }

      if (glyph) put(glyph, c, r, alpha * fade * loud, warm)
    }
  }

  if (look.snow) {
    const width = cols * colW + 240
    const tall = height + 60
    const count = Math.round((look.snow * cols * colW * height) / 5200)
    for (let i = 0; i < count; i++) {
      const own = hash(i, 13)
      const speed = 0.65 + 0.7 * own
      const x = ((((hash(i, 11) * width + t * wind.push * speed) % width) + width) % width) - 120 + Math.sin(t * 0.7 + i) * 10
      const y = ((hash(i, 12) * tall + t * 24 * speed) % tall) - 30
      const row = Math.round(y / rowH)
      const fade = 1 - smooth(0.55, 1, row / rows)
      if (row >= 0 && fade > 0.02) put(FLAKES[i % FLAKES.length]!, Math.round(x / colW), row, (0.7 + 0.8 * own) * fade, false)
    }
  }

  if (flash) {
    const strike = Math.floor(t / STRIKE_EVERY)
    let c = Math.floor(cols * (0.15 + hash(strike, 1) * 0.7))
    for (let r = 0; r < rows * 0.5; r++) {
      const turn = hash(r, strike + 0.5)
      const step = turn < 0.36 ? -1 : turn < 0.64 ? 0 : 1
      put(step < 0 ? '/' : step > 0 ? '\\' : '|', c, r, 3.2, true)
      c += step
    }
  }
}
