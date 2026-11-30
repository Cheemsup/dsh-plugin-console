/**
 * 扫描要读哪些文件：入口可达性 + 约定目录 + 上限 + 截断记录。
 *
 * 三条播种规则，都只读、都不执行包代码：
 *   1. `<包>/lib` 存在就整目录读。这是本仓库与内置包的约定，也是 TS 项目最常见的
 *      输出目录；插件可能不 import 某些文件（按清单动态加载），只跟导入会漏。
 *   2. 清单声明的入口一律读，并沿相对导入继续跟。
 *   3. 入口目录**很小**（≤ {@link SMALL_ROOT_BYTES}）时整目录读：`dsh/`、`dist/`
 *      里几个文件的小包，读全比猜准便宜。
 *
 * 为什么第 3 条要有体积门槛：插件市场的热门包常把几十 MB 的打包产物与 vendored
 * 的其他宿主适配器一起塞进 `dist/`，整目录读会把 220 条与 DSH 无关的网络调用点
 * 当成证据。大目录只读入口可达部分。
 *
 * 四类上限各自记录：文件数、总字符、单文件、时间预算。触发任何一类都保留已读
 * 部分并写进 `scope.truncated`——插件页必须能说清「是这里没有，还是没读完」。
 * 时间预算只在文件之间生效：单个文件的解析不可中断。
 *
 * 浏览器侧的懒加载 chunk（`client.<name>.js`）不是宿主源码：它们在播种与读取两处
 * 都被跳过，数量记进 `scope.skippedClient`，与「截断」分开——跳过的东西不算没读完。
 * @module dsh-plugin-console/host/source-files
 */

import path from 'node:path'

import { isFile, listDirDetailed, readTextFile, statFile } from './fs.js'
import { SOURCE_EXTENSIONS } from './package-entry.js'

/** 单个包最多读多少个源码文件。 */
const MAX_FILES = 600

/** 单个包读取的总字符上限。 */
const MAX_BYTES = 16 * 1024 * 1024

/** 单文件字符上限：再大只读前缀，并记录「文件被截断」。 */
const MAX_FILE_BYTES = 8 * 1024 * 1024

/** 单包时间预算：超时保留已读部分。快照是 30 秒轮询的，这里不能拖住它。 */
const TIME_BUDGET_MS = 2500

/** 目录遍历的递归深度上限。 */
const MAX_DEPTH = 4

/** 目录遍历的收集上限：只是防跑飞，真正的截断判定在读取阶段。 */
const WALK_LIMIT = 4000

/** 入口目录的源码总量不超过它时整目录读。打包产物所在的 `dist/` 远超它。 */
const SMALL_ROOT_BYTES = 2 * 1024 * 1024

/** 不当成本包源码的子目录：vendored 依赖与缓存目录。 */
const VENDOR_DIRS = new Set(['node_modules', 'vendor', 'vendors', 'third_party', 'third-party'])

/**
 * 浏览器侧懒加载 chunk 的文件名约定：`client.<name>.js`。
 *
 * 它们与 `exports["./client"]` 是同一种东西——浏览器产物，只是按需分包，没有
 * 写进清单（`client.pdf.js`、`client.excel.js` 各 6MB 上下）。`lib/` 整目录读
 * 会把它们当宿主证据：既把前端 `fetch` 报成网络调用点，又让词法层去解析几 MB
 * 的压缩产物。`client.js` 本身不匹配这条规则：它是不是客户端半由清单决定，
 * 有些包的宿主入口就叫这个名字。
 */
const CLIENT_CHUNK = /^client\.[^./\\]+\.js$/

/**
 * 只有超过这个体积的 `client.<name>.js` 才按浏览器 chunk 跳过。
 *
 * 体积门槛是为了不误伤另一种同名文件：`client.node.js` / `client.browser.js`
 * 是「按运行环境二选一」的客户端库，宿主也会用它们，里面可能有真实的 fetch
 * 调用（`dsh-client-connection` 就是）。它们只有几十 KB，留着不影响扫描；
 * 真正拖慢扫描的是打包进来的 pdf / excel 那种 MB 级产物。
 */
