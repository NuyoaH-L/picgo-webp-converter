# picgo-plugin-webp-converter

在图片**上传前**于本机将其转换为 WebP，以减小体积。

- **纯本地转换**：不调用任何在线服务，不把图片内容发往网络。
- **三引擎可切换 + 自动回退**：`sharp`（内置 libwebp）/ `cwebp` / `ImageMagick`。
- **绝不阻断上传**：单张失败保留原图；三种引擎全部不可用时记录错误并原图上传。

---

## 环境要求

| 项目 | 要求 |
| --- | --- |
| PicGo | **3.x**（已在 `picgo@3.2.1` 上验证；2.x 不支持） |
| Node.js | `>= 20.19.0`（PicGo 3.x 的硬性要求） |
| 操作系统 | Windows x64、macOS（Intel / Apple Silicon）、Linux x64 |

> 为什么不是 2.x：PicGo 3.x 的插件加载仍是同步 `require` 并把模块当函数调用，因此本插件保持 CommonJS + `export =`；但 3.x 的配置 schema、输出字段与 Node 要求均已变化，本插件只针对 3.x 适配与测试。

---

## 安装

### 本地安装

> **不要用 `picgo plugin install <目录>` 装本地插件。** 已实测：Core 会把它交给 `npm install <目录> --save`，
> 而 npm 对 `file:` 目录依赖**默认只建符号链接、不安装其依赖**——结果是 `sharp` 不会装上，
> 插件静默降级到外部引擎；且源目录一旦删除，插件即失效。
> 此外 Core 的本地安装只接受**目录**（它会读取 `<路径>/package.json`），直接传 `.tgz` 会报 `Can't find plugin`。

正确做法是在 PicGo 的 baseDir 里直接用 npm 装 tarball。**注意 GUI 与 CLI 的 baseDir 不同**：

| 宿主 | baseDir |
| --- | --- |
| PicGo GUI 3.x | Electron userData 目录：Windows `%APPDATA%\PicGo`、macOS `~/Library/Application Support/PicGo`、Linux `~/.config/PicGo`（即 `data.json` / `picgo.db` 所在目录） |
| picgo CLI | `~/.picgo`（Windows `%USERPROFILE%\.picgo`） |

```bash
# 1. 打包
pnpm build && npm pack          # 产出 picgo-plugin-webp-converter-0.1.0.tgz

# 2. 装进 GUI 的 baseDir（Windows PowerShell 示例）
cd $env:APPDATA\PicGo
npm install E:/绝对路径/picgo-plugin-webp-converter-0.1.0.tgz --save

# 3. 重启 PicGo
```

已实测该路径会**真实拷贝**插件并连带安装 `sharp`（共 9 个包），Core 能正常加载并完成转换。
`--save` 不可省略：Core 的插件加载器只从 `baseDir/package.json` 的 `dependencies` / `devDependencies`
中挑出 `picgo-plugin-` 前缀且实际存在的包。

**装完必须确认插件处于启用状态**：Core 只在 `picgoPlugins.<插件名>` 为 `true` **或未定义**时注册插件，
显式为 `false` 时仅加载不注册（此时插件列表里能看到它，但上传时不会转换）。
若你此前装过同名的其他插件并把它停用过，请在 GUI 插件设置里重新打开开关，或删除 `data.json` 中
`picgoPlugins` 下的对应键。

**`package.json` 必须包含 `author`**：PicGo GUI 3.0.5 的插件列表页会执行
`pluginPKG.author.name || pluginPKG.author`，缺失该字段会抛
`TypeError: Cannot read properties of undefined (reading 'name')`，导致插件列表页完全打不开。
`test/package.test.ts` 已锁定该约束。


---

## 配置项

GUI 与 CLI 共用同一套 schema，共 15 项。

| key | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | bool | `true` | 总开关。关闭后完全无副作用 |
| `engine` | enum | `auto` | `auto` / `sharp` / `cwebp` / `imagemagick` |
| `quality` | number | `80` | 质量 0–100 |
| `lossless` | bool | `false` | 无损模式 |
| `effort` | number | `4` | 0–6，对应 sharp `effort` / cwebp `-m` / ImageMagick `webp:method` |
| `convertFormats` | multi | `png,jpg,jpeg,bmp,tif,tiff` | 参与转换的源格式（默认不含 `gif`） |
| `animated` | bool | `false` | 是否转换动图（需同时在 `convertFormats` 中勾选 `gif`） |
| `skipIfLarger` | bool | `true` | 转换后不小于原图则保留原图 |
| `minSize` | number | `0` | 小于该 KB 阈值则跳过，0 = 不限制 |
| `maxEdge` | number | `0` | 长边上限像素，0 = 不缩放（仅对静图生效） |
| `keepMetadata` | bool | `false` | 保留 EXIF / ICC |
| `cwebpPath` | string | `''` | 自定义 cwebp 可执行文件路径，留空自动探测 |
| `magickPath` | string | `''` | 自定义 ImageMagick 可执行文件路径，留空自动探测 |
| `concurrency` | number | `3` | 并发上限 1–16 |
| `debug` | bool | `false` | 输出详细日志 |

