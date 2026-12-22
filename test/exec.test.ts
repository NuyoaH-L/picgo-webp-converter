import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { ExecError, resolveExecutable, runExecutable } from '../src/engines/exec'

const NODE = process.execPath

describe('resolveExecutable', () => {
  it('绝对路径存在时原样返回', () => {
    expect(resolveExecutable(NODE)).toBe(NODE)
  })

  it('绝对路径不存在时返回 null', () => {
    expect(resolveExecutable(path.join(path.dirname(NODE), '不存在的程序-xyz.exe'))).toBeNull()
  })

  it('裸命令名可从 PATH 解析', () => {
    const resolved = resolveExecutable('node')
    expect(resolved).not.toBeNull()
    expect(path.basename(resolved as string).toLowerCase()).toMatch(/^node(\.exe)?$/)
  })

  it('空字符串与空白返回 null', () => {
    expect(resolveExecutable('')).toBeNull()
    expect(resolveExecutable('   ')).toBeNull()
  })

  it('含空格与中文的路径可正常解析', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '解析 测试 目录-'))
    const file = path.join(dir, '假想程序.exe')
    fs.writeFileSync(file, 'dummy')
    try {
      expect(resolveExecutable(file)).toBe(file)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('runExecutable', () => {
  it('参数数组原样传递，不被 shell 拆分或转义', async () => {
    const args = ['含 空格 的参数', '中文参数', '-resize', '100x100>', 'a&b|c', '$HOME']
    const { stdout } = await runExecutable(NODE, [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      ...args
    ])
    expect(JSON.parse(stdout)).toEqual(args)
  })

  it('退出码非 0 时抛 ExecError 且携带 stderr', async () => {
    const promise = runExecutable(NODE, ['-e', 'console.error("boom"); process.exit(3)'])
    await expect(promise).rejects.toThrow(ExecError)
    await promise.catch((err: ExecError) => {
      expect(err.exitCode).toBe(3)
      expect(err.stderr).toContain('boom')
      expect(err.timedOut).toBe(false)
    })
  })

  it('超时会强制结束进程并标记 timedOut', async () => {
    const started = Date.now()
    const promise = runExecutable(NODE, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 300 })
    await expect(promise).rejects.toThrow(/超时/)
    await promise.catch((err: ExecError) => {
      expect(err.timedOut).toBe(true)
    })
    // 确认进程确实被 kill，而不是等满 10 秒
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('可执行文件不存在时抛错而非挂起', async () => {
    await expect(
      runExecutable(path.join(process.cwd(), '.tmp', '绝不存在的程序-xyz.exe'), ['-version'])
    ).rejects.toThrow(ExecError)
  })

  it('能捕获 stdout', async () => {
    const { stdout } = await runExecutable(NODE, ['-e', 'console.log("hello")'])
    expect(stdout.trim()).toBe('hello')
  })
})
