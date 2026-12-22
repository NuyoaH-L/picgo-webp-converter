import type { IPicGo, IPicGoPluginInterface, IPluginConfig } from 'picgo'
import { CONFIG_NAMESPACE, buildConfigSchema, readConfig } from './config'
import { processOutput } from './core'

/**
 * 注册 beforeUpload 钩子（transformer 之后、uploader 之前）。
 *
 * 已核对 picgo@3.2.1 源码：
 * 1. 同阶段插件由 Core 通过 `Promise.all` 并发执行，`handle` 会被 await，支持 async；
 * 2. 任一插件 handle 抛错会被 Core 重新抛出并中断整次上传。
 * 因此 handle 必须自行吞掉全部异常。
 */
const register = (ctx: IPicGo): void => {
  ctx.helper.beforeUploadPlugins.register(CONFIG_NAMESPACE, {
    handle: async (ctx: IPicGo): Promise<void> => {
      try {
        // 热生效：配置在 handle 内读取，不在 register 时做快照；
        // v3.1 起单次上传可能带独立配置快照，必须使用 handler 传入的 ctx
        const cfg = readConfig(ctx)
        await processOutput(ctx, cfg)
      } catch (err) {
        // 兜底：绝不能让异常逃逸出 handle
        try {
          const message = err instanceof Error ? err.message : String(err)
          ctx.log.error(`[webp-converter] 处理异常，已保留原图：${message}`)
        } catch {
          // 连日志都失败时也不能影响上传
        }
      }
    }
  })
}

/**
 * GUI / CLI 配置项 schema。
 * 外部引擎路径为「双通道」：填写优先，留空或填写无效时自动从 PATH 探测。
 */
const config = (_ctx: IPicGo): IPluginConfig[] => buildConfigSchema()

/**
 * PicGo 通过同步 `require` 加载插件，并把模块本身当作函数调用：
 * `require(baseDir + 'node_modules/' + name)(ctx)`
 * 因此入口必须使用 `export =` 导出 CommonJS 函数。
 */
const plugin = (_ctx: IPicGo): IPicGoPluginInterface => ({ register, config })

export = plugin
