import type { ConvertOptions } from './types'
import { FORMAT_EXTENSIONS, type ImageFormat } from '../utils/detect'

/**
 * 外部引擎的公共计算逻辑。
 * 之所以抽出来，是因为 cwebp 与 ImageMagick 都要面对同一组约束：
 * 临时文件扩展名、长边缩放目标、输出尺寸回写。
 */

/** 临时输入文件的扩展名（含点）。外部程序多按扩展名推断格式 */
export function inputExtensionFor(format?: string): string {
  const key = (format ?? '') as ImageFormat
  const extensions = FORMAT_EXTENSIONS[key]
  return extensions && extensions.length > 0 ? `.${extensions[0]}` : '.bin'
}

export interface ScaledSize {
  scale: number
  width: number
  height: number
}

/**
 * 按长边上限计算保持宽高比的目标尺寸。
 * 不需要缩放（未配置 maxEdge、缺少源尺寸、或原图本就不超过上限）时返回 null。
 */
export function computeScaledSize(options: ConvertOptions): ScaledSize | null {
  const { maxEdge, sourceWidth, sourceHeight } = options
  if (!maxEdge || maxEdge <= 0) return null
  if (!sourceWidth || !sourceHeight || sourceWidth <= 0 || sourceHeight <= 0) return null

  const longEdge = Math.max(sourceWidth, sourceHeight)
  if (longEdge <= maxEdge) return null

  const scale = maxEdge / longEdge
  return {
    scale,
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale))
  }
}

/**
 * 转换后的输出尺寸，用于回写 output 的 width / height。
 * @param resized 该引擎本次是否真的执行了缩放
 */
export function outputSize(
  options: ConvertOptions,
  resized: boolean
): { width?: number; height?: number } {
  if (resized) {
    const scaled = computeScaledSize(options)
    if (scaled) return { width: scaled.width, height: scaled.height }
  }
  if (options.sourceWidth && options.sourceHeight) {
    return { width: options.sourceWidth, height: options.sourceHeight }
  }
  return {}
}
