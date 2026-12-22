import type { IPicGo, IPluginConfig } from 'picgo'

/**
 * 插件配置命名空间。
 * 已核对 picgo@3.2.1 源码：Core 保存插件配置时以「插件全名」作为顶层键
 * （`ctx.saveConfig({ 'picgo-plugin-webp-converter': answers })`），
 * 因此读取时同样使用 `ctx.getConfig('picgo-plugin-webp-converter')`。
 */
export const CONFIG_NAMESPACE = 'picgo-plugin-webp-converter'

export type EngineName = 'auto' | 'sharp' | 'cwebp' | 'imagemagick'

export interface PluginConfig {
  /** 总开关 */
  enabled: boolean
  /** 转换引擎 */
  engine: EngineName
  /** 质量 0-100 */
  quality: number
  /** 无损模式 */
  lossless: boolean
  /** 压缩 effort 0-6（对应 sharp effort / cwebp -m） */
  effort: number
  /** 参与转换的源格式（小写扩展名，不含点） */
  convertFormats: string[]
  /** 是否转换 GIF / 动态 WebP */
  animated: boolean
  /** 转换后不小于原图则保留原图 */
  skipIfLarger: boolean
  /** 小于该 KB 阈值则跳过 */
  minSize: number
  /** 长边上限像素，0 = 不缩放 */
  maxEdge: number
  /** 保留 EXIF / ICC */
  keepMetadata: boolean
  /** 自定义 cwebp 可执行文件路径 */
  cwebpPath: string
  /** 自定义 ImageMagick 可执行文件路径 */
  magickPath: string
  /** 并发上限 */
  concurrency: number
  /** 详细日志 */
  debug: boolean
}

export const DEFAULT_CONFIG: PluginConfig = {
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
}

const ENGINE_NAMES: EngineName[] = ['auto', 'sharp', 'cwebp', 'imagemagick']

const TRUE_WORDS = ['true', '1', 'yes', 'on']
const FALSE_WORDS = ['false', '0', 'no', 'off']

/**
 * PicGo 的配置项 schema 没有 `number` 类型（官方仅保证
 * input / password / list / checkbox / confirm / editor 六种），
 * 数值只能声明为 `input`，GUI 与 CLI 写入的都可能是字符串，
 * 因此这里必须自行强制转换并裁剪到合法区间。
 */
function toBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const word = value.trim().toLowerCase()
    if (TRUE_WORDS.includes(word)) return true
    if (FALSE_WORDS.includes(word)) return false
  }
  return fallback
}

function toNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  integer: boolean
): number {
  let num: number
  if (typeof value === 'number') {
    num = value
  } else if (typeof value === 'string' && value.trim() !== '') {
    num = Number(value)
  } else {
    return fallback
  }
  if (!Number.isFinite(num)) return fallback
  if (integer) num = Math.round(num)
  return Math.min(max, Math.max(min, num))
}

/**
 * 归一化格式列表：接受数组或逗号/空白分隔的字符串，
 * 统一转为小写、不含点的扩展名。显式传入空集合时保留空集合（表示不转换任何格式）。
 */
function toFormatList(value: unknown, fallback: string[]): string[] {
  let raw: unknown[]
  if (Array.isArray(value)) {
    raw = value
  } else if (typeof value === 'string') {
    raw = value.split(/[\s,;]+/)
  } else {
    return fallback
  }
  return raw
    .map((item) => String(item).trim().toLowerCase().replace(/^\./, ''))
    .filter((item) => item.length > 0)
}

function toEngine(value: unknown, fallback: EngineName): EngineName {
  if (typeof value !== 'string') return fallback
  const name = value.trim().toLowerCase() as EngineName
  return ENGINE_NAMES.includes(name) ? name : fallback
}

function toPath(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
}

/** 把任意来源的配置对象归一化为类型安全的 PluginConfig */
export function normalizeConfig(raw: unknown): PluginConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    enabled: toBool(src.enabled, DEFAULT_CONFIG.enabled),
    engine: toEngine(src.engine, DEFAULT_CONFIG.engine),
    quality: toNumber(src.quality, DEFAULT_CONFIG.quality, 0, 100, true),
    lossless: toBool(src.lossless, DEFAULT_CONFIG.lossless),
    effort: toNumber(src.effort, DEFAULT_CONFIG.effort, 0, 6, true),
    convertFormats: toFormatList(src.convertFormats, DEFAULT_CONFIG.convertFormats),
    animated: toBool(src.animated, DEFAULT_CONFIG.animated),
    skipIfLarger: toBool(src.skipIfLarger, DEFAULT_CONFIG.skipIfLarger),
    minSize: toNumber(src.minSize, DEFAULT_CONFIG.minSize, 0, Number.MAX_SAFE_INTEGER, false),
    maxEdge: toNumber(src.maxEdge, DEFAULT_CONFIG.maxEdge, 0, Number.MAX_SAFE_INTEGER, true),
    keepMetadata: toBool(src.keepMetadata, DEFAULT_CONFIG.keepMetadata),
    cwebpPath: toPath(src.cwebpPath, DEFAULT_CONFIG.cwebpPath),
    magickPath: toPath(src.magickPath, DEFAULT_CONFIG.magickPath),
    concurrency: toNumber(src.concurrency, DEFAULT_CONFIG.concurrency, 1, 16, true),
    debug: toBool(src.debug, DEFAULT_CONFIG.debug)
  }
}

