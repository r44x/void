/**
 * Picture handling. Thumbnails and article pictures are shrunk with sharp when it is
 * available. If sharp cannot load on this machine, small pictures are passed through
 * unchanged and large ones are skipped, so the reader still works without it.
 */

export type Picture = { data: Uint8Array; type: string }

type Sharp = (typeof import('sharp'))['default']

let loading: Promise<Sharp | null> | undefined

function loadSharp(): Promise<Sharp | null> {
  if (!loading) {
    loading = import('sharp').then(
      (module) => module.default,
      () => null,
    )
  }
  return loading
}

export async function canResize(): Promise<boolean> {
  return (await loadSharp()) !== null
}

/** Works out what a file really is from its first bytes. Headers and file names lie. */
export function sniffImageType(bytes: Uint8Array): string | null {
  const b = bytes
  if (b.length < 12) return null
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to))
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (ascii(4, 8) === 'ftyp' && /^(avif|avis)$/.test(ascii(8, 12))) return 'image/avif'
  return null
}

const THUMB_SIZE = 192
const CARD_WIDTH = 640
const CARD_HEIGHT = 400
const PICTURE_WIDTH = 1400
const PASS_THROUGH_THUMB = 200_000

/** A small square picture for article lists, or null if the file is not a usable picture. */
export async function makeThumb(bytes: Uint8Array): Promise<Picture | null> {
  const type = sniffImageType(bytes)
  if (!type) return null
  const sharp = await loadSharp()
  if (!sharp) return bytes.byteLength <= PASS_THROUGH_THUMB ? { data: bytes, type } : null
  try {
    const image = sharp(bytes, { failOn: 'none', limitInputPixels: 60_000_000 })
    const { width = 0, height = 0 } = await image.metadata()
    // Logos, icons and spacers make poor thumbnails.
    if (width < 100 || height < 60) return null
    const data = await image
      .rotate()
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover', position: sharp.strategy.attention })
      .webp({ quality: 72 })
      .toBuffer()
    return { data, type: 'image/webp' }
  } catch {
    return null
  }
}

/**
 * A wide picture for the card layout. A source smaller than a card is kept at its own size
 * rather than blown up. Null when the file cannot be made into one, or sharp is missing:
 * the card then shows the small square picture instead.
 */
export async function makeCard(bytes: Uint8Array): Promise<Picture | null> {
  if (!sniffImageType(bytes)) return null
  const sharp = await loadSharp()
  if (!sharp) return null
  try {
    const data = await sharp(bytes, { failOn: 'none', limitInputPixels: 60_000_000 })
      .rotate()
      .resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'cover', position: sharp.strategy.attention, withoutEnlargement: true })
      .webp({ quality: 74 })
      .toBuffer()
    return { data, type: 'image/webp' }
  } catch {
    return null
  }
}

/**
 * A poster or a book's cover, no wider than asked, at its own shape. Without sharp the file is passed
 * through if it is small enough to store as it is.
 */
export async function makePoster(bytes: Uint8Array, width: number): Promise<Picture | null> {
  const type = sniffImageType(bytes)
  if (!type) return null
  const sharp = await loadSharp()
  if (!sharp) return bytes.byteLength <= PASS_THROUGH_THUMB ? { data: bytes, type } : null
  try {
    const image = sharp(bytes, { failOn: 'none', limitInputPixels: 60_000_000 })
    const { width: has = 0, height = 0 } = await image.metadata()
    // Sources answer "no cover" with a one-pixel picture as often as with an error.
    if (has < 40 || height < 40) return null
    const data = await image.rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()
    return { data, type: 'image/webp' }
  } catch {
    return null
  }
}

/** A picture for the article body: no wider than a reading column needs. */
export async function shrinkPicture(bytes: Uint8Array): Promise<Picture | null> {
  const type = sniffImageType(bytes)
  if (!type) return null
  const sharp = await loadSharp()
  // Animated GIFs are left alone so they keep moving.
  if (!sharp || type === 'image/gif') return { data: bytes, type }
  try {
    const data = await sharp(bytes, { failOn: 'none', limitInputPixels: 60_000_000 })
      .rotate()
      .resize({ width: PICTURE_WIDTH, withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer()
    return { data, type: 'image/webp' }
  } catch {
    return { data: bytes, type }
  }
}
