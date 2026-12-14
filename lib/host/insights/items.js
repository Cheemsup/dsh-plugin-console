/**
 * 分析清单的解析：把「页面上的一个条目」变成宿主认得的稳定标识。
 *
 * 客户端只发 `{ moduleName, kind, key }`，不传路径、源码或行号；这里用当前快照的
 * 扫描事实重新解析一遍。解析不出来的条目按条拒绝（带原因码），绝不把客户端的字符串
 * 直接当事实用——否则 AI 分析的结果会挂到一个不存在的锚点上。
 *
 * `scanIndexOf` 同时供读取侧（repository 的解析四档）使用，保证「选中时怎么认条目」
 * 与「读结论时怎么认条目」是同一份规则。
 * @module dsh-plugin-console/host/insights/items
 */

import { inboundRoutesOf } from '../surface-network.js'

/**
 * 条目层级。页面上的落点与存储的 `scope` 是同一套词。
 *
 * 网络段的三类条目都可分析：直连调用点（`site`）、全局入口改写（`patch`）、
 * 入站路由（`route`）。`patch` 与 `site` 都有文件行号，但它是「谁改了所有出口」，
 * 不是一次请求，所以单独一层；`route` 的身份是路径，源码扫描不一定给得出行号。
 *
 * 工具不是分析对象：工具的使用方式与 schema 已经在能力面完整展示，AI 读包源码
 * 能补的东西很少，而「工具」这个名字又常没有可读的源码锚点（MCP 工具由外部
 * server 定义、未归属工具连注册包都找不到）。所以清单里没有 `tool` 这一层，
 * 客户端也不在工具行上给勾选框。
 */
export const ITEM_KINDS = ['plugin', 'origin', 'site', 'patch', 'route', 'prompt']

/** 提示词条目的三种注册种类。 */
export const PROMPT_KINDS = ['section', 'context', 'variable']

/** 单次分析清单的条数上限。超了要求用户拆分，不做静默截断。 */
export const MAX_SELECTION = 20

/** 客户端字段的长度上限：只用来挡住畸形输入，不做业务语义校验。 */
const MAX_MODULE_LENGTH = 300
const MAX_KEY_LENGTH = 500

/**
 * 从可读端点里取站点：绝对地址取 scheme + host，裸主机名原样，相对路径归为本地。
 *
 * 这份实现与 `lib/client.surface-network-direct.js` 的 `originOf` 必须逐字一致：
 * 客户端用它分组并把这个标签发给宿主，宿主用同一规则反查成员。两份一旦分叉，
 * 端点组会解析成「条目不存在」。自检里逐行比对两段源码，改一处必须改另一处。
 * @param {string | undefined} target - 脱敏后的端点。
 * @returns {string} 站点标签。
 */
