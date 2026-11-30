/**
 * 包入口推导：一个包把 host 代码放在哪儿。
 *
 * 源码扫描原先只递归 `<包>/lib`——那是本仓库与内置包的约定，不是 DSH 的约定。
 * Loader 按包清单的 `exports` / `main` 解析入口，插件市场里的包把宿主代码放在
 * `dsh/`、`dist/` 很常见；只看 `lib/` 会把这类包整份判成「没有贡献」。
 *
 * 这里只做两件事：读清单、把入口解析成包内绝对路径。不读源码、不执行任何包代码。
 * 客户端半的导出（`exports["./client"]`）与 `bin` 一律不看：它们是浏览器侧产物，
 * 扫进来会把前端 bundle 当成 host 注册。
 * @module dsh-plugin-console/host/package-entry
 */

import path from 'node:path'
import { isFile, readJsonFile, statFile } from './fs.js'

/** 宿主代码的扩展名白名单；与源码扫描的读取口径是同一份，改这里就够。 */
export const SOURCE_EXTENSIONS = ['.js', '.mjs', '.cjs']

/** 清单体积上限：正常 package.json 远小于它，异常大的直接不读。 */
const MANIFEST_LIMIT = 512 * 1024

/** 条件导出的取值顺序：Node 先看 `node`，再看 import / require，最后 default。 */
const CONDITION_ORDER = ['node', 'import', 'require', 'default']

/** 没有清单、也推导不出入口时的返回值。 */
const EMPTY = { entries: [], roots: [], clientFiles: [], stamp: 'none', manifest: false }

/** 包目录 → 入口结果。 */
const CACHE = new Map()

/** 还没被告知部署规模时的容量：与旧行为一致。 */
const CACHE_DEFAULT_LIMIT = 64

/** 自适应容量的下限（与源码扫描缓存同一口径）。 */
const CACHE_MIN_LIMIT = 32

/** 自适应容量：部署包数 × 1.5（与源码扫描缓存同一口径）。 */
const CACHE_MARGIN = 1.5

/** 上限：这个缓存每条只有入口路径与戳，但也不该无界。 */
const CACHE_MAX_LIMIT = 512

let cacheLimit = CACHE_DEFAULT_LIMIT

/**
 * 告诉入口缓存「这个部署有多少个包」。
 *
 * 与 `source-scan` 的缓存同理：容量小于包数时，一次全量采集会把自己开头读过
 * 的清单挤掉，下一轮每个包都要重读 package.json。采集方在遍历 Loader 行之前调用。
 * @param {number} packageCount - 这次采集涉及的包数。
 * @returns {void}
 */
export function noteEntryDemand(packageCount) {
  const count = Number.isFinite(packageCount) && packageCount > 0 ? packageCount : 0
  const next = Math.min(CACHE_MAX_LIMIT, Math.max(CACHE_MIN_LIMIT, Math.ceil(count * CACHE_MARGIN)))
  if (next === cacheLimit) return
  cacheLimit = next
  while (CACHE.size > cacheLimit) CACHE.delete(CACHE.keys().next().value)
}

/**
 * 入口缓存的当前状态，供自检与诊断读取。
 * @returns {{size: number, limit: number, roots: string[]}} 按 LRU 顺序（最久未用在前）。
 */
export function entryCacheState() {
  return { size: CACHE.size, limit: cacheLimit, roots: [...CACHE.keys()] }
}

/**
 * 清空入口缓存（「立即刷新」用）：与源码扫描缓存一起清，包清单被改动（含新增
 * 导出）时下一次读取会重新解析。
 * @returns {number} 清掉的条目数。
 */
export function clearEntryCache() {
  const cleared = CACHE.size
  CACHE.clear()
  return cleared
}

/** 写入并标记为最近使用：Map 的迭代顺序就是 LRU 顺序。 */
function touchCache(root, value) {
  CACHE.delete(root)
  CACHE.set(root, value)
  while (CACHE.size > cacheLimit) CACHE.delete(CACHE.keys().next().value)
}

/**
 * 收集 `exports` 一项里的字符串叶子，按条件优先级展开。
 *
 * 只认 {@link CONDITION_ORDER} 里的键：`types` 指向 `*.d.ts`，`browser` 指向
 * 浏览器构建，两者都不是宿主入口。
 * @param {unknown} value - `exports` 里的一项。
 * @param {string[]} out - 收集数组。
 * @returns {string[]} 入口路径（清单里的写法）。
 */
function exportLeaves(value, out = []) {
  if (typeof value === 'string') {
    out.push(value)
    return out
  }
  if (Array.isArray(value)) {
    for (const item of value) exportLeaves(item, out)
    return out
  }
  if (value === null || typeof value !== 'object') return out
  for (const key of CONDITION_ORDER) {
    if (key in value) exportLeaves(value[key], out)
  }
  return out
}

/**
 * 清单里声明的宿主入口候选（保持优先级顺序）。
 * @param {unknown} manifest - 解析后的 package.json。
 * @returns {string[]} 入口路径。
 */
function declaredEntries(manifest) {
  if (manifest === null || typeof manifest !== 'object') return []
  const specs = []
  const exportsField = manifest.exports
  if (typeof exportsField === 'string') {
    // 旧写法：`exports` 直接是入口路径。
    specs.push(exportsField)
  } else if (exportsField !== null && typeof exportsField === 'object') {
    const keys = Object.keys(exportsField)
    if ('.' in exportsField) {
      exportLeaves(exportsField['.'], specs)
    } else if (!keys.some((key) => key.startsWith('.'))) {
      // 条件表形式：键本身就是 import / require / default 这类条件名。
      exportLeaves(exportsField, specs)
    }
  }
  if (typeof manifest.main === 'string') specs.push(manifest.main)
  return specs
}

