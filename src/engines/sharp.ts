import type { ConvertEngine, ConvertOptions, ConvertResult } from './types'

/**
 * 用变量说明符引入 sharp，原因有三：
 * 1. 编译产物为 CommonJS 时，TS 会把 `import()` 转成动态 require；
 * 2. sharp 属于 optionalDependencies，未安装时不会因类型解析失败而编译报错；
 * 3. 加载失败一律降级为「引擎不可用」，绝不抛错。
 */
const SHARP_MODULE = 'sharp'

type SharpFactory = (input?: any, options?: any) => any

let cachedFactory: SharpFactory | null | undefined

async function loadSharp(): Promise<SharpFactory | null> {
  if (cachedFactory !== undefined) return cachedFactory
  try {
    const mod: any = await import(SHARP_MODULE)
    const factory = (mod?.default ?? mod) as SharpFactory
    cachedFactory = typeof factory === 'function' ? factory : null
  } catch {
    cachedFactory = null
  }
  return cachedFactory
}

export function createSharpEngine(): ConvertEngine {
  return {
    name: 'sharp',

    async available(): Promise<boolean> {
      const sharp = await loadSharp()
      if (!sharp) return false
      try {
        return Boolean((sharp as any).format?.webp?.output?.buffer)
      } catch {
        return false
      }
    },

    async version(): Promise<string> {
      const sharp = await loadSharp()
      if (!sharp) return 'unavailable'
      const versions = (sharp as any).versions ?? {}
      return `sharp ${versions.sharp ?? '?'} / libvips ${versions.vips ?? '?'}`
    },

    async convert(input: Buffer, options: ConvertOptions): Promise<ConvertResult> {
      const sharp = await loadSharp()
      if (!sharp) throw new Error('sharp 未安装或加载失败')

      const readOptions = { animated: options.animated, failOn: 'none' as const }
      const meta = await sharp(input, readOptions).metadata()

      let pipeline = sharp(input, readOptions)

      if (!options.keepMetadata && !options.animated) {
        // 剥离 EXIF 之前先按 orientation 摆正像素，否则图片显示方向会变化
        pipeline = pipeline.rotate()
      }

      if (options.maxEdge > 0 && !options.animated) {
        // 动图缩放需按 pageHeight 逐帧处理，留到动图专项处理；此处仅缩放静图
        pipeline = pipeline.resize({
          width: options.maxEdge,
          height: options.maxEdge,
          fit: 'inside',
          withoutEnlargement: true
        })
      }

      if (options.keepMetadata) {
        pipeline = pipeline.withMetadata()
      }

      const webpOptions: Record<string, unknown> = {
        quality: options.quality,
        lossless: options.lossless,
        effort: options.effort
      }
      if (options.animated) {
        // 保留原动图的循环次数；缺失时按无限循环处理
        webpOptions.loop = typeof meta.loop === 'number' ? meta.loop : 0
      }

      const { data, info } = await pipeline.webp(webpOptions).toBuffer({ resolveWithObject: true })

      return {
        buffer: data,
        width: info.width,
        height: info.pageHeight ?? info.height
      }
    }
  }
}
