import fs from 'fs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { buildCwebpArgs, buildGif2webpArgs, createCwebpEngine } from '../src/engines/cwebp'
import { buildMagickArgs, createImageMagickEngine } from '../src/engines/imagemagick'
import { computeScaledSize, inputExtensionFor, outputSize } from '../src/engines/external'
import { clearProbeCache, probeTool } from '../src/engines/probe'
import { resolveExecutable } from '../src/engines/exec'
import type { ConvertOptions } from '../src/engines/types'
import { animatedGif, isWebpBuffer, noisePng, solidPng } from './helpers'

const base: ConvertOptions = {
  quality: 80,
  lossless: false,
  effort: 4,
  maxEdge: 0,
  keepMetadata: false,
  animated: false
}

const cwebpEngine = createCwebpEngine()
const magickEngine = createImageMagickEngine()

const hasCwebp = await cwebpEngine.available()
const hasMagick = await magickEngine.available()

/* ------------------------------------------------------------------ */
/* 参数构造（纯函数，不依赖本机是否安装引擎）                           */
/* ------------------------------------------------------------------ */

describe('buildCwebpArgs', () => {
  it('默认参数', () => {
    expect(buildCwebpArgs(base, 'in.png', 'out.webp')).toEqual([
      '-quiet',
      '-q',
      '80',
      '-m',
      '4',
      '-metadata',
      'none',
      'in.png',
      '-o',
      'out.webp'
    ])
  })

  it('无损 + 保留元数据', () => {
    const args = buildCwebpArgs({ ...base, lossless: true, keepMetadata: true }, 'in.png', 'out.webp')
    expect(args).toContain('-lossless')
    expect(args[args.indexOf('-metadata') + 1]).toBe('all')
  })

  it('缩放时传入精确目标宽高（cwebp 的 -resize 不保比例）', () => {
    const args = buildCwebpArgs(
      { ...base, maxEdge: 100, sourceWidth: 800, sourceHeight: 400 },
      'in.png',
      'out.webp'
    )
    expect(args.slice(args.indexOf('-resize'), args.indexOf('-resize') + 3)).toEqual([
      '-resize',
      '100',
      '50'
    ])
  })

  it('纵向图缩放同样按比例', () => {
    const args = buildCwebpArgs(
      { ...base, maxEdge: 100, sourceWidth: 400, sourceHeight: 800 },
      'in.png',
      'out.webp'
    )
    expect(args.slice(args.indexOf('-resize'), args.indexOf('-resize') + 3)).toEqual([
      '-resize',
      '50',
      '100'
    ])
  })

  it('原图不超过上限时不缩放', () => {
    const args = buildCwebpArgs(
      { ...base, maxEdge: 1000, sourceWidth: 800, sourceHeight: 400 },
      'in.png',
      'out.webp'
    )
    expect(args).not.toContain('-resize')
  })
})

describe('buildGif2webpArgs', () => {
  it('有损：显式 -lossy（gif2webp 默认无损且不支持 -lossless）', () => {
    expect(buildGif2webpArgs({ ...base, animated: true }, 'in.gif', 'out.webp')).toEqual([
      '-quiet',
      '-m',
      '4',
      '-lossy',
      '-q',
      '80',
      '-metadata',
      'none',
      'in.gif',
      '-o',
      'out.webp'
    ])
  })

  it('无损：不传 -lossy，也不传 -q', () => {
    const args = buildGif2webpArgs(
      { ...base, animated: true, lossless: true },
      'in.gif',
      'out.webp'
    )
    expect(args).not.toContain('-lossy')
    expect(args).not.toContain('-q')
    expect(args).not.toContain('-lossless')
  })
})

describe('buildMagickArgs', () => {
  it('默认参数顺序正确', () => {
    expect(buildMagickArgs(base, 'in.png', 'out.webp')).toEqual([
      'in.png',
      '-strip',
      '-quality',
      '80',
      '-define',
      'webp:method=4',
      '-define',
      'webp:lossless=false',
      'out.webp'
    ])
  })

  it('缩放使用 -resize WxH>，且 > 原样传递（无 shell 解释）', () => {
    const args = buildMagickArgs(
      { ...base, maxEdge: 100, sourceWidth: 800, sourceHeight: 400 },
      'in.png',
      'out.webp'
    )
    expect(args).toContain('100x100>')
    expect(args).not.toContain('-strip'.repeat(2))
  })

  it('动图加 -coalesce，保留元数据时去掉 -strip', () => {
    const args = buildMagickArgs(
      { ...base, animated: true, keepMetadata: true },
      'in.gif',
      'out.webp'
    )
    expect(args).toContain('-coalesce')
    expect(args).not.toContain('-strip')
  })
})

