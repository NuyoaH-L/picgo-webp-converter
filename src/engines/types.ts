/** 转换引擎统一接口（策略模式） */

import type { ProbeInfo } from './probe'

export interface ConvertOptions {
  /** 质量 0-100 */
  quality: number
  /** 无损模式 */
  lossless: boolean
  /** 压缩 effort 0-6 */
  effort: number
  /** 长边上限像素，0 = 不缩放 */
  maxEdge: number
  /** 保留 EXIF / ICC */
  keepMetadata: boolean
  /** 输入为动图，需保留动画 */
  animated: boolean
  /**
   * 源格式（魔数探测结果）。外部引擎据此决定临时文件的扩展名。
   */
  sourceFormat?: string
  /** 源图宽度（像素）。外部引擎需要它来计算保比例的缩放目标 */
  sourceWidth?: number
  /** 源图高度（像素） */
  sourceHeight?: number
}

export interface ConvertResult {
  buffer: Buffer
  /** 输出宽度（动图为单帧宽度） */
  width?: number
  /** 输出高度（动图为单帧高度） */
  height?: number
}

export interface ConvertEngine {
  readonly name: 'sharp' | 'cwebp' | 'imagemagick'
  /** 引擎是否可用；探测失败不得抛错 */
  available(): Promise<boolean>
  /** 版本信息，用于日志 */
  version(): Promise<string>
  /** 探测详情（含自定义路径是否发生回退），供上层记录日志 */
  probe?(): Promise<ProbeInfo>
  /** 执行转换；失败时抛错，由调用方按单图容错处理 */
  convert(input: Buffer, options: ConvertOptions): Promise<ConvertResult>
}