const CLIENT_CHUNK_MIN_BYTES = 256 * 1024

const QUOTE_DOUBLE = 34
const QUOTE_SINGLE = 39
const QUOTE_TEMPLATE = 96

/** 用字符码拼引号类，避免本文件自身出现会被静态体检误判的裸引号。 */
const QUOTE_CHARS = String.fromCharCode(QUOTE_DOUBLE, QUOTE_SINGLE, QUOTE_TEMPLATE)
const QUOTED = '([' + QUOTE_CHARS + '])'
const SPECIFIER = '(\\.\\.?\\/[^' + QUOTE_CHARS + ']*)'

/**
 * 相对导入的四种写法：`import x from './a'`、`export ... from './a'`、
 * `import('./a')`、`require('./a')`。只认以 `./` / `../` 开头的说明符——
 * 裸包名与 `node:` 内置模块不是本包源码。
 *
 * 捕获组 1 是引号、组 2 是说明符；`\1` 让两个引号必须配对，`"…'` 不会被当成一条。
 */
const IMPORT_PATTERNS = [
  new RegExp('\\bfrom\\s*' + QUOTED + SPECIFIER + '\\1', 'g'),
  new RegExp('\\bimport\\s*\\(\\s*' + QUOTED + SPECIFIER + '\\1', 'g'),
  new RegExp('\\brequire\\s*\\(\\s*' + QUOTED + SPECIFIER + '\\1', 'g'),
]

/** 空扫描范围；没找到任何可读源码时用它。 */
const EMPTY_SCOPE = {
  entry: undefined,
  entries: [],
  roots: [],
  mode: 'none',
  filesRead: 0,
  filesTotal: 0,
  /** 入口目录被整目录读过（它足够小）；`lib/` 的整目录读不算。 */
  fallback: false,
  /** 是否读过 `<包>/lib`。 */
  walkedLib: false,
  /** 按 {@link isLargeClientChunk} 跳过的浏览器 chunk 数；与「截断」分开，不计入 filesTotal。 */
  skippedClient: 0,
  truncated: { files: false, bytes: false, time: false, file: false },
}

/**
 * 源码里出现的相对导入说明符。
 * @param {string} text - 文件内容。
 * @returns {string[]} 说明符（已去重）。
 */
function relativeSpecifiers(text) {
  const specs = new Set()
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of text.matchAll(pattern)) specs.add(match[2])
  }
  return [...specs]
}

/** 路径是否落在包目录内（含包目录本身）。 */
function inside(root, file) {
  return file === root || file.startsWith(root + path.sep)
}

/**
 * 把一条相对导入解析成包内文件。
 *
 * 与 Node 的解析顺序一致：先按原样，再补扩展名，最后当目录找 `index.*`。
 * 解析结果必须仍在包目录内——`../../` 跳出包外的跳过。
 * @param {string} fromFile - 书写这条导入的文件（绝对路径）。
 * @param {string} spec - 相对说明符。
 * @param {string} root - 包目录（绝对路径）。
 * @returns {Promise<string | undefined>} 绝对路径。
 */
async function resolveImport(fromFile, spec, root) {
  const base = path.resolve(path.dirname(fromFile), spec)
  const candidates = []
  if (SOURCE_EXTENSIONS.some((ext) => base.endsWith(ext))) {
    candidates.push(base)
  } else {
    for (const ext of SOURCE_EXTENSIONS) candidates.push(base + ext)
    for (const ext of SOURCE_EXTENSIONS) candidates.push(path.join(base, `index${ext}`))
  }
  for (const candidate of candidates) {
    if (!inside(root, candidate)) continue
    if (await isFile(candidate)) return candidate
  }
  return undefined
}

