import { describe, expect, it } from 'vitest'
import {
  describeError,
  formatBytes,
  generateFileName,
  ratioText,
  replaceExtname
} from '../src/utils/format'

describe('formatBytes', () => {
  it('按量级格式化', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB')
  })

  it('非法输入不抛错', () => {
    expect(formatBytes(-1)).toBe('0 B')
    expect(formatBytes(Number.NaN)).toBe('0 B')
  })
})

describe('ratioText', () => {
  it('变小为负、变大为正', () => {
    expect(ratioText(100, 50)).toBe('-50.0%')
    expect(ratioText(100, 150)).toBe('+50.0%')
    expect(ratioText(0, 10)).toBe('0%')
  })
})

describe('replaceExtname', () => {
  it('仅替换扩展名', () => {
    expect(replaceExtname('photo.png', '.webp')).toBe('photo.webp')
    expect(replaceExtname('photo.png', 'webp')).toBe('photo.webp')
  })

  it('无扩展名时追加', () => {
    expect(replaceExtname('photo', '.webp')).toBe('photo.webp')
  })

  it('丢弃目录部分，仅保留 basename', () => {
    expect(replaceExtname('a/b/photo.png', '.webp')).toBe('photo.webp')
  })

  it('多重扩展名只替换最后一段', () => {
    expect(replaceExtname('a.tar.gz', '.webp')).toBe('a.tar.webp')
  })

  it('中文与空格文件名保持原样', () => {
    expect(replaceExtname('我的 图片 (1).png', '.webp')).toBe('我的 图片 (1).webp')
  })
})

describe('generateFileName', () => {
  it('生成时间戳 + 随机后缀的文件名', () => {
    const name = generateFileName('.png')
    expect(name).toMatch(/^\d{17}-[0-9a-f]{6}\.png$/)
  })

  it('同毫秒内多次生成不重名', () => {
    const names = new Set(Array.from({ length: 200 }, () => generateFileName('.png')))
    expect(names.size).toBe(200)
  })
})

describe('describeError', () => {
  it('提取 Error.message，其余转字符串', () => {
    expect(describeError(new Error('boom'))).toBe('boom')
    expect(describeError('plain')).toBe('plain')
    expect(describeError(42)).toBe('42')
  })
})
