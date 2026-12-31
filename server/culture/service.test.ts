import assert from 'node:assert/strict'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import type { KeyAnswer, SearchAnswer } from '../../shared/culture.ts'
import type { SyncResponse } from '../../shared/protocol.ts'
import type { Fields, Op } from '../../shared/records.ts'
import { fakeNet, testServer } from '../testing.ts'
import { plainDescription } from './sources.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const T0 = Date.UTC(2027, 0, 5, 12)
const KEY = 'a'.repeat(32)

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** The address the server asks TMDB at, built the way the server builds it. */
function tmdb(path: string, params: Record<string, string> = {}, key = KEY): string {
  const url = new URL(`https://api.themoviedb.org/3${path}`)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  url.searchParams.set('api_key', key)
  return url.href
}
const tmdbSearch = (query: string) => tmdb('/search/multi', { query, include_adult: 'false', language: 'en-US', page: '1' })
const tmdbFilm = (id: number) => tmdb(`/movie/${id}`, { language: 'en-US', append_to_response: 'credits' })
const tmdbSeries = (id: number) => tmdb(`/tv/${id}`, { language: 'en-US' })
const BOOK_FIELDS = 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,edition_count'
function bookSearch(q: string, limit = 10): string {
  const url = new URL('https://openlibrary.org/search.json')
  url.searchParams.set('q', q)
  url.searchParams.set('limit', String(limit))
  url.searchParams.set('fields', BOOK_FIELDS)
  return url.href
}

const film = (id: number, title: string, date: string, more: Record<string, unknown> = {}) => ({ id, media_type: 'movie', title, original_title: title, release_date: date, overview: `About ${title}.`, poster_path: `/p${id}.jpg`, ...more })
const series = (id: number, name: string, date: string) => ({ id, media_type: 'tv', name, original_name: name, first_air_date: date, overview: `About ${name}.`, poster_path: `/s${id}.jpg` })
const ARRIVAL = {
  id: 329865, title: 'Arrival', release_date: '2016-11-10', runtime: 116, overview: 'A linguist is recruited by the military.', poster_path: '/p329865.jpg',
  genres: [{ id: 18, name: 'Drama' }, { id: 878, name: 'Science Fiction' }],
  credits: { crew: [{ job: 'Producer', name: 'Someone Else' }, { job: 'Director', name: 'Denis Villeneuve' }] },
}

/** A poster as its site would send it. */
async function jpeg(colour: string): Promise<Response> {
  const bytes = await sharp({ create: { width: 300, height: 450, channels: 3, background: colour } }).jpeg().toBuffer()
  return new Response(bytes as BodyInit, { headers: { 'content-type': 'image/jpeg' } })
}

async function setup(t: TestContext, pages: Parameters<typeof fakeNet>[0] = {}) {
  let time = T0
  const fake = fakeNet({ [tmdb('/authentication')]: json({ success: true }), ...pages })
  const server = testServer(t, { net: fake.net, now: () => time })
  /** Writes to an item as a device would, and waits for the server to have done its part. */
  const write = async (id: string, fields: Fields | 'delete') => {
    // A device's write is later than everything it has seen, the server's own writes included.
    time += 1
    const ts = `${String(time).padStart(13, '0')}-0000-phone`
    const op: Op = fields === 'delete' ? { collection: 'culture', id, ts, deleted: true } : { collection: 'culture', id, ts, fields }
    const res = await server.app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 2, epoch: null, since: 0, ops: [op] }) })
    assert.equal(res.status, 200)
    await server.culture.idle()
  }
  const read = async (id: string): Promise<Fields> => {
    const res = await server.app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 2, epoch: null, since: 0, ops: [] }) })
    const record = ((await res.json()) as SyncResponse).records.find((entry) => entry.collection === 'culture' && entry.id === id)
    assert.ok(record, `item ${id} exists`)
    return record.data
  }
  const search = async (shelf: string, q: string) => (await (await server.app.request(`/api/culture/search?shelf=${shelf}&q=${encodeURIComponent(q)}`)).json()) as SearchAnswer
  const giveKey = async (tmdbKey = KEY) =>
    server.app.request('/api/culture/key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tmdb: tmdbKey }) })
  /** Lets time pass and has the server look at its items again, as its timer would. */
  const later = async (ms: number) => {
    time += ms
    server.culture.wake()
    await server.culture.idle()
  }
  return { ...server, ...fake, write, read, search, giveKey, later, pictures: () => readdirSync(join(server.dir, 'culture')) }
}

