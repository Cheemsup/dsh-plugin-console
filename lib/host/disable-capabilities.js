/**
 * 禁用预演 · 能力面影响：技能、斜杠命令、网络。
 *
 * 与工具 / 提示词那两块的分工：那边读快照里的全局注册表；这三类里技能与命令
 * 只有运行时目录才知道「现在有没有」，网络 provider / MCP 也只有运行时注册表
 * 才知道「现在连的是谁」。所以这里按两类证据合成：
 *   1. **运行时事实**：技能目录、命令目录、provider 注册表、MCP 连接；
 *   2. **源码扫描**：`skills.register` / `commands.register` / `registerAdapter` /
 *      `fetch.register` / 直连调用点——只补名字与归属，不冒充「现在存在」。
 *
 * 归属用 `surface-owners.js` 的同一套规则（provider 名 → 模块、definitionId、
 * 注册名），行来自本次禁用预演的同一份快照，避免与影响链对不上。三类分别降级：
 * 目录读不到时名字进「未核实」，不计入「失去」。
 *
 * 技能与命令目录需要工作区与模式条件。这里取快照里最近活跃的工作区与宿主默认
 * 模式（模式专属条目改用挂载它的模式）——与能力面的默认条件同源，并把条件原样
 * 返回给界面说明。
 * @module dsh-plugin-console/host/disable-capabilities
 */

import { readSurfaceCommands } from './surface-commands.js'
import { inboundRoutesOf, readNetworkRegistries } from './surface-network.js'
import { readSurfaceSkills } from './surface-skills.js'
import { ownersForCommand, ownersForMcpServer, ownersForProvider, ownersForSkill } from './surface-owners.js'

/** 分组清单的展示上限；直连调用点按约定不截断。 */
const MAX_ROWS = 200

/** 符号在源码里登记了、运行时目录里没有时的说明（目录可读）。 */
const SKILL_MISSING_REASON = '源码里登记了这个技能名，但当前技能目录里没有它；可能只在其它工作区或模式下可见，或本次没有加载成功。不计入「失去」。'
const COMMAND_MISSING_REASON = '源码里登记了这个命令名，但当前命令目录里没有它；可能只在会话内注册，或本次没有加载成功。不计入「失去」。'

/** 目录本身读不到时的说明；没有目录就无法确认「现在是否存在」。 */
const SKILL_UNVERIFIED_REASON = '运行时技能目录不可读：只能确认源码里登记了这个名字。不计入「失去」。'
const COMMAND_UNVERIFIED_REASON = '运行时命令目录不可读：只能确认源码里登记了这个名字。不计入「失去」。'
const REGISTRY_UNVERIFIED_REASON = '运行时注册表不可读：只能确认源码里登记了这个名字。不计入「失去」。'

/** 运行时注册表完全没读到时用的空形状；每组都自带原因。 */
const EMPTY_REGISTRIES = {
  llm: { available: false, providers: [], reason: '没有读取运行时注册表' },
  web: {
    available: false,
    search: { available: false, providers: [], reason: '没有读取运行时注册表' },
    fetch: { available: false, providers: [], reason: '没有读取运行时注册表' },
  },
  mcp: { available: false, servers: [], reason: '没有读取运行时注册表' },
}

/** 错误对象 → 一行可展示的原因。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 去重后的字符串数组；归属里混进空值时直接丢掉。 */
function unique(list) {
  return [...new Set(list.filter((value) => typeof value === 'string' && value.length > 0))]
}

/**
 * 把快照条目投影成归属行。
 *
 * `surface-owners` 只读这几个字段；快照条目已经带 `registrations`，
 * 所以这里不必再扫一遍包。
 * @param {Array<object>} entries - 快照条目。
 * @returns {Array<object>} 归属行。
 */
function ownerRowsOf(entries) {
  return (Array.isArray(entries) ? entries : []).map((entry) => ({
    rowId: entry.rowId,
    moduleName: entry.moduleName,
    mcpServerName: entry.mcpServerName,
    effects: Array.isArray(entry.effects) ? entry.effects : [],
    registrations: entry.registrations,
  }))
}

/**
 * 默认工作区：最近活跃的那个；没有活跃时间时退回列表第一项。
 *
 * 与预演页、能力面的默认值同源，否则同一份技能目录会在两个页面上给出不同结果。
 * @param {object} snapshot - 快照。
 * @returns {string | undefined} 绝对路径。
 */
