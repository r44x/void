import assert from 'node:assert/strict'
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import type { VisionFile, VisionLink } from '../../shared/protocol.ts'
import { findPagePreview } from '../feeds/html.ts'
import { fakeNet, testServer } from '../testing.ts'
import { cleanName, nameFromDownload, sortFile } from './kinds.ts'
import { zip, zipEntryFor } from './zip.ts'

const stamp = (ms: number) => `${String(ms).padStart(13, '0')}-0000-devA`
const bytes = (...values: (number | string)[]) => new Uint8Array(values.flatMap((value) => (typeof value === 'string' ? [...Buffer.from(value, 'latin1')] : [value])))
const pad = (head: Uint8Array, length = 64) => {
  const out = new Uint8Array(length)
  out.set(head)
  return out
}
const photo = (width = 1600, height = 1000) => sharp({ create: { width, height, channels: 3, background: '#274060' } }).jpeg().toBuffer()

/** A WAV file of silence: the simplest sound file there is. */
function wav(seconds = 1): Buffer {
  const rate = 8000
  const data = Buffer.alloc(rate * seconds)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate, 28)
  head.writeUInt16LE(1, 32)
  head.writeUInt16LE(8, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

function setup(t: TestContext, options: Parameters<typeof testServer>[1] = {}) {
  const server = testServer(t, options)
  const { app } = server
  const piece = (id: string, at: number, body: Uint8Array) =>
    app.request(`/api/vision/upload/${id}?at=${at}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: body as BodyInit })
  const finish = (id: string, name: string, type = '', size?: number) =>
    app.request(`/api/vision/upload/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, type, size }) })
  const upload = async (id: string, name: string, body: Uint8Array, type = ''): Promise<VisionFile> => {
    assert.equal((await piece(id, 0, body)).status, 200)
    const res = await finish(id, name, type, body.byteLength)
    assert.equal(res.status, 200)
    return (await res.json()) as VisionFile
  }
  const link = async (url: string, typed = true) => {
    const res = await app.request('/api/vision/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, typed }) })
    return { status: res.status, body: (await res.json()) as VisionLink & { error?: string } }
  }
  const sync = (ops: unknown[]) =>
    app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 2, epoch: null, since: 0, ops }) })
  return { ...server, piece, finish, upload, link, sync }
}

test('a file is taken for what its first bytes say, and the name settles what they leave open', () => {
  const kind = (head: Uint8Array, name = 'x', claimed = '') => sortFile(pad(head), name, claimed)
  assert.deepEqual(kind(bytes(0xff, 0xd8, 0xff, 0xe0)), { kind: 'image', type: 'image/jpeg' })
  assert.deepEqual(kind(bytes('GIF89a')), { kind: 'image', type: 'image/gif' })
  assert.deepEqual(kind(bytes('fLaC')), { kind: 'audio', type: 'audio/flac' })
  assert.deepEqual(kind(bytes('RIFF', 0, 0, 0, 0, 'WAVE')), { kind: 'audio', type: 'audio/wav' })
  assert.deepEqual(kind(bytes('OggS')), { kind: 'audio', type: 'audio/ogg' })
  assert.deepEqual(kind(bytes('OggS'), 'film.ogv'), { kind: 'video', type: 'video/ogg' })
  assert.deepEqual(kind(bytes('ID3', 4, 0)), { kind: 'audio', type: 'audio/mpeg' })
  assert.deepEqual(kind(bytes(0xff, 0xfb, 0x90), 'song.mp3'), { kind: 'audio', type: 'audio/mpeg' })
  assert.deepEqual(kind(bytes(0xff, 0xfb, 0x90), 'mystery.bin').kind, 'file', 'the bits that open an MP3 frame are not proof by themselves')
  assert.deepEqual(kind(bytes(0, 0, 0, 0x20, 'ftypisom')), { kind: 'video', type: 'video/mp4' })
  assert.deepEqual(kind(bytes(0, 0, 0, 0x20, 'ftypM4A ')), { kind: 'audio', type: 'audio/mp4' })
  assert.deepEqual(kind(bytes(0, 0, 0, 0x20, 'ftypisom'), 'talk.m4a'), { kind: 'audio', type: 'audio/mp4' })
  assert.deepEqual(kind(bytes(0, 0, 0, 0x14, 'ftypqt  ')), { kind: 'video', type: 'video/quicktime' })
  assert.deepEqual(kind(bytes(0, 0, 0, 0x18, 'ftypheic')).kind, 'file', 'a picture no browser shows is a plain file')
  assert.deepEqual(kind(bytes(0x1a, 0x45, 0xdf, 0xa3)), { kind: 'video', type: 'video/webm' })
  assert.deepEqual(kind(bytes(0x1a, 0x45, 0xdf, 0xa3), 'voice.weba'), { kind: 'audio', type: 'audio/webm' })
  assert.deepEqual(kind(bytes('%PDF-1.7'), 'paper.pdf', 'application/pdf'), { kind: 'file', type: 'application/octet-stream' })
  assert.deepEqual(kind(bytes('<html><script>'), 'page.jpg', 'image/jpeg'), { kind: 'file', type: 'application/octet-stream' }, 'a claim alone makes nothing a picture')
  assert.equal(sortFile(bytes('hi'), 'tiny.txt', '').kind, 'file')
})

