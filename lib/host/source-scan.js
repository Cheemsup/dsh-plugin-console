/**
 * 从包的源码里静态提取它注册了什么。
 *
 * 为什么必须静态扫：`tools.register(definition)` 只把 `definition` 存进注册表，
 * `systemPrompt.section({name})` 也只把对象存进 `NamedEntries`——两者都不保留
 * 「谁注册的」。唯一可靠的归属信息是 `fiber.getEffects()` 的 label，而它只有
 * `tools.register()` 这种不带名字的通用文案。
 *
 * 分工：
 *   - `source-files.js` 决定读哪些文件（入口可达 + 约定目录 + 上限）；
 *   - `source-scan-lex.js` 是词法层（平衡括号、常量求值）；
 *   - `source-scan-patterns.js` 认注册形状（含别名与工厂）；
 *   - 这里只做编排、去重、缓存与对外形状。
 *
 * 结果是**源码级**事实，不是运行时推断：名字确实写在代码里，只是运行时的注册表
 * 把它丢掉了。扫不到就写 `dynamic`（名字在运行时生成）或留空，不硬凑。
 *
 * 结果按「包目录 + 入口清单 stat + 文件 stat」缓存：快照每次都会重扫，但包没变
 * 就不重新读盘。容量按部署包数自适应（`noteScanDemand`，包数 × 1.5），命中即移到
 * 队尾（真 LRU）——容量小于包数时，一轮采集会把自己开头扫过的包挤掉，下一轮全部
 * 冷扫。`scope` 说明这次扫了哪儿、读完没有，随结果一起下发。
 * @module dsh-plugin-console/host/source-scan
 */

import { createHash } from 'node:crypto'
import path from 'node:path'

import { statFile } from './fs.js'
import { scanNetworkSites } from './network-scan.js'
import { readPackageEntry } from './package-entry.js'
import { collectSourceFiles } from './source-files.js'
import { extractConstants } from './source-scan-lex.js'
import { buildScanContext, promptSites, registrationsInFile } from './source-scan-patterns.js'

/** 名字类字段；`sites` 里的段落/上下文/变量也归到这三项。 */
const NAME_FIELDS = [
  'tools', 'sections', 'contexts', 'variables', 'runtimeSkills', 'commands',
  'llmProviders', 'webSearch', 'webFetch', 'routePaths', 'mcpServers',
]

/** 「其它注册」的证据分组；插件详情与能力面按这五组展示。 */
const EVIDENCE_FIELDS = ['services', 'events', 'slots', 'locales', 'requestHooks', 'globalPatches']

/** 空扫描范围；`source-files.js` 的同名常量是它的来源，这里只给兜底值。 */
const EMPTY_SCOPE = {
  entry: undefined,
  entries: [],
  roots: [],
  mode: 'none',
  filesRead: 0,
  filesTotal: 0,
  fallback: false,
  walkedLib: false,
  skippedClient: 0,
  truncated: { files: false, bytes: false, time: false, file: false },
}

/** 空结果；包目录缺失或读不到源码时返回它。 */
function emptyResult(scope = EMPTY_SCOPE) {
  return {
    ...Object.fromEntries(NAME_FIELDS.map((field) => [field, []])),
    networkSites: [],
    sites: [],
    /**
     * 工具名 → 源码里的定义（description / parameters）。
     *
     * 只有运行时未注册的工具才需要它：运行时那一份 schema 由注册表提供，
     * 这份是源码静态提取的兜底，可能不完整（`partial`）。
     */
    toolDefinitions: {},
    /** 字段 → 名字 → 解析方式；只记非 literal 的（constant / 默认值分支）。 */
    confidence: {},
    /** 字段 → 解析不了的注册站点：名字在运行时生成。 */
    dynamic: {},
    evidence: Object.fromEntries(EVIDENCE_FIELDS.map((field) => [field, []])),
    /**
     * 扫描到的源码内容指纹：相对路径 + 正文的 sha1。
     *
     * AI 结论靠它判断「这条结论写完之后，插件代码有没有改过」——包版本对本机
     * 开发的插件常年不变，只有内容指纹才认得出改动。它只覆盖扫描读到的文件
     * （入口闭包 / `lib` 目录，见 `source-files.js`），不是整包哈希，所以它是
     * 「可能已过期」的信号，而不是精确的「某一行变过」。
     */
    contentStamp: '',
    scope,
  }
}

const CACHE = new Map()

/** 还没被告知部署规模时的容量：与旧行为一致。 */
const CACHE_DEFAULT_LIMIT = 128

/** 自适应容量的下限：小部署也不必为了省内存把缓存压到个位数。 */
const CACHE_MIN_LIMIT = 32

/** 自适应容量：部署包数 × 1.5，给模式专属模块与按需读取留出余量。 */
const CACHE_MARGIN = 1.5

/** 上限：按需扫描（例如源码片段路由）不应把内存吃穿。 */
const CACHE_MAX_LIMIT = 1024

let cacheLimit = CACHE_DEFAULT_LIMIT

