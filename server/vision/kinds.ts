import type { VisionFileKind } from '../../shared/protocol.ts'
import { sniffImageType } from '../feeds/images.ts'

/**
 * Works out what a file is, so Vision knows how to show it and the server what to call it when
 * serving it. The first bytes decide. The name and the type the sender claimed only settle what the
 * bytes leave open: the same container holds music or film.
 */

export type Sort = { kind: VisionFileKind; type: string }

const PLAIN: Sort = { kind: 'file', type: 'application/octet-stream' }

const extension = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? ''

/** `head` is the start of the file: 16 bytes are enough. */
export function sortFile(head: Uint8Array, name: string, claimed: string): Sort {
  const ext = extension(name)
  const says = claimed.toLowerCase()
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to))
  const image = sniffImageType(head)
  if (image) return { kind: 'image', type: image }
  if (head.length < 12) return PLAIN

  if (ascii(0, 4) === 'fLaC') return { kind: 'audio', type: 'audio/flac' }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return { kind: 'audio', type: 'audio/wav' }
  if (ascii(0, 4) === 'OggS') return ext === 'ogv' || says.startsWith('video/') ? { kind: 'video', type: 'video/ogg' } : { kind: 'audio', type: 'audio/ogg' }
  // WebM and Matroska begin alike.
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    if (ext === 'weba' || says.startsWith('audio/')) return { kind: 'audio', type: 'audio/webm' }
    return { kind: 'video', type: ext === 'mkv' || says.includes('matroska') ? 'video/x-matroska' : 'video/webm' }
  }
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (/^(heic|heix|hevc|hevx|mif1|msf1)$/.test(brand)) return PLAIN
    if (/^M4[ABP] $/.test(brand) || ext === 'm4a' || ext === 'm4b' || says.startsWith('audio/')) return { kind: 'audio', type: 'audio/mp4' }
    return { kind: 'video', type: brand === 'qt  ' || ext === 'mov' ? 'video/quicktime' : 'video/mp4' }
  }
  // MP3 has no signature of its own: a tag block, or the bits that open every frame, which other things can begin with too.
  const framed = head[0] === 0xff && (head[1]! & 0xe0) === 0xe0
  if (ascii(0, 3) === 'ID3' || (framed && (ext === 'mp3' || says === 'audio/mpeg' || says === 'audio/mp3'))) return { kind: 'audio', type: 'audio/mpeg' }
  if (framed && (ext === 'aac' || says === 'audio/aac')) return { kind: 'audio', type: 'audio/aac' }
  return PLAIN
}

/** A file name that is safe to show and to hand to a browser as a download's name. */
export function cleanName(name: string, fallback = 'file'): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().replace(/^\.+/, '')
  return base.slice(0, 200) || fallback
}

/** The name a download would have, going by the address it came from and what the site said. */
export function nameFromDownload(url: string, disposition: string | null): string {
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition ?? '')?.[1]
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition ?? '')?.[1]
  let fromUrl = ''
  try {
    fromUrl = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
  } catch {
    // An address that does not decode gives no name.
  }
  let named = plain ?? fromUrl
  if (star) {
    try {
      named = decodeURIComponent(star)
    } catch {
      // Left as the plain name.
    }
  }
  return cleanName(named)
}
