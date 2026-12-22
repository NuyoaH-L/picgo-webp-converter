import type { PluginConfig } from '../config'
import type { Logger } from '../utils/logger'
import { createCwebpEngine } from './cwebp'
import { createImageMagickEngine } from './imagemagick'
import { createSharpEngine } from './sharp'
import type { ConvertEngine } from './types'

/**
 * 按配置解析可用引擎。
 * - `auto` 探测顺序：sharp → cwebp → imagemagick（需求指定）
 * - 指定引擎时只尝试该引擎
 * - 全部不可用时返回 null，由调用方记录 error 并保留原图继续上传
 *
 * 外部引擎的探测结果与版本号由 probe.ts 按「引擎 + 自定义路径」缓存，
 * 因此同一次运行内不会重复执行 -version。
 */
export async function resolveEngine(
  cfg: PluginConfig,
  logger: Logger
): Promise<ConvertEngine | null> {
  const candidates: ConvertEngine[] = []

  if (cfg.engine === 'auto' || cfg.engine === 'sharp') {
    candidates.push(createSharpEngine())
  }
  if (cfg.engine === 'auto' || cfg.engine === 'cwebp') {
    candidates.push(createCwebpEngine({ cwebpPath: cfg.cwebpPath }))
  }
  if (cfg.engine === 'auto' || cfg.engine === 'imagemagick') {
    candidates.push(createImageMagickEngine({ magickPath: cfg.magickPath }))
  }

  for (const engine of candidates) {
    let ok = false
    try {
      ok = await engine.available()
    } catch {
      ok = false
    }

    if (ok) {
      let version = 'unknown'
      try {
        version = await engine.version()
      } catch {
        // 版本读取失败不影响转换
      }

      // 自定义路径无效时已回退到自动探测，这里明确告警，避免用户以为路径生效了
      try {
        const info = await engine.probe?.()
        if (info?.fellBack) {
          logger.warn(
            `自定义路径 ${info.requested} 不可用，已自动回退到 ${info.path ?? 'PATH 探测'}`
          )
        }
      } catch {
        // 探测详情读取失败不影响转换
      }

      logger.debug(`引擎 ${engine.name} 可用（${version}）`)
      logger.info(`使用引擎 ${engine.name}（${version}）`)
      return engine
    }

    logger.debug(`引擎 ${engine.name} 不可用`)
  }

  return null
}