function defaultWorkspacePath(snapshot) {
  const list = Array.isArray(snapshot?.workspaces) ? snapshot.workspaces : []
  let best
  for (const workspace of list) {
    if (typeof workspace?.lastActiveAt !== 'number') continue
    if (best === undefined || workspace.lastActiveAt > best.lastActiveAt) best = workspace
  }
  const chosen = best ?? list[0]
  return typeof chosen?.path === 'string' && chosen.path.length > 0 ? chosen.path : undefined
}

/** 不可用条目在某一字段里扫到的名字集合。 */
function scannedNamesOf(entries, field) {
  const names = new Set()
  for (const entry of entries) {
    for (const name of entry.registrations?.[field] ?? []) {
      if (typeof name === 'string' && name.length > 0) names.add(name)
    }
  }
  return names
}

/** 某个名字在指定字段上被哪些行扫到。 */
function scannedOwnersOf(rows, field, name) {
  return unique(rows
    .filter((row) => (row.registrations?.[field] ?? []).includes(name))
    .map((row) => row.rowId))
}

/**
 * 归属结论：全部 owner 都不可用才是「失去」，有任一可用是「共享」。
 *
 * 与工具 / 提示词同一套判定；`chainOnly` 表示这份失去来自影响链而不是目标
 * 与它的子行。owner 为空时是「未归属」，不是失去。
 * @param {string[]} owners - 归属行 id。
 * @param {object} scope - 不可用集合。
 * @returns {{lost: boolean, shared: boolean, unknown: boolean, chainOnly: boolean}} 结论。
 */
function statusOf(owners, scope) {
  const lost = owners.length > 0 && owners.every((owner) => scope.unavailableRowIds.has(owner))
  return {
    lost,
    shared: owners.some((owner) => !scope.unavailableRowIds.has(owner)),
    unknown: owners.length === 0,
    chainOnly: lost && !owners.some((owner) => scope.baseRowIds.has(owner)),
  }
}

/** 名字行按状态排序：失去在前，未核实在后。 */
function rowRank(row) {
  if (row.lost === true) return 0
  if (row.shared === true) return 1
  if (row.unknown === true) return 2
  if (row.registryMissing === true) return 3
  return 4
}

/** 一组行按名称与状态排序；同状态内按名字，输出稳定。 */
function sortRows(rows) {
  return rows.sort((left, right) => (
    rowRank(left) - rowRank(right)
    || String(left.name).localeCompare(String(right.name), 'zh-CN')
  ))
}

/** 名字桶：界面按这一份分「失去 / 共享 / 未归属 / 不在当前目录 / 未核实」。 */
function bucketsOf(rows) {
  const pick = (key) => rows.filter((row) => row[key] === true).map((row) => row.name)
  return {
    lost: pick('lost'),
    shared: pick('shared'),
    unknown: pick('unknown'),
    registryMissing: pick('registryMissing'),
    unverified: pick('unverified'),
    chainOnly: pick('chainOnly'),
  }
}

/**
 * 技能影响。
 * @param {object} scope - 不可用集合。
 * @param {object | undefined} catalog - `readSurfaceSkills()` 的结果。
 * @param {Array<object>} rows - 归属行。
 * @returns {object} 技能块。
 */
