import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, buildConfigSchema } from '../src/config'

/** picgo@3.2.1 官方保证行为的 type 取值 */
const LEGAL_TYPES = ['input', 'password', 'list', 'checkbox', 'confirm', 'editor']

const schema = buildConfigSchema()
const byName = Object.fromEntries(schema.map((item) => [item.name, item]))

describe('buildConfigSchema', () => {
  it('覆盖全部 15 个配置项', () => {
    expect(schema.map((item) => item.name).sort()).toEqual(Object.keys(DEFAULT_CONFIG).sort())
  })

  it('只使用 v3 官方保证的 type 取值（没有 number）', () => {
    for (const item of schema) {
      expect(LEGAL_TYPES).toContain(item.type)
      expect(item.type).not.toBe('number')
      expect(typeof item.required).toBe('boolean')
    }
  })

  it('默认值与 DEFAULT_CONFIG 完全一致', () => {
    for (const item of schema) {
      expect(item.default).toEqual(DEFAULT_CONFIG[item.name as keyof typeof DEFAULT_CONFIG])
    }
  })

  it('布尔用 confirm、枚举用 list、多选用 checkbox、数值与路径用 input', () => {
    expect(byName.enabled.type).toBe('confirm')
    expect(byName.lossless.type).toBe('confirm')
    expect(byName.animated.type).toBe('confirm')
    expect(byName.skipIfLarger.type).toBe('confirm')
    expect(byName.keepMetadata.type).toBe('confirm')
    expect(byName.debug.type).toBe('confirm')

    expect(byName.engine.type).toBe('list')
    expect(byName.convertFormats.type).toBe('checkbox')

    for (const name of ['quality', 'effort', 'minSize', 'maxEdge', 'concurrency']) {
      expect(byName[name].type).toBe('input')
    }
    expect(byName.cwebpPath.type).toBe('input')
    expect(byName.magickPath.type).toBe('input')
  })

  it('外部引擎路径项明确说明「留空自动探测」', () => {
    expect(byName.cwebpPath.message).toContain('留空')
    expect(byName.cwebpPath.message).toContain('自动')
    expect(byName.magickPath.message).toContain('留空')
    expect(byName.magickPath.message).toContain('自动')
  })

  it('engine 的可选值覆盖四种模式', () => {
    const choices = byName.engine.choices as Array<{ value: string }>
    expect(choices.map((c) => c.value)).toEqual(['auto', 'sharp', 'cwebp', 'imagemagick'])
  })

  it('convertFormats 的默认勾选与默认值一致', () => {
    const choices = byName.convertFormats.choices as Array<{ value: string; checked?: boolean }>
    const checked = choices.filter((c) => c.checked).map((c) => c.value)
    expect(checked).toEqual(DEFAULT_CONFIG.convertFormats)
  })

  it('convertFormats 不提供 webp 选项（源已是 WebP 时插件始终跳过）', () => {
    const choices = byName.convertFormats.choices as Array<{ value: string }>
    expect(choices.map((c) => c.value)).not.toContain('webp')
    expect(choices.map((c) => c.value)).toContain('gif')
  })

  it('数值项带校验器并给出中文提示', () => {
    const validate = byName.quality.validate as (value: unknown) => true | string

    expect(validate(80)).toBe(true)
    expect(validate('80')).toBe(true)
    expect(validate(101)).toContain('0 到 100')
    expect(validate(-1)).toContain('0 到 100')
    expect(validate('abc')).toContain('数字')
    expect(validate('')).toContain('数值')
    expect(validate(80.5)).toContain('整数')
  })

  it('并发上限校验区间为 1-16', () => {
    const validate = byName.concurrency.validate as (value: unknown) => true | string
    expect(validate(3)).toBe(true)
    expect(validate(0)).toContain('1 到 16')
    expect(validate(17)).toContain('1 到 16')
  })

  it('minSize 允许小数，maxEdge 要求整数', () => {
    const minSize = byName.minSize.validate as (value: unknown) => true | string
    const maxEdge = byName.maxEdge.validate as (value: unknown) => true | string
    expect(minSize(12.5)).toBe(true)
    expect(maxEdge(1920.5)).toContain('整数')
  })
})
