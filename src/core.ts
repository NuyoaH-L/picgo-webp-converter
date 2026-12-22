import type { IImgInfo, IPicGo } from 'picgo'
import type { PluginConfig } from './config'
import { resolveEngine } from './engines'
import type { ConvertEngine, ConvertOptions } from './engines/types'
import { detectImage, isFormatEnabled } from './utils/detect'
import { describeError, formatBytes, generateFileName, ratioText, replaceExtname } from './utils/format'
import { createLogger, type Logger } from './utils/logger'
import { readImageSize } from './utils/size'

export interface ProcessStats {
  total: number
  converted: number
  skipped: number
  failed: number
}

type Outcome = 'converted' | 'skipped'

const WEBP_EXTNAME = '.webp'
const WEBP_CONTENT_TYPE = 'image/webp'

/** 按并发上限执行任务池 */
async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  const size = Math.max(1, Math.min(Math.floor(limit) || 1, items.length))
  let cursor = 0
  const runners = Array.from({ length: size }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await worker(items[index], index)
    }
  })
  await Promise.all(runners)
}

/**
 * 取出输入字节：优先 buffer，其次 base64Image（兼容 data URI 前缀）。
 * 返回 null 表示该条目没有可用数据。
 */
function extractBuffer(item: IImgInfo): Buffer | null {
  if (Buffer.isBuffer(item.buffer) && item.buffer.length > 0) {
    return item.buffer
  }
  if (typeof item.base64Image === 'string' && item.base64Image.length > 0) {
    const commaIndex = item.base64Image.indexOf(',')
    const raw = commaIndex >= 0 ? item.base64Image.slice(commaIndex + 1) : item.base64Image
    try {
      const buf = Buffer.from(raw, 'base64')
      return buf.length > 0 ? buf : null
    } catch {
      return null
    }
  }
  return null
}

/** 处理单张图片。任何抛出都由上层按单图容错兜住。 */
async function processItem(
  item: IImgInfo,
  cfg: PluginConfig,
  engine: ConvertEngine,
  logger: Logger
): Promise<Outcome> {
  const started = Date.now()

  // 1. 输入归一化
  const buffer = extractBuffer(item)
  if (!buffer) {
    logger.debug('条目既无 buffer 也无 base64Image，跳过')
    return 'skipped'
  }

  // 2. 格式识别：非图片 / 未知格式一律跳过
  const info = detectImage(buffer)
  if (!info) {
    logger.debug('无法识别的字节流，跳过')
    return 'skipped'
  }
  if (info.format === 'svg') {
    logger.debug('SVG 为矢量图，跳过')
    return 'skipped'
  }

  // 3. 幂等：源已是 WebP 则跳过，避免重复有损编码
  if (info.format === 'webp') {
    logger.debug('源已是 WebP，跳过')
    return 'skipped'
  }

  // 4. 是否在用户配置的转换范围内
  if (!isFormatEnabled(info.format, cfg.convertFormats)) {
    logger.debug(`格式 ${info.format} 不在 convertFormats 范围内，跳过`)
    return 'skipped'
  }

  // 5. 动图处理
  if ((info.format === 'gif' || info.animated) && !cfg.animated) {
    logger.debug('动图且 animated=false，跳过')
    return 'skipped'
  }

  // 6. 体积阈值
  if (cfg.minSize > 0 && buffer.length < cfg.minSize * 1024) {
    logger.debug(`体积 ${formatBytes(buffer.length)} 小于 minSize ${cfg.minSize}KB，跳过`)
    return 'skipped'
  }

  // 7. 文件名归一化：缺失时生成（剪贴板截图场景）
  const originalName =
    typeof item.fileName === 'string' && item.fileName.trim().length > 0
      ? item.fileName.trim()
      : generateFileName(typeof item.extname === 'string' && item.extname ? item.extname : '.png')

  // 8. 执行转换
  const size = readImageSize(buffer, info.format)
  const options: ConvertOptions = {
    quality: cfg.quality,
    lossless: cfg.lossless,
    effort: cfg.effort,
    maxEdge: cfg.maxEdge,
    keepMetadata: cfg.keepMetadata,
    animated: cfg.animated && (info.format === 'gif' || info.animated),
    sourceFormat: info.format,
    sourceWidth: size?.width,
    sourceHeight: size?.height
  }
  const result = await engine.convert(buffer, options)
  if (!result || !Buffer.isBuffer(result.buffer) || result.buffer.length === 0) {
    throw new Error(`引擎 ${engine.name} 返回空结果`)
  }

  const originalSize = buffer.length
  const newSize = result.buffer.length

  // 9. 转换后未变小则保留原图（原格式、原扩展名）
  if (cfg.skipIfLarger && newSize >= originalSize) {
    item.fileName = originalName
    logger.info(
      `${originalName}：转换后 ${formatBytes(newSize)} 未小于原图 ${formatBytes(originalSize)}，保留原图`
    )
    return 'skipped'
  }

  // 10. 写回 output：必须删除 base64Image，防止 uploader 取到旧数据
  //     （已核对：内置 uploader 在 base64Image 缺失时均回退到 buffer）
  item.buffer = result.buffer
  delete item.base64Image
  // 同理删除 filePath：它指向磁盘上的原图，第三方 uploader 若优先读它会静默上传未转换的图片
  // （已核对：picgo@3.2.1 内置 uploader 从不读取 filePath，GUI 粘贴模板也不依赖它）
  delete item.filePath
  item.extname = WEBP_EXTNAME
  item.fileName = replaceExtname(originalName, WEBP_EXTNAME)
  // size 必须同步：Core 的 CLI JSON 输出与 GUI 结果都会直接读取它
  item.size = newSize
  if (typeof result.width === 'number' && result.width > 0) item.width = result.width
  if (typeof result.height === 'number' && result.height > 0) item.height = result.height
  item.contentType = WEBP_CONTENT_TYPE
  if (typeof item.mimeType === 'string') item.mimeType = WEBP_CONTENT_TYPE

  logger.info(
    `${originalName} → ${item.fileName}：${formatBytes(originalSize)} → ${formatBytes(newSize)}` +
      `（${ratioText(originalSize, newSize)}），引擎 ${engine.name}，耗时 ${Date.now() - started}ms`
  )
  return 'converted'
}

