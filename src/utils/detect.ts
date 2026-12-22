/**
 * 图片格式探测：完全基于魔数（magic bytes），不依赖任何外部库，
 * 因此在三种引擎都缺失时依然可以正确判断「是否需要跳过」。
 */

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'tiff' | 'svg'

export interface ImageInfo {
  format: ImageFormat
  /** 是否为多帧动图 */
  animated: boolean
}

/** 各格式对应的合法扩展名（不含点），用于与 convertFormats 配置比对 */
export const FORMAT_EXTENSIONS: Record<ImageFormat, string[]> = {
  png: ['png'],
  jpeg: ['jpg', 'jpeg'],
  gif: ['gif'],
  webp: ['webp'],
  bmp: ['bmp'],
  tiff: ['tif', 'tiff'],
  svg: ['svg']
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const isPng = (b: Buffer): boolean => b.length >= 8 && b.subarray(0, 8).equals(PNG_SIGNATURE)

const isJpeg = (b: Buffer): boolean => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff

const isGif = (b: Buffer): boolean => {
  if (b.length < 6) return false
  const header = b.subarray(0, 6).toString('latin1')
  return header === 'GIF87a' || header === 'GIF89a'
}

const isWebp = (b: Buffer): boolean =>
  b.length >= 12 &&
  b.subarray(0, 4).toString('latin1') === 'RIFF' &&
  b.subarray(8, 12).toString('latin1') === 'WEBP'

const isBmp = (b: Buffer): boolean => b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d

const isTiff = (b: Buffer): boolean => {
  if (b.length < 4) return false
  const littleEndian = b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00
  const bigEndian = b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a
  return littleEndian || bigEndian
}

const isSvg = (b: Buffer): boolean => {
  const head = b.subarray(0, Math.min(b.length, 1024)).toString('utf8').replace(/^\uFEFF/, '').trimStart()
  if (head.length === 0) return false
  if (head.startsWith('<svg')) return true
  if (head.startsWith('<!DOCTYPE svg') || head.startsWith('<!doctype svg')) return true
  return head.startsWith('<?xml') && /<svg[\s>]/i.test(head)
}

/** 跳过 GIF 的子块序列（以 0 长度块结尾） */
function skipSubBlocks(b: Buffer, offset: number): number {
  while (offset < b.length) {
    const size = b[offset]
    offset += 1
    if (size === 0) return offset
    offset += size
  }
  return offset
}

/**
 * 统计 GIF 帧数。
 * 按 GIF 规范逐块遍历：扩展块（0x21）跳过子块，图像描述符（0x2C）计为一帧，
 * 遇到结束符（0x3B）或未知标记即停止（损坏文件不会导致死循环）。
 */
export function countGifFrames(b: Buffer): number {
  if (b.length < 13) return 0

  const screenPacked = b[10]
  let offset = 13
  if (screenPacked & 0x80) {
    offset += 3 * (1 << ((screenPacked & 0x07) + 1))
  }

  let frames = 0
  while (offset < b.length) {
    const marker = b[offset]

    if (marker === 0x3b) break // Trailer

    if (marker === 0x21) {
      // Extension：0x21 + 标签 + 子块序列
      offset = skipSubBlocks(b, offset + 2)
      continue
    }

    if (marker === 0x2c) {
      // Image Descriptor：9 字节描述符 + 可选局部调色板 + LZW 最小码长 + 子块序列
      if (offset + 10 > b.length) break
      const localPacked = b[offset + 9]
      offset += 10
      if (localPacked & 0x80) {
        offset += 3 * (1 << ((localPacked & 0x07) + 1))
      }
      offset += 1
      frames += 1
      offset = skipSubBlocks(b, offset)
      continue
    }

    break // 未知标记，按损坏处理
  }

  return frames
}

/** WebP 动图判定：VP8X 扩展块的 flags 第 1 位（0x02）为动画标志 */
function isAnimatedWebp(b: Buffer): boolean {
  if (b.length < 21) return false
  if (b.subarray(12, 16).toString('latin1') !== 'VP8X') return false
  return (b[20] & 0x02) !== 0
}

/**
 * 探测图片格式。
 * 非图片、未知格式、过短的字节流一律返回 null，由调用方跳过。
 */
export function detectImage(buffer: Buffer): ImageInfo | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null

  if (isPng(buffer)) return { format: 'png', animated: false }
  if (isJpeg(buffer)) return { format: 'jpeg', animated: false }
  if (isGif(buffer)) return { format: 'gif', animated: countGifFrames(buffer) > 1 }
  if (isWebp(buffer)) return { format: 'webp', animated: isAnimatedWebp(buffer) }
  if (isBmp(buffer)) return { format: 'bmp', animated: false }
  if (isTiff(buffer)) return { format: 'tiff', animated: false }
  if (isSvg(buffer)) return { format: 'svg', animated: false }

  return null
}

/** 判断某格式是否在用户配置的转换范围内 */
export function isFormatEnabled(format: ImageFormat, convertFormats: string[]): boolean {
  const extensions = FORMAT_EXTENSIONS[format]
  if (!extensions) return false
  return extensions.some((ext) => convertFormats.includes(ext))
}