**关于数值项**：PicGo 3.x 的配置 schema 只保证 `input / password / list / checkbox / confirm / editor` 六种类型，**没有 `number`**，因此数值项声明为 `input` + 校验器，并在插件内部做字符串→数字的强制转换与越界裁剪。填错不会导致崩溃，只会回落到合法区间。

**关于外部引擎路径（双通道）**：

| 填写内容 | 行为 |
| --- | --- |
| 留空 | 从 `PATH` 自动探测（`cwebp` / `gif2webp`；`magick` → `convert`） |
| 有效路径 | 直接使用该路径 |
| 无效路径 | **自动回退到 PATH 探测**，并输出 warn 日志告知已回退 |

补充：自定义 `cwebpPath` 时，`gif2webp` 会优先在**同级目录**按同名替换查找，找不到再回退 `PATH`，避免动图用到系统里另一个版本。

---

## CLI 下的 JSON 配置

`picgo set plugin webp-converter` 是**交互式**的，无法非交互传参。脚本化场景请直接编辑配置文件：

- Windows：`%USERPROFILE%\.picgo\config.json`
- macOS / Linux：`~/.picgo/config.json`

```json
{
  "picgoPlugins": {
    "picgo-plugin-webp-converter": true
  },
  "picgo-plugin-webp-converter": {
    "enabled": true,
    "engine": "auto",
    "quality": 80,
    "lossless": false,
    "effort": 4,
    "convertFormats": ["png", "jpg", "jpeg", "bmp", "tif", "tiff"],
    "animated": false,
    "skipIfLarger": true,
    "minSize": 0,
    "maxEdge": 0,
    "keepMetadata": false,
    "cwebpPath": "",
    "magickPath": "",
    "concurrency": 3,
    "debug": false
  }
}
```

`convertFormats` 也接受逗号 / 分号 / 空白分隔的字符串（`"png,jpg"`、`"png;jpg"` 均可）；布尔项接受 `true/false`、`1/0`、`yes/no`、`on/off`。缺省项自动使用默认值。

把 `picgoPlugins` 中的值设为 `false` 可只加载不注册（等效于停用插件）。

---

## 引擎说明与安装指引

### sharp（推荐，零配置）

插件的 `optionalDependencies`，随插件一起安装，无需任何系统依赖。缺失时自动降级，不会崩溃。

### cwebp（libwebp 官方工具）

| 平台 | 命令 |
| --- | --- |
| macOS | `brew install webp` |
| Debian / Ubuntu | `sudo apt install webp` |
| Fedora / RHEL | `sudo dnf install libwebp-tools` |
| Windows | `winget install Google.Libwebp` / `scoop install libwebp` / `choco install webp` |

提供 `cwebp`（静图）与 `gif2webp`（动图）两个可执行文件。Windows 上 winget 的包 ID 可能随源变化，安装前建议 `winget search libwebp` 确认。

### ImageMagick

| 平台 | 命令 |
| --- | --- |
| macOS | `brew install imagemagick` |
| Debian / Ubuntu | `sudo apt install imagemagick` |
| Fedora / RHEL | `sudo dnf install ImageMagick` |
| Windows | `winget install ImageMagick.ImageMagick` / `scoop install imagemagick` / `choco install imagemagick` |

插件依次探测 `magick`（v7）与 `convert`（v6），参数一致。

### 验证引擎是否就绪

```bash
cwebp -version
gif2webp -version
magick -version
```

装好后无需重启 PicGo：插件在每次上传时读取配置，并在进程内按「引擎 + 自定义路径」缓存探测结果。

---

## sharp 国内镜像与安装失败排查

**关键事实**：本插件锁定的 `sharp@0.35.6` 的预编译二进制是 **npm 平台包**（`@img/sharp-win32-x64`、`@img/sharp-libvips-linux-x64` 等），而不是从 GitHub Release 单独下载的 tarball。因此：

- **只需 npm 镜像即可**，不需要额外配置二进制源；
- `registry.npmmirror.com` 已验证可直接安装成功。

```bash
# npm
npm install picgo-plugin-webp-converter --registry=https://registry.npmmirror.com

# pnpm
pnpm add picgo-plugin-webp-converter --registry=https://registry.npmmirror.com
```

**常见排查步骤**：

1. **确认是否真的装上了**

   ```bash
   node -e "const s=require('sharp');console.log(s.versions)"
   ```

   若报 `Cannot find module 'sharp'`，说明可选依赖安装失败——插件仍可工作，但会降级到外部引擎。

