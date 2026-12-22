import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { readImageSize } from '../src/utils/size'
import { animatedGif, garbageBuffer, solidJpeg, solidPng, staticGif } from './helpers'

/** 手工构造 BMP 头：BITMAPINFOHEADER(40) */
function bmpHeader(width: number, height: number, headerSize = 40): Buffer {
  const buf = Buffer.alloc(54)
  buf.write('BM', 0, 'latin1')
  buf.writeUInt32LE(54, 2)
  buf.writeUInt32LE(headerSize, 14)
  if (headerSize === 12) {
    buf.writeUInt16LE(width, 18)
    buf.writeUInt16LE(height, 20)
  } else {
    buf.writeInt32LE(width, 18)
    buf.writeInt32LE(height, 22)
  }
  return buf
}

describe('readImageSize', () => {
  it('解析 PNG 尺寸', async () => {
    const png = await solidPng(800, 400)
    expect(readImageSize(png, 'png')).toEqual({ width: 800, height: 400 })
  })

  it('解析 JPEG 尺寸', async () => {
    const jpeg = await solidJpeg(640, 480)
    expect(readImageSize(jpeg, 'jpeg')).toEqual({ width: 640, height: 480 })
  })

  it('解析静态 GIF 尺寸', async () => {
    const gif = await staticGif(32, 24)
    expect(readImageSize(gif, 'gif')).toEqual({ width: 32, height: 24 })
  })

  it('解析动态 GIF 尺寸（取单帧尺寸）', async () => {
    const gif = await animatedGif(3, 40, 20)
    expect(readImageSize(gif, 'gif')).toEqual({ width: 40, height: 20 })
  })

  it('解析 TIFF 尺寸', async () => {
    const tiff = await sharp({ create: { width: 120, height: 60, channels: 3, background: '#123456' } })
      .tiff()
      .toBuffer()
    expect(readImageSize(tiff, 'tiff')).toEqual({ width: 120, height: 60 })
  })

  it('解析 BMP 尺寸（BITMAPINFOHEADER）', () => {
    expect(readImageSize(bmpHeader(1024, 768), 'bmp')).toEqual({ width: 1024, height: 768 })
  })

  it('解析 BMP 尺寸（BITMAPCOREHEADER）', () => {
    expect(readImageSize(bmpHeader(320, 200, 12), 'bmp')).toEqual({ width: 320, height: 200 })
  })

  it('BMP 负高度（自上而下）取绝对值', () => {
    expect(readImageSize(bmpHeader(100, -50), 'bmp')).toEqual({ width: 100, height: 50 })
  })

  it('非图片或过短数据返回 null', () => {
    expect(readImageSize(garbageBuffer(), 'png')).toBeNull()
    expect(readImageSize(Buffer.alloc(4), 'png')).toBeNull()
    expect(readImageSize(Buffer.alloc(4), 'jpeg')).toBeNull()
    expect(readImageSize(Buffer.alloc(4), 'tiff')).toBeNull()
  })

  it('不支持的格式返回 null', async () => {
    const png = await solidPng(10, 10)
    expect(readImageSize(png, 'svg')).toBeNull()
    expect(readImageSize(png, 'webp')).toBeNull()
  })

  it('截断的 JPEG 不抛错', () => {
    const truncated = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3)])
    expect(readImageSize(truncated, 'jpeg')).toBeNull()
  })
})
