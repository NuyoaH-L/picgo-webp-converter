import fs from 'fs'
import os from 'os'
import path from 'path'

export interface TempWorkspace {
  /** 临时目录绝对路径 */
  readonly dir: string
  /** 在临时目录内拼接一个文件名 */
  file(name: string): string
  /** 删除整个临时目录，失败不抛错 */
  cleanup(): void
}

/**
 * 为外部引擎（cwebp / ImageMagick）创建独立临时目录。
 * 每次转换使用独立目录，避免并发时同名文件互相覆盖；
 * 调用方必须在 finally 中 cleanup()，确保临时目录无残留。
 */
export function createTempWorkspace(prefix = 'picgo-webp-'): TempWorkspace {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  return {
    dir,
    file: (name: string): string => path.join(dir, name),
    cleanup: (): void => {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // 清理失败不应影响上传流程
      }
    }
  }
}