/**
 * 读取插件配置。
 * 必须在 handle 内调用以实现热生效——不能在 register 时做快照。
 * v3.1 起 Core 会为单次上传提供独立的配置快照，因此必须使用 handler 传入的 ctx。
 */
export function readConfig(ctx: IPicGo): PluginConfig {
  return normalizeConfig(ctx.getConfig<unknown>(CONFIG_NAMESPACE))
}

/** GUI / CLI 可选的源格式（webp 不在此列：源已是 WebP 时插件始终跳过，避免重复有损编码） */
const FORMAT_CHOICES = ['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'gif']

/** 数值校验器：PicGo schema 没有 number 类型，只能用 input + 自行校验 */
function rangeValidator(min: number, max: number, integer: boolean) {
  return (value: unknown): true | string => {
    const text = String(value ?? '').trim()
    if (text === '') return '请输入数值'
    const num = Number(text)
    if (!Number.isFinite(num)) return '请输入数字'
    if (num < min || num > max) return `请输入 ${min} 到 ${max} 之间的数值`
    if (integer && !Number.isInteger(num)) return '请输入整数'
    return true
  }
}

/**
 * 插件配置项 schema（GUI 与 CLI 共用）。
 *
 * 已核对 picgo@3.2.1：官方保证行为的 type 只有
 * input / password / list / checkbox / confirm / editor 六种，**没有 number**，
 * 因此数值项一律声明为 input，由 rangeValidator 校验、normalizeConfig 兜底裁剪。
 *
 * 外部引擎路径采用「双通道」：填写则优先使用，留空或填写无效时自动从 PATH 探测。
 */
export function buildConfigSchema(): IPluginConfig[] {
  return [
    {
      name: 'enabled',
      type: 'confirm',
      required: false,
      default: DEFAULT_CONFIG.enabled,
      message: '启用上传前 WebP 转换'
    },
    {
      name: 'engine',
      type: 'list',
      required: false,
      default: DEFAULT_CONFIG.engine,
      message: '转换引擎',
      choices: [
        { name: '自动（依次尝试 sharp → cwebp → ImageMagick）', value: 'auto' },
        { name: 'sharp（内置 libwebp，推荐）', value: 'sharp' },
        { name: 'cwebp（调用本机 cwebp / gif2webp）', value: 'cwebp' },
        { name: 'ImageMagick（调用本机 magick / convert）', value: 'imagemagick' }
      ]
    },
    {
      name: 'quality',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.quality,
      message: '质量（0-100）',
      validate: rangeValidator(0, 100, true)
    },
    {
      name: 'lossless',
      type: 'confirm',
      required: false,
      default: DEFAULT_CONFIG.lossless,
      message: '无损模式'
    },
    {
      name: 'effort',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.effort,
      message: '压缩 effort（0-6，对应 sharp effort / cwebp -m）',
      validate: rangeValidator(0, 6, true)
    },
    {
      name: 'convertFormats',
      type: 'checkbox',
      required: false,
      default: DEFAULT_CONFIG.convertFormats,
      message: '参与转换的源格式',
      choices: FORMAT_CHOICES.map((ext) => ({
        name: ext,
        value: ext,
        checked: DEFAULT_CONFIG.convertFormats.includes(ext)
      }))
    },
    {
      name: 'animated',
      type: 'confirm',
      required: false,
      default: DEFAULT_CONFIG.animated,
      message: '转换 GIF 动图（需同时勾选 gif 格式）'
    },
    {
      name: 'skipIfLarger',
      type: 'confirm',
      required: false,
      default: DEFAULT_CONFIG.skipIfLarger,
      message: '转换后不小于原图则保留原图'
    },
    {
      name: 'minSize',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.minSize,
      message: '小于该 KB 阈值则跳过（0 = 不限制）',
      validate: rangeValidator(0, Number.MAX_SAFE_INTEGER, false)
    },
    {
      name: 'maxEdge',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.maxEdge,
      message: '长边上限像素（0 = 不缩放）',
      validate: rangeValidator(0, Number.MAX_SAFE_INTEGER, true)
    },
    {
      name: 'keepMetadata',
      type: 'confirm',
      required: false,
      default: DEFAULT_CONFIG.keepMetadata,
      message: '保留 EXIF / ICC 元数据'
    },
    {
      name: 'cwebpPath',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.cwebpPath,
      message: 'cwebp 可执行文件路径（留空则自动从 PATH 探测；填写无效也会自动回退）'
    },
    {
      name: 'magickPath',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.magickPath,
      message: 'ImageMagick 可执行文件路径（留空则自动探测 magick / convert；填写无效也会自动回退）'
    },
    {
      name: 'concurrency',
      type: 'input',
      required: false,
      default: DEFAULT_CONFIG.concurrency,
      message: '并发上限（1-16）',
      validate: rangeValidator(1, 16, true)
    },
    {
      name: 'debug',
      type: 'confirm',
      required: false,
      default: DEFAULT_CONFIG.debug,
      message: '输出详细日志'
    }
  ]
}