/**
 * 告诉扫描缓存「这个部署有多少个包」。
 *
 * 容量必须 ≥ 部署包数，否则一次全量采集会把自己开头扫过的包挤掉，下一轮全部
 * 冷扫（FIFO + 容量不足造成的轮换抖动）。采集方在遍历 Loader 行之前调用一次；
 * 收缩时按 LRU 顺序就地淘汰。
 * @param {number} packageCount - 这次采集涉及的包数（通常等于 Loader 行数）。
 * @returns {void}
 */
export function noteScanDemand(packageCount) {
  const count = Number.isFinite(packageCount) && packageCount > 0 ? packageCount : 0
  const next = Math.min(CACHE_MAX_LIMIT, Math.max(CACHE_MIN_LIMIT, Math.ceil(count * CACHE_MARGIN)))
  if (next === cacheLimit) return
  cacheLimit = next
  trimCache()
}

/**
 * 扫描缓存的当前状态，供自检与诊断读取。
 * @returns {{size: number, limit: number, roots: string[]}} 按 LRU 顺序（最久未用在前）。
 */
export function scanCacheState() {
  return { size: CACHE.size, limit: cacheLimit, roots: [...CACHE.keys()] }
}

/**
 * 清空扫描缓存（「立即刷新」用）。
 *
 * 常规失效靠文件戳：文件变了下一次就会重扫。但**新增**的文件不在旧的文件清单里，
 * 戳校验发现不了；用户刚装好插件、刚改动包内新增文件时，需要这条显式清空。
 * @returns {number} 清掉的条目数。
 */
export function clearScanCache() {
  const cleared = CACHE.size
  CACHE.clear()
  return cleared
}

/** 按容量淘汰最久未用的条目。 */
function trimCache() {
  while (CACHE.size > cacheLimit) CACHE.delete(CACHE.keys().next().value)
}

/** 写入并标记为最近使用：Map 的迭代顺序就是 LRU 顺序。 */
function touchCache(root, value) {
  CACHE.delete(root)
  CACHE.set(root, value)
  trimCache()
}

/**
 * @param {string} packageDir - 包的根目录。
 * @returns {Promise<object>} `names + networkSites + sites + confidence + dynamic + evidence + scope`。
 */