const typed = (shelf: 'watch' | 'books', title: string): Fields => ({ shelf, title, typed: title, done: false, at: T0, match: 'wait', matchFrom: T0 })

test('the TMDB key is kept only once TMDB has taken it, and is never handed back', async (t) => {
  const { app, giveKey, search, pages } = await setup(t, { [tmdb('/authentication', {}, 'b'.repeat(32))]: json({ success: false, status_code: 7 }, 401) })
  assert.deepEqual(await search('watch', 'dune'), { results: [], problem: 'no_key' })

  const refused = await giveKey('b'.repeat(32))
  assert.equal(refused.status, 400)
  assert.match(((await refused.json()) as { error: string }).error, /does not know this key/)
  assert.equal((await giveKey('not a key!')).status, 400)
  assert.deepEqual(await (await app.request('/api/culture/key')).json(), { tmdb: { set: false, hint: '' } })

  delete pages[tmdb('/authentication')]
  const unreachable = await giveKey()
  assert.match(((await unreachable.json()) as { error: string }).error, /could not be reached/)

  pages[tmdb('/authentication')] = json({ success: true })
  const taken = await giveKey()
  assert.deepEqual((await taken.json()) as KeyAnswer, { tmdb: { set: true, hint: 'aaaa' } })
  assert.equal(JSON.stringify(await (await app.request('/api/culture/key')).json()).includes(KEY), false)

  assert.deepEqual(await (await giveKey('')).json(), { tmdb: { set: false, hint: '' } }, 'an empty key removes it')
})

test('a long TMDB token goes in a header, not in the address', async (t) => {
  const token = `eyJ${'x'.repeat(60)}.${'y'.repeat(60)}.sig`
  let sent: string | null = null
  const { giveKey } = await setup(t, {
    'https://api.themoviedb.org/3/authentication': (init) => {
      sent = new Headers(init.headers).get('authorization')
      return json({ success: true })
    },
  })
  assert.equal((await giveKey(token)).status, 200)
  assert.equal(sent, `Bearer ${token}`)
})

