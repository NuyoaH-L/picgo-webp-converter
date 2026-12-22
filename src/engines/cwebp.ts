import fs from 'fs'
import path from 'path'
import { DEFAULT_TIMEOUT_MS, runExecutable } from './exec'
import { computeScaledSize, inputExtensionFor, outputSize } from './external'
import { probeTool, type ProbeInfo } from './probe'
import type { ConvertEngine, ConvertOptions, ConvertResult } from './types'
import { createTempWorkspace } from '../utils/temp'

export interface CwebpEngineOptions {
  /** 自定义 cwebp 可执行文件路径；留空则从 PATH 探测 */
  cwebpPath?: string
}

const VERSION_ARGS = ['-version']

/** cwebp / gif2webp 的 -version 都会输出形如 1.6.0 的版本号 */
const hasVersion = (stdout: string, stderr: string): boolean =>
  /\d+\.\d+/.test(`${stdout}${stderr}`)

/**
 * 构造 cwebp 参数。
 *
 * 实测结论（libwebp 1.6.0）：
 * - `-resize W H` **不保持宽高比**（800x400 传 100 100 → 100x100），
 *   只有某一维传 0 才会按比例推导（`-resize 100 0` → 100x50）。
 *   因此这里直接传入由 computeScaledSize 算出的**精确目标宽高**，
 *   既保证比例正确，也让回写给 output 的 width / height 与实际输出严格一致；
 * - `-metadata` 合法取值为 all / none / exif / icc / xmp。
 */
export function buildCwebpArgs(options: ConvertOptions, input: string, output: string): string[] {
  const args: string[] = ['-quiet', '-q', String(options.quality), '-m', String(options.effort)]

  if (options.lossless) args.push('-lossless')
  args.push('-metadata', options.keepMetadata ? 'all' : 'none')

  const scaled = computeScaledSize(options)
  if (scaled) {
    args.push('-resize', String(scaled.width), String(scaled.height))
  }

  args.push(input, '-o', output)
  return args
}

/**
 * 构造 gif2webp 参数（动图专用）。
 *
 * 实测结论：gif2webp **默认就是无损**，且**不支持 `-lossless`**（传入会打印 Usage 并以退出码 1 结束），
 * 因此有损要用 `-lossy` 表达；`-metadata` 合法取值为 all / none / icc / xmp。
 */
export function buildGif2webpArgs(
  options: ConvertOptions,
  input: string,
  output: string
): string[] {
  const args: string[] = ['-quiet', '-m', String(options.effort)]

  if (!options.lossless) {
    args.push('-lossy', '-q', String(options.quality))
  }
  args.push('-metadata', options.keepMetadata ? 'all' : 'none')

  args.push(input, '-o', output)
  return args
}

/** 自定义 cwebp 路径时，优先在其同级目录寻找 gif2webp */
function siblingGif2webp(customCwebpPath: string): string {
  const base = path.basename(customCwebpPath)
  const siblingName = base.replace(/cwebp/i, 'gif2webp')
  return siblingName === base ? '' : path.join(path.dirname(customCwebpPath), siblingName)
}

export function createCwebpEngine(options: CwebpEngineOptions = {}): ConvertEngine {
  const custom = (options.cwebpPath ?? '').trim()

  // 双通道：用户填写的路径优先，无效时自动回退到 PATH 探测
  const probeCwebp = (): Promise<ProbeInfo> =>
    probeTool({
      key: `cwebp:${custom}`,
      candidates: ['cwebp'],
      custom,
      versionArgs: VERSION_ARGS,
      validate: hasVersion
    })

  const probeGif2webp = (): Promise<ProbeInfo> =>
    probeTool({
      key: `gif2webp:${custom}`,
      candidates: ['gif2webp'],
      custom: custom ? siblingGif2webp(custom) : '',
      versionArgs: VERSION_ARGS,
      validate: hasVersion
    })

  return {
    name: 'cwebp',

    probe: probeCwebp,

    async available(): Promise<boolean> {
      const info = await probeCwebp()
      return info.available
    },

    async version(): Promise<string> {
      const info = await probeCwebp()
      return info.available ? `cwebp ${info.version}` : 'unavailable'
    },

    async convert(input: Buffer, options: ConvertOptions): Promise<ConvertResult> {
      const cwebp = await probeCwebp()
      if (!cwebp.available || !cwebp.path) {
        throw new Error('cwebp 不可用')
      }

      // 动图必须走 gif2webp（cwebp 只会取首帧）
      const useGif2webp = options.animated
      let binary = cwebp.path
      if (useGif2webp) {
        const gif2webp = await probeGif2webp()
        if (!gif2webp.available || !gif2webp.path) {
          throw new Error('动图转换需要 gif2webp，但未找到该可执行文件')
        }
        binary = gif2webp.path
      }

      const workspace = createTempWorkspace('picgo-webp-cwebp-')
      try {
        const inputPath = workspace.file(`input${inputExtensionFor(options.sourceFormat)}`)
        const outputPath = workspace.file('output.webp')
        fs.writeFileSync(inputPath, input)

        const args = useGif2webp
          ? buildGif2webpArgs(options, inputPath, outputPath)
          : buildCwebpArgs(options, inputPath, outputPath)

        await runExecutable(binary, args, { timeoutMs: DEFAULT_TIMEOUT_MS })

        const output = fs.readFileSync(outputPath)
        if (output.length === 0) {
          throw new Error('cwebp 输出文件为空')
        }

        return { buffer: output, ...outputSize(options, !useGif2webp) }
      } finally {
        // 无论成功失败都必须清理临时目录
        workspace.cleanup()
      }
    }
  }
}