/**
 * 把清单里写的入口解析成包内绝对文件路径。
 *
 * 不接受绝对路径、`..` 与 URL；扩展名不在白名单内的（例如 `src/index.ts`、
 * `dist/index.d.ts`）直接跳过，交给目录兜底。目录式入口（`dsh`）按
 * `index.js/mjs/cjs` 补全。
 * @param {string} root - 包目录（绝对路径）。
 * @param {string} spec - 清单里写的入口路径。
 * @returns {Promise<string | undefined>} 绝对路径。
 */
async function resolveEntryFile(root, spec) {
  if (typeof spec !== 'string') return undefined
  const relative = spec.replace(/\\/g, '/').replace(/^\.\//, '')
  if (relative.length === 0 || relative.startsWith('/') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(relative)) return undefined
  if (relative.split('/').includes('..')) return undefined

  const base = path.resolve(root, relative)
  const candidates = []
  if (SOURCE_EXTENSIONS.some((ext) => base.endsWith(ext))) {
    candidates.push(base)
  } else {
    for (const ext of SOURCE_EXTENSIONS) candidates.push(base + ext)
    for (const ext of SOURCE_EXTENSIONS) candidates.push(path.join(base, `index${ext}`))
  }
  for (const candidate of candidates) {
    if (!SOURCE_EXTENSIONS.some((ext) => candidate.endsWith(ext))) continue
    if (await isFile(candidate)) return candidate
  }
  return undefined
}

/**
 * 清单里声明的客户端半入口候选。
 *
 * 只认 `exports["./client*"]`：`client` 是 DSH 的约定键，指向浏览器侧产物。
 * 这些文件不进扫描——前端 bundle 里的 `fetch(...)` 与 path 字面量会被当成宿主证据。
 * @param {unknown} manifest - 解析后的 package.json。
 * @returns {string[]} 入口路径。
 */
function declaredClientEntries(manifest) {
  if (manifest === null || typeof manifest !== 'object') return []
  const exportsField = manifest.exports
  if (exportsField === null || typeof exportsField !== 'object') return []
  const specs = []
  for (const key of Object.keys(exportsField)) {
    if (!/^\.\/client(\/|$)/.test(key)) continue
    exportLeaves(exportsField[key], specs)
  }
  return specs
}

/**
 * 读一个包的宿主入口。
 *
 * 结果按清单的 mtime + size 缓存：清单没变就不必重新解析路径，但**文件本身是否
 * 变化**由源码扫描的缓存负责，两者分工不同。容量同样按部署包数自适应
 * （`noteEntryDemand`），命中即移到队尾（真 LRU）。
 * @param {string} packageDir - 包目录。
 * @returns {Promise<{entries: string[], roots: string[], clientFiles: string[], stamp: string, manifest: boolean}>}
 *   `entries` 是入口文件绝对路径，`roots` 是这些文件所在目录（小目录会整目录读），
 *   `clientFiles` 是客户端半入口（扫描时跳过），`stamp` 用于缓存判定，
 *   `manifest` 说明清单本身读没读到。
 */
export async function readPackageEntry(packageDir) {
  if (typeof packageDir !== 'string' || packageDir.length === 0) return EMPTY
  const root = path.resolve(packageDir)
  const manifestPath = path.join(root, 'package.json')
  const stat = await statFile(manifestPath)
  const readable = stat !== null && stat.size <= MANIFEST_LIMIT
  const stamp = `${stat?.mtimeMs ?? 0}:${stat?.size ?? 0}`

  const cached = CACHE.get(root)
  if (cached !== undefined && cached.stamp === stamp) {
    // 真 LRU：命中也要移到队尾，否则一次全量遍历会把刚用过的条目当最旧的挤掉。
    touchCache(root, cached)
    return cached.value
  }

  const manifest = readable ? await readJsonFile(manifestPath) : null
  const entries = []
  for (const spec of declaredEntries(manifest)) {
    const file = await resolveEntryFile(root, spec)
    if (file !== undefined && !entries.includes(file)) entries.push(file)
  }
  const clientFiles = []
  for (const spec of declaredClientEntries(manifest)) {
    const file = await resolveEntryFile(root, spec)
    if (file !== undefined && !clientFiles.includes(file)) clientFiles.push(file)
  }
  const value = {
    entries,
    roots: [...new Set(entries.map((file) => path.dirname(file)))],
    clientFiles,
    stamp,
    manifest: manifest !== null,
  }

  touchCache(root, { stamp, value })
  return value
}

/**
 * 从一个包目录推到「放包的根」（`node_modules` 或任何同类目录）。
 *
 * 不能只去掉最后一段：`@scope/pkg` 去掉最后一段只剩 `@scope`，再拼裸包名会丢
 * scope。模式声明里的模块没有自己的包目录，只能靠这个根再按完整模块名拼。
 * @param {string} packageDir - 任一已安装包的目录。
 * @returns {string} 放包的根目录。
 */
export function moduleRootOf(packageDir) {
  if (typeof packageDir !== 'string' || packageDir.length === 0) return packageDir
  // 反斜杠换成斜杠只是为了让标记搜索与定界不依赖平台；两者等长，偏移可以直接用。
  const normalized = packageDir.replace(/\\/g, '/')
  const marker = normalized.lastIndexOf('/node_modules/')
  if (marker >= 0) return packageDir.slice(0, marker + '/node_modules'.length)
  return packageDir.replace(/[\\/][^\\/]*$/, '')
}