function buildSkills(scope, catalog, rows) {
  const scanned = scannedNamesOf(scope.unavailableEntries, 'runtimeSkills')
  const catalogReadable = catalog?.available === true
  const runtime = catalogReadable && Array.isArray(catalog.skills) ? catalog.skills : []
  const out = []
  const seen = new Set()
  for (const skill of runtime) {
    const name = typeof skill?.name === 'string' ? skill.name : ''
    if (name.length === 0) continue
    const ownership = ownersForSkill(skill, rows)
    // 与工具表同一口径：provider 匹配之外，源码里同名注册的包也算一份 owner；
    // 只要还有别的插件能提供这个技能，就不该说「失去」。
    const owners = unique([
      ...ownership.owners,
      ...scannedOwnersOf(rows, 'runtimeSkills', name),
    ])
    // 与目标无关的技能不进这一页：没有任何不可用 owner，名字也不在目标的源码里。
    if (!owners.some((owner) => scope.unavailableRowIds.has(owner)) && !scanned.has(name)) continue
    seen.add(name)
    const invocation = skill?.invocation ?? {}
    out.push({
      name,
      kind: 'skill',
      evidence: 'runtime',
      owners,
      via: ownership.via,
      ...(ownership.ownerReason === undefined ? {} : { ownerReason: ownership.ownerReason }),
      description: typeof skill?.description === 'string' ? skill.description : '',
      source: typeof skill?.source === 'string' ? skill.source : '',
      provider: typeof skill?.provider === 'string' ? skill.provider : '',
      invocation: {
        modelInvocable: invocation.modelInvocable === true,
        userInvocable: invocation.userInvocable === true,
      },
      ...statusOf(owners, scope),
    })
  }
  for (const name of scanned) {
    if (seen.has(name)) continue
    out.push({
      name,
      kind: 'skill',
      evidence: 'scan',
      owners: scannedOwnersOf(rows, 'runtimeSkills', name),
      lost: false,
      shared: false,
      unknown: false,
      chainOnly: false,
      ...(catalogReadable
        ? { registryMissing: true, reason: SKILL_MISSING_REASON }
        : { unverified: true, reason: SKILL_UNVERIFIED_REASON }),
    })
  }
  const sorted = sortRows(out)
  return {
    available: catalogReadable,
    ...(catalogReadable || catalog?.reason === undefined ? {} : { reason: catalog.reason }),
    complete: catalog?.complete === true,
    conditions: catalog?.conditions ?? null,
    warnings: Array.isArray(catalog?.warnings) ? catalog.warnings : [],
    scanned: scanned.size,
    rows: sorted.slice(0, MAX_ROWS),
    truncated: sorted.length > MAX_ROWS,
    ...bucketsOf(sorted),
  }
}

/**
 * 斜杠命令影响。
 *
 * 命令目录按预设 scope 读（不带会话）：会话内注册的命令读不到，界面据此
 * 把「不在当前目录」与「失去」分开。
 * @param {object} scope - 不可用集合。
 * @param {object | undefined} catalog - `readSurfaceCommands()` 的结果。
 * @param {Array<object>} rows - 归属行。
 * @returns {object} 命令块。
 */
function buildCommands(scope, catalog, rows) {
  const scanned = scannedNamesOf(scope.unavailableEntries, 'commands')
  // `scope === 'scan-only'` 表示运行时目录没读到，只剩源码扫描。
  const catalogReadable = catalog?.available === true && catalog?.scope !== 'scan-only'
  const runtime = catalogReadable && Array.isArray(catalog.commands) ? catalog.commands : []
  const out = []
  const seen = new Set()
  for (const command of runtime) {
    const name = typeof command?.name === 'string' ? command.name : ''
    if (name.length === 0) continue
    const ownership = ownersForCommand(command, rows)
    const owners = unique([
      ...ownership.owners,
      ...scannedOwnersOf(rows, 'commands', name),
    ])
    if (!owners.some((owner) => scope.unavailableRowIds.has(owner)) && !scanned.has(name)) continue
    seen.add(name)
    out.push({
      name,
      kind: 'command',
      evidence: 'runtime',
      owners,
      via: ownership.via,
      ...(ownership.ownerReason === undefined ? {} : { ownerReason: ownership.ownerReason }),
      description: typeof command?.description === 'string' ? command.description : '',
      ...(typeof command?.definitionId === 'string' ? { definitionId: command.definitionId } : {}),
      ...(command?.builtin === undefined ? {} : { builtin: command.builtin }),
      ...statusOf(owners, scope),
    })
  }
  for (const name of scanned) {
    if (seen.has(name)) continue
    out.push({
      name,
      kind: 'command',
      evidence: 'scan',
      owners: scannedOwnersOf(rows, 'commands', name),
      lost: false,
      shared: false,
      unknown: false,
      chainOnly: false,
      ...(catalogReadable
        ? { registryMissing: true, reason: COMMAND_MISSING_REASON }
        : { unverified: true, reason: catalog?.reason ?? COMMAND_UNVERIFIED_REASON }),
    })
  }
  const sorted = sortRows(out)
  return {
    available: catalogReadable,
    ...(catalogReadable || catalog?.reason === undefined ? {} : { reason: catalog.reason }),
    scope: catalog?.scope ?? 'scan-only',
    offContract: catalog?.offContract === true,
    sessionState: catalog?.sessionState ?? 'none',
    conditions: catalog?.conditions ?? null,
    warnings: Array.isArray(catalog?.warnings) ? catalog.warnings : [],
    scanned: scanned.size,
    rows: sorted.slice(0, MAX_ROWS),
    truncated: sorted.length > MAX_ROWS,
    ...bucketsOf(sorted),
  }
}