2. **平台包被跳过**：某些镜像或锁文件配置会忽略 `optionalDependencies`。检查是否设置了 `--no-optional` / `--omit=optional`，或 pnpm 的 `supportedArchitectures` 限制了平台。

3. **pnpm 拦截了构建脚本**：pnpm 12 默认不执行依赖的构建脚本。`sharp` 使用预编译二进制通常不需要构建脚本；但若走到源码编译路径，需要在 `pnpm-workspace.yaml` 的 `allowBuilds` 中放行相关包。

4. **误用全局 libvips**：若系统装有版本不兼容的 libvips，可设置 `SHARP_IGNORE_GLOBAL_LIBVIPS=1` 强制使用自带的预编译库。

5. **旧版 sharp 才需要二进制镜像**：只有 `sharp@0.32` 及更早版本会从 GitHub 下载预编译包，才涉及 `SHARP_DIST_BASE_URL` / `SHARP_BINARY_HOST` 这类环境变量。本插件不使用旧版本，无需设置。

---

## 性能实测

测试环境：Windows x64，Node 22.23.4，`sharp 0.35.6 / libvips 8.18.8`，`cwebp 1.6.0`，`ImageMagick 7.1.2-37`。参数统一为 `quality=80, effort=4`，每项执行 3 次取中位数。样图由程序本地生成（渐变 + 全幅噪声，熵水平接近真实照片）。

| 样图 | 原始体积 | sharp | cwebp | ImageMagick |
| --- | --- | --- | --- | --- |
| JPEG 1920×1080 | 1232.2 KB | 782.3 KB（-36.5%）<br>235 ms | 782.3 KB（-36.5%）<br>383 ms | 782.3 KB（-36.5%）<br>362 ms |
| PNG 1150×1150（带 alpha） | 4547.1 KB | 853.3 KB（-81.2%）<br>268 ms | 853.3 KB（-81.2%）<br>444 ms | 853.3 KB（-81.2%）<br>412 ms |
| GIF 320×240 × 8 帧 | 376.3 KB | 84.9 KB（-77.4%）<br>57 ms | 91.9 KB（-75.6%）<br>211 ms | 91.9 KB（-75.6%）<br>200 ms |
| JPEG 4000×3000 | 7121.7 KB | 4616.6 KB（-35.2%）<br>1322 ms | 4616.6 KB（-35.2%）<br>1508 ms | 4616.6 KB（-35.2%）<br>1577 ms |

结论：

1. **静图输出三者字节级一致**——底层都是 libwebp，相同 `quality` / `method` 参数下结果相同，差异只在**速度**：sharp 最快（进程内调用，无文件 I/O 与进程启动开销）。
2. **动图存在差异**：sharp 与 `gif2webp` 的编码路径不同，sharp 体积更小且更快。
3. **外部引擎的开销主要来自进程启动与临时文件读写**，小图上差距最明显（57 ms vs 211 ms）。

---

## 行为细则

### 跳过条件（按顺序判定，命中即跳过且不改动原图）

1. `enabled=false` → 整批不处理
2. 条目既无 `buffer` 也无 `base64Image`
3. 魔数无法识别（非图片 / 损坏 / 未知格式）
4. SVG（矢量图）
5. **源已是 WebP**（幂等，避免重复有损编码）
6. 格式不在 `convertFormats` 范围内
7. 动图且 `animated=false`
8. 体积小于 `minSize`
9. 转换后体积不小于原图且 `skipIfLarger=true` → 保留**原格式与原扩展名**

### 转换成功后写回的字段

| 字段 | 处理 |
| --- | --- |
| `buffer` | 替换为 WebP 字节 |
| `base64Image` | **删除**（内置 uploader 在其缺失时均回退到 `buffer`） |
| `filePath` | **删除**（指向磁盘原图，保留会让第三方 uploader 有机会上传旧数据） |
| `extname` | `.webp` |
| `fileName` | 保留 basename，仅替换扩展名；缺失时生成 `时间戳-随机串.webp` |
| `size` | 同步为新体积 |
| `width` / `height` | 缩放时同步为实际输出尺寸 |
| `contentType` / `mimeType` | `image/webp` |

### 安全与容错

- 调用外部程序一律使用 `spawn` + 参数数组（`shell: false`），**不拼接 shell 字符串**；路径中的空格与中文可正常工作，`>` 等参数原样传递。
- 外部引擎使用独立临时目录（`os.tmpdir()`），`finally` 中必定清理；超时 30 秒后 `SIGKILL` 强制结束进程。
- 探测外部工具时**校验输出内容而非仅看退出码**：Windows 自带的 `C:\Windows\System32\convert.exe`（FAT→NTFS 转换器）的 `-version` 会输出 `Invalid drive specification.` 且**退出码为 0**，只看退出码会把它误判为 ImageMagick v6。
- 每张图独立 `try/catch`，失败只 `warn` 并保留原图；`handle` 内部吞掉全部异常——PicGo Core 会把插件抛出的异常重新抛出并中断整次上传。
- 配置在 `handle` 内读取（热生效），不在注册时做快照。
- 透明通道保留：PNG 的 alpha 不会被压成黑底。

