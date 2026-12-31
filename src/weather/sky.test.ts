import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NAMED_SKIES, paintSky, skyLook, skyWind, type SkyLook, type SkyWind } from './sky.ts'

const GRID = { cols: 60, rows: 40, colW: 8, rowH: 15 }
const CALM = skyWind(0, null)
const BARE: SkyLook = { cloud: 0, rain: 0, snow: 0, fog: false, sun: 0, stars: false, thunder: false }

type Put = { glyph: string; col: number; row: number; alpha: number; warm: boolean }

function drawn(look: SkyLook, t = 12.5, wind: SkyWind = CALM): Put[] {
  const puts: Put[] = []
  paintSky((glyph, col, row, alpha, warm) => puts.push({ glyph, col, row, alpha, warm }), GRID, t, look, wind)
  return puts
}

const glyphs = (puts: Put[]) => new Set(puts.map((put) => put.glyph))

test('a weather code becomes a sky: sun by day, stars by night, neither under cloud', () => {
  assert.equal(skyLook(1234, false), null, 'a code nobody knows gets no drawing')
  const day = skyLook(0, false)!
  assert.ok(day.sun > 0.9 && !day.stars)
  const night = skyLook(0, true)!
  assert.ok(night.sun === 0 && night.stars)
  const partly = skyLook(2, false)!
  assert.ok(partly.sun > 0 && partly.sun < day.sun, 'a sun half behind cloud is fainter')
  for (const night of [false, true]) {
    const overcast = skyLook(3, night)!
    assert.ok(overcast.sun === 0 && !overcast.stars)
  }
  assert.ok(skyLook(45, false)!.fog && skyLook(45, false)!.sun === 0)
  assert.ok(skyLook(51, false)!.rain < skyLook(63, false)!.rain && skyLook(63, false)!.rain < skyLook(65, false)!.rain, 'heavier rain is drawn heavier')
  assert.ok(skyLook(71, false)!.snow < skyLook(75, false)!.snow)
  assert.ok(skyLook(63, false)!.snow === 0 && skyLook(73, false)!.rain === 0)
  assert.ok(skyLook(95, false)!.thunder && skyLook(95, false)!.rain > 0)
  for (const [name, [code, night]] of Object.entries(NAMED_SKIES)) assert.ok(skyLook(code, night), `the sky called ${name} can be drawn`)
})

test('the wind moves the sky the way it blows, and faster when it blows harder', () => {
  const west = skyWind(30, 270)
  assert.ok(west.drift > 0 && west.lean > 0 && west.push > 0, 'a west wind carries everything to the right')
  const east = skyWind(30, 90)
  assert.ok(east.drift < 0 && east.lean < 0 && east.push < 0)
  assert.ok(Math.abs(skyWind(60, 270).drift) > Math.abs(west.drift) && skyWind(60, 270).lean > west.lean)
  assert.equal(skyWind(500, 270).lean, 1, 'the lean has a limit')
  const north = skyWind(30, 0)
  assert.ok(Math.abs(north.lean) < 0.001 && north.drift !== 0, 'a north wind does not lean the rain, but the clouds still move')
  assert.ok(skyWind(30, null).drift > 0 && skyWind(30, undefined).lean > 0, 'with no bearing the sky drifts to the right')
  assert.equal(skyWind(0, 270).lean, 0)
  assert.ok(skyWind(0, 270).drift > 0, 'in still air the clouds creep')
  assert.equal(skyWind(-5, 270).lean, 0)
})

test('the same moment always gives the same picture, and time changes it', () => {
  const rain = skyLook(63, false)!
  assert.deepEqual(drawn(rain, 7), drawn(rain, 7))
  assert.notDeepEqual(drawn(rain, 7), drawn(rain, 7.1))
})

test('each kind of weather is drawn with its own marks', () => {
  const clear = drawn(skyLook(0, false)!)
  assert.ok(clear.some((put) => put.warm && put.glyph === '@'), 'the sun has a disc in the accent colour')
  assert.ok(clear.filter((put) => put.warm).length > 50, 'and rings around it')
  assert.ok(!drawn(skyLook(0, true)!).some((put) => put.warm), 'the night has no sun')
  assert.ok(drawn({ ...BARE, stars: true }).length > 5, 'but stars')

  assert.ok(glyphs(drawn({ ...BARE, rain: 1 })).has('|'), 'rain falls straight in still air')
  assert.ok(glyphs(drawn({ ...BARE, rain: 1 }, 12.5, skyWind(60, 270))).has('\\'), 'leans right in a west wind')
  assert.ok(glyphs(drawn({ ...BARE, rain: 1 }, 12.5, skyWind(60, 90))).has('/'), 'and left in an east wind')
  assert.ok(drawn({ ...BARE, rain: 1 }).length > drawn({ ...BARE, rain: 0.2 }).length * 2, 'heavy rain is denser')

  assert.ok(drawn({ ...BARE, snow: 1 }).length > drawn(BARE).length + 20)
  assert.ok(drawn({ ...BARE, cloud: 0.9 }).length > drawn({ ...BARE, cloud: 0.2 }).length * 2, 'more cloud fills more of the sky')
  assert.ok(glyphs(drawn({ ...BARE, fog: true })).has('~'))
})

test('a storm flashes now and then, and is quiet between', () => {
  const storm = skyLook(95, false)!
  assert.ok(drawn(storm, 0.05).some((put) => put.warm), 'lightning is in the accent colour')
  assert.ok(!drawn(storm, 3).some((put) => put.warm))
})

test('the drawing fades out before the bottom and never asks for a negative strength', () => {
  for (const [code, night] of Object.values(NAMED_SKIES)) {
    for (const put of drawn(skyLook(code, night)!, 0.05, skyWind(40, 250))) {
      assert.ok(put.row < GRID.rows, 'nothing below the last row')
      assert.ok(Number.isFinite(put.alpha) && put.alpha >= 0)
    }
  }
  const overcast = drawn(skyLook(3, false)!)
  const top = overcast.filter((put) => put.row < 10).reduce((sum, put) => sum + put.alpha, 0)
  const bottom = overcast.filter((put) => put.row >= GRID.rows - 10).reduce((sum, put) => sum + put.alpha, 0)
  assert.ok(bottom < top / 4, 'the bottom rows are far fainter than the top ones')
})