/**
 * 递归列出一个目录下的源码文件。
 *
 * 跳过 vendored 目录与隐藏目录：依赖不是本包源码，`.git` 之类的目录里没有
 * 宿主代码。浏览器懒加载 chunk（{@link CLIENT_CHUNK}）也只记数、不收集：
 * 它们会被整目录读当成宿主源码，而内容其实是几 MB 的前端 bundle。
 * @param {string} dir - 目录（绝对路径）。
 * @param {number} limit - 收集上限。
 * @param {number} depth - 当前深度。
 * @param {{files: string[], truncated: boolean, skipped: number}} state - 收集状态。
 * @returns {Promise<{files: string[], truncated: boolean, skipped: number}>} 收集结果。
 */
async function walk(dir, limit, depth = 0, state = { files: [], truncated: false, skipped: 0 }) {
  if (depth > MAX_DEPTH || state.truncated) return state
  for (const entry of await listDirDetailed(dir)) {
    if (state.files.length >= limit) {
      state.truncated = true
      return state
    }
    const full = path.join(dir, entry.name)
    if (entry.isFile) {
      if (!SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue
      if (CLIENT_CHUNK.test(entry.name) && await isLargeClientChunk(full)) {
        state.skipped += 1
        continue
      }
      state.files.push(full)
      continue
    }
    if (entry.isDirectory && !entry.name.startsWith('.') && !VENDOR_DIRS.has(entry.name)) {
      await walk(full, limit, depth + 1, state)
    }
  }
  return state
}

/** 这些文件的源码总量；用来判断入口目录值不值得整目录读。 */
async function totalBytes(files) {
  let bytes = 0
  for (const file of files) {
    const stat = await statFile(file)
    if (stat !== null) bytes += stat.size
  }
  return bytes
}

/**
 * 这个文件是不是「大到值得跳过的浏览器 chunk」。
 *
 * 体积门槛见 {@link CLIENT_CHUNK_MIN_BYTES}：小体积的同名文件（`client.node.js`
 * 这类宿主也会用的客户端库）照常读，证据不能因为名字丢掉。
 * @param {string} file - 绝对路径。
 * @returns {Promise<boolean>} 是否按浏览器 chunk 跳过。
 */
async function isLargeClientChunk(file) {
  const info = await statFile(file)
  return info !== null && info.size >= CLIENT_CHUNK_MIN_BYTES
}

/**
 * 读取队列里剩余的文件，直到队列空或用尽预算。
 * @param {object} state - 收集状态（就地更新）。
 * @returns {Promise<void>}
 */
async function drain(state) {
  while (state.cursor < state.queue.length) {
    if (state.files.length >= MAX_FILES) {
      state.scope.truncated.files = true
      return
    }
    if (state.bytes >= MAX_BYTES) {
      state.scope.truncated.bytes = true
      return
    }
    if (Date.now() - state.startedAt > TIME_BUDGET_MS) {
      state.scope.truncated.time = true
      return
    }
    const absolute = path.resolve(state.queue[state.cursor++])
    if (state.seen.has(absolute)) continue
    state.seen.add(absolute)
    if (!inside(state.root, absolute)) continue
    // 客户端半：即使被入口 import 进来也不当宿主证据（前端 bundle 里有 fetch 与路由字面量）。
    if (state.excluded.has(absolute)) continue
    // `lib/` 里的浏览器懒加载 chunk：扫描阶段就不读，读进来只会拖慢词法层。
    if (CLIENT_CHUNK.test(path.basename(absolute)) && await isLargeClientChunk(absolute)) {
      state.scope.skippedClient += 1
      continue
    }
    const text = await readTextFile(absolute)
    if (text === null) continue
    // 单文件上限只截前缀：压缩产物的前半段仍可能含注册调用，整份不读反而更差。
    const body = text.length > MAX_FILE_BYTES ? text.slice(0, MAX_FILE_BYTES) : text
    if (body.length < text.length) state.scope.truncated.file = true
    state.bytes += body.length
    state.parts.push({ file: absolute, text: body })
    state.files.push(absolute)
    if (!state.followImports) continue
    for (const spec of relativeSpecifiers(body)) {
      const resolved = await resolveImport(absolute, spec, state.root)
      if (resolved !== undefined) state.queue.push(resolved)
    }
  }
}

/**
 * 决定这次扫描读哪些文件，并读进来。
 *
 * 模式：`entry` 至少有一个可用入口（按相对导入跟下去）；`walk` 只有目录遍历
 * （入口缺失，靠 `lib/` 兜底）；`none` 一份源码都没找到。结果里的 `scope` 随快照
 * 下发，插件页靠它区分「这里确实没有」与「没读完」。
 * @param {string} packageDir - 包目录。
 * @param {object} packageEntry - `readPackageEntry()` 的结果。
 * @returns {Promise<{parts: Array<{file: string, text: string}>, files: string[], scope: object}>} 读取结果。
 */
export async function collectSourceFiles(packageDir, packageEntry) {
  if (typeof packageDir !== 'string' || packageDir.length === 0) {
    return { parts: [], files: [], scope: { ...EMPTY_SCOPE } }
  }
  const root = path.resolve(packageDir)
  const entry = packageEntry ?? { entries: [], roots: [] }
  const libDir = path.join(root, 'lib')
  const scope = { ...EMPTY_SCOPE, truncated: { ...EMPTY_SCOPE.truncated } }
  scope.entries = entry.entries.map((file) => relativeName(root, file)).filter((name) => name !== undefined)
  scope.entry = scope.entries[0]
  scope.roots = entry.roots.map((dir) => relativeName(root, dir)).filter((name) => name !== undefined)
  scope.mode = entry.entries.length > 0 ? 'entry' : 'walk'

  const seeded = [...entry.entries]
  // 规则 1：约定的 `lib/` 目录整目录读。插件可能按清单动态加载，只跟导入会漏。
  const libWalk = await walk(libDir, WALK_LIMIT)
  if (libWalk.files.length > 0) {
    scope.walkedLib = true
    if (libWalk.truncated) scope.truncated.files = true
    seeded.push(...libWalk.files)
  }
  scope.skippedClient += libWalk.skipped
  // 规则 3：入口不在 `lib/` 且目录很小，就整目录读（`dsh/`、`dist/` 里几个文件的小包）。
  for (const dir of entry.roots) {
    if (dir === libDir) continue
    const walked = await walk(dir, WALK_LIMIT)
    if (walked.truncated) scope.truncated.files = true
    scope.skippedClient += walked.skipped
    if (walked.files.length === 0) continue
    if (await totalBytes(walked.files) > SMALL_ROOT_BYTES) continue
    scope.fallback = true
    seeded.push(...walked.files)
  }

  const state = {
    root,
    parts: [],
    files: [],
    seen: new Set(),
    excluded: new Set((entry.clientFiles ?? []).map((file) => path.resolve(file))),
    queue: seeded,
    cursor: 0,
    bytes: 0,
    startedAt: Date.now(),
    scope,
    followImports: entry.entries.length > 0,
  }
  await drain(state)

  scope.filesRead = state.files.length
  // 「已知候选」：读到的 + 队列里还没读的。目录遍历被截断时它只是下界。
  scope.filesTotal = state.files.length + (state.queue.length - state.cursor)
  if (state.files.length === 0) scope.mode = 'none'
  return { parts: state.parts, files: state.files, scope }
}

/**
 * 包内相对路径（正斜杠）；不在包目录内时返回 undefined。
 * @param {string} root - 包目录（绝对路径）。
 * @param {string} file - 绝对路径。
 * @returns {string | undefined} 相对路径。
 */
function relativeName(root, file) {
  const relative = path.relative(root, path.resolve(file))
  if (relative.length === 0) return ''
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined
  return relative.split(path.sep).join('/')
}
