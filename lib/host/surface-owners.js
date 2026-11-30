/**
 * 能力面的归属索引：把运行时名字接回 Loader 行。
 *
 * 技能、命令、provider 的运行时列表都只带名字，不带「谁注册的」。这里按
 * 同一套顺序解析：
 *   1. runtime 字段本身是包名/包名后缀（provider、definitionId）；
 *   2. 源码扫描得到的注册名；
 *   3. 都匹配不到时返回空 owners，并给出原因，不硬凑近似结果。
 *
 * 行身份与 `entries.js` 保持一致：`include:` 前缀去掉后才是组合行 id；
 * 包目录来自 `pluginPackages.packageOf()`，扫描结果由 `source-scan` 自己缓存。
 * @module dsh-plugin-console/host/surface-owners
 */

import { cacheRevision } from './cache.js'
import { UNOWNED_REASON } from './constants.js'
import { readEffects } from './fiber.js'
import { moduleRootOf, noteEntryDemand } from './package-entry.js'
import { hasContributions, noteScanDemand, scanPackageRegistrations } from './source-scan.js'

/**
 * 一次索引构建的最长复用时间。
 *
 * 包内文件改动没有事件可听，靠年龄兜底；Loader 结构变化由版本计数立刻作废。
 */
const INDEX_TTL_MS = 30_000

/** ctx → { at, revision, promise }。同一份 ctx 的索引只建一次；路由是懒取的，不会互相拖住。 */
const INDEX = new WeakMap()

/**
 * 取模块名的裸名：去掉 scope 后按 `/` 切最后一段。
 * @param {string} moduleName - Loader 的模块名。
 * @returns {string} 裸名。
 */
