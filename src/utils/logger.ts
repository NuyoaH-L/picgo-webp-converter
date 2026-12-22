import type { IPicGo } from 'picgo'

const PREFIX = '[webp-converter]'

export interface Logger {
  info(...args: any[]): void
  warn(...args: any[]): void
  error(...args: any[]): void
  debug(...args: any[]): void
}

const noop = (): void => {}

/**
 * 统一日志前缀的薄封装。
 *
 * 健壮性说明：Core 在 v3.1 起会为单次上传构造派生上下文（普通对象而非 PicGo 实例），
 * 因此不能假定 ctx.log 一定存在；缺失时退化为空操作，
 * 绝不能因为「打日志失败」而导致整批图片不被转换。
 */
export function createLogger(ctx: IPicGo, debugEnabled: boolean): Logger {
  const log = (ctx as unknown as { log?: Record<string, (...args: any[]) => void> } | undefined)
    ?.log

  const safe = (method: string, fallback: (...args: any[]) => void) => {
    return (...args: any[]): void => {
      const fn = log?.[method]
      if (typeof fn !== 'function') {
        fallback(...args)
        return
      }
      try {
        fn.call(log, PREFIX, ...args)
      } catch {
        fallback(...args)
      }
    }
  }

  return {
    info: safe('info', noop),
    warn: safe('warn', noop),
    error: safe('error', noop),
    debug: debugEnabled ? safe('debug', noop) : noop
  }
}
