import { describe, expect, it } from 'vitest'
import { countGifFrames, detectImage, isFormatEnabled } from '../src/utils/detect'
import {
  animatedGif,
  animatedWebp,
  corruptPng,
  garbageBuffer,
  staticGif,
  staticWebp,
  solidJpeg,
  solidPng,
  svgBuffer
} from './helpers'

describe('detectImage', () => {
  it('识别 PNG', async () => {
    expect(detectImage(await solidPng())).toEqual({ format: 'png', animated: false })
  })

  it('识别 JPEG', async () => {
    expect(detectImage(await solidJpeg())).toEqual({ format: 'jpeg', animated: false })
  })

  it('识别静态 GIF（单帧）', async () => {
    const gif = await staticGif()
    expect(countGifFrames(gif)).toBe(1)
    expect(detectImage(gif)).toEqual({ format: 'gif', animated: false })
  })

  it('识别动态 GIF（多帧）', async () => {
    const gif = await animatedGif(3)
    expect(countGifFrames(gif)).toBe(3)
    expect(detectImage(gif)).toEqual({ format: 'gif', animated: true })
  })

  it('识别静态 WebP', async () => {
    expect(detectImage(await staticWebp())).toEqual({ format: 'webp', animated: false })
  })

  it('识别动态 WebP', async () => {
    expect(detectImage(await animatedWebp(3))).toEqual({ format: 'webp', animated: true })
  })

  it('识别 BMP', () => {
    expect(detectImage(Buffer.from([0x42, 0x4d, 0x00, 0x00, 0x00, 0x00]))).toEqual({
      format: 'bmp',
      animated: false
    })
  })

  it('识别 TIFF（两种字节序）', () => {
    expect(detectImage(Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08]))).toEqual({
      format: 'tiff',
      animated: false
    })
    expect(detectImage(Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x08]))).toEqual({
      format: 'tiff',
      animated: false
    })
  })

  it('识别 SVG', () => {
    expect(detectImage(svgBuffer())).toEqual({ format: 'svg', animated: false })
    expect(detectImage(Buffer.from('<?xml version="1.0"?>\n<svg width="1" height="1"></svg>'))).toEqual({
      format: 'svg',
      animated: false
    })
  })

  it('非图片字节流返回 null', () => {
    expect(detectImage(garbageBuffer())).toBeNull()
  })

  it('过短或空缓冲返回 null', () => {
    expect(detectImage(Buffer.alloc(0))).toBeNull()
    expect(detectImage(Buffer.from([0x89, 0x50]))).toBeNull()
  })

  it('魔数合法但数据损坏的 PNG 仍可被识别（后续由引擎容错）', () => {
    expect(detectImage(corruptPng())).toEqual({ format: 'png', animated: false })
  })

  it('截断的 GIF 不会死循环', () => {
    const truncated = Buffer.from('GIF89a', 'latin1')
    expect(countGifFrames(truncated)).toBe(0)
    expect(detectImage(truncated)).toEqual({ format: 'gif', animated: false })
  })
})

describe('isFormatEnabled', () => {
  it('按扩展名匹配，jpg 与 jpeg 等价', () => {
    expect(isFormatEnabled('jpeg', ['jpg'])).toBe(true)
    expect(isFormatEnabled('jpeg', ['jpeg'])).toBe(true)
    expect(isFormatEnabled('png', ['jpg'])).toBe(false)
  })

  it('默认配置不含 gif', () => {
    expect(isFormatEnabled('gif', ['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff'])).toBe(false)
  })

  it('空列表表示不转换任何格式', () => {
    expect(isFormatEnabled('png', [])).toBe(false)
  })
})
