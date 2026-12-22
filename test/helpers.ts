import { randomBytes } from 'crypto'
import sharp from 'sharp'
import type { IImgInfo, IPicGo } from 'picgo'
import { CONFIG_NAMESPACE } from '../src/config'

export interface FakeCtx {
  ctx: IPicGo
  /** 捕获到的日志行，便于断言 */
  logs: string[]
}

/** 构造最小可用的假 ctx，仅实现插件真正用到的字段 */
export function createFakeCtx(output: IImgInfo[] = [], pluginConfig: unknown = undefined): FakeCtx {
  const logs: string[] = []
  const record =
    (level: string) =>
    (...args: any[]): void => {
      logs.push(`${level} ${args.map((a) => String(a)).join(' ')}`)
    }
  const ctx = {
    output,
    log: {
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
      debug: record('debug'),
      success: record('success')
    },
    getConfig: (name?: string): unknown => (name === CONFIG_NAMESPACE ? pluginConfig : undefined)
  } as unknown as IPicGo
  return { ctx, logs }
}

/** 纯色带 alpha 的 PNG */
export async function solidPng(
  width = 64,
  height = 64,
  rgba: { r: number; g: number; b: number; alpha: number } = { r: 255, g: 0, b: 0, alpha: 0.5 }
): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: rgba } }).png().toBuffer()
}

/** 噪声 PNG（不易压缩，便于观察压缩率） */
export async function noisePng(width = 128, height = 128, withAlpha = true): Promise<Buffer> {
  const channels = withAlpha ? 4 : 3
  const raw = randomBytes(width * height * channels)
  if (withAlpha) {
    for (let i = 3; i < raw.length; i += 4) raw[i] = 128 + (raw[i] % 128)
  }
  return sharp(raw, { raw: { width, height, channels } }).png().toBuffer()
}

/** 纯色 JPEG */
export async function solidJpeg(width = 128, height = 128, quality = 92): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 } }
  })
    .jpeg({ quality })
    .toBuffer()
}

/** 噪声 JPEG */
export async function noiseJpeg(width = 256, height = 256, quality = 95): Promise<Buffer> {
  const raw = randomBytes(width * height * 3)
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality }).toBuffer()
}

/** 静态 GIF（单帧） */
export async function staticGif(width = 32, height = 32): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 10, g: 200, b: 90 } }
  })
    .gif()
    .toBuffer()
}

/** 动态 GIF（多帧），由 raw 多页数据本地生成 */
export async function animatedGif(frames = 3, width = 32, height = 32): Promise<Buffer> {
  const channels = 4
  const raw = Buffer.alloc(width * height * channels * frames)
  for (let f = 0; f < frames; f++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((f * height + y) * width + x) * channels
        raw[i] = (x * 8 + f * 40) % 256
        raw[i + 1] = (y * 8) % 256
        raw[i + 2] = (f * 80) % 256
        raw[i + 3] = 255
      }
    }
  }
  return sharp(raw, {
    raw: { width, height: height * frames, channels, pageHeight: height }
  })
    .gif()
    .toBuffer()
}

/** 静态 WebP */
export async function staticWebp(width = 32, height = 32): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 1, g: 2, b: 3 } }
  })
    .webp()
    .toBuffer()
}

/** 动态 WebP */
export async function animatedWebp(frames = 3): Promise<Buffer> {
  const gif = await animatedGif(frames)
  return sharp(gif, { animated: true }).webp({ loop: 0 }).toBuffer()
}

export function svgBuffer(): Buffer {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    'utf8'
  )
}

/** 确定性的非图片字节流（避免随机数据碰巧命中魔数） */
export function garbageBuffer(): Buffer {
  return Buffer.from('NOT-AN-IMAGE-AT-ALL-0123456789-abcdef', 'utf8')
}

/** 截断的 PNG：魔数合法但数据损坏 */
export function corruptPng(): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([header, Buffer.from('corrupted-payload-without-ihdr', 'utf8')])
}

export function isWebpBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  )
}