test('file names are made safe to show and to save under', () => {
  assert.equal(cleanName('C:\\Users\\me\\holiday.jpg'), 'holiday.jpg')
  assert.equal(cleanName('../../etc/passwd'), 'passwd')
  assert.equal(cleanName('a<b>:"c|d?.txt'), 'abcd.txt')
  assert.equal(cleanName('...'), 'file')
  assert.equal(cleanName(''), 'file')
  assert.equal(cleanName('Ünïcødé 写真.png'), 'Ünïcødé 写真.png')
  assert.equal(nameFromDownload('https://x.example/a/b/song%20one.mp3?x=1', null), 'song one.mp3')
  assert.equal(nameFromDownload('https://x.example/get', 'attachment; filename="report.pdf"'), 'report.pdf')
  assert.equal(nameFromDownload('https://x.example/get', `attachment; filename="x.bin"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`), 'résumé.pdf')
  assert.equal(nameFromDownload('https://x.example/', null), 'file')
})

test('a picture sent in pieces is kept, described and given a small version', async (t) => {
  const { upload, piece, finish, app, dir } = setup(t)
  const jpeg = await photo()
  const half = Math.floor(jpeg.length / 2)
  assert.deepEqual(await (await piece('aaaaaaaa01', 0, jpeg.subarray(0, half))).json(), { have: half })
  assert.deepEqual(await (await piece('aaaaaaaa01', half, jpeg.subarray(half))).json(), { have: jpeg.length })
  const res = await finish('aaaaaaaa01', 'holiday.jpg', 'image/jpeg', jpeg.length)
  const file = (await res.json()) as VisionFile
  assert.deepEqual(file, { id: 'aaaaaaaa01', kind: 'image', type: 'image/jpeg', name: 'holiday.jpg', size: jpeg.length, small: 'aaaaaaaa01', w: 1600, h: 1000 })
  assert.ok(!existsSync(join(dir, 'vision', 'aaaaaaaa01.part')))

  const whole = await app.request('/api/vision/file/aaaaaaaa01')
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'image/jpeg')
  assert.equal(whole.headers.get('x-content-type-options'), 'nosniff')
  assert.match(whole.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.match(whole.headers.get('cache-control') ?? '', /immutable/)
  assert.equal(whole.headers.get('content-disposition'), null)
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), jpeg)

  const small = await app.request('/api/vision/small/aaaaaaaa01')
  assert.equal(small.headers.get('content-type'), 'image/webp')
  const meta = await sharp(Buffer.from(await small.arrayBuffer())).metadata()
  assert.deepEqual([meta.width, meta.height], [720, 450])

  assert.deepEqual(await (await finish('aaaaaaaa01', 'other.jpg')).json(), file, 'asking again for a kept file answers the same')
  assert.equal((await piece('aaaaaaaa01', 0, jpeg)).status, 409, 'a kept file is not written over')
  await upload('aaaaaaaa02', 'again.jpg', jpeg)
})

test('a piece can be sent again, one out of turn is refused with how much is held', async (t) => {
  const { piece, finish } = setup(t)
  const data = new Uint8Array(3000).map((_, i) => i % 251)
  assert.equal((await piece('bbbbbbbb01', 0, data.subarray(0, 1000))).status, 200)
  const early = await piece('bbbbbbbb01', 2000, data.subarray(2000))
  assert.equal(early.status, 409)
  assert.equal(((await early.json()) as { have: number }).have, 1000)
  assert.equal((await piece('bbbbbbbb01', 1000, data.subarray(1000, 2000))).status, 200)
  assert.deepEqual(await (await piece('bbbbbbbb01', 1000, data.subarray(1000, 2000))).json(), { have: 2000 }, 'the same piece again changes nothing')
  const short = await finish('bbbbbbbb01', 'data.bin', '', 3000)
  assert.equal(short.status, 409, 'an upload that is not whole is not finished')
  assert.equal((await piece('bbbbbbbb01', 2000, data.subarray(2000))).status, 200)
  const file = (await (await finish('bbbbbbbb01', 'data.bin', '', 3000)).json()) as VisionFile
  assert.deepEqual(file, { id: 'bbbbbbbb01', kind: 'file', type: 'application/octet-stream', name: 'data.bin', size: 3000, small: null })

  for (const bad of ['../etc', 'UPPERCASE1', 'short', 'has space1']) {
    assert.notEqual((await piece(encodeURIComponent(bad), 0, data)).status, 200, `${bad} is no id for a file`)
  }
  assert.equal((await finish('cccccccc01', 'nothing.bin')).status, 404)
  assert.equal((await piece('dddddddd01', 0, new Uint8Array())).status, 200)
  assert.equal((await finish('dddddddd01', 'empty.bin')).status, 400, 'an empty file is not kept')
})