/**
 * 一组运行时注册名的网络影响（模型 / Web 搜索 / Web 抓取 / MCP）。
 * @param {object} options - 组条件。
 * @param {string} options.kind - 组 id。
 * @param {string} options.label - 组标题。
 * @param {boolean} options.available - 运行时注册表是否读到。
 * @param {string} [options.reason] - 读不到时的原因。
 * @param {Array<object>} options.runtimeRows - 运行时行（带 `name` 与 `owners`）。
 * @param {string} options.field - 源码扫描字段。
 * @param {object} scope - 不可用集合。
 * @param {Array<object>} rows - 归属行。
 * @returns {object} 组。
 */
function buildRegistryGroup({ kind, label, available, reason, runtimeRows, field }, scope, rows) {
  const scanned = scannedNamesOf(scope.unavailableEntries, field)
  const out = []
  const seen = new Set()
  for (const runtimeRow of available ? runtimeRows : []) {
    const name = runtimeRow.name
    if (typeof name !== 'string' || name.length === 0) continue
    // 归属一律用本次快照的行重算：运行时注册表只回答「有没有」，不替这一页
    // 决定「属于谁」——否则同一个 provider 会和影响链给出不同的插件。
    const ownership = kind === 'mcp'
      ? ownersForMcpServer(name, rows)
      : ownersForProvider(name, rows, field)
    const owners = unique([
      ...(Array.isArray(ownership.owners) ? ownership.owners : []),
      ...scannedOwnersOf(rows, field, name),
    ])
    if (!owners.some((owner) => scope.unavailableRowIds.has(owner)) && !scanned.has(name)) continue
    seen.add(name)
    out.push({
      name,
      kind,
      group: label,
      evidence: 'runtime',
      owners,
      via: ownership.via,
      ...(ownership.ownerReason === undefined ? {} : { ownerReason: ownership.ownerReason }),
      ...(typeof runtimeRow.extra === 'string' ? { extra: runtimeRow.extra } : {}),
      ...statusOf(owners, scope),
    })
  }
  for (const name of scanned) {
    if (seen.has(name)) continue
    out.push({
      name,
      kind,
      group: label,
      evidence: 'scan',
      owners: scannedOwnersOf(rows, field, name),
      lost: false,
      shared: false,
      unknown: false,
      chainOnly: false,
      ...(available
        ? { registryMissing: true, reason: `${label}：源码里登记了这个名字，但运行时注册表里没有它。不计入「失去」。` }
        : { unverified: true, reason: reason ?? REGISTRY_UNVERIFIED_REASON }),
    })
  }
  const sorted = sortRows(out)
  return {
    id: kind,
    label,
    available,
    ...(reason === undefined ? {} : { reason }),
    rows: sorted.slice(0, MAX_ROWS),
    truncated: sorted.length > MAX_ROWS,
    ...bucketsOf(sorted),
  }
}

/** 同一条入站路径可能被多行声明；按路径合并 owner 再判得失。 */
function mergeRoutes(rows) {
  const merged = new Map()
  for (const route of inboundRoutesOf(rows)) {
    const existing = merged.get(route.path) ?? { name: route.path, owners: [], evidence: 'scan', labels: [] }
    for (const owner of route.owners) {
      if (!existing.owners.includes(owner)) existing.owners.push(owner)
    }
    if (route.evidence === 'label') existing.evidence = 'label'
    if (typeof route.label === 'string' && !existing.labels.includes(route.label)) existing.labels.push(route.label)
    merged.set(route.path, existing)
  }
  return [...merged.values()]
}

/**
 * 网络影响：provider / MCP / 入站路由 + 直连调用点。
 * @param {object} scope - 不可用集合。
 * @param {object} registries - `readNetworkRegistries()` 的结果。
 * @param {Array<object>} rows - 归属行。
 * @returns {object} 网络块。
 */
