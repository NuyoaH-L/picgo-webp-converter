import { describe, expect, it } from 'vitest'
import { CONFIG_NAMESPACE, DEFAULT_CONFIG, normalizeConfig, readConfig } from '../src/config'
import { createFakeCtx } from './helpers'

describe('normalizeConfig', () => {
  it('未配置时返回默认值', () => {
    expect(normalizeConfig(undefined)).toEqual(DEFAULT_CONFIG)
    expect(normalizeConfig(null)).toEqual(DEFAULT_CONFIG)
    expect(normalizeConfig('not-an-object')).toEqual(DEFAULT_CONFIG)
  })

  it('默认配置符合需求表', () => {
    expect(DEFAULT_CONFIG).toMatchObject({
      enabled: true,
      engine: 'auto',
      quality: 80,
      lossless: false,
      effort: 4,
      convertFormats: ['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff'],
      animated: false,
      skipIfLarger: true,
      minSize: 0,
      maxEdge: 0,
      keepMetadata: false,
      cwebpPath: '',
      magickPath: '',
      concurrency: 3,
      debug: false
    })
  })

  it('数值型配置接受字符串并强制转换（v3 schema 没有 number 类型）', () => {
    const cfg = normalizeConfig({
      quality: '90',
      effort: '6',
      minSize: '12.5',
      maxEdge: '1920',
      concurrency: '5'
    })
    expect(cfg.quality).toBe(90)
    expect(cfg.effort).toBe(6)
    expect(cfg.minSize).toBe(12.5)
    expect(cfg.maxEdge).toBe(1920)
    expect(cfg.concurrency).toBe(5)
  })

  it('数值越界时被裁剪到合法区间', () => {
    expect(normalizeConfig({ quality: 500 }).quality).toBe(100)
    expect(normalizeConfig({ quality: -20 }).quality).toBe(0)
    expect(normalizeConfig({ effort: 9 }).effort).toBe(6)
    expect(normalizeConfig({ effort: -1 }).effort).toBe(0)
    expect(normalizeConfig({ concurrency: 0 }).concurrency).toBe(1)
    expect(normalizeConfig({ concurrency: 999 }).concurrency).toBe(16)
    expect(normalizeConfig({ minSize: -5 }).minSize).toBe(0)
  })

  it('非法数值回退到默认值', () => {
    const cfg = normalizeConfig({ quality: 'abc', effort: '', minSize: {}, concurrency: 'x' })
    expect(cfg.quality).toBe(DEFAULT_CONFIG.quality)
    expect(cfg.effort).toBe(DEFAULT_CONFIG.effort)
    expect(cfg.minSize).toBe(DEFAULT_CONFIG.minSize)
    expect(cfg.concurrency).toBe(DEFAULT_CONFIG.concurrency)
  })

  it('小数取整（quality / effort / concurrency / maxEdge）', () => {
    const cfg = normalizeConfig({ quality: 80.6, effort: 3.4, concurrency: 2.7, maxEdge: 100.9 })
    expect(cfg.quality).toBe(81)
    expect(cfg.effort).toBe(3)
    expect(cfg.concurrency).toBe(3)
    expect(cfg.maxEdge).toBe(101)
  })

  it('布尔值接受字符串形式', () => {
    expect(normalizeConfig({ enabled: 'false' }).enabled).toBe(false)
    expect(normalizeConfig({ enabled: 'TRUE' }).enabled).toBe(true)
    expect(normalizeConfig({ animated: 'yes' }).animated).toBe(true)
    expect(normalizeConfig({ skipIfLarger: 'off' }).skipIfLarger).toBe(false)
    expect(normalizeConfig({ debug: 1 }).debug).toBe(true)
    expect(normalizeConfig({ lossless: 'nope' }).lossless).toBe(DEFAULT_CONFIG.lossless)
  })

  it('engine 只接受合法取值', () => {
    expect(normalizeConfig({ engine: 'sharp' }).engine).toBe('sharp')
    expect(normalizeConfig({ engine: 'CWEBP' }).engine).toBe('cwebp')
    expect(normalizeConfig({ engine: 'imagemagick' }).engine).toBe('imagemagick')
    expect(normalizeConfig({ engine: 'ffmpeg' }).engine).toBe('auto')
    expect(normalizeConfig({ engine: 123 }).engine).toBe('auto')
  })

  it('convertFormats 支持数组与分隔字符串，并统一为小写无点', () => {
    expect(normalizeConfig({ convertFormats: ['.PNG', 'JPG'] }).convertFormats).toEqual(['png', 'jpg'])
    expect(normalizeConfig({ convertFormats: 'png, jpg;jpeg' }).convertFormats).toEqual([
      'png',
      'jpg',
      'jpeg'
    ])
    expect(normalizeConfig({ convertFormats: 'png jpg' }).convertFormats).toEqual(['png', 'jpg'])
  })

  it('显式空集合表示不转换任何格式', () => {
    expect(normalizeConfig({ convertFormats: [] }).convertFormats).toEqual([])
  })

  it('convertFormats 类型非法时回退默认值', () => {
    expect(normalizeConfig({ convertFormats: 42 }).convertFormats).toEqual(
      DEFAULT_CONFIG.convertFormats
    )
  })

  it('路径配置去除首尾空白', () => {
    const cfg = normalizeConfig({
      cwebpPath: '  C:\\Program Files\\libwebp\\cwebp.exe  ',
      magickPath: ' /usr/bin/magick '
    })
    expect(cfg.cwebpPath).toBe('C:\\Program Files\\libwebp\\cwebp.exe')
    expect(cfg.magickPath).toBe('/usr/bin/magick')
  })
})

describe('readConfig', () => {
  it('从插件命名空间读取配置', () => {
    const { ctx } = createFakeCtx([], { quality: '95', engine: 'sharp' })
    const cfg = readConfig(ctx)
    expect(cfg.quality).toBe(95)
    expect(cfg.engine).toBe('sharp')
  })

  it('命名空间缺失时返回默认值', () => {
    const { ctx } = createFakeCtx([], undefined)
    expect(readConfig(ctx)).toEqual(DEFAULT_CONFIG)
  })

  it('使用固定的命名空间键', () => {
    expect(CONFIG_NAMESPACE).toBe('picgo-plugin-webp-converter')
  })
})