describe('external 公共计算', () => {
  it('临时文件扩展名映射', () => {
    expect(inputExtensionFor('png')).toBe('.png')
    expect(inputExtensionFor('jpeg')).toBe('.jpg')
    expect(inputExtensionFor('tiff')).toBe('.tif')
    expect(inputExtensionFor('gif')).toBe('.gif')
    expect(inputExtensionFor(undefined)).toBe('.bin')
    expect(inputExtensionFor('unknown')).toBe('.bin')
  })

  it('长边缩放计算', () => {
    expect(computeScaledSize({ ...base, maxEdge: 100, sourceWidth: 800, sourceHeight: 400 })).toEqual(
      { scale: 0.125, width: 100, height: 50 }
    )
    expect(computeScaledSize({ ...base, maxEdge: 0 })).toBeNull()
    expect(computeScaledSize({ ...base, maxEdge: 100 })).toBeNull()
    expect(
      computeScaledSize({ ...base, maxEdge: 1000, sourceWidth: 800, sourceHeight: 400 })
    ).toBeNull()
  })

  it('输出尺寸回写', () => {
    expect(outputSize({ ...base, sourceWidth: 800, sourceHeight: 400 }, false)).toEqual({
      width: 800,
      height: 400
    })
    expect(
      outputSize({ ...base, maxEdge: 100, sourceWidth: 800, sourceHeight: 400 }, true)
    ).toEqual({ width: 100, height: 50 })
    expect(outputSize(base, false)).toEqual({})
  })
})

/* ------------------------------------------------------------------ */
/* 安全性与降级                                                        */
/* ------------------------------------------------------------------ */

describe('自定义路径与自动探测（双通道）', () => {
  it('未填写自定义路径时走自动探测，不标记回退', async () => {
    clearProbeCache()
    const engine = createCwebpEngine()
    const info = await engine.probe!()
    if (!info.available) return // 本机未安装 cwebp 时跳过
    expect(info.requested).toBeNull()
    expect(info.fellBack).toBe(false)
  })

  it('自定义路径有效时优先使用，不回退', async () => {
    const real = resolveExecutable('cwebp')
    if (!real) return

    clearProbeCache()
    const engine = createCwebpEngine({ cwebpPath: real })
    const info = await engine.probe!()
    expect(info.available).toBe(true)
    expect(info.fellBack).toBe(false)
    expect(info.path).toBe(real)
  })

  it('自定义路径无效时自动回退到 PATH 探测并标记 fellBack', async () => {
    clearProbeCache()
    const engine = createCwebpEngine({ cwebpPath: '/绝对不存在的路径/cwebp' })
    const info = await engine.probe!()

    expect(info.requested).toBe('/绝对不存在的路径/cwebp')
    if (hasCwebp) {
      expect(info.available).toBe(true)
      expect(info.fellBack).toBe(true)
    } else {
      expect(info.available).toBe(false)
    }
  })

  it('候选命令都不存在时判定为不可用且不抛错', async () => {
    clearProbeCache()
    const info = await probeTool({
      key: 'test-none',
      candidates: ['绝对不存在的命令-xyz'],
      versionArgs: ['-version']
    })
    expect(info.available).toBe(false)
    expect(info.path).toBeNull()
  })

  it('Windows 自带的 convert.exe 绝不会被当作 ImageMagick 使用', async () => {
    const sysConvert = 'C:\\Windows\\System32\\convert.exe'
    if (process.platform !== 'win32' || !fs.existsSync(sysConvert)) return

    clearProbeCache()
    const engine = createImageMagickEngine({ magickPath: sysConvert })
    const info = await engine.probe!()

    // 实测该程序 -version 输出 "Invalid drive specification." 且退出码为 0，必须被校验拦下
    expect(info.path).not.toBe(sysConvert)
    if (info.available) {
      expect(info.fellBack).toBe(true)
    }
  })
})

/* ------------------------------------------------------------------ */
/* 真实引擎转换（仅当本机已安装时执行）                                 */
/* ------------------------------------------------------------------ */

