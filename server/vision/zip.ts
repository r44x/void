import { crc32 } from 'node:zlib'

/**
 * Writes a zip archive as a stream, one file after another, nothing compressed: what Vision keeps is
 * pictures, music and film, which are compressed already. Each file's size and checksum must be known
 * before it is written, so the archive needs no second pass and any tool can read it. Archives past
 * 4 GB or 65,535 files get the larger (zip64) records at their end.
 */

export type ZipEntry = {
  name: string
  size: number
  /** The CRC-32 of the content. */
  crc: number
  /** When the file was made, in milliseconds. */
  time: number
  data: () => AsyncIterable<Uint8Array> | Iterable<Uint8Array>
}

const U32 = 0xffffffff
const encoder = new TextEncoder()

export function zipEntryFor(name: string, content: Uint8Array, time: number): ZipEntry {
  return { name, size: content.byteLength, crc: crc32(content), time, data: () => [content] }
}

function dosTime(ms: number): { time: number; date: number } {
  const d = new Date(ms)
  const year = Math.min(2107, Math.max(1980, d.getFullYear()))
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

export async function* zip(entries: ZipEntry[]): AsyncGenerator<Uint8Array> {
  const central: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    if (entry.size > U32) throw new Error('a file in the archive is too large')
    const name = encoder.encode(entry.name)
    const { time, date } = dosTime(entry.time)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // names are UTF-8
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(entry.crc >>> 0, 14)
    local.writeUInt32LE(entry.size, 18)
    local.writeUInt32LE(entry.size, 22)
    local.writeUInt16LE(name.byteLength, 26)
    local.writeUInt16LE(0, 28)

    // Only the place of the file in the archive can outgrow its four bytes here.
    const far = offset >= U32
    const extra = far ? Buffer.alloc(12) : Buffer.alloc(0)
    if (far) {
      extra.writeUInt16LE(0x0001, 0)
      extra.writeUInt16LE(8, 2)
      extra.writeBigUInt64LE(BigInt(offset), 4)
    }
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(far ? 45 : 20, 4) // made by
    head.writeUInt16LE(far ? 45 : 20, 6) // version needed
    head.writeUInt16LE(0x0800, 8)
    head.writeUInt16LE(0, 10)
    head.writeUInt16LE(time, 12)
    head.writeUInt16LE(date, 14)
    head.writeUInt32LE(entry.crc >>> 0, 16)
    head.writeUInt32LE(entry.size, 20)
    head.writeUInt32LE(entry.size, 24)
    head.writeUInt16LE(name.byteLength, 28)
    head.writeUInt16LE(extra.byteLength, 30)
    head.writeUInt32LE(far ? U32 : offset, 42)
    central.push(head, name, extra)

    yield local
    yield name
    let written = 0
    for await (const piece of entry.data()) {
      written += piece.byteLength
      yield piece
    }
    if (written !== entry.size) throw new Error(`${entry.name} changed while the archive was written`)
    offset += 30 + name.byteLength + entry.size
  }

  const directoryAt = offset
  const directorySize = central.reduce((sum, part) => sum + part.byteLength, 0)
  yield* central
  const count = entries.length
  if (count > 0xffff || directoryAt >= U32 || directorySize >= U32) {
    const end64 = Buffer.alloc(56)
    end64.writeUInt32LE(0x06064b50, 0)
    end64.writeBigUInt64LE(44n, 4)
    end64.writeUInt16LE(45, 12)
    end64.writeUInt16LE(45, 14)
    end64.writeBigUInt64LE(BigInt(count), 24)
    end64.writeBigUInt64LE(BigInt(count), 32)
    end64.writeBigUInt64LE(BigInt(directorySize), 40)
    end64.writeBigUInt64LE(BigInt(directoryAt), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(directoryAt + directorySize), 8)
    locator.writeUInt32LE(1, 16)
    yield end64
    yield locator
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Math.min(count, 0xffff), 8)
  end.writeUInt16LE(Math.min(count, 0xffff), 10)
  end.writeUInt32LE(Math.min(directorySize, U32), 12)
  end.writeUInt32LE(Math.min(directoryAt, U32), 16)
  yield end
}
