/**
 * 验收用例跑分器：脱离 GUI，用 picgo Node API 跑通真实的「上传前」链路并给出实测数字。
 *
 * 设计要点（均依据 picgo@3.2.1 源码核实）：
 * 1. 使用临时 baseDir，绝不读写用户真实的 ~/.picgo 配置；
 * 2. 把 package.json + dist 复制到 baseDir/node_modules/<插件名>，让 Core 走**真实的同步 require 加载路径**，
 *    同时验证插件只依赖 files 清单（dist），不依赖 src/ 或 test/；
 * 3. 注册空上传器（dev-null）并把 picBed.uploader 指向它，完整跑通
 *    beforeTransform → transformer → beforeUpload → uploader，全程零网络请求；
 * 4. Core 在 afterUpload 之后会 `delete item.buffer / item.base64Image`，
 *    因此在空上传器内对「上传前」状态做快照，所有指标以快照为准；
 * 5. 注册 clipboards transformer，用于真实复现「剪贴板截图无 fileName」场景；
 * 6. 样图全部由本地程序生成（纯色 / 噪声 / alpha / 动图 / CMYK / 16bit），不下载任何网络图片。
 */
import { randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { PicGo } from 'picgo'
import type { IImgInfo, IPicGo } from 'picgo'
import sharp from 'sharp'
import { resolveExecutable } from '../src/engines/exec'

const PLUGIN_NAME = 'picgo-plugin-webp-converter'
const PROJECT_ROOT = path.resolve(__dirname, '..')

interface Snapshot {
  fileName?: string
  extname?: string
  bytes: number
  width?: number
  height?: number
  contentType?: string
  /** 仅用于断言，不打印 */
  buffer?: Buffer
}

interface CaseResult {
  id: string
  name: string
  pass: boolean
  detail: string
}

const results: CaseResult[] = []
let snapshots: Snapshot[] = []

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const isWebp = (buf?: Buffer): boolean =>
  !!buf &&
  buf.length >= 12 &&
  buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
  buf.subarray(8, 12).toString('latin1') === 'WEBP'

const fmt = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`

const ratio = (from: number, to: number): string =>
  from <= 0 ? '0%' : `${(((to - from) / from) * 100).toFixed(1)}%`

/* ------------------------------------------------------------------ */
/* 样图生成（全部本地）                                                 */
/* ------------------------------------------------------------------ */

async function pngAlphaLarge(): Promise<Buffer> {
  const size = 1150
  return sharp(randomBytes(size * size * 4), { raw: { width: size, height: size, channels: 4 } })
    .png({ compressionLevel: 6 })
    .toBuffer()
}

async function jpegNoise(width = 800, height = 600, quality = 95): Promise<Buffer> {
  return sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
    .jpeg({ quality })
    .toBuffer()
}

async function pngSolid(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } }
  })
    .png()
    .toBuffer()
}

async function pngNoise(width: number, height: number): Promise<Buffer> {
  return sharp(randomBytes(width * height * 4), { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer()
}

async function gifAnimated(frames = 3, size = 64): Promise<Buffer> {
  const channels = 4
  const raw = Buffer.alloc(size * size * channels * frames)
  for (let f = 0; f < frames; f++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = ((f * size + y) * size + x) * channels
        raw[i] = (x * 4 + f * 40) % 256
        raw[i + 1] = (y * 4) % 256
        raw[i + 2] = (f * 80) % 256
        raw[i + 3] = 255
      }
    }
  }
  return sharp(raw, {
    raw: { width: size, height: size * frames, channels, pageHeight: size }
  })
    .gif()
    .toBuffer()
}

async function webpStatic(): Promise<Buffer> {
  return sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .webp()
    .toBuffer()
}

async function jpegCmyk(): Promise<Buffer> {
  const size = 64
  return sharp(randomBytes(size * size * 4), { raw: { width: size, height: size, channels: 4 } })
    .toColourspace('cmyk')
    .jpeg({ quality: 90 })
    .toBuffer()
}

/** 16bit RGB PNG：手写最小编码器（Node 22 提供 zlib.crc32） */
function png16bit(width = 32, height = 32): Buffer {
  const rowLen = width * 3 * 2
  const raw = Buffer.alloc((rowLen + 1) * height)
  const noise = randomBytes(rowLen * height)
  for (let y = 0; y < height; y++) {
    raw[y * (rowLen + 1)] = 0 // filter: None
    noise.copy(raw, y * (rowLen + 1) + 1, y * rowLen, (y + 1) * rowLen)
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(typeAndData) >>> 0)
    return Buffer.concat([len, typeAndData, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 16 // bit depth
  ihdr[9] = 2 // color type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function svgSample(): Buffer {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    'utf8'
  )
}

function corruptPng(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('corrupted-payload-without-ihdr', 'utf8')
  ])
}

/**
 * 定位「真实」的可执行文件（而非 scoop 的 shim 包装器）。
 *
 * 必要性：实测把 shim 版 cwebp.exe 单独复制到别处会失败
 * （输出 "Cannot open shim file for read." 且**退出码仍为 0**），
 * 只有真实二进制才是自包含的、可被复制到含空格与中文的目录独立运行。
 * scoop 会在 shim 同级生成 `<name>.shim` 元数据文件，其中记录了真实路径。
 */
function locateRealBinary(name: string): string | null {
  const envKey = `WEBP_DEV_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_BIN`
  const fromEnv = process.env[envKey]
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv

  const resolved = resolveExecutable(name)
  if (!resolved) return null

  const shimFile = resolved.replace(/\.exe$/i, '') + '.shim'
  if (fs.existsSync(shimFile)) {
    try {
      const content = fs.readFileSync(shimFile, 'utf8')
      const match = content.match(/path\s*=\s*"?([^"\r\n]+)"?/)
      if (match && fs.existsSync(match[1].trim())) return match[1].trim()
    } catch {
      // 解析失败则退回 PATH 解析结果
    }
  }

  return resolved
}

/** 列出系统临时目录中由本插件创建的外部引擎工作目录 */
function listTempWorkspaces(): string[] {
  try {
    return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('picgo-webp-'))
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* 环境搭建                                                             */
/* ------------------------------------------------------------------ */

interface Env {
  ctx: IPicGo
  baseDir: string
  inputDir: string
  write(name: string, data: Buffer): string
  pluginLogs(): string[]
}

function setupEnv(options: { stubSharp?: boolean } = {}): Env {
  const distDir = path.join(PROJECT_ROOT, 'dist')
  if (!fs.existsSync(path.join(distDir, 'index.js'))) {
    throw new Error('未找到 dist/index.js，请先执行 pnpm build')
  }

  // 临时 baseDir 放在项目内的 .tmp/（已被 .gitignore 忽略），原因：
  // Node 解析插件的 `require('sharp')` 时会逐级向上查找 node_modules，
  // 放在项目内才能命中项目已安装的 sharp；且不使用任何符号链接，清理时无误删风险。
  const tmpRoot = path.join(PROJECT_ROOT, '.tmp')
  fs.mkdirSync(tmpRoot, { recursive: true })

  // 回收上次被中断（如管道被 head 截断）遗留的陈旧目录，避免反复累积。
  // 只清理 10 分钟前的自有目录，不会影响并发运行中的另一实例。
  const STALE_MS = 10 * 60 * 1000
  for (const entry of fs.readdirSync(tmpRoot)) {
    if (!entry.startsWith('dev-run-')) continue
    const full = path.join(tmpRoot, entry)
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > STALE_MS) {
        fs.rmSync(full, { recursive: true, force: true })
      }
    } catch {
      // 忽略无法访问的条目
    }
  }

  const baseDir = fs.mkdtempSync(path.join(tmpRoot, 'dev-run-'))
  const inputDir = path.join(baseDir, 'inputs')
  fs.mkdirSync(inputDir, { recursive: true })

  fs.writeFileSync(
    path.join(baseDir, 'config.json'),
    JSON.stringify(
      {
        picBed: { uploader: 'dev-null', current: 'dev-null', transformer: 'path' },
        picgoPlugins: {}
      },
      null,
      2
    ),
    'utf8'
  )

  fs.writeFileSync(
    path.join(baseDir, 'package.json'),
    JSON.stringify({ name: 'picgo-plugins', dependencies: { [PLUGIN_NAME]: '*' } }, null, 2),
    'utf8'
  )

  const pluginDir = path.join(baseDir, 'node_modules', PLUGIN_NAME)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.copyFileSync(path.join(PROJECT_ROOT, 'package.json'), path.join(pluginDir, 'package.json'))
  fs.cpSync(distDir, path.join(pluginDir, 'dist'), { recursive: true })

  if (options.stubSharp) {
    // 在插件目录内放置一个「一 require 就抛错」的 sharp 桩。
    // Node 解析模块时会优先命中插件自身的 node_modules，
    // 因此这等价于「本机没有安装 sharp」，用于真实复现引擎缺失场景。
    const stubDir = path.join(pluginDir, 'node_modules', 'sharp')
    fs.mkdirSync(stubDir, { recursive: true })
    fs.writeFileSync(
      path.join(stubDir, 'package.json'),
      JSON.stringify({ name: 'sharp', version: '0.0.0-test-stub', main: 'index.js' }, null, 2),
      'utf8'
    )
    fs.writeFileSync(
      path.join(stubDir, 'index.js'),
      "throw new Error('sharp 已被验收脚本的测试桩禁用')\n",
      'utf8'
    )
  }

  const ctx = new PicGo(path.join(baseDir, 'config.json'))

  // 空上传器：记录「上传前」快照，不产生任何网络请求
  ctx.helper.uploader.register('dev-null', {
    handle: async (ctx: IPicGo): Promise<void> => {
      for (const item of ctx.output) {
        const buffer = item.buffer
          ? item.buffer
          : item.base64Image
            ? Buffer.from(item.base64Image, 'base64')
            : undefined
        snapshots.push({
          fileName: item.fileName,
          extname: item.extname,
          bytes: buffer ? buffer.length : 0,
          width: item.width,
          height: item.height,
          contentType: item.contentType,
          buffer
        })
        item.imgUrl = `https://dev-null.invalid/${item.fileName ?? 'unnamed'}`
      }
    }
  })

  // 剪贴板 transformer：产出「无 fileName」的 output 条目
  ctx.helper.transformer.register('clipboard', {
    handle: async (ctx: IPicGo): Promise<void> => {
      const first = ctx.input[0]
      const buffer = typeof first === 'string' ? fs.readFileSync(first) : Buffer.from(first)
      ctx.output = [{ buffer, extname: '.png' } as IImgInfo]
    }
  })

  return {
    ctx,
    baseDir,
    inputDir,
    write: (name: string, data: Buffer): string => {
      const file = path.join(inputDir, name)
      fs.writeFileSync(file, data)
      return file
    },
    pluginLogs: (): string[] => {
      const logFile = path.join(baseDir, 'picgo.log')
      if (!fs.existsSync(logFile)) return []
      return fs
        .readFileSync(logFile, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.includes('[webp-converter]'))
    }
  }
}

