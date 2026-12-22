import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

/**
 * package.json 的字段校验。
 *
 * 这些约束只有把插件装进真实 PicGo GUI 才会暴露，因此用单测锁定：
 * PicGo GUI 3.0.5 的 `getPluginList` 会执行
 * `author: pluginPKG.author.name || pluginPKG.author`，
 * 缺失 `author` 时抛 `TypeError: Cannot read properties of undefined (reading 'name')`，
 * 导致整个插件列表页无法打开。
 */
const pkg = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')
) as Record<string, any>

describe('package.json 必备字段', () => {
  it('name 必须带 picgo-plugin- 前缀（Core 靠该前缀识别插件）', () => {
    expect(pkg.name).toMatch(/^picgo-plugin-/)
  })

  it('main 指向 CommonJS 产物', () => {
    expect(pkg.main).toBe('dist/index.js')
  })

  it('必须声明 author —— GUI 3.0.5 的 getPluginList 会无条件读 author.name', () => {
    expect(pkg.author, '缺少 author 会让 PicGo GUI 插件列表页抛 TypeError').toBeDefined()
    expect(pkg.author).not.toBe('')
    expect(pkg.author).not.toBeNull()
  })

  it('engines.node 满足 PicGo 3.x 的要求', () => {
    expect(pkg.engines?.node).toBe('>=20.19.0')
  })

  it('files 覆盖入口产物与三个文档', () => {
    for (const entry of ['dist', 'README.md', 'LICENSE', 'CHANGELOG.md']) {
      expect(pkg.files).toContain(entry)
    }
  })

  it('sharp 声明为 optionalDependencies —— 缺失时插件必须仍可加载', () => {
    expect(pkg.optionalDependencies?.sharp).toBeTruthy()
    expect(pkg.dependencies).toBeUndefined()
  })

  it('包含 picgo 生态关键词', () => {
    expect(pkg.keywords).toContain('picgo-plugin')
  })

  it('声明的文档文件确实存在（npm pack 不会漏文件）', () => {
    for (const entry of ['README.md', 'LICENSE', 'CHANGELOG.md']) {
      expect(fs.existsSync(path.join(process.cwd(), entry)), `${entry} 不存在`).toBe(true)
    }
  })
})