describe.skipIf(!hasCwebp)('cwebp 真实转换', () => {
  it('PNG → WebP，回写尺寸与实际一致', async () => {
    const input = await noisePng(200, 100, false)
    const result = await cwebpEngine.convert(input, {
      ...base,
      sourceFormat: 'png',
      sourceWidth: 200,
      sourceHeight: 100
    })

    expect(isWebpBuffer(result.buffer)).toBe(true)
    const meta = await sharp(result.buffer).metadata()
    expect(meta.width).toBe(200)
    expect(meta.height).toBe(100)
    expect(result.width).toBe(200)
    expect(result.height).toBe(100)
  })

  it('保留 alpha 透明通道', async () => {
    const input = await solidPng(64, 64, { r: 255, g: 0, b: 0, alpha: 0.5 })
    const result = await cwebpEngine.convert(input, {
      ...base,
      sourceFormat: 'png',
      sourceWidth: 64,
      sourceHeight: 64
    })
    const meta = await sharp(result.buffer).metadata()
    expect(meta.hasAlpha).toBe(true)
  })

  it('长边缩放（横向）：800x400 → 100x50', async () => {
    const input = await noisePng(800, 400, false)
    const result = await cwebpEngine.convert(input, {
      ...base,
      maxEdge: 100,
      sourceFormat: 'png',
      sourceWidth: 800,
      sourceHeight: 400
    })
    const meta = await sharp(result.buffer).metadata()
    expect(meta.width).toBe(100)
    expect(meta.height).toBe(50)
    expect(result.width).toBe(100)
    expect(result.height).toBe(50)
  })

  it('长边缩放（纵向）：400x800 → 50x100', async () => {
    const input = await noisePng(400, 800, false)
    const result = await cwebpEngine.convert(input, {
      ...base,
      maxEdge: 100,
      sourceFormat: 'png',
      sourceWidth: 400,
      sourceHeight: 800
    })
    const meta = await sharp(result.buffer).metadata()
    expect(meta.width).toBe(50)
    expect(meta.height).toBe(100)
  })

  it('动图走 gif2webp，输出多帧 WebP', async () => {
    const gif = await animatedGif(3, 32, 32)
    const result = await cwebpEngine.convert(gif, {
      ...base,
      animated: true,
      sourceFormat: 'gif',
      sourceWidth: 32,
      sourceHeight: 32
    })
    expect(isWebpBuffer(result.buffer)).toBe(true)
    const meta = await sharp(result.buffer, { animated: true }).metadata()
    expect(meta.pages).toBe(3)
    expect(result.height).toBe(32)
  })

  it('质量越低体积越小', async () => {
    const input = await noisePng(256, 256, false)
    const low = await cwebpEngine.convert(input, { ...base, quality: 10, sourceFormat: 'png' })
    const high = await cwebpEngine.convert(input, { ...base, quality: 95, sourceFormat: 'png' })
    expect(low.buffer.length).toBeLessThan(high.buffer.length)
  })
})

describe.skipIf(!hasMagick)('ImageMagick 真实转换', () => {
  it('PNG → WebP', async () => {
    const input = await noisePng(200, 100, false)
    const result = await magickEngine.convert(input, {
      ...base,
      sourceFormat: 'png',
      sourceWidth: 200,
      sourceHeight: 100
    })
    expect(isWebpBuffer(result.buffer)).toBe(true)
    const meta = await sharp(result.buffer).metadata()
    expect(meta.width).toBe(200)
    expect(meta.height).toBe(100)
  })

  it('缩放仅缩小且保比例：800x400 → 100x50', async () => {
    const input = await noisePng(800, 400, false)
    const result = await magickEngine.convert(input, {
      ...base,
      maxEdge: 100,
      sourceFormat: 'png',
      sourceWidth: 800,
      sourceHeight: 400
    })
    const meta = await sharp(result.buffer).metadata()
    expect(meta.width).toBe(100)
    expect(meta.height).toBe(50)
  })

  it('原图小于上限时不放大', async () => {
    const input = await noisePng(50, 40, false)
    const result = await magickEngine.convert(input, {
      ...base,
      maxEdge: 1000,
      sourceFormat: 'png',
      sourceWidth: 50,
      sourceHeight: 40
    })
    const meta = await sharp(result.buffer).metadata()
    expect(meta.width).toBe(50)
    expect(meta.height).toBe(40)
  })

  it('动图 -coalesce → 多帧 WebP', async () => {
    const gif = await animatedGif(3, 32, 32)
    const result = await magickEngine.convert(gif, {
      ...base,
      animated: true,
      sourceFormat: 'gif',
      sourceWidth: 32,
      sourceHeight: 32
    })
    const meta = await sharp(result.buffer, { animated: true }).metadata()
    expect(meta.pages).toBe(3)
  })

  it('无损模式可正常输出', async () => {
    const input = await solidPng(64, 64)
    const result = await magickEngine.convert(input, {
      ...base,
      lossless: true,
      sourceFormat: 'png',
      sourceWidth: 64,
      sourceHeight: 64
    })
    expect(isWebpBuffer(result.buffer)).toBe(true)
  })
})
