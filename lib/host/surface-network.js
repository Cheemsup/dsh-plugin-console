/**
 * 能力面 · 网络能力与连接：provider 注册表、MCP 状态、入站路由声明、源码调用点。
 *
 * 这是「能力与连接」视图，不是请求流水：宿主没有逐请求记录，本插件也不拦截
 * fetch。四组数据全部来自公开面：
 *   - `ctx.llm.listProviders()` / `ctx.web.listProviders()`：网络 provider 的 id；
 *   - `ctx.mcpManager.list()`：MCP server 的配置与连接状态；
 *   - fiber 的 effect label（`... Fetch route`）与源码里的 `path` 字面量：入站路由；
 *   - 包源码的导入绑定 + 调用形状：fetch / axios / node:http / WebSocket / 配置键。
 *
 * 不返回 endpoint、headers、env、args：它们是配置值，可能含凭据。源码调用点的
 * `target` 只保留去掉凭据与查询串的字面量。单项服务失败只让那一组降级，不影响其余。
 * @module dsh-plugin-console/host/surface-network
 */

import { aggregateFingerprint, cachedAggregate } from './cache.js'
import { ownersForMcpServer, ownersForProvider, readSurfaceOwnerIndex } from './surface-owners.js'

/**
 * 从 label 里认出路由。
 *
 * 两种形态：
 *   - `…: /path Fetch route` / `…: /path route`：web 服务的注册副作用；
 *   - `前缀: /path`：有些插件（如 dsh-mobile-plugin）在注册时把路由前缀写进 label，
 *     没有 `route` 后缀。只认「整条 label 就是一个前缀 + 路径」的形态，避免把
 *     `凭据: /x` 这类说明文字误当路由。
 */
const ROUTE_LABEL = /[:\s](\/[^\s]+)\s+(?:Fetch\s+)?route$/i
const ROUTE_LABEL_BARE = /^[^\s:][^:]*:\s*(\/[\w.\-/{}:]*)$/

/**
 * 把 effect 树摊平成 label 列表。
 * @param {Array<object>} effects - `readEffects()` 的结果。
 * @param {string[]} out - 收集数组。
 * @returns {string[]} label 列表。
 */
function flattenLabels(effects, out = []) {
  for (const effect of effects ?? []) {
    // `readEffects()` 把子级压平成字符串；顶层才是 `{ label, children }`。
    if (typeof effect === 'string') {
      out.push(effect)
      continue
    }
    if (typeof effect?.label === 'string') out.push(effect.label)
    flattenLabels(effect?.children, out)
  }
  return out
}

/**
 * 从 label 里取路由路径。
 * @param {string} label - effect label。
 * @returns {string | undefined} 路径。
 */
function routeOfLabel(label) {
  const match = ROUTE_LABEL.exec(label)
  if (match !== null) return match[1]
  const bare = ROUTE_LABEL_BARE.exec(label)
  return bare?.[1]
}

/**
 * MCP 状态只保留可读、可序列化的字段。
 * @param {object | undefined} status - manager 给出的状态。
 * @returns {object} 投影后的状态。
 */
function projectStatus(status) {
  if (status === undefined || status === null || typeof status !== 'object') return { state: 'unknown' }
  return {
    state: typeof status.state === 'string' ? status.state : 'unknown',
    ...(typeof status.attempt === 'number' ? { attempt: status.attempt } : {}),
    ...(typeof status.reason === 'string' ? { reason: status.reason } : {}),
    ...(typeof status.lastError === 'string' ? { lastError: status.lastError } : {}),
  }
}

/**
 * 读一组 provider。
 * @param {Function} read - 返回 provider 数组的函数。
 * @param {Array<object>} index - 归属索引。
 * @param {'llmProviders' | 'webSearch' | 'webFetch'} field - 归属字段。
 * @param {Function} project - provider → 展示行。
 * @returns {{available: boolean, providers: Array<object>, reason?: string}} 分组结果。
 */