export function originOf(target) {
  if (typeof target !== 'string' || target.length === 0) return '（运行时端点）'
  const absolute = /^([a-z][a-z0-9+.-]*:\/\/)([^/]+)/i.exec(target)
  if (absolute !== null) return (absolute[1] + absolute[2]).toLowerCase()
  if (target.startsWith('//')) {
    const relative = /^\/\/([^/]+)/.exec(target)
    return relative === null ? '（运行时端点）' : ('//' + relative[1]).toLowerCase()
  }
  const host = /^([\w.-]+)(?::(\d+))?(?:\/|$)/.exec(target)
  if (host !== null && (host[1].includes('.') || /^localhost$/i.test(host[1]) || host[2] !== undefined)) {
    return (host[1] + (host[2] === undefined ? '' : ':' + host[2])).toLowerCase()
  }
  if (target.startsWith('/') || /^[\w.-]+\//.test(target)) return '（本地路径）'
  return '（运行时端点）'
}

/**
 * 一个源码调用点在清单里的键。
 *
 * 行号是锚点而不是身份：解析时允许「去掉行号唯一命中」，所以 site 的 targetKey
 * 保留行号，但比对时另有 shifted 一档。
 * @param {string} moduleName - 包名。
 * @param {object} site - `registrations.networkSites` 的一项。
 * @returns {string} 键。
 */
export function siteKeyOf(moduleName, site) {
  return moduleName + ':' + site.file + ':' + site.line + ':' + site.label
}

/**
 * 一个全局改写点在清单里的键。
 *
 * 身份是「文件 + 行号 + 改写目标」：同一行不会同时改写两个入口，而行号会漂，
 * 所以比对时另有 shifted 一档（与 `site` 同一口径）。
 * @param {string} moduleName - 包名。
 * @param {object} patch - `registrations.evidence.globalPatches` 的一项。
 * @returns {string | undefined} 键；缺文件、行号或改写目标时不生成。
 */
export function patchKeyOf(moduleName, patch) {
  if (typeof patch?.file !== 'string' || patch.file.length === 0) return undefined
  if (!Number.isInteger(patch.line) || patch.line < 1) return undefined
  if (typeof patch.name !== 'string' || patch.name.length === 0) return undefined
  return moduleName + ':' + patch.file + ':' + patch.line + ':' + patch.name
}

/**
 * 结论的失效戳。
 *
 * 两段：`module@version` 说明「插件升级过」，`#内容指纹` 说明「扫描读到的源码
 * 变过」。本机开发的包版本常年不变，只有内容指纹才认得出代码改动；两者都变不了
 * 时，真正的条目漂移仍靠行锚点（`resolveStatus` 的 shifted / orphan）。
 * 指纹缺失（旧快照、包读不到）时只留前半段，旧结论的戳不会因为格式升级被整批
 * 判成过期。
 * @param {object} entry - 快照条目。
 * @returns {string} 戳。
 */
export function sourceStampOf(entry) {
  const version = typeof entry?.version === 'string' ? entry.version : 'unknown'
  const base = (typeof entry?.moduleName === 'string' ? entry.moduleName : '') + '@' + version
  const contentStamp = entry?.registrations?.contentStamp
  return typeof contentStamp === 'string' && contentStamp.length > 0 ? base + '#' + contentStamp : base
}

/** 一个条目的网络调用点。 */
function networkSitesOf(entry) {
  return Array.isArray(entry?.registrations?.networkSites) ? entry.registrations.networkSites : []
}

/** 提示词的名字表：section / context / variable 三种字段名不同。 */
function promptNamesOf(entry, kind) {
  const field = kind === 'section' ? 'sections' : kind === 'context' ? 'contexts' : 'variables'
  const names = entry?.registrations?.[field]
  return Array.isArray(names) ? names : []
}

/**
 * 把一个条目的扫描事实摊成「清单键 → 事实」。
 *
 * 选中、存储、读取三处都认这一份索引：否则同一条目在三个地方会有三种身份。
 * 入站路由直接复用 `inboundRoutesOf`：能力面显示哪些路由、这里就能解析哪些，
 * 两边不各写一套 label 解析。
 * @param {object} entry - 快照条目。
 * @returns {object} `{ moduleName, items, sites, origins, patches, routes }`。
 */
export function scanIndexOf(entry) {
  const moduleName = typeof entry?.moduleName === 'string' ? entry.moduleName : ''
  const items = new Map()
  items.set('plugin:' + moduleName, { scope: 'plugin' })

  const sites = networkSitesOf(entry).map((site) => ({
    site,
    key: siteKeyOf(moduleName, site),
    origin: originOf(site.target),
  }))
  for (const row of sites) items.set('site:' + row.key, { scope: 'site', site: row.site })

  const origins = new Map()
  for (const row of sites) {
    const group = origins.get(row.origin) ?? { origin: row.origin, members: [] }
    group.members.push(row.key)
    origins.set(row.origin, group)
  }
  for (const group of origins.values()) {
    items.set('origin:' + moduleName + ':' + group.origin, { scope: 'origin', origin: group })
  }

  const patches = (Array.isArray(entry?.registrations?.evidence?.globalPatches)
    ? entry.registrations.evidence.globalPatches
    : [])
    .map((patch) => ({ patch, key: patchKeyOf(moduleName, patch) }))
    .filter((row) => typeof row.key === 'string')
  for (const row of patches) items.set('patch:' + row.key, { scope: 'patch', patch: row.patch })

  const routes = entry === undefined ? [] : inboundRoutesOf([entry])
  for (const route of routes) {
    items.set('route:' + moduleName + ':' + route.path, { scope: 'route', route })
  }

  const promptSites = Array.isArray(entry?.registrations?.sites) ? entry.registrations.sites : []
  for (const kind of PROMPT_KINDS) {
    const names = new Set(promptNamesOf(entry, kind))
    for (const site of promptSites) {
      if (site.kind !== kind) continue
      if (typeof site.name === 'string') names.add(site.name)
      if (typeof site.resolvedName === 'string') names.add(site.resolvedName)
    }
    for (const name of names) {
      const evidence = promptSites.filter((site) => (
        site.kind === kind && (site.name === name || site.resolvedName === name)
      ))
      items.set('prompt:' + moduleName + ':' + kind + ':' + name, { scope: 'prompt', kind, name, evidence })
    }
  }

  return { moduleName, items, sites, origins, patches, routes }
}

/**
 * 条目在客户端一侧的键（不含 moduleName，因为请求里已经带了）。
 * @param {string} scope - 条目层级。
 * @param {object} fact - `scanIndexOf` 的事实项。
 * @param {string} moduleName - 包名。
 * @returns {string | undefined} 键；origin 与 plugin 用展示标签。
 */
export function clientKeyOf(scope, fact, moduleName) {
  if (scope === 'plugin') return moduleName
  if (scope === 'site') return fact.site.file + ':' + fact.site.line + ':' + fact.site.label
  if (scope === 'patch') return fact.patch.file + ':' + fact.patch.line + ':' + fact.patch.name
  if (scope === 'route') return fact.route.path
  if (scope === 'origin') return fact.origin.origin
  if (scope === 'prompt') return fact.kind + ':' + fact.name
  return undefined
}

/**
 * 按模块名选一条「有扫描事实」的条目。
 *
 * 同一个模块可能出现多行（模式合成行、分组行）。分组行没有真实的注册事实，
 * 却和真实行共用模块名；选中时用它解析会得到「条目不存在」，读结论时用它判定
 * 会把一条好结论误标成 orphan。所以三处（清单解析、历史版本、批量解析）共用
 * 这一份选择规则，而不是各写一遍「取第一条」。
 * @param {object[]} entries - 当前快照条目。
 * @returns {Map<string, object>} 模块名 → 条目。
 */
export function indexEntriesByModule(entries) {
  const byModule = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = entry?.moduleName
    if (typeof name !== 'string' || name.length === 0) continue
    const previous = byModule.get(name)
    if (previous === undefined || (previous.isGroup === true && entry.isGroup !== true)) {
      byModule.set(name, entry)
    }
  }
  return byModule
}