/**
 * 处理 ctx.output 中的全部图片。
 *
 * 关键约束（已核对 picgo@3.2.1 源码）：Core 的 handlePlugins 会把插件抛出的异常
 * 重新抛出并中断整次上传，因此这里必须保证不向外抛错——单图失败只 warn 并保留原图。
 *
 * @param engineOverride 仅供测试注入引擎；传 null 表示强制「无可用引擎」
 */
export async function processOutput(
  ctx: IPicGo,
  cfg: PluginConfig,
  engineOverride?: ConvertEngine | null
): Promise<ProcessStats> {
  const logger = createLogger(ctx, cfg.debug)
  const stats: ProcessStats = { total: 0, converted: 0, skipped: 0, failed: 0 }

  if (!cfg.enabled) {
    logger.debug('enabled=false，不做任何处理')
    return stats
  }

  const items = Array.isArray(ctx.output) ? ctx.output : []
  stats.total = items.length
  if (items.length === 0) return stats

  let engine: ConvertEngine | null
  if (engineOverride !== undefined) {
    engine = engineOverride
  } else {
    try {
      engine = await resolveEngine(cfg, logger)
    } catch (err) {
      engine = null
      logger.error(`引擎探测异常：${describeError(err)}`)
    }
  }

  if (!engine) {
    // 三种引擎全部不可用：记录 error，保留原图继续上传，绝不阻断流程
    logger.error('没有可用的转换引擎，保留原图继续上传')
    return stats
  }

  await mapWithConcurrency(items, cfg.concurrency, async (item) => {
    try {
      const outcome = await processItem(item, cfg, engine as ConvertEngine, logger)
      if (outcome === 'converted') stats.converted += 1
      else stats.skipped += 1
    } catch (err) {
      stats.failed += 1
      logger.warn(`单张处理失败，已保留原图：${describeError(err)}`)
    }
  })

  logger.info(
    `处理完成：共 ${stats.total} 张，转换 ${stats.converted}，跳过 ${stats.skipped}，失败 ${stats.failed}`
  )
  return stats
}