function readProviders(read, index, field, project) {
  try {
    const rows = read()
    if (!Array.isArray(rows)) return { available: false, providers: [], reason: '服务没有返回列表' }
    return {
      available: true,
      providers: rows
        .filter((row) => typeof row?.id === 'string' && row.id.length > 0)
        .map((row) => ({ ...project(row), evidence: 'runtime', ...ownersForProvider(row.id, index, field) })),
    }
  } catch (error) {
    return { available: false, providers: [], reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 读运行时网络注册表：模型 provider、Web 搜索 / 抓取、MCP 连接状态。
 *
 * 单独导出给「插件禁用预演」用：那边拿的是同一份 Loader 快照整理的归属行，
 * 而不是能力面自己的索引。归属规则（`ownersForProvider` / `ownersForMcpServer`）
 * 只写一份，两个页面才不会对同一个 provider 给出不同的插件。
 * @param {object} ctx - host 插件上下文。
 * @param {Array<object>} index - 归属行（`{rowId, moduleName, registrations, ...}`）。
 * @returns {{llm: object, web: object, mcp: object}} 三组运行时事实；单组失败只降级该组。
 */
export function readNetworkRegistries(ctx, index) {
  const llm = ctx.get('llm')
  const llmSection = llm === undefined || typeof llm.listProviders !== 'function'
    ? { available: false, providers: [], reason: '宿主没有 llm 服务：无法读取模型 provider' }
    : readProviders(() => llm.listProviders(), index, 'llmProviders', (row) => ({
        id: row.id,
        ...(typeof row.name === 'string' ? { name: row.name } : {}),
      }))

  const web = ctx.get('web')
  let webSection
  if (web === undefined || typeof web.listProviders !== 'function') {
    webSection = {
      available: false,
      search: { available: false, providers: [], reason: '宿主没有 web 服务' },
      fetch: { available: false, providers: [], reason: '宿主没有 web 服务' },
    }
  } else {
    try {
      const list = web.listProviders()
      const project = (row) => ({
        id: row.id,
        ...(typeof row.title === 'string' ? { title: row.title } : {}),
        ...(typeof row.description === 'string' ? { description: row.description } : {}),
      })
      const search = Array.isArray(list?.search) ? list.search : []
      const fetchRows = Array.isArray(list?.fetch) ? list.fetch : []
      webSection = {
        available: true,
        search: {
          available: true,
          providers: search
            .filter((row) => typeof row?.id === 'string' && row.id.length > 0)
            .map((row) => ({ ...project(row), evidence: 'runtime', ...ownersForProvider(row.id, index, 'webSearch') })),
        },
        fetch: {
          available: true,
          providers: fetchRows
            .filter((row) => typeof row?.id === 'string' && row.id.length > 0)
            .map((row) => ({ ...project(row), evidence: 'runtime', ...ownersForProvider(row.id, index, 'webFetch') })),
        },
      }
    } catch (error) {
      webSection = {
        available: false,
        search: { available: false, providers: [], reason: error instanceof Error ? error.message : String(error) },
        fetch: { available: false, providers: [], reason: error instanceof Error ? error.message : String(error) },
      }
    }
  }

  const mcpManager = ctx.get('mcpManager')
  let mcpSection
  if (mcpManager === undefined || typeof mcpManager.list !== 'function') {
    mcpSection = { available: false, servers: [], reason: '宿主没有 mcpManager 服务：无法读取 MCP 连接状态' }
  } else {
    try {
      mcpSection = {
        available: true,
        servers: mcpManager.list()
          .filter((row) => typeof row?.name === 'string' && row.name.length > 0)
          .map((row) => ({
            name: row.name,
            configured: row.configured === true,
            status: projectStatus(row.status),
            evidence: 'runtime',
            ...ownersForMcpServer(row.name, index),
          })),
      }
    } catch (error) {
      mcpSection = { available: false, servers: [], reason: error instanceof Error ? error.message : String(error) }
    }
    if (Array.isArray(mcpSection.servers)) {
      // 声明了桥接、但运行时列表里没有的：这一行的 mcp-client 没有装载（典型是停用），
      // 于是整条连接不存在。`mcpManager` 只报已装载的服务器，这一层只能从 Loader 行补。
      const running = new Set(mcpSection.servers.map((row) => row.name))
      mcpSection.declared = index
        .filter((row) => typeof row.mcpServerName === 'string' && !running.has(row.mcpServerName))
        .map((row) => ({
          name: row.mcpServerName,
          moduleName: row.moduleName,
          owners: [row.rowId],
          enabled: row.enabled !== false,
          evidence: 'loader',
        }))
    }
  }

  return { llm: llmSection, web: webSection, mcp: mcpSection }
}

/**
 * 入站路由：label 是注册时写下的事实，源码 path 只补 label 没覆盖到的行。
 *
 * 与归属索引解耦成纯函数：能力面用自己扫出来的索引，禁用预演用快照里的
 * 条目，两边拿到的是同一套「哪一行声明了这个路径」的结论。
 * @param {Array<object>} rows - `{rowId, effects, registrations}` 行。
 * @returns {Array<{path: string, owners: string[], evidence: string, label?: string}>} 路由行。
 */
export function inboundRoutesOf(rows) {
  const routes = new Map()
  for (const row of rows) {
    for (const label of flattenLabels(row.effects)) {
      const path = routeOfLabel(label)
      if (path === undefined) continue
      const key = path + '|' + row.rowId
      const existing = routes.get(key)
      if (existing !== undefined) {
        existing.labels.add(label)
        continue
      }
      routes.set(key, { path, owners: [row.rowId], moduleName: row.moduleName, evidence: 'label', labels: new Set([label]) })
    }
  }
  for (const row of rows) {
    for (const path of row.registrations?.routePaths ?? []) {
      if (typeof path !== 'string' || path.length === 0) continue
      const key = path + '|' + row.rowId
      if (routes.has(key)) continue
      routes.set(key, { path, owners: [row.rowId], moduleName: row.moduleName, evidence: 'scan', labels: new Set() })
    }
  }
  return [...routes.values()].map((row) => ({
    path: row.path,
    owners: row.owners,
    // 模块名是清单解析的入口：客户端只发 `{ moduleName, kind, key }`，
    // 路由行必须自带它，否则分析清单认不出这条路由属于哪个包。
    ...(typeof row.moduleName === 'string' && row.moduleName.length > 0 ? { moduleName: row.moduleName } : {}),
    evidence: row.evidence,
    ...(row.labels.size === 0 ? {} : { label: [...row.labels][0] }),
  }))
}

/**
 * 读网络能力与连接（基础计算，不含缓存）。
 * @param {object} ctx - host 插件上下文。
 * @returns {Promise<object>} `{ llm, web, mcp, inbound, notes, warnings }`。
 */
async function computeNetwork(ctx) {
  const warnings = []
  let index = []
  try {
    index = await readSurfaceOwnerIndex(ctx)
  } catch (error) {
    warnings.push(`归属索引构建失败：${error instanceof Error ? error.message : String(error)}`)
  }
  // 源码调用点与 provider / MCP 归属共用这份索引；没有包目录就只剩运行时事实。
  if (ctx.get('pluginPackages') === undefined) {
    warnings.push('缺少 pluginPackages 服务：源码网络调用点无法归属到插件')
  }

  const { llm: llmSection, web: webSection, mcp: mcpSection } = readNetworkRegistries(ctx, index)
  const inboundRoutes = inboundRoutesOf(index)

  // 源码网络调用点：静态证据，补运行时注册表看不到的直接请求（fetch / axios /
  // node:http / WebSocket / 配置键）。按 Loader 行归属，和 provider 一样没有
  // 运行时登记可查。
  const SOURCE_LIMIT = 150
  const sourceSites = []
  let sourceTruncated = false
  for (const row of index) {
    for (const site of row.registrations?.networkSites ?? []) {
      if (sourceSites.length >= SOURCE_LIMIT) {
        sourceTruncated = true
        break
      }
      // 带上模块名：行内只显示包内相对路径，客户端拼成「模块名/文件:行号」
      // 才是可以在磁盘或编辑器里定位的完整地址。
      sourceSites.push({ ...site, owners: [row.rowId], moduleName: row.moduleName })
    }
    if (sourceTruncated) break
  }

  // 全局网络入口改写：`globalThis.fetch = …`、`WebSocket` 属性替换、代理子进程。
  // 它不在「谁发起了请求」这条线上，但会改变同一个进程里**所有**出口的行为，
  // 所以单独成组，标源码静态证据。条数与调用点分开计数。
  const GLOBAL_LIMIT = 80
  const globalPatches = []
  let globalTruncated = false
  for (const row of index) {
    for (const patch of row.registrations?.evidence?.globalPatches ?? []) {
      if (globalPatches.length >= GLOBAL_LIMIT) {
        globalTruncated = true
        break
      }
      globalPatches.push({ ...patch, owners: [row.rowId], moduleName: row.moduleName })
    }
    if (globalTruncated) break
  }

  return {
    llm: llmSection,
    web: webSection,
    mcp: mcpSection,
    inbound: { available: true, routes: inboundRoutes },
    source: {
      available: true,
      sites: sourceSites,
      /** 全局改写：`{ name: 'fetch' | 'WebSocket' | 'child-process', file, line, expression, owners }`。 */
      globalPatches,
      ...(sourceTruncated ? { truncated: true } : {}),
      ...(globalTruncated ? { globalTruncated: true } : {}),
    },
    warnings,
  }
}

/**
 * 读网络能力与连接。
 *
 * 这份投影没有条件：MCP 连接状态与入站路由不随工作区/模式变化，只按聚合指纹缓存。
 * 命中时带 `cached: true`，`fresh` 绕过缓存。
 * @param {object} ctx - host 插件上下文。
 * @param {{ fresh?: boolean }} [options] - `fresh` 强制重算。
 * @returns {Promise<object>} `{ llm, web, mcp, inbound, notes, warnings }`。
 */
export async function readSurfaceNetwork(ctx, options = {}) {
  const { value, cached } = await cachedAggregate('network', aggregateFingerprint(ctx), () => computeNetwork(ctx), {
    fresh: options.fresh === true,
  })
  return cached ? { ...value, cached: true } : value
}