export async function scanPackageRegistrations(packageDir) {
  if (typeof packageDir !== 'string' || packageDir.length === 0) return emptyResult()
  const root = path.resolve(packageDir)
  const entry = await readPackageEntry(root)

  const cached = CACHE.get(root)
  if (cached !== undefined && cached.entryStamp === entry.stamp) {
    const stamp = await stampOf(cached.files)
    if (cached.stamp === stamp) {
      // 真 LRU：命中也要移到队尾，否则一次全量遍历会把刚用过的条目当最旧的挤掉。
      touchCache(root, cached)
      return cached.result
    }
  }

  const { parts, files, scope } = await collectSourceFiles(root, entry)
  if (parts.length === 0) {
    // 不缓存空结果：包可能只是还没装完，下一次快照就该重试。
    return emptyResult(scope)
  }

  let text = ''
  for (const part of parts) text += '\n' + part.text
  // 内容指纹按「相对路径 + 正文」计算，路径也进哈希：改名 / 挪文件与改内容同等看待。
  // 先按相对路径排序：目录遍历顺序不保证稳定，顺序一变指纹就会变，同一份代码会被
  // 误判成改过。正文拼接顺序保持原样，扫描结果本身不受影响。
  const digest = createHash('sha1')
  const stamped = parts
    .map((part) => [path.relative(root, part.file).split(path.sep).join('/'), part.text])
    .sort((left, right) => left[0].localeCompare(right[0]))
  for (const [relative, body] of stamped) {
    digest.update(relative)
    digest.update('\0')
    digest.update(body)
    digest.update('\0')
  }
  const lex = extractConstants(text)
  const context = buildScanContext(text, lex)

  const result = emptyResult(scope)
  result.contentStamp = digest.digest('hex')
  const names = new Map(NAME_FIELDS.map((field) => [field, new Set()]))
  const seenSite = new Set()
  const seenDynamic = new Set()
  const seenEvidence = new Map(EVIDENCE_FIELDS.map((field) => [field, new Set()]))

  const record = (item) => {
    const bucket = names.get(item.field)
    if (bucket === undefined || bucket.has(item.name)) return
    bucket.add(item.name)
    if (item.confidence === 'constant' || item.conditional === true) {
      const confidences = result.confidence[item.field] ?? {}
      confidences[item.name] = item.conditional === true ? 'conditional' : item.confidence
      result.confidence[item.field] = confidences
    }
  }

  /** 记一条「名字在运行时生成」的注册站点；同一位置只记一次。 */
  const recordDynamic = (item) => {
    const key = `${item.field}|${item.file}|${item.line}|${item.expression}`
    if (seenDynamic.has(key)) return
    seenDynamic.add(key)
    const list = result.dynamic[item.field] ?? []
    list.push({ file: item.file, line: item.line, expression: item.expression })
    result.dynamic[item.field] = list
  }

  for (const part of parts) {
    const relative = path.relative(root, part.file).split(path.sep).join('/')

    // 注册点必须逐文件收集：`file` 与 `line` 是给界面定位用的。
    const prompt = { sites: [], dynamic: [] }
    promptSites(relative, part.text, context, prompt)
    for (const site of prompt.sites) {
      const key = `${site.kind}|${site.name}|${site.file}|${site.line}`
      if (seenSite.has(key)) continue
      seenSite.add(key)
      result.sites.push(site)
      record({ field: `${site.kind}s`, name: site.name, confidence: site.confidence, conditional: site.conditional })
    }
    for (const item of prompt.dynamic) recordDynamic(item)

    const local = registrationsInFile(relative, part.text, context)
    for (const item of local.found) {
      // `sections` / `contexts` 的站点名已经在上面记过；这里只收非 prompt 字段。
      if (item.field === 'sections' || item.field === 'contexts') continue
      record(item)
      // 同一个名字在多处注册时合并：先到的那份可能只是别名（没有文件位置），
      // 后到的直接字面量能补上位置与缺失字段。内容以先到的为准，不互相覆盖。
      if (item.field === 'tools' && item.definition !== undefined) {
        const existing = result.toolDefinitions[item.name]
        if (existing === undefined) {
          result.toolDefinitions[item.name] = item.definition
        } else {
          if (existing.file === undefined && item.definition.file !== undefined) {
            existing.file = item.definition.file
            existing.line = item.definition.line
          }
          if (existing.description === undefined && item.definition.description !== undefined) {
            existing.description = item.definition.description
            if (item.definition.descriptionTruncated === true) existing.descriptionTruncated = true
          }
          if (existing.parameters === undefined && item.definition.parameters !== undefined) {
            existing.parameters = item.definition.parameters
          }
          if (item.definition.parametersPartial === true) existing.parametersPartial = true
          if (item.definition.partial === true) existing.partial = true
        }
      }
    }
    for (const item of local.dynamic) recordDynamic(item)
    for (const field of EVIDENCE_FIELDS) {
      for (const item of local.evidence[field] ?? []) {
        const key = `${item.file}|${item.line}|${item.name ?? ''}|${item.expression}`
        const bucket = seenEvidence.get(field)
        if (bucket.has(key)) continue
        bucket.add(key)
        result.evidence[field].push(item)
      }
    }
    // 网络调用点与 prompt 站点分开收集：前者用于「这个包会不会联网」的静态证据，
    // 不参与「这个名字能否预演」的判定。插件详情要能看全，两处都不再按条数截断。
    for (const site of scanNetworkSites(relative, part.text, lex.constants)) {
      result.networkSites.push(site)
    }
  }

  for (const [field, bucket] of names) result[field] = [...bucket]

  touchCache(root, { stamp: await stampOf(files), entryStamp: entry.stamp, files, result })
  return result
}

/**
 * 扫描结果里是否有任何可展示的贡献。
 *
 * 模式专属模块没有 Loader 行，插件页只给「确实登记了东西」的模块补合成条目；
 * 能力面的归属索引必须用同一个判定，否则会出现「能力面能跳到插件页、插件页却
 * 没有这一行」。动态注册与「其它注册」也算贡献：它们同样是这个包做的事，
 * 只是名字/类别不在五类能力里。
 * @param {object | undefined} registrations - `scanPackageRegistrations()` 的结果。
 * @returns {boolean} 是否有贡献。
 */
export function hasContributions(registrations) {
  if (registrations === undefined || registrations === null) return false
  if (NAME_FIELDS.some((field) => Array.isArray(registrations[field]) && registrations[field].length > 0)) return true
  if (Array.isArray(registrations.networkSites) && registrations.networkSites.length > 0) return true
  if (EVIDENCE_FIELDS.some((field) => (registrations.evidence?.[field] ?? []).length > 0)) return true
  return Object.values(registrations.dynamic ?? {}).some((list) => Array.isArray(list) && list.length > 0)
}

/**
 * 取某个名字的注册站点；界面与片段路由共用同一套匹配规则。
 *
 * `name` 可能是源码里的模板名，也可能是展开后的真实名字；两者都接受。
 * @param {{sites?: Array<object>}} registrations - `scanPackageRegistrations()` 的结果。
 * @param {'section' | 'context' | 'variable'} kind - 站点种类。
 * @param {string} name - 源码名或解析后的名字。
 * @returns {Array<object>} 命中的站点。
 */
export function registrationSitesOf(registrations, kind, name) {
  return (registrations?.sites ?? []).filter((site) => (
    site.kind === kind && (site.name === name || site.resolvedName === name)
  ))
}

/** 文件列表的轻量指纹：路径 + mtime + size。 */
async function stampOf(files) {
  const parts = []
  for (const file of files) {
    const stat = await statFile(file)
    parts.push(`${file}:${stat?.mtimeMs ?? 0}:${stat?.size ?? 0}`)
  }
  return parts.join('|')
}