/**
 * 把客户端的 `{ moduleName, kind, key }` 解析成清单项。
 *
 * 每条都带自己失败的原因，不整批回滚：用户选了 6 条、其中 1 条源早已删掉时，
 * 应当告诉他哪一条失效，而不是把整份清单作废。
 * @param {object[]} entries - 当前快照的条目。
 * @param {object[]} targets - 客户端请求的条目。
 * @returns {{items: object[], rejected: object[]}} 解析结果。
 */
export function parseSelection(entries, targets) {
  if (!Array.isArray(targets)) return { items: [], rejected: [{ target: null, reason: 'bad-request' }] }
  if (targets.length > MAX_SELECTION) return { items: [], rejected: [{ target: null, reason: 'too-many' }] }

  const byModule = indexEntriesByModule(entries)

  const items = []
  const rejected = []
  const seen = new Set()

  for (const target of targets) {
    const moduleName = typeof target?.moduleName === 'string' ? target.moduleName : ''
    const kind = target?.kind
    const key = typeof target?.key === 'string' ? target.key : ''
    if (moduleName.length === 0 || moduleName.length > MAX_MODULE_LENGTH
      || !ITEM_KINDS.includes(kind) || key.length === 0 || key.length > MAX_KEY_LENGTH) {
      rejected.push({ target, reason: 'bad-request' })
      continue
    }

    const entry = byModule.get(moduleName)
    if (entry === undefined) {
      rejected.push({ target, reason: 'unknown-module' })
      continue
    }

    const index = scanIndexOf(entry)
    const anchor = anchorOfKey(kind, key)
    const targetKey = anchor === undefined ? '' : anchorKeyOf(kind, moduleName, anchor)
    const fact = targetKey.length === 0 ? undefined : index.items.get(targetKey)
    if (fact === undefined) {
      rejected.push({ target, reason: 'unknown-item' })
      continue
    }
    // 同一层级、同一目标只算一次；重复选择不该变成两条结论。
    if (seen.has(targetKey)) continue
    seen.add(targetKey)

    items.push({
      // 条目身份就是锚点本身：模型在工具里引用的是这一串，页面挂结论也用它，
      // 不再另造 `item-1` 这类只在本轮有效的序号。
      targetKey,
      scope: kind,
      moduleName,
      anchor: anchorOf(fact, moduleName),
      facts: factsOf(fact),
    })
  }

  return { items, rejected }
}

