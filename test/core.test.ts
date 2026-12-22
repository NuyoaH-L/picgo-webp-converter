import sharp from 'sharp'
import type { IImgInfo } from 'picgo'
import { describe, expect, it } from 'vitest'
import { normalizeConfig, type PluginConfig } from '../src/config'
import { processOutput } from '../src/core'
import { createSharpEngine } from '../src/engines/sharp'
import type { ConvertEngine, ConvertOptions, ConvertResult } from '../src/engines/types'
import {
  animatedGif,
  corruptPng,
  createFakeCtx,
  garbageBuffer,
  isWebpBuffer,
  solidPng,
  staticWebp,
  svgBuffer
} from './helpers'

const sharpEngine = createSharpEngine()

const cfg = (overrides: Record<string, unknown> = {}): PluginConfig =>
  normalizeConfig({ skipIfLarger: false, ...overrides })

/** 构造可精确控制行为的桩引擎 */
function stubEngine(
  convert: (input: Buffer, options: ConvertOptions) => Promise<ConvertResult>
): ConvertEngine {
  return {
    name: 'sharp',
    available: async () => true,
    version: async () => 'stub',
    convert
  }
}

/** 一个体积很小的伪 WebP，用于需要确定性体积的用例 */
const tinyWebp = (): Buffer =>
  Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from('stub')])

const bigWebp = (): Buffer =>
  Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8192)])

