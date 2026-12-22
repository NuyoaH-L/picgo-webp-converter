import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'

/** 外部程序默认超时（需求：默认 30s） */
export const DEFAULT_TIMEOUT_MS = 30_000

/** 探测版本号时使用更短的超时，避免卡住上传链路 */
export const PROBE_TIMEOUT_MS = 10_000

/** 捕获输出的上限，防止异常程序刷爆内存 */
const MAX_OUTPUT_CHARS = 2 * 1024 * 1024

export interface RunResult {
  stdout: string
  stderr: string
}

export interface RunOptions {
  timeoutMs?: number
  cwd?: string
}

export class ExecError extends Error {
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  readonly exitCode: number | null

  constructor(
    message: string,
    opts: { stdout?: string; stderr?: string; timedOut?: boolean; exitCode?: number | null } = {}
  ) {
    super(message)
    this.name = 'ExecError'
    this.stdout = opts.stdout ?? ''
    this.stderr = opts.stderr ?? ''
    this.timedOut = opts.timedOut ?? false
    this.exitCode = opts.exitCode ?? null
  }
}

/**
 * 把可执行文件名或路径解析为真实文件路径。
 *
 * - 传入绝对路径或含分隔符的路径：直接校验文件是否存在；
 * - 传入裸命令名：按 PATH 逐目录查找。
 *
 * 注意：Windows 下**故意不匹配 .bat / .cmd**——Node 文档明确说明这两类文件
 * 无法在不使用 shell 的前提下由 execFile/spawn 启动，而本项目禁止拼接 shell 字符串。
 */
export function resolveExecutable(nameOrPath: string): string | null {
  if (typeof nameOrPath !== 'string') return null
  const target = nameOrPath.trim()
  if (target === '') return null

  const looksLikePath =
    path.isAbsolute(target) || target.includes('/') || target.includes('\\')

  if (looksLikePath) {
    try {
      return fs.statSync(target).isFile() ? target : null
    } catch {
      return null
    }
  }

  const dirs = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir.length > 0)

  // Windows 下 libuv 会按 PATHEXT 补全扩展名，但 .bat/.cmd 不可用，故只尝试可执行扩展名
  const extensions = process.platform === 'win32' ? ['', '.exe', '.com'] : ['']

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${target}${ext}`)
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        // 继续尝试下一个候选
      }
    }
  }

  return null
}

/**
 * 执行外部程序。
 *
 * 严格使用 `spawn` + 参数数组（`shell: false`），因此：
 * - 路径中的空格与中文不会被 shell 拆分或转义；
 * - 参数中的 `>`（如 ImageMagick 的 `-resize 100x100>`）会原样传给程序。
 *
 * 超时后强制 kill 子进程并抛出 ExecError(timedOut=true)。
 */
export function runExecutable(
  file: string,
  args: string[],
  options: RunOptions = {}
): Promise<RunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return new Promise<RunResult>((resolve, reject) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, args, {
        shell: false,
        windowsHide: true,
        cwd: options.cwd
      })
    } catch (err) {
      reject(
        new ExecError(`无法启动 ${file}：${err instanceof Error ? err.message : String(err)}`, {
          timedOut: false
        })
      )
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false

    const append = (current: string, chunk: unknown): string => {
      if (current.length >= MAX_OUTPUT_CHARS) return current
      return current + String(chunk)
    }

    child.stdout?.on('data', (chunk) => {
      stdout = append(stdout, chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr = append(stderr, chunk)
    })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.on('error', (err) => {
      clearTimeout(timer)
      reject(
        new ExecError(`执行 ${file} 失败：${err.message}`, {
          stdout,
          stderr,
          timedOut
        })
      )
    })

    child.on('close', (code, signal) => {
      clearTimeout(timer)

      if (timedOut) {
        reject(
          new ExecError(`执行 ${file} 超时（${timeoutMs}ms），已强制结束进程`, {
            stdout,
            stderr,
            timedOut: true,
            exitCode: code
          })
        )
        return
      }

      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }

      const detail = stderr.trim() || stdout.trim() || '（无输出）'
      reject(
        new ExecError(
          `${file} 退出码 ${code ?? 'null'}${signal ? `（信号 ${signal}）` : ''}：${detail}`,
          { stdout, stderr, exitCode: code }
        )
      )
    })
  })
}
