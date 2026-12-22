# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-12-09

首个可交付版本：PicGo 3.x 上传前本地 WebP 转换插件。

### 新增

- **生命周期**：注册 `beforeUpload` 钩子（transformer 之后、uploader 之前），遍历处理 `ctx.output`。
- **三引擎（策略模式 + 自动回退）**
  - `sharp`：内置 libwebp，以 `optionalDependencies` 动态引入，缺失时降级而非崩溃。
  - `cwebp`：静图走 `cwebp`，动图走 `gif2webp`。
  - `imagemagick`：v7 `magick` 优先、v6 `convert` 兜底。
  - `auto` 探测顺序：sharp → cwebp → imagemagick；探测结果与版本号按「引擎 + 自定义路径」缓存并写入日志。
- **外部引擎路径双通道**：填写优先，留空或填写无效时自动从 `PATH` 探测并输出回退告警。
- **15 项配置**（GUI schema + CLI JSON 双通道），配置在 `handle` 内读取以实现热生效。
- **行为细则**
  - 幂等：源已是 WebP、SVG、非图片、损坏字节流一律跳过。
  - 输入归一化：仅有 `base64Image` 时转 Buffer（含 data URI 前缀）；无 `fileName` 时生成。
  - 输出同步：更新 `buffer` / `extname` / `fileName` / `size` / `contentType`，缩放时同步 `width` / `height`，并删除 `base64Image` 与 `filePath` 以防 uploader 取到旧数据。
  - 透明通道保留；`skipIfLarger` 转换后不小于原图则保留原格式与原扩展名。
  - 并发受 `concurrency` 限制；单图独立 `try/catch`，失败仅 warn 并保留原图。
- **安全**：外部程序一律 `spawn` + 参数数组（`shell: false`）；临时目录在 `finally` 中清理；30 秒超时后 `SIGKILL`；探测时校验输出内容，防止把 Windows 自带的 `convert.exe` 误判为 ImageMagick。
- **文档**：README（安装、配置表、三引擎安装指引、sharp 国内镜像排查、性能实测、已知限制）。
- **测试**：138 项单元测试；`pnpm dev` 验收跑分器（17 条用例，走真实 PicGo 上传前链路，零网络请求）。

### 已知限制

- 动图不支持 `maxEdge` 缩放。
- 探测结果在进程内缓存，替换可执行文件后需重启 PicGo。
- Windows 下不匹配 `.bat` / `.cmd`（无法在 `shell: false` 下启动）。
- 尚未在真实 PicGo GUI 中完成 `npm pack` 安装验证。

[0.1.0]: https://github.com/your-name/picgo-plugin-webp-converter/releases/tag/v0.1.0
