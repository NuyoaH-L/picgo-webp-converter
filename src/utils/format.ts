import { randomBytes } from 'crypto'
import path from 'path'

/** 人类可读的字节数 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

/** 体积变化百分比，负数表示变小 */
export function ratioText(original: number, converted: number): string {
  if (original <= 0) return '0%'
  const diff = ((converted - original) / original) * 100
  const sign = diff > 0 ? '+' : ''
  return `${sign}${diff.toFixed(1)}%`
}

/**
 * 仅替换扩展名，保留 basename。
 * 传入的 fileName 可能带目录部分，这里统一取 basename，避免生成非法文件名。
 */
export function replaceExtname(fileName: string, newExt: string): string {
  const base = path.basename(fileName)
  const parsed = path.parse(base)
  const ext = newExt.startsWith('.') ? newExt : `.${newExt}`
  return `${parsed.name}${ext}`
}

/**
 * 缺少 fileName 时生成一个（时间戳 + 随机后缀）。
 * 剪贴板截图等场景没有文件名，随机后缀可避免同一批次内重名。
 */
export function generateFileName(ext = '.png'): string {
  const now = new Date()
  const pad = (n: number, len = 2): string => String(n).padStart(len, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${pad(now.getMilliseconds(), 3)}`
  const suffix = ext.startsWith('.') ? ext : `.${ext}`
  return `${stamp}-${randomBytes(3).toString('hex')}${suffix}`
}

/** 统一错误描述，避免日志里出现 [object Object] */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