function buildNetwork(scope, registries, rows) {
  const runtime = registries ?? EMPTY_REGISTRIES
  const groups = [
    buildRegistryGroup({
      kind: 'llm',
      label: '模型 provider',
      available: runtime.llm?.available === true,
      reason: runtime.llm?.reason,
      // 运行时行用 `id`，这一层统一成 `name`；展示名的来源放进 `extra`。
      runtimeRows: (runtime.llm?.providers ?? []).map((provider) => ({
        name: provider.id,
        extra: typeof provider.name === 'string' ? provider.name : undefined,
      })),
      field: 'llmProviders',
    }, scope, rows),
    buildRegistryGroup({
      kind: 'webSearch',
      label: 'Web 搜索 provider',
      available: runtime.web?.search?.available === true,
      reason: runtime.web?.search?.reason,
      runtimeRows: (runtime.web?.search?.providers ?? []).map((provider) => ({
        name: provider.id,
        extra: typeof provider.title === 'string' ? provider.title : undefined,
      })),
      field: 'webSearch',
    }, scope, rows),
    buildRegistryGroup({
      kind: 'webFetch',
      label: 'Web 抓取 provider',
      available: runtime.web?.fetch?.available === true,
      reason: runtime.web?.fetch?.reason,
      runtimeRows: (runtime.web?.fetch?.providers ?? []).map((provider) => ({
        name: provider.id,
        extra: typeof provider.title === 'string' ? provider.title : undefined,
      })),
      field: 'webFetch',
    }, scope, rows),
    buildRegistryGroup({
      kind: 'mcp',
      label: 'MCP server',
      available: runtime.mcp?.available === true,
      reason: runtime.mcp?.reason,
      runtimeRows: (runtime.mcp?.servers ?? []).map((server) => ({
        name: server.name,
        extra: server.configured === true ? '已配置' : undefined,
      })),
      field: 'mcpServers',
    }, scope, rows),
  ]

  const routeRows = mergeRoutes(rows)
    .filter((route) => route.owners.some((owner) => scope.unavailableRowIds.has(owner)))
    .map((route) => ({
      name: route.name,
      kind: 'route',
      group: '入站路由',
      evidence: route.evidence,
      owners: route.owners,
      ...(route.labels.length === 0 ? {} : { extra: route.labels[0] }),
      ...statusOf(route.owners, scope),
    }))
  const sortedRoutes = sortRows(routeRows)
  groups.push({
    id: 'inbound',
    label: '入站路由',
    available: true,
    rows: sortedRoutes,
    truncated: false,
    ...bucketsOf(sortedRoutes),
  })

  // 直连调用点：源码规则表的静态证据，禁用后这些调用不会再发生。
  // 按「条目数量不截断」的约定输出全部；它们没有「共享」的概念。
  const sites = []
  for (const entry of scope.unavailableEntries) {
    for (const site of entry.registrations?.networkSites ?? []) {
      if (site === null || typeof site !== 'object') continue
      sites.push({
        ...site,
        owners: [entry.rowId],
        moduleName: entry.moduleName ?? null,
        chainOnly: !scope.baseRowIds.has(entry.rowId),
      })
    }
  }
  sites.sort((left, right) => (
    String(left.moduleName ?? '').localeCompare(String(right.moduleName ?? ''), 'zh-CN')
    || String(left.file ?? '').localeCompare(String(right.file ?? ''))
    || (left.line ?? 0) - (right.line ?? 0)
  ))

  const counts = {
    lostProviders: groups
      .filter((group) => group.id === 'llm' || group.id === 'webSearch' || group.id === 'webFetch')
      .reduce((sum, group) => sum + group.lost.length, 0),
    sharedProviders: groups
      .filter((group) => group.id === 'llm' || group.id === 'webSearch' || group.id === 'webFetch')
      .reduce((sum, group) => sum + group.shared.length, 0),
    lostMcp: groups.find((group) => group.id === 'mcp')?.lost.length ?? 0,
    lostRoutes: groups.find((group) => group.id === 'inbound')?.lost.length ?? 0,
    directSites: sites.length,
    registryMissingProviders: groups
      .filter((group) => group.id !== 'inbound')
      .reduce((sum, group) => sum + group.registryMissing.length, 0),
  }

  return {
    available: true,
    groups,
    direct: {
      count: sites.length,
      sites,
      note: '直连调用点来自源码静态扫描：只说明源码里写了这个调用，不证明请求真的发生过。',
    },
    counts,
  }
}

/**
 * 纯计算：把已读到的运行时事实与快照合成能力面影响。
 *
 * 拆成纯函数是为了自检可以喂合成目录；`readCapabilityImpact` 只负责读服务。
 * @param {object} snapshot - 本次预演的快照。
 * @param {object} scope - `{unavailableEntries, unavailableRowIds, baseRowIds}`。
 * @param {object} sources - `{skillsCatalog, commandsCatalog, registries}`。
 * @returns {object} 能力面影响。
 */