async function upload(
  env: Env,
  files: string[],
  pluginConfig: Record<string, unknown>,
  transformer: 'path' | 'clipboard' = 'path'
): Promise<Snapshot[]> {
  snapshots = []
  env.ctx.setConfig({
    'picgo-plugin-webp-converter': pluginConfig,
    'picBed.transformer': transformer
  })
  await env.ctx.upload(files)
  await sleep(150) // 等 Logger 异步落盘，便于读取日志取证
  return snapshots
}

/**
 * 在限定 PATH 的前提下执行一次上传。
 * 用于精确构造「某引擎可用 / 不可用」的组合：外部引擎的自动探测依赖 PATH。
 */
async function uploadWithPath(
  env: Env,
  files: string[],
  pluginConfig: Record<string, unknown>,
  pathValue: string
): Promise<Snapshot[]> {
  const original = process.env.PATH
  process.env.PATH = pathValue
  try {
    return await upload(env, files, pluginConfig)
  } finally {
    process.env.PATH = original
  }
}

function record(id: string, name: string, pass: boolean, detail: string): void {
  results.push({ id, name, pass, detail })
  console.log(`${pass ? '✅' : '❌'} ${id} ${name}\n     ${detail}`)
}

/* ------------------------------------------------------------------ */
/* 验收用例                                                             */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const env = setupEnv()
  // 第二个环境：插件目录内放置「一 require 就抛错」的 sharp 桩，等价于本机未安装 sharp
  const envNoSharp = setupEnv({ stubSharp: true })
  // 第三个环境：同样禁用 sharp，但用于验证「命中 imagemagick」，
  // 独立实例可避免复用上一个环境已缓存的引擎探测结果
  const envNoSharp2 = setupEnv({ stubSharp: true })

  const loaded = env.ctx.pluginLoader.getList()
  const hooks = env.ctx.helper.beforeUploadPlugins.getIdList()
  record(
    'M0',
    '插件可被 Core 加载并注册 beforeUpload 钩子',
    loaded.includes(PLUGIN_NAME) && hooks.includes(PLUGIN_NAME),
    `已加载插件 [${loaded.join(', ')}]；钩子 [${hooks.join(', ')}]`
  )

  // ---------- 用例 1：5MB 带 alpha 的 PNG ----------
  {
    const src = await pngAlphaLarge()
    const file = env.write('alpha-large.png', src)
    const snap = await upload(env, [file], {})
    const s = snap[0]
    const meta = s?.buffer ? await sharp(s.buffer).metadata() : null
    const pass =
      !!s &&
      s.extname === '.webp' &&
      s.fileName === 'alpha-large.webp' &&
      isWebp(s.buffer) &&
      s.bytes < src.length &&
      meta?.hasAlpha === true
    record(
      '用例1',
      '5MB 带 alpha 的 PNG → WebP，透明保留，体积显著下降',
      pass,
      `${fmt(src.length)} → ${fmt(s?.bytes ?? 0)}（${ratio(src.length, s?.bytes ?? 0)}），` +
        `extname=${s?.extname}，fileName=${s?.fileName}，hasAlpha=${meta?.hasAlpha}`
    )
  }

  // ---------- 用例 2：普通 JPEG ----------
  {
    const src = await jpegNoise()
    const file = env.write('photo.jpg', src)
    const snap = await upload(env, [file], { quality: 80 })
    const s = snap[0]
    const pass = !!s && s.extname === '.webp' && isWebp(s.buffer) && s.bytes < src.length
    record(
      '用例2',
      '普通 JPEG（quality 80）→ 体积下降',
      pass,
      `${fmt(src.length)} → ${fmt(s?.bytes ?? 0)}（${ratio(src.length, s?.bytes ?? 0)}），extname=${s?.extname}`
    )
  }

  // ---------- 用例 3：动态 GIF ----------
  {
    const src = await gifAnimated(3, 64)
    const file = env.write('anim.gif', src)

    const skipped = await upload(env, [file], { animated: false, convertFormats: ['gif'] })
    const skipPass = skipped[0]?.extname === '.gif' && skipped[0]?.bytes === src.length

    const converted = await upload(env, [file], { animated: true, convertFormats: ['gif'] })
    const meta = converted[0]?.buffer
      ? await sharp(converted[0].buffer, { animated: true }).metadata()
      : null
    const convPass =
      converted[0]?.extname === '.webp' && isWebp(converted[0]?.buffer) && meta?.pages === 3

    record(
      '用例3',
      '动态 GIF：animated=false 跳过；true 输出动态 WebP',
      skipPass && convPass,
      `animated=false → extname=${skipped[0]?.extname}、字节未变=${skipped[0]?.bytes === src.length}；` +
        `animated=true → extname=${converted[0]?.extname}、pages=${meta?.pages}、${fmt(src.length)} → ${fmt(converted[0]?.bytes ?? 0)}`
    )
  }

  // ---------- 用例 4：已是 WebP / SVG / 损坏字节流 ----------
  {
    const webp = await webpStatic()
    const svg = svgSample()
    const bad = corruptPng()
    const files = [
      env.write('already.webp', webp),
      env.write('vector.svg', svg),
      env.write('broken.png', bad)
    ]

    let threw = ''
    let snap: Snapshot[] = []
    try {
      snap = await upload(env, files, {})
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err)
    }

    const pass =
      threw === '' &&
      snap.length === 3 &&
      snap[0].extname === '.webp' &&
      snap[0].bytes === webp.length &&
      snap[1].extname === '.svg' &&
      snap[1].bytes === svg.length &&
      snap[2].extname === '.png' &&
      snap[2].bytes === bad.length

    record(
      '用例4',
      '已是 WebP / SVG / 损坏字节流 → 正确跳过或回退，无崩溃',
      pass,
      `未抛错=${threw === ''}；webp 保持 ${snap[0]?.extname}/${fmt(snap[0]?.bytes ?? 0)}；` +
        `svg 保持 ${snap[1]?.extname}/${fmt(snap[1]?.bytes ?? 0)}；损坏流回退 ${snap[2]?.extname}/${fmt(snap[2]?.bytes ?? 0)}`
    )
  }

  // ---------- 用例 5：剪贴板截图（无 fileName） ----------
  {
    const src = await pngNoise(64, 64)
    const file = env.write('clipboard-source.png', src)
    const snap = await upload(env, [file], {}, 'clipboard')
    const s = snap[0]
    const pass =
      !!s && /^\d{17}-[0-9a-f]{6}\.webp$/.test(s.fileName ?? '') && s.extname === '.webp'
    record(
      '用例5',
      '剪贴板截图（无 fileName）→ 生成合法文件名与 .webp 扩展名',
      pass,
      `fileName=${s?.fileName}，extname=${s?.extname}，${fmt(src.length)} → ${fmt(s?.bytes ?? 0)}`
    )
  }

  // ---------- 用例 6：极小图 / 超大图 / CMYK JPEG / 16bit PNG ----------
  {
    const tiny = await pngSolid(1, 1)
    const huge = await pngNoise(8000, 1200)
    const cmyk = await jpegCmyk()
    const deep = png16bit()

    const files = [
      env.write('tiny-1x1.png', tiny),
      env.write('huge-8000.png', huge),
      env.write('cmyk.jpg', cmyk),
      env.write('deep16.png', deep)
    ]

    let threw = ''
    let snap: Snapshot[] = []
    try {
      snap = await upload(env, files, { skipIfLarger: false })
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err)
    }

    const allWebp = snap.length === 4 && snap.every((s) => s.extname === '.webp' && isWebp(s.buffer))
    record(
      '用例6',
      '1×1 / 8000px / CMYK JPEG / 16bit PNG 均不报错',
      threw === '' && allWebp,
      `未抛错=${threw === ''}；` +
        `1×1 ${fmt(tiny.length)}→${fmt(snap[0]?.bytes ?? 0)}；` +
        `8000px ${fmt(huge.length)}→${fmt(snap[1]?.bytes ?? 0)}；` +
        `CMYK ${fmt(cmyk.length)}→${fmt(snap[2]?.bytes ?? 0)}；` +
        `16bit ${fmt(deep.length)}→${fmt(snap[3]?.bytes ?? 0)}`
    )
  }

  // ---------- 用例 7：skipIfLarger ----------
  {
    const src = await pngSolid(8, 8) // 实测 96B → WebP 104B，会变大
    const file = env.write('small-8x8.png', src)

    const kept = await upload(env, [file], { skipIfLarger: true })
    const keepPass =
      kept[0]?.extname === '.png' &&
      kept[0]?.fileName === 'small-8x8.png' &&
      kept[0]?.bytes === src.length

    const forced = await upload(env, [file], { skipIfLarger: false })
    const forcePass = forced[0]?.extname === '.webp' && isWebp(forced[0]?.buffer)

    record(
      '用例7',
      'skipIfLarger=true 时转换后变大则保留原格式与原扩展名',
      keepPass && forcePass,
      `原图 ${fmt(src.length)}；skipIfLarger=true → ${kept[0]?.extname}/${kept[0]?.fileName}（${fmt(kept[0]?.bytes ?? 0)}）；` +
        `skipIfLarger=false → ${forced[0]?.extname}（${fmt(forced[0]?.bytes ?? 0)}）`
    )
  }

  // ---------- 用例 8：引擎路径含空格 / 中文 ----------
  {
    const dir = path.join(env.baseDir, '引擎 路径 测试')
    fs.mkdirSync(dir, { recursive: true })

    const src = await pngNoise(120, 80)
    const file = env.write('path-with-space.png', src)

    let cwebpPass = false
    let cwebpDetail = '跳过（未找到可复制的真实 cwebp 二进制）'
    const cwebpSrc = locateRealBinary('cwebp')
    if (cwebpSrc) {
      const copy = path.join(dir, path.basename(cwebpSrc))
      fs.copyFileSync(cwebpSrc, copy)
      const gif2webpSrc = locateRealBinary('gif2webp')
      if (gif2webpSrc) {
        fs.copyFileSync(gif2webpSrc, path.join(dir, path.basename(gif2webpSrc)))
      }
      const snap = await upload(env, [file], {
        engine: 'cwebp',
        cwebpPath: copy,
        skipIfLarger: false
      })
      cwebpPass = snap[0]?.extname === '.webp' && isWebp(snap[0]?.buffer)
      cwebpDetail = `cwebp → ${snap[0]?.extname}，${fmt(src.length)} → ${fmt(snap[0]?.bytes ?? 0)}`
    }

    let magickPass = false
    let magickDetail = '跳过（未找到可复制的真实 magick 二进制）'
    const magickSrc = locateRealBinary('magick')
    if (magickSrc) {
      const copy = path.join(dir, path.basename(magickSrc))
      fs.copyFileSync(magickSrc, copy)
      const snap = await upload(env, [file], {
        engine: 'imagemagick',
        magickPath: copy,
        skipIfLarger: false
      })
      magickPass = snap[0]?.extname === '.webp' && isWebp(snap[0]?.buffer)
      magickDetail = `magick → ${snap[0]?.extname}，${fmt(src.length)} → ${fmt(snap[0]?.bytes ?? 0)}`
    }

    record(
      '用例8',
      '引擎路径含空格 / 中文 → execFile 正常执行',
      cwebpPass && magickPass,
      `可执行文件位于「引擎 路径 测试」目录；${cwebpDetail}；${magickDetail}`
    )
  }

  // ---------- 用例 9：三引擎全部缺失 ----------
  {
    const src = await pngNoise(64, 64)
    const file = envNoSharp.write('all-missing.png', src)

    let threw = ''
    let snap: Snapshot[] = []
    try {
      // 真正意义的「三引擎全部缺失」：
      // sharp 被测试桩禁用；PATH 被限定到一个空目录，使 cwebp / magick 无法被自动探测到；
      // 自定义路径也指向不存在的文件
      snap = await uploadWithPath(
        envNoSharp,
        [file],
        {
          engine: 'auto',
          cwebpPath: path.join(envNoSharp.baseDir, '不存在的 cwebp.exe'),
          magickPath: path.join(envNoSharp.baseDir, '不存在的 magick.exe')
        },
        envNoSharp.baseDir
      )
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err)
    }

    const logs = envNoSharp.pluginLogs()
    const hasErrorLog = logs.some((line) => line.includes('没有可用的转换引擎'))
    const pass =
      threw === '' && snap[0]?.extname === '.png' && snap[0]?.bytes === src.length && hasErrorLog

    record(
      '用例9',
      '三引擎全部缺失 → 明确报错并原图上传成功',
      pass,
      `上传成功=${threw === ''}；原图保留=${snap[0]?.extname}/${fmt(snap[0]?.bytes ?? 0)}；` +
        `日志含明确报错=${hasErrorLog}`
    )
  }

  // ---------- M2：auto 探测顺序与回退 ----------
  {
    const src = await pngNoise(96, 64)
    const cwebpReal = locateRealBinary('cwebp')
    const magickReal = locateRealBinary('magick')

    // sharp 被测试桩禁用；PATH 只保留 cwebp 所在目录 → 应命中 cwebp
    const snapCwebp = cwebpReal
      ? await uploadWithPath(
          envNoSharp,
          [envNoSharp.write('fallback.png', src)],
          { engine: 'auto', skipIfLarger: false },
          path.dirname(cwebpReal)
        )
      : []
    const usedCwebp = [...envNoSharp.pluginLogs()]
      .reverse()
      .find((line) => line.includes('使用引擎'))
    const cwebpOk = snapCwebp[0]?.extname === '.webp' && /cwebp/.test(usedCwebp ?? '')

    // PATH 只保留 magick 所在目录 → cwebp 探测不到 → 应命中 imagemagick
    const snapMagick = magickReal
      ? await uploadWithPath(
          envNoSharp2,
          [envNoSharp2.write('fallback2.png', src)],
          { engine: 'auto', skipIfLarger: false },
          path.dirname(magickReal)
        )
      : []
    const usedMagick = [...envNoSharp2.pluginLogs()]
      .reverse()
      .find((line) => line.includes('使用引擎'))
    const magickOk = snapMagick[0]?.extname === '.webp' && /imagemagick/.test(usedMagick ?? '')

    record(
      'M2-回退',
      'auto 探测顺序 sharp → cwebp → imagemagick',
      cwebpOk && magickOk,
      `sharp 禁用后命中：${(usedCwebp ?? '（无日志）').replace(/^.*\[webp-converter\]/, '')}；` +
        `cwebp 不可用后命中：${(usedMagick ?? '（无日志）').replace(/^.*\[webp-converter\]/, '')}`
    )
  }

  // ---------- M2 安全：Windows convert.exe 不得被误判 ----------
  {
    const sysConvert = 'C:\\Windows\\System32\\convert.exe'
    if (process.platform === 'win32' && fs.existsSync(sysConvert)) {
      const src = await pngNoise(64, 64)
      const file = env.write('convert-guard.png', src)
      const snap = await upload(env, [file], {
        engine: 'imagemagick',
        magickPath: sysConvert,
        skipIfLarger: false
      })
      const logs = [...env.pluginLogs()].reverse()
      const usedEngine = logs.find((line) => line.includes('使用引擎'))
      const hasFallbackWarn = logs.some((line) => line.includes('自动回退'))
      const pass =
        snap[0]?.extname === '.webp' &&
        /ImageMagick/i.test(usedEngine ?? '') &&
        hasFallbackWarn

      record(
        'M2-安全',
        '指定 Windows 自带 convert.exe → 拒绝使用并自动回退到真实 ImageMagick',
        pass,
        `转换结果=${snap[0]?.extname}；` +
          `${(usedEngine ?? '（无日志）').replace(/^.*\[webp-converter\]/, '')}；` +
          `含回退告警=${hasFallbackWarn}`
      )
    }
  }

  // ---------- M3：配置项 schema ----------
  {
    const plugin = env.ctx.pluginLoader.getPlugin(PLUGIN_NAME)
    const items = plugin?.config?.(env.ctx) ?? []
    const legalTypes = ['input', 'password', 'list', 'checkbox', 'confirm', 'editor']
    const allLegal = items.every((item) => legalTypes.includes(item.type))
    const names = items.map((item) => item.name)
    const hasPathItems = names.includes('cwebpPath') && names.includes('magickPath')
    const pass = items.length === 15 && allLegal && hasPathItems

    record(
      'M3-配置',
      'config(ctx) 返回全部 15 项且 type 合法',
      pass,
      `项数=${items.length}；type 全部合法=${allLegal}；含外部引擎路径项=${hasPathItems}`
    )
  }

  // ---------- M3：外部引擎路径双通道 ----------
  {
    const src = await pngNoise(96, 64)
    const file = env.write('dual-channel.png', src)
    const snap = await upload(env, [file], {
      engine: 'cwebp',
      cwebpPath: path.join(env.baseDir, '不存在的 cwebp.exe'),
      skipIfLarger: false
    })
    const logs = [...env.pluginLogs()].reverse()
    const hasFallbackWarn = logs.some((line) => line.includes('自动回退'))
    const pass = snap[0]?.extname === '.webp' && isWebp(snap[0]?.buffer) && hasFallbackWarn

    record(
      'M3-双通道',
      '自定义路径无效 → 自动回退探测并告警',
      pass,
      `仍转换成功=${snap[0]?.extname === '.webp'}；日志含回退告警=${hasFallbackWarn}`
    )
  }

  // ---------- 用例 10：20 张并发 ----------
  {
    const src = await pngNoise(96, 96)
    const files = Array.from({ length: 20 }, (_, i) => env.write(`batch-${i}.png`, src))
    const started = Date.now()
    const snap = await upload(env, files, { concurrency: 3, debug: true })
    const elapsed = Date.now() - started

    const allConverted = snap.length === 20 && snap.every((s) => s.extname === '.webp')
    const logs = env.pluginLogs()
    // 日志文件跨用例累积，需取最后一条「处理完成」
    const summary = [...logs].reverse().find((line) => line.includes('处理完成'))

    record(
      '用例10',
      '20 张图并发 → 按 concurrency 限流，无异常',
      allConverted,
      `转换 ${snap.filter((s) => s.extname === '.webp').length}/20，总耗时 ${elapsed}ms；` +
        `日志：${summary ? summary.replace(/^.*\[webp-converter\]/, '') : '（无）'}`
    )
  }

  // ---------- 用例 10b：外部引擎并发 + 临时目录无残留 ----------
  {
    const before = listTempWorkspaces()
    const src = await pngNoise(96, 96)
    const files = Array.from({ length: 20 }, (_, i) => env.write(`cwebp-batch-${i}.png`, src))
    const snap = await upload(env, files, {
      engine: 'cwebp',
      concurrency: 3,
      skipIfLarger: false
    })
    await sleep(300)

    const leaked = listTempWorkspaces().filter((name) => !before.includes(name))
    const converted = snap.filter((s) => s.extname === '.webp').length
    const pass = converted === 20 && leaked.length === 0

    record(
      '用例10b',
      '外部引擎 20 张并发 → 临时目录无残留',
      pass,
      `转换 ${converted}/20；系统临时目录新增残留 ${leaked.length} 个` +
        (leaked.length > 0 ? `（${leaked.join(', ')}）` : '')
    )
  }

  // ---------- 用例 11：enabled=false ----------
  {
    const src = await pngNoise(64, 64)
    const file = env.write('disabled.png', src)
    const snap = await upload(env, [file], { enabled: false })
    const s = snap[0]
    const pass =
      !!s && s.extname === '.png' && s.fileName === 'disabled.png' && s.bytes === src.length
    record(
      '用例11',
      'enabled=false → 完全无副作用',
      pass,
      `extname=${s?.extname}，fileName=${s?.fileName}，字节数与原图一致=${s?.bytes === src.length}`
    )
  }

  /* ---------------------------------------------------------------- */
  const failed = results.filter((r) => !r.pass)
  console.log(`\n================ 验收汇总：${results.length - failed.length}/${results.length} 通过 ================`)
  if (failed.length > 0) {
    console.log('未通过：' + failed.map((r) => r.id).join('、'))
  }

  await sleep(200)
  fs.rmSync(env.baseDir, { recursive: true, force: true })
  fs.rmSync(envNoSharp.baseDir, { recursive: true, force: true })
  fs.rmSync(envNoSharp2.baseDir, { recursive: true, force: true })
  // 临时根目录若已空则一并移除，确保无残留
  try {
    fs.rmdirSync(path.join(PROJECT_ROOT, '.tmp'))
  } catch {
    // 仍有其他内容时保留
  }

  if (failed.length > 0) process.exitCode = 1
}

main().catch((err: unknown) => {
  console.error('[dev-run] ❌ 运行失败:', err instanceof Error ? (err.stack ?? err.message) : String(err))
  process.exitCode = 1
})