function bareModule(moduleName) {
  return String(moduleName ?? '').replace(/^@[^/]+\//, '').split(/[\\/]/).pop() ?? ''
}

/**
 * provider / 包名后缀是否指向这个模块。
 *
 * DSH 的 provider 习惯用包名去掉 `dsh-` 前缀后的短名（`skill-filesystem`），
 * 所以同时接受完整裸名、`-` 后缀与 scope 全名。
 * @param {string} moduleName - Loader 的模块名。
 * @param {string} provider - 运行时给出的 provider / 包标识。
 * @returns {boolean} 是否匹配。
 */
export function moduleMatchesProvider(moduleName, provider) {
  if (typeof moduleName !== 'string' || typeof provider !== 'string' || provider.length === 0) return false
  const bare = bareModule(moduleName)
  if (bare === provider) return true
  if (bare.endsWith('-' + provider)) return true
  if (moduleName === provider || moduleName.startsWith(provider + '/')) return true
  return false
}

/**
 * 构建一份轻量索引：Loader 行 + 包目录 + 源码扫描结果。
 * @param {object} ctx - host 插件上下文。
 * @returns {Promise<Array<object>>} 行。
 */
async function buildIndex(ctx) {
  const packages = ctx.get('pluginPackages')
  const rows = []
  let entries = []
  try {
    entries = [...(ctx.loader?.entries?.() ?? [])]
  } catch {
    entries = []
  }

  for (const entry of entries) {
    const moduleName = entry?.options?.name
    if (typeof moduleName !== 'string' || moduleName.length === 0) continue
    const base = entry.parent?.tree?.ctx?.baseUrl
    let pkg
    try {
      pkg = base === undefined || packages === undefined ? undefined : packages.packageOf(moduleName, base)
    } catch {
      pkg = undefined
    }
    rows.push({
      entryId: typeof entry.id === 'string' ? entry.id : String(entry.id ?? ''),
      rowId: String(entry.id ?? '').replace(/^include:/, ''),
      moduleName,
      packageDir: typeof pkg?.dir === 'string' ? pkg.dir : undefined,
      mcpServerName: typeof entry?.options?.config?.serverName === 'string' ? entry.options.config.serverName : undefined,
      // 启用状态与「是否声明了 MCP 桥接」一起决定它该不该出现在运行时列表里：
      // 停用的 mcp-client 行仍然声明了 serverName，但不会出现在 `mcpManager.list()`。
      enabled: entry?.disabled === undefined ? true : !entry.disabled,
      effects: readEffects(entry?.fiber),
      registrations: undefined,
    })
  }

  // 扫描放在构建阶段一次做完；`scanPackageRegistrations` 自己按包目录 stat 缓存，
  // 这里不再叠一层，避免插件热重载后读到旧结果。
  // 容量按这次的行数自适应：否则一轮遍历会把开头扫过的包挤出缓存，下一轮全部冷扫。
  noteEntryDemand(rows.length)
  noteScanDemand(rows.length)
  for (const row of rows) {
    row.registrations = await scanPackageRegistrations(row.packageDir)
  }

  // 只出现在模式声明里、没有自己 Loader 行的模块：插件页有合成条目，能力面也必须
  // 能把条目接回同一个 rowId（合成条目的 rowId 就是模块名）。包根目录的推法与
  // `attribution.js` 的 `scanModeOnlyModules` 一致；推不出来就只留名字匹配。
  const presets = ctx.get('agentPresets')
  if (presets !== undefined && typeof presets.compositionInventory === 'function') {
    let inventory = []
    try {
      inventory = await presets.compositionInventory()
    } catch {
      inventory = []
    }
    const known = new Set(rows.map((row) => row.moduleName))
    const sampleDir = rows.find((row) => typeof row.packageDir === 'string')?.packageDir
    const packageRoot = typeof sampleDir === 'string' ? moduleRootOf(sampleDir) : undefined
    for (const mode of Array.isArray(inventory) ? inventory : []) {
      for (const modeRow of mode?.rows ?? []) {
        const moduleName = modeRow?.moduleName
        if (typeof moduleName !== 'string' || moduleName.length === 0 || known.has(moduleName)) continue
        known.add(moduleName)
        // 按完整模块名拼：`@scope/pkg` 只取末段会丢掉 scope。
        const dir = packageRoot === undefined ? undefined : packageRoot + '/' + moduleName
        const registrations = await scanPackageRegistrations(dir)
        // 与插件页的合成条件一致：没有任何可展示贡献的模式模块不补行，能力面
        // 也不会把条目录到它名下，避免出现「跳过去没有这一行」。
        if (!hasContributions(registrations)) continue
        rows.push({
          entryId: `mode:${moduleName}`,
          rowId: moduleName,
          moduleName,
          packageDir: dir,
          effects: [],
          registrations,
        })
      }
    }
  }

  return rows
}

/**
 * 读取归属索引。
 *
 * 复用条件有两道，取更严的那个：
 *   1. **版本计数**：Loader 结构变化、清缓存路由都会 `bumpCacheRevision()`，
 *      索引立刻作废——否则聚合结果重算完了，归属却还带着上一版索引的结论，
 *      页面上会出现「同一份快照、两套归属」的矛盾；
 *   2. **30 秒新鲜期**：包内文件改动没有事件可听，靠年龄兜底重新扫描。
 *
 * 构建失败不进缓存：否则一次瞬时失败会让接下来 30 秒的所有条目都显示「未归属」。
 * @param {object} ctx - host 插件上下文。
 * @returns {Promise<Array<object>>} 行。
 */
export function readSurfaceOwnerIndex(ctx) {
  const revision = cacheRevision()
  const cached = INDEX.get(ctx)
  if (cached !== undefined && cached.revision === revision && Date.now() - cached.at < INDEX_TTL_MS) {
    return cached.promise
  }
  const created = { at: Date.now(), revision, promise: undefined }
  created.promise = buildIndex(ctx).catch(() => {
    // 只清掉自己这一条：并发时可能有更新的一代已经顶上来了。
    if (INDEX.get(ctx) === created) INDEX.delete(ctx)
    return []
  })
  INDEX.set(ctx, created)
  return created.promise
}

/**
 * 一条 provider 的归属（LLM / web 搜索 / web 抓取）。
 * @param {string} id - provider id。
 * @param {Array<object>} rows - 归属索引。
 * @param {'llmProviders' | 'webSearch' | 'webFetch'} field - 源码扫描里的字段。
 * @returns {{owners: string[], via: string, ownerReason?: string}} 归属。
 */
export function ownersForProvider(id, rows, field) {
  const scanned = uniqueOwners(rows
    .filter((row) => (row.registrations?.[field] ?? []).includes(id))
    .map((row) => row.rowId))
  if (scanned.length > 0) return { owners: scanned, via: 'scan' }
  const byModule = uniqueOwners(rows
    .filter((row) => moduleMatchesProvider(row.moduleName, id))
    .map((row) => row.rowId))
  if (byModule.length > 0) return { owners: byModule, via: 'provider' }
  return {
    owners: [],
    via: 'none',
    ownerReason: UNOWNED_REASON,
  }
}

/**
 * 一个 MCP server 的归属：配置键或注册名都落在某一行上。
 * @param {string} name - server 名。
 * @param {Array<object>} rows - 归属索引。
 * @returns {{owners: string[], via: string, ownerReason?: string}} 归属。
 */
export function ownersForMcpServer(name, rows) {
  const configured = uniqueOwners(rows
    .filter((row) => row.mcpServerName === name)
    .map((row) => row.rowId))
  if (configured.length > 0) return { owners: configured, via: 'config' }
  const scanned = uniqueOwners(rows
    .filter((row) => (row.registrations?.mcpServers ?? []).includes(name))
    .map((row) => row.rowId))
  if (scanned.length > 0) return { owners: scanned, via: 'scan' }
  return { owners: [], via: 'none', ownerReason: UNOWNED_REASON }
}

/**
 * 一条命令的归属。
 *
 * `definitionId` 是一等事实（首方命令都写成包全名）；没有时退回源码扫描的
 * `commands` 名字表。两者都没有就是未归属。
 * @param {object} command - `commands.list()` 的一行。
 * @param {Array<object>} rows - 归属索引。
 * @returns {{owners: string[], via: string, ownerReason?: string}} 归属。
 */
export function ownersForCommand(command, rows) {
  const definitionId = typeof command?.definitionId === 'string' ? command.definitionId : ''
  if (definitionId.length > 0) {
    const matched = uniqueOwners(rows
      .filter((row) => row.moduleName === definitionId || moduleMatchesProvider(row.moduleName, definitionId))
      .map((row) => row.rowId))
    if (matched.length > 0) return { owners: matched, via: 'definitionId' }
  }

  const name = typeof command?.name === 'string' ? command.name : ''
  const scanned = uniqueOwners(rows
    .filter((row) => (row.registrations?.commands ?? []).includes(name))
    .map((row) => row.rowId))
  if (scanned.length > 0) return { owners: scanned, via: 'scan' }

  return {
    owners: [],
    via: 'none',
    ownerReason: UNOWNED_REASON,
  }
}

/**
 * 从一个名字的所有者里取出去重后的行 id。
 * @param {Iterable<string>} ids - 行 id。
 * @returns {string[]} 去重后的行 id。
 */
function uniqueOwners(ids) {
  return [...new Set([...ids].filter((id) => typeof id === 'string' && id.length > 0))]
}

/**
 * 一条 skill 的归属。
 *
 * provider 是运行时字段，优先；`runtime` provider 或匹配不到时再按源码扫描的
 * `runtimeSkills` 找。两边都没有就是未归属，并写明原因。
 * @param {object} skill - `ctx.skills.snapshot()` 的一行。
 * @param {Array<object>} rows - 归属索引。
 * @returns {{owners: string[], via: string, ownerReason?: string}} 归属。
 */
export function ownersForSkill(skill, rows) {
  const provider = typeof skill?.provider === 'string' ? skill.provider : ''
  if (provider.length > 0 && provider !== 'runtime') {
    const matched = uniqueOwners(rows
      .filter((row) => moduleMatchesProvider(row.moduleName, provider))
      .map((row) => row.rowId))
    if (matched.length > 0) return { owners: matched, via: 'provider' }
  }

  const name = typeof skill?.name === 'string' ? skill.name : ''
  const scanned = uniqueOwners(rows
    .filter((row) => (row.registrations?.runtimeSkills ?? []).includes(name))
    .map((row) => row.rowId))
  if (scanned.length > 0) return { owners: scanned, via: 'scan' }

  return { owners: [], via: 'none', ownerReason: UNOWNED_REASON }
}