export function buildCapabilityImpact(snapshot, scope, sources = {}) {
  const entries = Array.isArray(snapshot?.entries) ? snapshot.entries : []
  const rows = ownerRowsOf(entries)
  const skills = buildSkills(scope, sources.skillsCatalog, rows)
  const commands = buildCommands(scope, sources.commandsCatalog, rows)
  const network = buildNetwork(scope, sources.registries, rows)

  return {
    available: true,
    conditions: {
      workspacePath: defaultWorkspacePath(snapshot) ?? null,
      presetId: skills.conditions?.presetId ?? skills.conditions?.preset ?? null,
      scope: skills.conditions?.scope ?? 'global',
    },
    skills,
    commands,
    network,
    scale: {
      lostSkills: skills.lost.length,
      sharedSkills: skills.shared.length,
      lostCommands: commands.lost.length,
      sharedCommands: commands.shared.length,
      lostProviders: network.counts.lostProviders,
      sharedProviders: network.counts.sharedProviders,
      lostMcp: network.counts.lostMcp,
      lostRoutes: network.counts.lostRoutes,
      directSites: network.counts.directSites,
      registryMissing: skills.registryMissing.length + commands.registryMissing.length + network.counts.registryMissingProviders,
      unverified: skills.unverified.length + commands.unverified.length
        + network.groups.reduce((sum, group) => sum + group.unverified.length, 0),
    },
    notes: [
      '技能与斜杠命令按当前目录判断（技能目录带工作区与模式条件）；目录读不到时名字只作「未核实」，不计入失去。',
      '网络 provider、MCP server 与入站路由来自运行时注册表；直连调用点是源码静态证据，不证明请求真的发生过。',
    ],
    warnings: [...skills.warnings, ...commands.warnings],
  }
}

/**
 * 目录条件里的模式：模式专属条目用它挂载的模式，其余用宿主默认模式。
 *
 * 模式专属插件的技能 / 命令注册在它挂载的预设 scope 里，用默认模式读只会得到
 * 「不在当前目录」；这类条目本来就由某个模式声明，条件跟着它更接近事实。
 * @param {object | null} scope - 影响闭包。
 * @returns {string | undefined} 模式 id；省略表示宿主默认。
 */
function defaultPresetId(scope) {
  const target = scope?.target
  if (target?.modeOnly !== true || !Array.isArray(target.modeIds)) return undefined
  return typeof target.modeIds[0] === 'string' && target.modeIds[0].length > 0 ? target.modeIds[0] : undefined
}

/**
 * 读一个目标的技能 / 命令 / 网络影响。
 *
 * 三个来源并发读取、各自降级：任一目录失败只影响自己那一块，不影响影响面
 * 与关系图。结果里的条件原样返回，界面要能说明「技能目录是按哪个工作区读的」。
 * @param {object} ctx - host 插件上下文。
 * @param {object} snapshot - 本次预演的快照。
 * @param {object} scope - 影响闭包。
 * @returns {Promise<object>} 能力面影响。
 */
export async function readCapabilityImpact(ctx, snapshot, scope) {
  const workspacePath = defaultWorkspacePath(snapshot)
  const presetId = defaultPresetId(scope)
  const catalogOptions = {
    ...(workspacePath === undefined ? {} : { workspacePath }),
    ...(presetId === undefined ? {} : { presetId }),
  }
  const settled = await Promise.allSettled([
    readSurfaceSkills(ctx, catalogOptions),
    readSurfaceCommands(ctx, { ...catalogOptions, includeSkills: false }),
  ])
  const skillsCatalog = settled[0].status === 'fulfilled'
    ? settled[0].value
    : { available: false, reason: `技能目录读取失败：${messageOf(settled[0].reason)}`, skills: [] }
  const commandsCatalog = settled[1].status === 'fulfilled'
    ? settled[1].value
    : { available: false, reason: `命令目录读取失败：${messageOf(settled[1].reason)}`, commands: [] }

  let registries
  try {
    registries = readNetworkRegistries(ctx, ownerRowsOf(snapshot?.entries))
  } catch (error) {
    registries = {
      llm: { available: false, providers: [], reason: messageOf(error) },
      web: {
        available: false,
        search: { available: false, providers: [], reason: messageOf(error) },
        fetch: { available: false, providers: [], reason: messageOf(error) },
      },
      mcp: { available: false, servers: [], reason: messageOf(error) },
    }
  }

  return buildCapabilityImpact(snapshot, scope, { skillsCatalog, commandsCatalog, registries })
}
