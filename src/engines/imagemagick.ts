import fs from 'fs'
import { DEFAULT_TIMEOUT_MS, runExecutable } from './exec'
import { computeScaledSize, inputExtensionFor, outputSize } from './external'
import { probeTool, type ProbeInfo } from './probe'
import type { ConvertEngine, ConvertOptions, ConvertResult } from './types'
import { createTempWorkspace } from '../utils/temp'

export interface ImageMagickEngineOptions {
  /** 自定义 ImageMagick 可执行文件路径；留空则依次探测 magick(v7) 与 convert(v6) */
  magickPath?: string
}

const VERSION_ARGS = ['-version']

/**
 * 校验输出确实来自 ImageMagick。
 *
 * 这是必需的安全防护：Windows 自带 `C:\Windows\System32\convert.exe`（FAT→NTFS 转换器），
 * 实测其 `-version` 输出为 "Invalid drive specification." 且**退出码为 0**，
 * 只看退出码会把系统命令误判为 ImageMagick v6。
 */
const isImageMagick = (stdout: string, stderr: string): boolean =>
  /ImageMagick/i.test(`${stdout}${stderr}`)

/**
 * 构造 ImageMagick 参数（v7 的 magick 与 v6 的 convert 参数一致）。
 *
 * 实测结论（ImageMagick 7.1.2-37）：
 * - `-resize WxH>` 语义为「仅缩小、保持宽高比」，与本插件的 maxEdge 需求完全一致；
 * - `>` 会原样传给程序——本项目使用 spawn + 参数数组且 shell: false，不会被 shell 解释；
 * - `-define webp:method=N` 对应 effort，`-define webp:lossless=true|false` 对应无损；
 * - 默认会保留部分元数据，因此不需要保留时显式 `-strip`；
 * - 动图需先 `-coalesce` 才能正确输出多帧 WebP。
 */
export function buildMagickArgs(options: ConvertOptions, input: string, output: string): string[] {
  const args: string[] = [input]

  if (options.animated) args.push('-coalesce')
  if (computeScaledSize(options)) args.push('-resize', `${options.maxEdge}x${options.maxEdge}>`)
  if (!options.keepMetadata) args.push('-strip')

  args.push('-quality', String(options.quality))
  args.push('-define', `webp:method=${options.effort}`)
  args.push('-define', `webp:lossless=${options.lossless}`)
  args.push(output)

  return args
}

export function createImageMagickEngine(options: ImageMagickEngineOptions = {}): ConvertEngine {
  const custom = (options.magickPath ?? '').trim()

  // 双通道：用户填写的路径优先，无效时自动回退到 magick(v7) → convert(v6)
  const probe = (): Promise<ProbeInfo> =>
    probeTool({
      key: `imagemagick:${custom}`,
      candidates: ['magick', 'convert'],
      custom,
      versionArgs: VERSION_ARGS,
      validate: isImageMagick
    })

  return {
    name: 'imagemagick',

    probe,

    async available(): Promise<boolean> {
      const info = await probe()
      return info.available
    },

    async version(): Promise<string> {
      const info = await probe()
      return info.available ? info.version : 'unavailable'
    },

    async convert(input: Buffer, options: ConvertOptions): Promise<ConvertResult> {
      const info = await probe()
      if (!info.available || !info.path) {
        throw new Error('ImageMagick 不可用')
      }

      const workspace = createTempWorkspace('picgo-webp-magick-')
      try {
        const inputPath = workspace.file(`input${inputExtensionFor(options.sourceFormat)}`)
        const outputPath = workspace.file('output.webp')
        fs.writeFileSync(inputPath, input)

        const args = buildMagickArgs(options, inputPath, outputPath)
        await runExecutable(info.path, args, { timeoutMs: DEFAULT_TIMEOUT_MS })

        const output = fs.readFileSync(outputPath)
        if (output.length === 0) {
          throw new Error('ImageMagick 输出文件为空')
        }

        return { buffer: output, ...outputSize(options, true) }
      } finally {
        workspace.cleanup()
      }
    }
  }
}