/**
 * 客户端键 → 锚点对象。
 *
 * 客户端 `plan` 里传的是 `{ moduleName, kind, key }`，`key` 是层级内的紧凑写法；
 * 解析成锚点对象后再统一生成规范锚点，宿主内部只认对象形态。
 * @param {string} scope - 条目层级。
 * @param {string} key - 客户端键。
 * @returns {object | undefined} 锚点；格式不对时 undefined。
 */
export function anchorOfKey(scope, key) {
  if (typeof key !== 'string' || key.length === 0) return undefined
  if (scope === 'site') {
    const parsed = /^([^:]+):(\d+):(.+)$/.exec(key)
    return parsed === null ? undefined : { file: parsed[1], line: Number(parsed[2]), label: parsed[3] }
  }
  if (scope === 'patch') {
    const parsed = /^([^:]+):(\d+):(.+)$/.exec(key)
    return parsed === null ? undefined : { file: parsed[1], line: Number(parsed[2]), name: parsed[3] }
  }
  if (scope === 'route') return { path: key }
  if (scope === 'origin') return { origin: key }
  if (scope === 'prompt') {
    const parsed = /^(section|context|variable):(.+)$/.exec(key)
    return parsed === null ? undefined : { kind: parsed[1], name: parsed[2] }
  }
  if (scope === 'plugin') return {}
  return undefined
}

/**
 * 规范锚点：条目的唯一身份。
 *
 * 这一串同时用于：页面把结论挂回行、清单解析出的 `targetKey`、模型在工具里写回的
 * `target`。客户端 `client.shared.js` 的 `anchorKeyOf` 是同一份规则的镜像（签名也
 * 一致），`verify-insights` / `verify-chunks` 用同一组样例锁住两边。
 * 格式：`scope:moduleName:层级内的键`；plugin 只有模块名。
 * @param {string} scope - 条目层级。
 * @param {string} moduleName - 包名。
 * @param {object} anchor - 锚点字段。
 * @returns {string} 锚点；字段不完整或层级未知时返回空串。
 */