test('a search lists films and series, leaves people out, and is not asked twice', async (t) => {
  const { app, giveKey, search, asked, pages } = await setup(t, {
    [tmdbSearch('fargo')]: json({ results: [film(275, 'Fargo', '1996-03-08'), { id: 9, media_type: 'person', name: 'William Fargo' }, series(60622, 'Fargo', '2014-04-15'), { id: 3, media_type: 'movie', title: '' }] }),
    'https://image.tmdb.org/t/p/w154/p275.jpg': await jpeg('#335577'),
  })
  await giveKey()
  const { results } = await search('watch', 'fargo')
  assert.deepEqual(results.map(({ preview: _preview, ...rest }) => rest), [
    { source: 'tmdb', ref: 'movie/275', kind: 'film', title: 'Fargo', year: 1996, by: '', summary: 'About Fargo.' },
    { source: 'tmdb', ref: 'tv/60622', kind: 'series', title: 'Fargo', year: 2014, by: '', summary: 'About Fargo.' },
  ])

  const before = asked.length
  assert.deepEqual((await search('watch', '  FARGO ')).results, results, 'the same words, however typed')
  assert.equal(asked.length, before, 'cost no second request')
  assert.deepEqual((await search('watch', 'f')).results, [], 'one letter is not searched for')
  assert.equal(asked.length, before)

  // The small picture comes from this server, for an address it signed itself.
  const preview = await app.request(results[0]!.preview!)
  assert.equal(preview.status, 200)
  assert.equal(preview.headers.get('content-type'), 'image/webp')
  assert.ok(((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width ?? 0) <= 160)
  const forged = results[0]!.preview!.replace(/[^/]+$/, Buffer.from('https://image.tmdb.org/t/p/w154/other.jpg').toString('base64url'))
  assert.equal((await app.request(forged)).status, 404)
  // Asked again, the picture is at hand.
  delete pages['https://image.tmdb.org/t/p/w154/p275.jpg']
  assert.equal((await app.request(results[0]!.preview!)).status, 200)
  assert.equal((await app.request('/api/culture/search?shelf=music&q=x')).status, 400)
})

test('a search still waiting its turn when the next one arrives is never sent', async (t) => {
  let answer: (res: Response) => void = () => {}
  const { giveKey, search, asked } = await setup(t, {
    [tmdbSearch('ar')]: () => new Promise<Response>((resolve) => (answer = resolve)),
    [tmdbSearch('arr')]: json({ results: [] }),
    [tmdbSearch('arri')]: json({ results: [film(329865, 'Arrival', '2016-11-10')] }),
  })
  await giveKey()
  const first = search('watch', 'ar')
  await new Promise((resolve) => setTimeout(resolve, 5))
  const second = search('watch', 'arr')
  const third = search('watch', 'arri')
  await new Promise((resolve) => setTimeout(resolve, 5))
  answer(json({ results: [] }))
  assert.deepEqual(await first, { results: [] })
  assert.deepEqual(await second, { results: [], superseded: true })
  assert.equal((await third).results[0]?.title, 'Arrival')
  assert.equal(asked.includes(tmdbSearch('arr')), false)
})

test('a source that says it is busy is left alone for as long as it asks', async (t) => {
  const { giveKey, search, asked, pages, later } = await setup(t, { [tmdbSearch('heat')]: json({}, 429, { 'retry-after': '120' }) })
  await giveKey()
  assert.deepEqual(await search('watch', 'heat'), { results: [], problem: 'busy', waitSeconds: 120 })
  const before = asked.length
  const again = await search('watch', 'heat 1995')
  assert.equal(again.problem, 'busy')
  assert.equal(asked.length, before, 'nothing is sent meanwhile')

  pages[tmdbSearch('heat')] = json({ results: [film(949, 'Heat', '1995-12-15')] })
  await later(121_000)
  assert.equal((await search('watch', 'heat')).results[0]?.title, 'Heat')
})

test('an item picked from a search gets its details and its poster from the source', async (t) => {
  const { app, giveKey, write, read, pictures, culture } = await setup(t, {
    [tmdbFilm(329865)]: json(ARRIVAL),
    'https://image.tmdb.org/t/p/w500/p329865.jpg': await jpeg('#224466'),
  })
  await giveKey()
  await write('f1', { shelf: 'watch', kind: 'film', title: 'Arrival', year: 2016, done: false, at: T0, source: 'tmdb', ref: 'movie/329865' })
  const item = await read('f1')
  assert.deepEqual(
    { by: item.by, length: item.length, genres: item.genres, summary: item.summary, infoFor: item.infoFor },
    { by: 'Denis Villeneuve', length: 116, genres: 'Drama, Science Fiction', summary: 'A linguist is recruited by the military.', infoFor: 'tmdb:movie/329865' },
  )
  assert.match(String(item.picture), /^[0-9a-f]{12}$/)
  assert.deepEqual(pictures(), ['f1'])
  const picture = await app.request(`/api/culture/picture/f1/${String(item.picture)}`)
  assert.equal(picture.headers.get('content-type'), 'image/webp')
  assert.match(picture.headers.get('cache-control') ?? '', /immutable/)
  assert.equal((await sharp(Buffer.from(await picture.arrayBuffer())).metadata()).width, 300, 'kept at its own size, not blown up')
  assert.equal((await app.request('/api/culture/picture/nope/x')).status, 404)

  // Marking it watched is the device's business and asks the source nothing.
  await write('f1', { done: true, at: T0 + 5 })
  assert.equal((await read('f1')).done, true)

  // Removed, its poster goes at the next tidy.
  await write('f1', 'delete')
  culture.tidy()
  assert.deepEqual(pictures(), [])
})

test('a typed title is matched when it plainly means one thing, and left to the user when it does not', async (t) => {
  const { giveKey, write, read } = await setup(t, {
    [tmdbSearch('arrival')]: json({ results: [film(329865, 'Arrival', '2016-11-10'), film(77, 'The Arrival', '1996-05-31')] }),
    [tmdbFilm(329865)]: json({ ...ARRIVAL, poster_path: null }),
    [tmdbSearch('fargo')]: json({ results: [film(275, 'Fargo', '1996-03-08'), series(60622, 'Fargo', '2014-04-15')] }),
    [tmdbSearch('fargo 2014')]: json({ results: [] }),
    [tmdbSeries(60622)]: json({ id: 60622, name: 'Fargo', first_air_date: '2014-04-15', number_of_seasons: 5, created_by: [{ name: 'Noah Hawley' }], genres: [{ name: 'Crime' }], overview: 'Various chronicles of deception.', poster_path: null }),
    [tmdbSearch('zzyzx road trip')]: json({ results: [] }),
  })
  await giveKey()

  // "The Arrival" is another title once the article is set aside... so two things are called this.
  await write('a', typed('watch', 'arrival'))
  assert.equal((await read('a')).match, 'choose')

  await write('b', typed('watch', 'fargo'))
  assert.equal((await read('b')).match, 'choose', 'a film and a series share the name')

  await write('c', typed('watch', 'fargo 2014'))
  const c = await read('c')
  assert.deepEqual(
    { match: c.match, ref: c.ref, kind: c.kind, title: c.title, typed: c.typed, year: c.year, by: c.by, length: c.length, infoFor: c.infoFor },
    { match: 'auto', ref: 'tv/60622', kind: 'series', title: 'Fargo', typed: 'fargo 2014', year: 2014, by: 'Noah Hawley', length: 5, infoFor: 'tmdb:tv/60622' },
  )

  await write('d', typed('watch', 'zzyzx road trip'))
  assert.equal((await read('d')).match, 'none')
})

test('of two things with one name, the far better known is taken; two known ones are left to the user', async (t) => {
  const { giveKey, write, read } = await setup(t, {
    [tmdbSearch('heat')]: json({ results: [film(949, 'Heat', '1995-12-15', { vote_count: 7200 }), film(11983, 'Heat', '1986-11-12', { vote_count: 210 }), film(5, 'Heat', '1972-10-06', { vote_count: 30 })] }),
    [tmdbFilm(949)]: json({ id: 949, title: 'Heat', release_date: '1995-12-15', runtime: 170, poster_path: null }),
    [tmdbSearch('dune')]: json({ results: [film(438631, 'Dune', '2021-09-15', { vote_count: 12000 }), film(841, 'Dune', '1984-12-14', { vote_count: 3000 })] }),
    [bookSearch('neuromancer')]: json({
      docs: [
        { key: '/works/OL27258W', title: 'Neuromancer', author_name: ['William Gibson'], first_publish_year: 1984, edition_count: 66 },
        { key: '/works/OL2W', title: 'Neuromancer', author_name: ['William Gibson'], first_publish_year: 2014, edition_count: 2 },
        { key: '/works/OL3W', title: 'Neuromancer', author_name: ['Chuck Russell'], edition_count: 1 },
      ],
    }),
    [bookSearch('hyperion')]: json({
      docs: [
        { key: '/works/OL4W', title: 'Hyperion', author_name: ['Dan Simmons'], first_publish_year: 1989, edition_count: 26 },
        { key: '/works/OL5W', title: 'Hyperion', author_name: ['Friedrich Hölderlin'], first_publish_year: 1921, edition_count: 22 },
      ],
    }),
  })
  await giveKey()
  await write('heat', typed('watch', 'heat'))
  assert.deepEqual({ match: (await read('heat')).match, ref: (await read('heat')).ref }, { match: 'auto', ref: 'movie/949' })
  await write('dune', typed('watch', 'dune'))
  assert.equal((await read('dune')).match, 'choose')
  await write('n', typed('books', 'neuromancer'))
  assert.deepEqual({ match: (await read('n')).match, ref: (await read('n')).ref }, { match: 'auto', ref: 'OL27258W' })
  await write('h', typed('books', 'hyperion'))
  assert.equal((await read('h')).match, 'choose')
})

test('a title with no match is looked for again once a day, for a month, and afresh when asked', async (t) => {
  const { giveKey, write, read, asked, pages, later } = await setup(t, { [tmdbSearch('the odyssey')]: json({ results: [] }) })
  await giveKey()
  await write('x', typed('watch', 'the odyssey'))
  const asks = () => asked.filter((url) => url === tmdbSearch('the odyssey')).length
  assert.equal(asks(), 1)

  await later(2 * 60 * MINUTE)
  assert.equal(asks(), 1, 'not within the day')
  // The answer to a search is remembered for half a day, so the daily try asks afresh.
  await later(DAY)
  assert.equal(asks(), 2)

  await later(31 * DAY)
  assert.equal(asks(), 2, 'after a month it is left alone')

  // "Try again" on a device starts the month over. By now the film has come out.
  pages[tmdbSearch('the odyssey')] = json({ results: [film(1368337, 'The Odyssey', '2026-07-15')] })
  pages[tmdbFilm(1368337)] = json({ id: 1368337, title: 'The Odyssey', release_date: '2026-07-15', runtime: 0, genres: [], overview: '', poster_path: null })
  await write('x', { match: 'wait', matchFrom: T0 + 33 * DAY })
  const item = await read('x')
  assert.deepEqual({ match: item.match, ref: item.ref, title: item.title }, { match: 'auto', ref: 'movie/1368337', title: 'The Odyssey' })
})

test('a title typed before there was a key waits for one', async (t) => {
  const { giveKey, write, read, culture } = await setup(t, { [tmdbSearch('heat')]: json({ results: [film(949, 'Heat', '1995-12-15')] }), [tmdbFilm(949)]: json({ id: 949, title: 'Heat', release_date: '1995-12-15', runtime: 170, poster_path: null }) })
  await write('h', typed('watch', 'heat'))
  assert.equal((await read('h')).match, 'wait')
  await giveKey()
  await culture.idle()
  assert.deepEqual({ match: (await read('h')).match, length: (await read('h')).length }, { match: 'auto', length: 170 })
})

test('books come from Open Library: the search, then what the work is about, then its cover', async (t) => {
  const doc = { key: '/works/OL893415W', title: 'Dune', author_name: ['Frank Herbert'], first_publish_year: 1965, cover_i: 11481354, number_of_pages_median: 604 }
  const { write, read, search, pictures } = await setup(t, {
    [bookSearch('dune frank herbert')]: json({ docs: [doc, { key: '/works/OL1W', title: 'Dune Messiah', author_name: ['Frank Herbert'], first_publish_year: 1969 }, { key: '/authors/OL2A', title: 'not a work' }] }),
    [bookSearch('key:/works/OL893415W', 1)]: json({ docs: [doc] }),
    'https://openlibrary.org/works/OL893415W.json': json({ title: 'Dune', description: { type: '/type/text', value: 'Set on the desert planet Arrakis.\n\n----------\nAlso contained in: [Dune Chronicles](https://example)' }, covers: [11481354] }),
    'https://covers.openlibrary.org/b/id/11481354-L.jpg?default=false': await jpeg('#aa7733'),
  })
  const { results } = await search('books', 'dune frank herbert')
  assert.deepEqual(results.map((result) => [result.ref, result.title, result.by, result.year]), [['OL893415W', 'Dune', 'Frank Herbert', 1965], ['OL1W', 'Dune Messiah', 'Frank Herbert', 1969]])
  assert.match(results[0]!.preview ?? '', /^\/api\/culture\/preview\//)
  assert.equal(results[1]!.preview, null)

  await write('b1', typed('books', 'dune frank herbert'))
  const book = await read('b1')
  assert.deepEqual(
    { match: book.match, source: book.source, ref: book.ref, kind: book.kind, title: book.title, by: book.by, year: book.year, length: book.length, summary: book.summary },
    { match: 'auto', source: 'openlibrary', ref: 'OL893415W', kind: 'book', title: 'Dune', by: 'Frank Herbert', year: 1965, length: 604, summary: 'Set on the desert planet Arrakis.' },
  )
  assert.deepEqual(pictures(), ['b1'])
})

test('what Open Library says a book is about is kept as plain words', () => {
  assert.equal(
    plainDescription('The first of *William Gibson*\'s trilogy, **Neuromancer** ranks with *1984* and _Brave New World_. See [the wiki](https://example.org/x) and [this][1].\n\n[1]: https://example.org/y\n\n----------\nAlso contained in:\n- [Omnibus](https://openlibrary.org/works/OL1W)').replace(/\s+/g, ' ').trim(),
    "The first of William Gibson's trilogy, Neuromancer ranks with 1984 and Brave New World. See the wiki and this.",
  )
  assert.equal(plainDescription('A snake_case_word and 2 * 3 * 4 stay as they are.'), 'A snake_case_word and 2 * 3 * 4 stay as they are.')
  assert.equal(plainDescription('Plain.\n([source][1])\n[1]: https://x'), 'Plain.')
})

test('a match changed by hand is looked up afresh; one set aside loses its poster', async (t) => {
  const { giveKey, write, read, pictures, culture } = await setup(t, {
    [tmdbFilm(1)]: json({ id: 1, title: 'Dune', release_date: '1984-12-14', runtime: 137, overview: 'The old one.', poster_path: '/old.jpg' }),
    [tmdbFilm(2)]: json({ id: 2, title: 'Dune', release_date: '2021-09-15', runtime: 155, overview: 'The new one.', poster_path: '/new.jpg' }),
    'https://image.tmdb.org/t/p/w500/old.jpg': await jpeg('#111111'),
    'https://image.tmdb.org/t/p/w500/new.jpg': await jpeg('#eeeeee'),
  })
  await giveKey()
  await write('d', { shelf: 'watch', kind: 'film', title: 'Dune', typed: 'dune', year: 1984, done: false, at: T0, source: 'tmdb', ref: 'movie/1' })
  const old = await read('d')
  assert.equal(old.length, 137)

  await write('d', { ref: 'movie/2', year: 2021 })
  const now = await read('d')
  assert.deepEqual({ length: now.length, summary: now.summary, infoFor: now.infoFor }, { length: 155, summary: 'The new one.', infoFor: 'tmdb:movie/2' })
  assert.notEqual(now.picture, old.picture)

  // "Keep as typed": the device clears what the source gave, and the server lets go of the file.
  await write('d', { source: '', ref: '', match: 'typed', title: 'dune', kind: '', year: 0, by: '', length: 0, genres: '', summary: '', picture: '', infoFor: '' })
  culture.tidy()
  assert.deepEqual(pictures(), [])
  assert.equal((await read('d')).match, 'typed')
})

test('a source out of reach is tried again later, and what TMDB gave is renewed before six months are up', async (t) => {
  const { giveKey, write, read, asked, pages, later, pictures, dir } = await setup(t)
  await giveKey()
  await write('f', { shelf: 'watch', kind: 'film', title: 'Arrival', year: 2016, done: false, at: T0, source: 'tmdb', ref: 'movie/329865' })
  assert.equal((await read('f')).infoFor, undefined, 'TMDB did not answer')

  pages[tmdbFilm(329865)] = json(ARRIVAL)
  await later(30_000)
  assert.equal((await read('f')).infoFor, undefined, 'not yet: it was put off for a minute')
  // The details arrive; the poster's site is still out of reach, so the item is not done.
  await later(MINUTE)
  assert.deepEqual({ by: (await read('f')).by, infoFor: (await read('f')).infoFor }, { by: 'Denis Villeneuve', infoFor: undefined })
  pages['https://image.tmdb.org/t/p/w500/p329865.jpg'] = await jpeg('#224466')
  await later(6 * MINUTE)
  assert.equal((await read('f')).infoFor, 'tmdb:movie/329865')
  assert.deepEqual(pictures(), ['f'])

  const count = () => asked.filter((url) => url === tmdbFilm(329865)).length
  const before = count()
  await later(100 * DAY)
  assert.equal(count(), before, 'not asked again for months')
  pages[tmdbFilm(329865)] = json({ ...ARRIVAL, runtime: 118 })
  await later(60 * DAY)
  assert.equal(count(), before + 1)
  assert.equal((await read('f')).length, 118)

  // A poster's file that has gone (the data folder was put back without it) is fetched again.
  rmSync(join(dir, 'culture', 'f'))
  await later(MINUTE)
  assert.equal(existsSync(join(dir, 'culture', 'f')), true)
})

test('the export lists both shelves, newest first', async (t) => {
  const { app, write } = await setup(t)
  await write('a', { shelf: 'watch', kind: 'film', title: 'Heat', year: 1995, done: true, at: T0, source: 'tmdb', ref: 'movie/949', by: 'Michael Mann' })
  await write('b', { shelf: 'watch', title: 'something typed', typed: 'something typed', done: false, at: T0 + 1000, match: 'typed' })
  await write('c', { shelf: 'books', kind: 'book', title: 'Dune', year: 1965, done: false, at: T0, source: 'openlibrary', ref: 'OL893415W' })
  const res = await app.request('/api/export/culture.json')
  assert.match(res.headers.get('content-disposition') ?? '', /void-culture\.json/)
  const body = (await res.json()) as { watch: unknown[]; books: unknown[] }
  assert.deepEqual(body.watch, [
    { title: 'something typed', status: 'to watch', date: new Date(T0 + 1000).toISOString() },
    { title: 'Heat', kind: 'film', year: 1995, by: 'Michael Mann', status: 'watched', date: new Date(T0).toISOString(), link: 'https://www.themoviedb.org/movie/949' },
  ])
  assert.deepEqual(body.books, [{ title: 'Dune', kind: 'book', year: 1965, status: 'to read', date: new Date(T0).toISOString(), link: 'https://openlibrary.org/works/OL893415W' }])
})
