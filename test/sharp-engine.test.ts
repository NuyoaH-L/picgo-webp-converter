import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { createSharpEngine } from '../src/engines/sharp'
import type { ConvertOptions } from '../src/engines/types'
import { animatedGif, corruptPng, isWebpBuffer, noisePng, solidPng } from './helpers'

const engine = createSharpEngine()

const baseOptions: ConvertOptions = {
  quality: 80,
  lossless: false,
  effort: 4,
  maxEdge: 0,
  keepMetadata: false,
  animated: false
}

describe('sharp 引擎', () => {
  it('可用并能报告版本', async () => {
    expect(await engine.available()).toBe(true)
    expect(await engine.version()).toMatch(/sharp \d+\.\d+\.\d+/)
  })

  it('PNG → WebP，且保留 alpha 透明通道（不得压成黑底）', async () => {
    const input = await solidPng(64, 64, { r: 255, g: 0, b: 0, alpha: 0.5 })
    const result = await engine.convert(input, baseOptions)

    expect(isWebpBuffer(result.buffer)).toBe(true)
    expect(result.width).toBe(64)
    expect(result.height).toBe(64)

    const meta = await sharp(result.buffer).metadata()
    expect(meta.format).toBe('webp')
    expect(meta.hasAlpha).toBe(true)

    // 抽样验证像素仍带透明度，而不是被压成不透明
    const { data, info } = await sharp(result.buffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(info.channels).toBe(4)
    const alpha = data[3]
    expect(alpha).toBeGreaterThan(0)
    expect(alpha).toBeLessThan(255)
  })

  it('质量越低体积越小', async () => {
    const input = await noisePng(256, 256, false)
    const low = await engine.convert(input, { ...baseOptions, quality: 10 })
    const high = await engine.convert(input, { ...baseOptions, quality: 95 })
    expect(low.buffer.length).toBeLessThan(high.buffer.length)
  })

  it('无损模式可正常输出', async () => {
    const input = await solidPng(64, 64)
    const result = await engine.convert(input, { ...baseOptions, lossless: true })
    expect(isWebpBuffer(result.buffer)).toBe(true)
  })

  it('maxEdge 按长边等比缩小，且不放大', async () => {
    const input = await solidPng(800, 400)
    const result = await engine.convert(input, { ...baseOptions, maxEdge: 100 })
    expect(result.width).toBe(100)
    expect(result.height).toBe(50)
  })

  it('maxEdge 大于原图时不放大', async () => {
    const input = await solidPng(50, 40)
    const result = await engine.convert(input, { ...baseOptions, maxEdge: 1000 })
    expect(result.width).toBe(50)
    expect(result.height).toBe(40)
  })

  it('动态 GIF → 动态 WebP，帧数与单帧尺寸正确', async () => {
    const gif = await animatedGif(3, 32, 32)
    const result = await engine.convert(gif, { ...baseOptions, animated: true })

    expect(isWebpBuffer(result.buffer)).toBe(true)
    expect(result.width).toBe(32)
    expect(result.height).toBe(32) // 单帧高度，而非堆叠总高度

    const meta = await sharp(result.buffer, { animated: true }).metadata()
    expect(meta.pages).toBe(3)
  })

  it('损坏字节流会抛错（由上层按单图容错处理）', async () => {
    await expect(engine.convert(corruptPng(), baseOptions)).rejects.toThrow()
  })

  it('keepMetadata 开启时不抛错', async () => {
    const input = await solidPng(32, 32)
    const result = await engine.convert(input, { ...baseOptions, keepMetadata: true })
    expect(isWebpBuffer(result.buffer)).toBe(true)
  })
})