describe('processOutput', () => {
  it('enabled=false 时完全无副作用', async () => {
    const png = await solidPng()
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg({ enabled: false }), sharpEngine)

    expect(stats).toEqual({ total: 0, converted: 0, skipped: 0, failed: 0 })
    expect(item.buffer).toBe(png)
    expect(item.fileName).toBe('a.png')
    expect(item.extname).toBe('.png')
  })

  it('PNG → WebP：同步更新 buffer / extname / fileName / contentType，并清理 base64Image', async () => {
    const png = await solidPng(64, 64)
    const item: IImgInfo = {
      buffer: png,
      base64Image: png.toString('base64'),
      fileName: 'photo.png',
      extname: '.png',
      width: 64,
      height: 64,
      contentType: 'image/png',
      mimeType: 'image/png'
    }
    const { ctx, logs } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.converted).toBe(1)
    expect(isWebpBuffer(item.buffer as Buffer)).toBe(true)
    expect(item.extname).toBe('.webp')
    expect(item.fileName).toBe('photo.webp')
    expect(item.base64Image).toBeUndefined()
    expect(item.contentType).toBe('image/webp')
    expect(item.mimeType).toBe('image/webp')
    expect(item.width).toBe(64)
    expect(item.height).toBe(64)
    expect(logs.some((line) => line.includes('引擎 sharp'))).toBe(true)
  })

  it('转换后同步 size 并清理指向原图的 filePath', async () => {
    const png = await solidPng(64, 64)
    const item: IImgInfo = {
      buffer: png,
      fileName: 'photo.png',
      extname: '.png',
      // transformer 写入的旧元数据：size 为原图大小、filePath 指向磁盘原图
      size: png.length,
      filePath: '/tmp/原始图片.png'
    }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.converted).toBe(1)
    // Core 的 CLI JSON 输出与 GUI 结果都会读 size，必须与新 buffer 严格一致
    expect(item.size).toBe((item.buffer as Buffer).length)
    expect(item.size).not.toBe(png.length)
    // filePath 指向未转换的原图，保留会让第三方 uploader 有机会上传旧数据
    expect(item.filePath).toBeUndefined()
  })

  it('skipIfLarger 保留原图时不得改动 size 与 filePath', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = {
      buffer: png,
      fileName: 'a.png',
      extname: '.png',
      size: png.length,
      filePath: '/tmp/a.png'
    }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      normalizeConfig({ skipIfLarger: true }),
      stubEngine(async () => ({ buffer: bigWebp(), width: 32, height: 32 }))
    )

    expect(stats.skipped).toBe(1)
    expect(item.size).toBe(png.length)
    expect(item.filePath).toBe('/tmp/a.png')
  })

  it('仅有 base64Image（含 data URI 前缀）时先归一化为 Buffer', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = {
      base64Image: `data:image/png;base64,${png.toString('base64')}`,
      extname: '.png'
    }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.converted).toBe(1)
    expect(isWebpBuffer(item.buffer as Buffer)).toBe(true)
    expect(item.base64Image).toBeUndefined()
  })

  it('缺少 fileName 时生成合法文件名与 .webp 扩展名（剪贴板场景）', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png }
    const { ctx } = createFakeCtx([item])

    await processOutput(ctx, cfg(), sharpEngine)

    expect(item.fileName).toMatch(/^\d{17}-[0-9a-f]{6}\.webp$/)
    expect(item.extname).toBe('.webp')
  })

  it('幂等：源已是 WebP 则跳过', async () => {
    const webp = await staticWebp()
    const item: IImgInfo = { buffer: webp, fileName: 'a.webp', extname: '.webp' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.skipped).toBe(1)
    expect(item.buffer).toBe(webp)
    expect(item.extname).toBe('.webp')
  })

  it('重复处理同一批 output 时第二次全部跳过（幂等）', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const first = await processOutput(ctx, cfg(), sharpEngine)
    const second = await processOutput(ctx, cfg(), sharpEngine)

    expect(first.converted).toBe(1)
    expect(second.converted).toBe(0)
    expect(second.skipped).toBe(1)
  })

  it('SVG 跳过', async () => {
    const item: IImgInfo = { buffer: svgBuffer(), fileName: 'a.svg', extname: '.svg' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.skipped).toBe(1)
    expect(item.extname).toBe('.svg')
  })

  it('非图片字节流跳过', async () => {
    const item: IImgInfo = { buffer: garbageBuffer(), fileName: 'a.bin', extname: '.bin' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.skipped).toBe(1)
    expect(item.extname).toBe('.bin')
  })

  it('既无 buffer 也无 base64Image 时跳过', async () => {
    const item: IImgInfo = { fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.skipped).toBe(1)
  })

  it('损坏字节流：失败但不抛错，原图保留', async () => {
    const bad = corruptPng()
    const item: IImgInfo = { buffer: bad, fileName: 'bad.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.failed).toBe(1)
    expect(stats.converted).toBe(0)
    expect(item.buffer).toBe(bad)
    expect(item.extname).toBe('.png')
    expect(item.fileName).toBe('bad.png')
  })

  it('单图失败不影响同批其他图片', async () => {
    const good = await solidPng(32, 32)
    const items: IImgInfo[] = [
      { buffer: good, fileName: 'a.png', extname: '.png' },
      { buffer: corruptPng(), fileName: 'bad.png', extname: '.png' },
      { buffer: good, fileName: 'c.png', extname: '.png' }
    ]
    const { ctx } = createFakeCtx(items)

    const stats = await processOutput(ctx, cfg(), sharpEngine)

    expect(stats.total).toBe(3)
    expect(stats.converted).toBe(2)
    expect(stats.failed).toBe(1)
    expect(items[0].extname).toBe('.webp')
    expect(items[1].extname).toBe('.png')
    expect(items[2].extname).toBe('.webp')
  })

  it('animated=false 时动态 GIF 跳过', async () => {
    const gif = await animatedGif(3)
    const item: IImgInfo = { buffer: gif, fileName: 'a.gif', extname: '.gif' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      cfg({ animated: false, convertFormats: ['gif'] }),
      sharpEngine
    )

    expect(stats.skipped).toBe(1)
    expect(item.extname).toBe('.gif')
  })

  it('animated=true 时动态 GIF 输出动态 WebP', async () => {
    const gif = await animatedGif(3, 32, 32)
    const item: IImgInfo = { buffer: gif, fileName: 'a.gif', extname: '.gif' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      cfg({ animated: true, convertFormats: ['gif'] }),
      sharpEngine
    )

    expect(stats.converted).toBe(1)
    expect(item.extname).toBe('.webp')
    expect(item.fileName).toBe('a.webp')
    expect(item.height).toBe(32) // 单帧高度

    const meta = await sharp(item.buffer as Buffer, { animated: true }).metadata()
    expect(meta.pages).toBe(3)
  })

  it('默认配置不含 gif：即使 animated=true 也不转换 GIF', async () => {
    const gif = await animatedGif(3)
    const item: IImgInfo = { buffer: gif, fileName: 'a.gif', extname: '.gif' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg({ animated: true }), sharpEngine)

    expect(stats.skipped).toBe(1)
  })

  it('minSize 阈值以下跳过', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg({ minSize: 1024 }), sharpEngine)

    expect(stats.skipped).toBe(1)
    expect(item.extname).toBe('.png')
  })

  it('skipIfLarger=true：转换后变大则保留原格式与原扩展名', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      normalizeConfig({ skipIfLarger: true }),
      stubEngine(async () => ({ buffer: bigWebp(), width: 32, height: 32 }))
    )

    expect(stats.skipped).toBe(1)
    expect(item.buffer).toBe(png)
    expect(item.extname).toBe('.png')
    expect(item.fileName).toBe('a.png')
  })

  it('skipIfLarger=false：转换后变大也仍然替换', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      normalizeConfig({ skipIfLarger: false }),
      stubEngine(async () => ({ buffer: bigWebp(), width: 32, height: 32 }))
    )

    expect(stats.converted).toBe(1)
    expect(item.extname).toBe('.webp')
    expect(item.buffer?.length).toBe(bigWebp().length)
  })

  it('skipIfLarger=true：转换后变小时正常替换', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      normalizeConfig({ skipIfLarger: true }),
      stubEngine(async () => ({ buffer: tinyWebp(), width: 32, height: 32 }))
    )

    expect(stats.converted).toBe(1)
    expect(item.extname).toBe('.webp')
  })

  it('引擎全部不可用：记录 error 并保留原图继续上传', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx, logs } = createFakeCtx([item])

    const stats = await processOutput(ctx, cfg(), null)

    expect(stats.converted).toBe(0)
    expect(item.buffer).toBe(png)
    expect(item.extname).toBe('.png')
    expect(logs.some((line) => line.startsWith('error'))).toBe(true)
  })

  it('引擎抛错时保留原图且不向外抛出', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      cfg(),
      stubEngine(async () => {
        throw new Error('engine exploded')
      })
    )

    expect(stats.failed).toBe(1)
    expect(item.buffer).toBe(png)
  })

  it('引擎返回空结果时视为失败并保留原图', async () => {
    const png = await solidPng(32, 32)
    const item: IImgInfo = { buffer: png, fileName: 'a.png', extname: '.png' }
    const { ctx } = createFakeCtx([item])

    const stats = await processOutput(
      ctx,
      cfg(),
      stubEngine(async () => ({ buffer: Buffer.alloc(0) }))
    )

    expect(stats.failed).toBe(1)
    expect(item.extname).toBe('.png')
  })

  it('按 concurrency 限流：20 张图最大并发不超过上限', async () => {
    const png = await solidPng(16, 16)
    let inFlight = 0
    let maxInFlight = 0

    const engine = stubEngine(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      return { buffer: tinyWebp(), width: 16, height: 16 }
    })

    const items: IImgInfo[] = Array.from({ length: 20 }, (_, i) => ({
      buffer: png,
      fileName: `f${i}.png`,
      extname: '.png'
    }))
    const { ctx } = createFakeCtx(items)

    const stats = await processOutput(ctx, cfg({ concurrency: 3 }), engine)

    expect(stats.total).toBe(20)
    expect(stats.converted).toBe(20)
    expect(maxInFlight).toBeLessThanOrEqual(3)
    expect(maxInFlight).toBeGreaterThan(1)
  })

  it('concurrency=1 时严格串行', async () => {
    const png = await solidPng(16, 16)
    let inFlight = 0
    let maxInFlight = 0

    const engine = stubEngine(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 2))
      inFlight -= 1
      return { buffer: tinyWebp(), width: 16, height: 16 }
    })

    const items: IImgInfo[] = Array.from({ length: 6 }, (_, i) => ({
      buffer: png,
      fileName: `f${i}.png`,
      extname: '.png'
    }))
    const { ctx } = createFakeCtx(items)

    await processOutput(ctx, cfg({ concurrency: 1 }), engine)

    expect(maxInFlight).toBe(1)
  })

  it('output 为空或非数组时不抛错', async () => {
    const empty = createFakeCtx([])
    await expect(processOutput(empty.ctx, cfg(), sharpEngine)).resolves.toEqual({
      total: 0,
      converted: 0,
      skipped: 0,
      failed: 0
    })

    const broken = createFakeCtx([])
    ;(broken.ctx as unknown as { output: unknown }).output = undefined
    await expect(processOutput(broken.ctx, cfg(), sharpEngine)).resolves.toEqual({
      total: 0,
      converted: 0,
      skipped: 0,
      failed: 0
    })
  })
})