---

## 已知限制

1. **动图不支持 `maxEdge` 缩放**：`gif2webp` 没有缩放选项；sharp 需按 `pageHeight` 逐帧处理。动图会按原始尺寸转换。
2. **探测结果在进程内缓存**：PicGo 运行期间替换了可执行文件或修改了 `PATH`，需重启 PicGo 才会重新探测（修改配置里的自定义路径会立即重新探测）。
3. **外部引擎对 BMP / TIFF 的支持取决于版本**：实测 `cwebp 1.6.0` 可读 BMP、TIFF、16bit PNG；更老的 libwebp 可能失败，此时单图保留原图（不会中断上传）。
4. **Windows 下不匹配 `.bat` / `.cmd`**：这两类文件无法在不使用 shell 的前提下由 `spawn` 启动，而本插件禁止拼接 shell 字符串。请填写 `.exe` 的路径。
5. **源已是 WebP 始终跳过**，因此 `convertFormats` 的可选项中不包含 `webp`。
6. **数值配置只能声明为 `input`**（PicGo 3.x schema 无 `number` 类型），输入非法值时会被裁剪到合法区间而非报错。
7. **转换后会删除 `filePath`**：如果你的第三方 uploader 强依赖 `filePath`（而非 `buffer`），它会回退到 `buffer`；PicGo 内置 uploader 从不读取该字段。
8. **尚未在真实 PicGo GUI 中完成安装验证**：已在隔离沙箱中完成「`npm pack` → `npm install <tgz>` 到 PicGo baseDir → 真实 Core 加载并转换」的全链路验证，GUI 内的表现待人工确认。

---

## 开发

```bash
pnpm install     # 安装依赖
pnpm build       # tsc 编译到 dist/
pnpm test        # vitest 单元测试
pnpm lint        # ESLint
pnpm dev         # 验收跑分器：走真实 PicGo 上传前链路，不产生任何网络请求
```

`pnpm dev` 会在项目内 `.tmp/` 创建隔离的 PicGo baseDir（不触碰你的 `~/.picgo`），通过**真实 `require` 加载路径**加载插件，注册一个空上传器跑完 `beforeTransform → transformer → beforeUpload → uploader` 全链路，并对 17 条验收用例逐条给出实测结论。

---

## 验收实测（picgo 3.2.1 + sharp 0.35.6）

`pnpm dev` 当前结果：**17/17 通过**；单元测试 **138 项全绿**。

| 用例 | 实测结论 |
| --- | --- |
| 1 · 5MB 带 alpha PNG | 5.06 MB → 2.14 MB（-57.6%），`hasAlpha=true`，透明保留 |
| 2 · 普通 JPEG（q80） | 477.6 KB → 295.6 KB（-38.1%） |
| 3 · 动态 GIF | `animated=false` 跳过且字节未变；`true` → 动态 WebP（3 帧），10.2 KB → 1.5 KB |
| 4 · WebP / SVG / 损坏流 | 三者均保持原样，无崩溃 |
| 5 · 剪贴板无 fileName | 生成 `20261209114408468-089bc9.webp` |
| 6 · 极端输入 | 1×1、8000px（36.69 MB → 15.54 MB）、CMYK JPEG、16bit PNG 均正常 |
| 7 · skipIfLarger | 8×8 PNG（96 B → WebP 104 B）保留 `.png`；关闭后正常替换 |
| 8 · 路径含空格/中文 | cwebp 与 magick 置于「引擎 路径 测试」目录，37.7 KB → 16.5 KB |
| 9 · 三引擎全部缺失 | 原图上传成功，日志含明确报错 |
| 10 · 20 张并发 | 转换 20/20，总耗时 202 ms（concurrency=3） |
| 10b · 外部引擎并发 | 转换 20/20，系统临时目录新增残留 0 个 |
| 11 · enabled=false | 完全无副作用 |
| M2-回退 | sharp 禁用 → 命中 cwebp 1.6.0；cwebp 再禁用 → 命中 ImageMagick 7.1.2-37 |
| M2-安全 | 指定系统 `convert.exe` → 拒绝使用并自动回退到真实 ImageMagick |
| M3-配置 | `config(ctx)` 返回 15 项且 type 全部合法 |
| M3-双通道 | 自定义路径无效 → 仍转换成功，日志含回退告警 |

---

## 许可证

[MIT](./LICENSE)