test('a plain file is only ever sent to be saved, under its own name, and never as what it claims to be', async (t) => {
  const { upload, app } = setup(t)
  const page = Buffer.from('<!doctype html><script>alert(1)</script>')
  const file = await upload('eeeeeeee01', 'näive "page".html', page, 'text/html')
  assert.equal(file.kind, 'file')
  const res = await app.request('/api/vision/file/eeeeeeee01')
  assert.equal(res.headers.get('content-type'), 'application/octet-stream')
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="n_ive page.html"; filename*=UTF-8''n%C3%A4ive%20page.html`)
  assert.equal((await app.request('/api/vision/small/eeeeeeee01')).status, 404)
  assert.equal((await app.request('/api/vision/file/nosuchfile1')).status, 404)
  assert.equal((await app.request('/api/vision/file/..%2Fvoid.db')).status, 404)

  const jpeg = await photo(200, 100)
  await upload('eeeeeeee02', 'p.jpg', jpeg)
  const saved = await app.request('/api/vision/file/eeeeeeee02?save')
  assert.match(saved.headers.get('content-disposition') ?? '', /^attachment; filename="p.jpg"/, 'a picture is saved when asked')

  const broken = await upload('eeeeeeee03', 'broken.jpg', bytes(0xff, 0xd8, 0xff, 0xe0, 'not really a picture at all'))
  assert.equal(broken.kind, 'file', 'a picture that cannot be read is kept as a plain file')
})

test('a file is sent in the parts a player asks for', async (t) => {
  const { upload, app } = setup(t)
  const data = new Uint8Array(1000).map((_, i) => i % 256)
  await upload('ffffffff01', 'data.bin', data)
  const part = async (range: string) => {
    const res = await app.request('/api/vision/file/ffffffff01', { headers: { range } })
    return { status: res.status, range: res.headers.get('content-range'), length: res.headers.get('content-length'), body: new Uint8Array(await res.arrayBuffer()) }
  }
  const middle = await part('bytes=100-199')
  assert.deepEqual([middle.status, middle.range, middle.length], [206, 'bytes 100-199/1000', '100'])
  assert.deepEqual(middle.body, data.subarray(100, 200))
  const rest = await part('bytes=900-')
  assert.deepEqual([rest.status, rest.range, rest.body.length], [206, 'bytes 900-999/1000', 100])
  const last = await part('bytes=-10')
  assert.deepEqual([last.range, [...last.body]], ['bytes 990-999/1000', [...data.subarray(990)]])
  const over = await part('bytes=500-5000')
  assert.deepEqual([over.status, over.range], [206, 'bytes 500-999/1000'])
  assert.deepEqual([(await part('bytes=1000-')).status, (await part('bytes=1000-')).range], [416, 'bytes */1000'])
  assert.equal((await part('nonsense')).status, 200)
  const whole = await app.request('/api/vision/file/ffffffff01')
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  assert.equal(whole.headers.get('content-encoding'), null, 'files are never compressed on the way')
})

test('a track gives its length, and a video takes the picture a device made of it', async (t) => {
  const { upload, app } = setup(t)
  const track = await upload('gggggggg01', 'silence.wav', wav(2))
  assert.deepEqual([track.kind, track.type, track.secs, track.small], ['audio', 'audio/wav', 2, null])

  const film = await upload('gggggggg02', 'clip.mp4', pad(bytes(0, 0, 0, 0x20, 'ftypisom'), 400))
  assert.deepEqual([film.kind, film.type, film.small], ['video', 'video/mp4', null])
  assert.equal((await app.request('/api/vision/small/gggggggg02')).status, 404)
  const put = (id: string, body: Uint8Array) => app.request(`/api/vision/small/${id}`, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: body as BodyInit })
  const made = await put('gggggggg02', await photo(1920, 1080))
  assert.deepEqual(await made.json(), { small: 'gggggggg02', w: 720, h: 405 })
  assert.equal((await app.request('/api/vision/small/gggggggg02')).headers.get('content-type'), 'image/webp')
  assert.equal((await put('gggggggg02', bytes('<svg onload=alert(1)>'))).status, 400)
  assert.equal((await put('nosuchfile1', await photo(10, 10))).status, 404)
})

test('a link to a page becomes its title, description and picture; a link to a file keeps the file', async (t) => {
  const jpeg = await photo(1200, 630)
  const page = `<!doctype html><html><head><title>Plain title</title>
    <meta property="og:title" content="A  better
      title"><meta name="description" content="What the page is about.">
    <meta property="og:site_name" content="Example Site"><meta property="og:image" content="/cover.jpg"></head><body>${'x'.repeat(5000)}</body></html>`
  const { net, asked } = fakeNet({
    'https://example.com/post': new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    'https://example.com/cover.jpg': new Response(jpeg as BodyInit, { headers: { 'content-type': 'image/jpeg' } }),
    'https://example.com/bare': new Response('<html><head></head><body>nothing to say</body></html>', { headers: { 'content-type': 'text/html' } }),
    'https://example.com/moved': new Response(null, { status: 302, headers: { location: '/post' } }),
    'https://cdn.example/files/photo.jpg': new Response(jpeg as BodyInit, { headers: { 'content-type': 'image/jpeg' } }),
    'https://cdn.example/get?id=7': new Response(wav() as BodyInit, { headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="voice memo.wav"' } }),
    'https://example.com/gone': new Response('no', { status: 404 }),
    'https://example.com/busy': new Response('later', { status: 503 }),
  })
  const { link, app } = setup(t, { net })

  const read = await link('https://example.com/post')
  assert.equal(read.status, 200)
  assert.ok(read.body.is === 'page')
  assert.deepEqual([read.body.title, read.body.about, read.body.by, read.body.url], ['A better title', 'What the page is about.', 'Example Site', 'https://example.com/post'])
  assert.deepEqual([read.body.w, read.body.h], [720, 378])
  const picture = await app.request(`/api/vision/small/${read.body.small}`)
  assert.equal(picture.headers.get('content-type'), 'image/webp')
  assert.equal((await app.request(`/api/vision/file/${read.body.small}`)).status, 404, 'of a preview only the small picture is kept')

  const bare = await link('https://example.com/bare')
  assert.ok(bare.body.is === 'page')
  assert.deepEqual([bare.body.title, bare.body.about, bare.body.small], ['', '', null])
  const moved = await link('https://example.com/moved')
  assert.ok(moved.body.is === 'page' && moved.body.url === 'https://example.com/post', 'the address after the redirect is the one kept')

  const kept = await link('https://cdn.example/files/photo.jpg')
  assert.ok(kept.body.is === 'file')
  assert.deepEqual([kept.body.file.kind, kept.body.file.name, kept.body.file.w, kept.body.file.size], ['image', 'photo.jpg', 1200, jpeg.length])
  assert.deepEqual(Buffer.from(await (await app.request(`/api/vision/file/${kept.body.file.id}`)).arrayBuffer()), jpeg)
  const memo = await link('https://cdn.example/get?id=7')
  assert.ok(memo.body.is === 'file')
  assert.deepEqual([memo.body.file.kind, memo.body.file.name], ['audio', 'voice memo.wav'])

  assert.equal((await link('https://example.com/gone')).status, 422, 'a link that is wrong stays wrong')
  assert.equal((await link('https://example.com/busy')).status, 503, 'a site that is busy may answer later')
  assert.equal((await link('https://nowhere.example/x')).status, 503)
  assert.equal((await link('not a link')).status, 422)
  assert.equal((await link('ftp://example.com/x')).status, 422)
  assert.ok(asked.length > 0)
})

test("a page's picture is never fetched from the home network unless the page is there too", async (t) => {
  const jpeg = await photo(400, 300)
  const withPicture = (src: string) => new Response(`<html><head><title>t</title><meta property="og:image" content="${src}"></head></html>`, { headers: { 'content-type': 'text/html' } })
  const { net, asked } = fakeNet(
    {
      'https://public.example/a': withPicture('http://router.lan/secret.jpg'),
      'http://router.lan/secret.jpg': new Response(jpeg as BodyInit, { headers: { 'content-type': 'image/jpeg' } }),
      'http://nas.lan/page': withPicture('http://nas.lan/cover.jpg'),
      'http://nas.lan/cover.jpg': new Response(jpeg as BodyInit, { headers: { 'content-type': 'image/jpeg' } }),
    },
    { 'router.lan': '192.168.1.1', 'nas.lan': '192.168.1.50' },
  )
  const { link } = setup(t, { net })
  const outside = await link('https://public.example/a')
  assert.ok(outside.body.is === 'page' && outside.body.small === null)
  assert.ok(!asked.includes('http://router.lan/secret.jpg'))
  const inside = await link('http://nas.lan/page')
  assert.ok(inside.body.is === 'page' && inside.body.small !== null, 'a page the user has at home may show its own picture')
})

test('a link another app handed over is not followed into the home network; one the user typed is', async (t) => {
  const page = () => new Response('<html><head><title>Router</title></head></html>', { headers: { 'content-type': 'text/html' } })
  const { net, asked } = fakeNet(
    { 'http://router.lan/admin': page, 'https://public.example/hop': new Response(null, { status: 302, headers: { location: 'http://router.lan/admin' } }) },
    { 'router.lan': '192.168.1.1' },
  )
  const { link } = setup(t, { net })
  assert.equal((await link('http://router.lan/admin', false)).status, 422)
  assert.equal((await link('https://public.example/hop', false)).status, 422, 'nor by way of a redirect')
  assert.ok(!asked.includes('http://router.lan/admin'))
  const typed = await link('http://router.lan/admin')
  assert.ok(typed.body.is === 'page' && typed.body.title === 'Router')
})

test('a file behind a link is downloaded once, however often and from however many devices it is asked for', async (t) => {
  const jpeg = await photo(320, 200)
  let served = 0
  const { net } = fakeNet({
    'https://cdn.example/big.jpg': async () => {
      served++
      await new Promise((resolve) => setTimeout(resolve, 30))
      return new Response(jpeg as BodyInit, { headers: { 'content-type': 'image/jpeg' } })
    },
  })
  const { link, vision } = setup(t, { net })
  const [one, two] = await Promise.all([link('https://cdn.example/big.jpg'), link('https://cdn.example/big.jpg')])
  const again = await link('https://cdn.example/big.jpg')
  assert.equal(served, 1)
  assert.ok(one.body.is === 'file' && two.body.is === 'file' && again.body.is === 'file')
  assert.deepEqual([two.body.file.id, again.body.file.id], [one.body.file.id, one.body.file.id])
  assert.equal(vision.usage().files, 1)
})

test('deleting an item from the wall removes its file, unless another item shows it too', async (t) => {
  const { upload, sync, app, vision } = setup(t)
  const jpeg = await photo(300, 200)
  await upload('hhhhhhhh01', 'one.jpg', jpeg)
  await upload('hhhhhhhh02', 'two.jpg', jpeg)
  const item = (id: string, file: string, at: number) => ({ collection: 'vision', id, ts: stamp(at), fields: { kind: 'image', position: 'a0', file, small: file } })
  assert.equal((await sync([item('i1', 'hhhhhhhh01', 1), item('i2', 'hhhhhhhh02', 2), item('i3', 'hhhhhhhh02', 3)])).status, 200)
  assert.deepEqual(vision.usage().files, 2)

  await sync([{ collection: 'vision', id: 'i1', ts: stamp(10), deleted: true }, { collection: 'vision', id: 'i2', ts: stamp(11), deleted: true }])
  assert.equal((await app.request('/api/vision/file/hhhhhhhh01')).status, 404)
  assert.equal((await app.request('/api/vision/small/hhhhhhhh01')).status, 404)
  assert.equal((await app.request('/api/vision/file/hhhhhhhh02')).status, 200, 'the third item still shows this file')
  await sync([{ collection: 'vision', id: 'i3', ts: stamp(12), deleted: true }])
  assert.equal((await app.request('/api/vision/file/hhhhhhhh02')).status, 404)
  assert.deepEqual(vision.usage(), { files: 0, bytes: 0 })
})

test('a picture in a list is kept while its line is, goes with it, and comes with the archive', async (t) => {
  let clock = Date.UTC(2026, 0, 1)
  const { upload, sync, app, vision } = setup(t, { now: () => clock })
  const jpeg = await photo(300, 200)
  await upload('llllllll01', 'image.png', jpeg)
  await upload('llllllll02', 'image.png', jpeg)
  const res = await sync([
    { collection: 'lists', id: 'games', ts: stamp(1), fields: { name: 'Game Boy', position: 'a0' } },
    { collection: 'todos', id: 't1', ts: stamp(2), fields: { listId: 'games', text: '', done: false, position: 'a1', file: 'llllllll01', small: 'llllllll01', w: 300, h: 200 } },
    { collection: 'todos', id: 't2', ts: stamp(3), fields: { listId: 'games', text: 'the box', note: 'a bit worn', done: false, position: 'a0', file: 'llllllll02', small: 'llllllll02' } },
    { collection: 'todos', id: 't3', ts: stamp(4), fields: { listId: 'games', text: 'Tennis', done: false, position: 'a2' } },
  ])
  assert.equal(res.status, 200)

  clock += 30 * 24 * 60 * 60 * 1000
  assert.equal(vision.sweep(), 0, 'a line of a list points at each of them')
  assert.equal((await app.request('/api/vision/small/llllllll01')).status, 200)

  const files = unzip(Buffer.from(await (await app.request('/api/vision/archive.zip')).arrayBuffer()))
  assert.deepEqual([...files.keys()], ['vision.json', 'lists/image.png', 'lists/image (2).png'])
  assert.deepEqual(JSON.parse(files.get('vision.json')!.toString()).lists, [
    { list: 'Game Boy', file: 'lists/image.png', text: 'the box', note: 'a bit worn' },
    { list: 'Game Boy', file: 'lists/image (2).png' },
  ])

  await sync([{ collection: 'todos', id: 't1', ts: stamp(10), deleted: true }])
  assert.equal((await app.request('/api/vision/file/llllllll01')).status, 404)
  assert.equal((await app.request('/api/vision/file/llllllll02')).status, 200)
  assert.equal(vision.usage().files, 1)
})

test('the clip of an exercise is kept while its row is, goes with it, and comes with the archive', async (t) => {
  let clock = Date.UTC(2026, 0, 1)
  const { upload, sync, app, vision } = setup(t, { now: () => clock })
  const jpeg = await photo(300, 200)
  await upload('cccccccc01', 'curl.gif', jpeg)
  await upload('cccccccc02', 'row.gif', jpeg)
  const res = await sync([
    { collection: 'gymPrograms', id: 'monday', ts: stamp(1), fields: { name: 'Monday', position: 'a0' } },
    { collection: 'gymExercises', id: 'e1', ts: stamp(2), fields: { parentId: 'monday', label: 'Curl', detail: '3 x 12', position: 'a1', file: 'cccccccc01', small: 'cccccccc01', w: 300, h: 200, clip: 'image' } },
    { collection: 'gymExercises', id: 'e2', ts: stamp(3), fields: { parentId: 'monday', label: 'Row', detail: '', position: 'a0', file: 'cccccccc02', small: '', w: 0, h: 0, clip: 'video' } },
    { collection: 'gymExercises', id: 'e3', ts: stamp(4), fields: { parentId: 'monday', label: 'Plank', detail: '', position: 'a2' } },
  ])
  assert.equal(res.status, 200)

  clock += 30 * 24 * 60 * 60 * 1000
  assert.equal(vision.sweep(), 0, 'a row points at each of them')
  assert.equal((await app.request('/api/vision/file/cccccccc01')).status, 200)

  const files = unzip(Buffer.from(await (await app.request('/api/vision/archive.zip')).arrayBuffer()))
  assert.deepEqual([...files.keys()], ['vision.json', 'clips/row.gif', 'clips/curl.gif'])
  assert.deepEqual(JSON.parse(files.get('vision.json')!.toString()).clips, [
    { of: 'Monday', row: 'Row', file: 'clips/row.gif' },
    { of: 'Monday', row: 'Curl', file: 'clips/curl.gif' },
  ])

  // A clip taken away leaves its file to the sweep; a row deleted takes its file with it.
  await sync([{ collection: 'gymExercises', id: 'e1', ts: stamp(10), fields: { file: '', small: '', w: 0, h: 0, clip: '' } }])
  assert.equal((await app.request('/api/vision/file/cccccccc01')).status, 200)
  clock += 8 * 24 * 60 * 60 * 1000
  assert.equal(vision.sweep(), 1)
  assert.equal((await app.request('/api/vision/file/cccccccc01')).status, 404)
  await sync([{ collection: 'gymExercises', id: 'e2', ts: stamp(11), deleted: true }])
  assert.equal((await app.request('/api/vision/file/cccccccc02')).status, 404)
  assert.equal(vision.usage().files, 0)
})

test('a picture that is the icon of an entry is kept while it is, goes with the entry, and comes with the archive', async (t) => {
  let clock = Date.UTC(2026, 0, 1)
  const { upload, sync, app, vision } = setup(t, { now: () => clock })
  const png = await photo(128, 128)
  await upload('dddddddd01', 'icon.png', png)
  await upload('dddddddd02', 'icon.png', png)
  const res = await sync([
    { collection: 'gamePlatforms', id: 'gb', ts: stamp(1), fields: { name: 'Game Boy', position: 'a0', icon: '', file: 'dddddddd01', small: 'dddddddd01' } },
    { collection: 'wardrobe', id: 'shoes', ts: stamp(2), fields: { name: 'Shoes', position: 'a0', icon: '', file: 'dddddddd02', small: 'dddddddd02' } },
    { collection: 'recipes', id: 'soup', ts: stamp(3), fields: { name: 'Soup', position: 'a0', icon: '🍲', file: '', small: '' } },
  ])
  assert.equal(res.status, 200)

  clock += 30 * 24 * 60 * 60 * 1000
  assert.equal(vision.sweep(), 0, 'an entry points at each of them')
  assert.equal((await app.request('/api/vision/small/dddddddd01')).status, 200)
  const files = unzip(Buffer.from(await (await app.request('/api/vision/archive.zip')).arrayBuffer()))
  assert.deepEqual(JSON.parse(files.get('vision.json')!.toString()).icons, [
    { of: 'Game Boy', in: 'games', file: 'icons/icon.png' },
    { of: 'Shoes', in: 'wardrobe', file: 'icons/icon (2).png' },
  ])

  // An icon replaced by an emoji leaves its file to the sweep; an entry deleted takes its file with it.
  await sync([{ collection: 'gamePlatforms', id: 'gb', ts: stamp(10), fields: { icon: '🎮', file: '', small: '' } }])
  assert.equal((await app.request('/api/vision/file/dddddddd01')).status, 200)
  clock += 8 * 24 * 60 * 60 * 1000
  assert.equal(vision.sweep(), 1)
  assert.equal((await app.request('/api/vision/file/dddddddd01')).status, 404)
  await sync([{ collection: 'wardrobe', id: 'shoes', ts: stamp(11), deleted: true }])
  assert.equal((await app.request('/api/vision/file/dddddddd02')).status, 404)
  assert.equal(vision.usage().files, 0)
})

test('files nothing points at are cleared after a week, stopped uploads after a day', async (t) => {
  let clock = Date.UTC(2026, 0, 1)
  const { upload, piece, sync, app, vision, dir } = setup(t, { now: () => clock })
  const jpeg = await photo(300, 200)
  await upload('jjjjjjjj01', 'kept.jpg', jpeg)
  await upload('jjjjjjjj02', 'orphan.jpg', jpeg)
  await sync([{ collection: 'vision', id: 'i1', ts: stamp(1), fields: { kind: 'image', position: 'a0', file: 'jjjjjjjj01', small: 'jjjjjjjj01' } }])
  await piece('jjjjjjjj03', 0, jpeg.subarray(0, 100))
  writeFileSync(join(dir, 'vision', 'stranger'), 'left by something else')

  assert.equal(vision.sweep(), 0, 'nothing is old enough yet')
  const day = 24 * 60 * 60 * 1000
  clock += 2 * day
  const old = new Date(clock - 1.5 * day)
  for (const name of ['jjjjjjjj03.part', 'stranger']) utimesSync(join(dir, 'vision', name), old, old)
  assert.equal(vision.sweep(), 2, 'the stopped upload and the stranger go')
  assert.equal((await app.request('/api/vision/file/jjjjjjjj02')).status, 200, 'the unused file has its week')
  clock += 6 * day
  assert.equal(vision.sweep(), 1)
  assert.equal((await app.request('/api/vision/file/jjjjjjjj02')).status, 404)
  assert.equal((await app.request('/api/vision/file/jjjjjjjj01')).status, 200)
  assert.deepEqual(readdirSync(join(dir, 'vision')).sort(), ['jjjjjjjj01', 'jjjjjjjj01.s'])
})

/** Reads a zip back: the names, and each file's content checked against its recorded size and checksum. */
function unzip(archive: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(end >= 0, 'the archive has its closing record')
  const count = archive.readUInt16LE(end + 10)
  let at = archive.readUInt32LE(end + 16)
  for (let i = 0; i < count; i++) {
    assert.equal(archive.readUInt32LE(at), 0x02014b50)
    const crc = archive.readUInt32LE(at + 16)
    const size = archive.readUInt32LE(at + 24)
    const nameLength = archive.readUInt16LE(at + 28)
    const extraLength = archive.readUInt16LE(at + 30)
    const local = archive.readUInt32LE(at + 42)
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    assert.equal(archive.readUInt32LE(local), 0x04034b50)
    const dataAt = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
    const data = archive.subarray(dataAt, dataAt + size)
    assert.equal(crc32(data), crc, `${name} matches its checksum`)
    files.set(name, Buffer.from(data))
    at += 46 + nameLength + extraLength
  }
  return files
}

test('a zip written as a stream reads back whole', async () => {
  const parts: Uint8Array[] = []
  const big = Buffer.alloc(100_000, 7)
  for await (const part of zip([zipEntryFor('a.txt', Buffer.from('hello'), Date.UTC(2026, 5, 1, 12)), zipEntryFor('dir/ünï.bin', big, 0), zipEntryFor('empty', Buffer.alloc(0), 0)])) parts.push(part)
  const files = unzip(Buffer.concat(parts))
  assert.deepEqual([...files.keys()], ['a.txt', 'dir/ünï.bin', 'empty'])
  assert.equal(files.get('a.txt')!.toString(), 'hello')
  assert.deepEqual(files.get('dir/ünï.bin'), big)
  await assert.rejects(async () => {
    for await (const _ of zip([{ name: 'short', size: 10, crc: 0, time: 0, data: () => [new Uint8Array(3)] }])) void _
  }, /changed while/)
})

test('the archive holds every item in the order of the wall, and every kept file under its own name', async (t) => {
  const { upload, sync, app } = setup(t)
  const jpeg = await photo(300, 200)
  await upload('kkkkkkkk01', 'photo.jpg', jpeg)
  await upload('kkkkkkkk02', 'photo.jpg', wav())
  const res0 = await sync([
    { collection: 'vision', id: 'n1', ts: stamp(1), fields: { kind: 'note', position: 'a2', text: 'remember this', tags: 'ideas\nlater' } },
    { collection: 'vision', id: 'p1', ts: stamp(2), fields: { kind: 'image', position: 'a1', file: 'kkkkkkkk01', small: 'kkkkkkkk01', name: 'photo.jpg' } },
    { collection: 'vision', id: 'p2', ts: stamp(3), fields: { kind: 'audio', position: 'a3', file: 'kkkkkkkk02', name: 'photo.jpg' } },
    { collection: 'vision', id: 'l1', ts: stamp(4), fields: { kind: 'link', position: 'a0', url: 'https://example.com/', title: 'Example' } },
    { collection: 'vision', id: 'gone', ts: stamp(5), fields: { kind: 'note', position: 'a9', text: 'deleted' } },
    { collection: 'vision', id: 'gone', ts: stamp(6), deleted: true },
  ])
  assert.equal(res0.status, 200)
  const res = await app.request('/api/vision/archive.zip')
  assert.equal(res.headers.get('content-type'), 'application/zip')
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="void-vision-\d{4}-\d\d-\d\d\.zip"/)
  const files = unzip(Buffer.from(await res.arrayBuffer()))
  assert.deepEqual([...files.keys()], ['vision.json', 'files/photo.jpg', 'files/photo (2).jpg'])
  assert.deepEqual(files.get('files/photo.jpg'), jpeg)
  const index = JSON.parse(files.get('vision.json')!.toString()) as { items: Record<string, unknown>[] }
  assert.deepEqual(index.items, [
    { kind: 'link', url: 'https://example.com/', title: 'Example' },
    { kind: 'image', name: 'photo.jpg', file: 'files/photo.jpg' },
    { kind: 'note', text: 'remember this', tags: ['ideas', 'later'] },
    { kind: 'audio', name: 'photo.jpg', file: 'files/photo (2).jpg' },
  ])
})

test('a note may be long, other text may not, and the status says how much Vision keeps', async (t) => {
  const { sync, upload, app } = setup(t)
  const answer = async (fields: Record<string, unknown>) =>
    ((await (await sync([{ collection: 'vision', id: 'x1', ts: stamp(1), fields }])).json()) as { refused?: unknown[] }).refused ?? []
  assert.deepEqual(await answer({ kind: 'note', text: 'x'.repeat(20_000) }), [])
  assert.equal((await answer({ kind: 'note', text: 'x'.repeat(20_001) })).length, 1)
  assert.equal((await answer({ kind: 'link', title: 'x'.repeat(2001) })).length, 1)
  assert.equal((await answer({ kind: 'note', colour: 'red' })).length, 1)
  await upload('mmmmmmmm01', 'data.bin', new Uint8Array(1234).fill(1))
  const cross = await app.request('/api/vision/upload/mmmmmmmm02?at=0', { method: 'PUT', headers: { 'sec-fetch-site': 'cross-site' }, body: 'x' })
  assert.equal(cross.status, 403, 'another website cannot put files here')
})

test('a page that puts a megabyte of scripts before its title still gives its preview', () => {
  const html = `<html><head><script>${'var a = 1;'.repeat(120_000)}</script><title>Plain title</title><meta property="og:title" content="The film"><meta property="og:image" content="/p.jpg"></head><body></body></html>`
  assert.ok(html.indexOf('<title>') > 1_000_000)
  assert.deepEqual(findPagePreview(html, 'https://example.com/watch'), { title: 'The film', about: '', by: '', image: 'https://example.com/p.jpg' })
})
