import type { ImageFormat } from './detect'

export interface ImageSize {
  width: number
  height: number
}

/**
 * 从字节流解析源图尺寸。
 *
 * 必要性：实测 `cwebp -resize W H` **不保持宽高比**（800x400 传 100 100 会变成 100x100），
 * 只有某一维传 0 才会按比例推导。因此外部引擎必须自己算出目标尺寸，
 * 而这要求先知道源图尺寸。sharp 引擎自带元数据，无需此函数。
 */
export function readImageSize(buffer: Buffer, format: ImageFormat): ImageSize | null {
  if (!Buffer.isBuffer(buffer)) return null
  switch (format) {
    case 'png':
      return pngSize(buffer)
    case 'gif':
      return gifSize(buffer)
    case 'jpeg':
      return jpegSize(buffer)
    case 'bmp':
      return bmpSize(buffer)
    case 'tiff':
      return tiffSize(buffer)
    default:
      return null
  }
}

/**
 * 合理性上界。
 * 调用方（core）已通过 detectImage 确认过格式，因此这里不再重复校验魔数；
 * 但只按固定偏移读取意味着遇到损坏或错标的数据时可能得到荒谬数值，
 * 这类值一旦进入外部引擎的 `-resize` 参数就会导致转换失败，故直接判为无效。
 */
const MAX_EDGE = 100_000

function valid(width: number, height: number): ImageSize | null {
  return Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_EDGE &&
    height <= MAX_EDGE
    ? { width, height }
    : null
}

/** PNG：IHDR 位于偏移 16（8 字节签名 + 4 字节长度 + 4 字节 'IHDR'） */
function pngSize(b: Buffer): ImageSize | null {
  if (b.length < 24) return null
  return valid(b.readUInt32BE(16), b.readUInt32BE(20))
}

/** GIF：逻辑屏幕描述符位于偏移 6，宽高为小端 16 位 */
function gifSize(b: Buffer): ImageSize | null {
  if (b.length < 10) return null
  return valid(b.readUInt16LE(6), b.readUInt16LE(8))
}

/** JPEG：逐段扫描，命中 SOF 帧头即取宽高 */
function jpegSize(b: Buffer): ImageSize | null {
  let offset = 2
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = b[offset + 1]

    // 无参数段的标记：SOI / TEM / RSTn
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }

    const length = b.readUInt16BE(offset + 2)
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc

    if (isSof) {
      if (offset + 9 > b.length) return null
      // 段结构：marker(2) + length(2) + precision(1) + height(2) + width(2)
      return valid(b.readUInt16BE(offset + 7), b.readUInt16BE(offset + 5))
    }

    if (length < 2) return null
    offset += 2 + length
  }
  return null
}

/** BMP：DIB 头，兼容 BITMAPCOREHEADER(12) 与 BITMAPINFOHEADER(40) */
function bmpSize(b: Buffer): ImageSize | null {
  if (b.length < 26) return null
  const headerSize = b.readUInt32LE(14)
  if (headerSize === 12) {
    return valid(b.readUInt16LE(18), b.readUInt16LE(20))
  }
  const width = b.readInt32LE(18)
  const height = Math.abs(b.readInt32LE(22)) // 负值表示自上而下存储
  return valid(width, height)
}

/** TIFF：解析首个 IFD 的 ImageWidth(256) / ImageLength(257) */
function tiffSize(b: Buffer): ImageSize | null {
  if (b.length < 8) return null
  const little = b[0] === 0x49 && b[1] === 0x49
  const u16 = (o: number): number => (little ? b.readUInt16LE(o) : b.readUInt16BE(o))
  const u32 = (o: number): number => (little ? b.readUInt32LE(o) : b.readUInt32BE(o))

  const ifdOffset = u32(4)
  if (ifdOffset + 2 > b.length) return null

  const count = u16(ifdOffset)
  let width: number | null = null
  let height: number | null = null

  for (let i = 0; i < count; i++) {
    const entry = ifdOffset + 2 + i * 12
    if (entry + 12 > b.length) break
    const tag = u16(entry)
    if (tag !== 256 && tag !== 257) continue

    const type = u16(entry + 2)
    // SHORT(3) 的值存放在值字段的前 2 字节；LONG(4) 占满 4 字节
    const value = type === 3 ? u16(entry + 8) : type === 4 ? u32(entry + 8) : null
    if (value === null) continue

    if (tag === 256) width = value
    else height = value
  }

  return width !== null && height !== null ? valid(width, height) : null
}
