import { PROBE_TIMEOUT_MS, resolveExecutable, runExecutable } from './exec'

export interface ProbeInfo {
  available: boolean
  /** 实际解析出的可执行文件绝对路径 */
  path: string | null
  /** 版本信息，用于日志 */
  version: string
  /** 用户填写的自定义路径（未填写时为 null） */
  requested?: string | null
  /** 自定义路径无效、已回退到自动探测 */
  fellBack?: boolean
}

export interface ProbeOptions {
  /**
   * 缓存键。必须包含自定义路径，这样用户在配置里改了路径后会重新探测。
   */
  key: string
  /** 自动探测时依次尝试的候选命令名 */
  candidates: string[]
  /**
   * 用户填写的自定义路径。
   * 填写后优先使用；**无效时自动回退到 candidates**，并标记 fellBack 供上层告警。
   */
  custom?: string
  /** 获取版本号的参数 */
  versionArgs: string[]
  /**
   * 校验输出是否确实来自目标工具。
   * 必须提供：Windows 自带 `C:\Windows\System32\convert.exe`（FAT→NTFS 转换器）
   * 在 `-version` 下会输出 "Invalid drive specification." 且**退出码为 0**，
   * 只看退出码会把系统命令误判为 ImageMagick。
   */
  validate?: (stdout: string, stderr: string) => boolean
  timeoutMs?: number
}

const cache = new Map<string, ProbeInfo>()

function firstMeaningfulLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  )
}

/**
 * 探测外部工具是否可用并读取版本号，结果按 key 缓存。
 * 探测过程绝不抛错——任何失败都归一为「不可用」。
 */
export async function probeTool(options: ProbeOptions): Promise<ProbeInfo> {
  const cached = cache.get(options.key)
  if (cached) return cached

  const custom = (options.custom ?? '').trim()
  const ordered = custom ? [custom, ...options.candidates] : options.candidates

  let result: ProbeInfo = {
    available: false,
    path: null,
    version: '',
    requested: custom || null,
    fellBack: false
  }

  for (const candidate of ordered) {
    const resolved = resolveExecutable(candidate)
    if (!resolved) continue

    try {
      const { stdout, stderr } = await runExecutable(resolved, options.versionArgs, {
        timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS
      })

      if (options.validate && !options.validate(stdout, stderr)) {
        continue
      }

      result = {
        available: true,
        path: resolved,
        version: firstMeaningfulLine(stdout) || firstMeaningfulLine(stderr),
        requested: custom || null,
        fellBack: Boolean(custom) && candidate !== custom
      }
      break
    } catch {
      // 该候选不可用，继续尝试下一个
    }
  }

  cache.set(options.key, result)
  return result
}

/** 仅供测试使用：清空探测缓存 */
export function clearProbeCache(): void {
  cache.clear()
}