export function anchorKeyOf(scope, moduleName, anchor) {
  const at = anchor ?? {}
  if (scope === 'plugin') return 'plugin:' + moduleName
  if (scope === 'site') {
    if (typeof at.file !== 'string' || at.file.length === 0) return ''
    if (!Number.isInteger(at.line) || at.line < 1) return ''
    if (typeof at.label !== 'string' || at.label.length === 0) return ''
    return 'site:' + moduleName + ':' + at.file + ':' + at.line + ':' + at.label
  }
  if (scope === 'patch') {
    if (typeof at.file !== 'string' || at.file.length === 0) return ''
    if (!Number.isInteger(at.line) || at.line < 1) return ''
    if (typeof at.name !== 'string' || at.name.length === 0) return ''
    return 'patch:' + moduleName + ':' + at.file + ':' + at.line + ':' + at.name
  }
  if (scope === 'route') {
    return typeof at.path === 'string' && at.path.length > 0 ? 'route:' + moduleName + ':' + at.path : ''
  }
  if (scope === 'origin') {
    return typeof at.origin === 'string' && at.origin.length > 0 ? 'origin:' + moduleName + ':' + at.origin : ''
  }
  if (scope === 'prompt') {
    if (!['section', 'context', 'variable'].includes(at.kind)) return ''
    if (typeof at.name !== 'string' || at.name.length === 0) return ''
    return 'prompt:' + moduleName + ':' + at.kind + ':' + at.name
  }
  return ''
}

/**
 * 存储里用来重新定位条目的锚点。
 * @param {object} fact - 索引事实。
 * @param {string} moduleName - 包名。
 * @returns {object} 锚点。
 */
function anchorOf(fact, moduleName) {
  if (fact.scope === 'plugin') return { moduleName }
  if (fact.scope === 'site') {
    const { file, line, label } = fact.site
    return { moduleName, file, line, label }
  }
  if (fact.scope === 'patch') {
    const { file, line, name, expression } = fact.patch
    return { moduleName, file, line, name, ...(typeof expression === 'string' ? { expression } : {}) }
  }
  if (fact.scope === 'route') {
    const { path, evidence, label } = fact.route
    return { moduleName, path, evidence, ...(typeof label === 'string' ? { label } : {}) }
  }
  if (fact.scope === 'origin') {
    return { moduleName, origin: fact.origin.origin, members: [...fact.origin.members] }
  }
  if (fact.scope === 'prompt') {
    return {
      moduleName,
      kind: fact.kind,
      name: fact.name,
      sites: fact.evidence.map((site) => ({ file: site.file, line: site.line, receiverKind: site.receiverKind })),
    }
  }
  return { moduleName }
}

/**
 * 交给提示词与工具的控制台已有事实。
 *
 * 这些是扫描结果，不是推断：模型可以据此「确认或推翻」，但不需要重新猜
 * 「这段是不是本作用域」。
 * @param {object} fact - 索引事实。
 * @returns {object} 事实。
 */
function factsOf(fact) {
  if (fact.scope === 'plugin') return {}
  if (fact.scope === 'site') {
    const { file, line, label, kind, group } = fact.site
    return {
      file,
      line,
      label,
      kind,
      group,
      ...(typeof fact.site.target === 'string' ? { target: fact.site.target } : {}),
      ...(typeof fact.site.targetHint === 'string' ? { targetHint: fact.site.targetHint } : {}),
    }
  }
  if (fact.scope === 'origin') {
    return {
      origin: fact.origin.origin,
      memberCount: fact.origin.members.length,
      members: [...fact.origin.members],
    }
  }
  if (fact.scope === 'patch') {
    const { file, line, name, expression } = fact.patch
    return {
      file,
      line,
      name,
      ...(typeof expression === 'string' ? { expression } : {}),
    }
  }
  if (fact.scope === 'route') {
    const { path, evidence, label } = fact.route
    return {
      path,
      evidence,
      ...(typeof label === 'string' ? { label } : {}),
    }
  }
  if (fact.scope === 'prompt') {
    return {
      kind: fact.kind,
      name: fact.name,
      sites: fact.evidence.slice(0, 3).map((site) => ({
        file: site.file,
        line: site.line,
        ...(typeof site.receiver === 'string' ? { receiver: site.receiver } : {}),
        receiverKind: site.receiverKind,
        ...(site.text === undefined ? {} : { text: site.text }),
      })),
    }
  }
  return {}
}
