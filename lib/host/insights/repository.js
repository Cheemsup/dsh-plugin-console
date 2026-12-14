/**
 * 分析仓库：运行登记与结论的业务读写。
 *
 * 这一层不碰 HTTP、不碰 agent，也不读源码——它只回答「这次分析选了哪些条目、
 * 某个条目现在的结论是什么、这条结论还能不能挂回当前扫描结果」。
 * @module dsh-plugin-console/host/insights/repository
 */

import { newFindingId, newRunId, insightTable } from './store.js'
import { indexEntriesByModule, scanIndexOf, sourceStampOf } from './items.js'

/** 结论在页面上的排序：先行级，再到组、插件、提示词。 */
const SCOPE_ORDER = ['site', 'patch', 'route', 'origin', 'prompt', 'plugin']

/**
 * 写一条运行登记。
 * @param {object} state - 分析存储状态。
 * @param {object} draft - `{ sessionId, selection, summary? }`。
 * @returns {Promise<object>} 写入的记录。
 */
export async function createRun(state, draft) {
  const now = Date.now()
  const run = {
    id: newRunId(),
    sessionId: typeof draft?.sessionId === 'string' ? draft.sessionId : '',
    // 只存身份、锚点与紧凑事实：提示词条目的 `facts` 里带着注入正文，
    // 持久化一份第三方源码正文不是这张表该干的事（`compactFacts` 会把正文删掉）。
    selection: (Array.isArray(draft?.selection) ? draft.selection : []).map((item) => ({
      targetKey: item.targetKey,
      scope: item.scope,
      moduleName: item.moduleName,
      anchor: item.anchor ?? {},
      facts: compactFacts(item.facts),
    })),
    // 包目录与扫描戳是执行期事实：工具校验证据时要用，提示词也要给包目录。
    packages: Array.isArray(draft?.packages) ? draft.packages : [],
    stamps: draft?.stamps !== null && typeof draft?.stamps === 'object' ? draft.stamps : {},
    ...(typeof draft?.home === 'string' ? { home: draft.home } : {}),
    ...(typeof draft?.summary === 'string' && draft.summary.length > 0 ? { summary: draft.summary } : {}),
    // 这次分析实际用的模型（`provider / model`）：结论上要能写出「谁说的」。
    ...(typeof draft?.model === 'string' && draft.model.length > 0 ? { model: draft.model } : {}),
    // 已有结论目录：模型用锚点改 / 删这些目标，锚点跨会话稳定。
    // 只存身份与锚点，正文按 targetKey 现读——结论改过后，锚点不变。
    catalog: (Array.isArray(draft?.catalog) ? draft.catalog : []).slice(0, MAX_CATALOG).map((entry) => ({
      targetKey: entry.targetKey,
      scope: entry.scope,
      moduleName: entry.moduleName,
      anchor: entry.anchor ?? {},
    })),
    // 用户逐条写的批注：写进会话级任务说明（resume 重放时同样要带上），
    // 所以它必须和 run 一起落库，而不是只活在建会话的那一刻。
    notes: compactNotes(draft?.notes),
    // 建 run 时首句还没发出去；客户端发出后由 `dispatched` 推进。
    status: 'dispatched',
    // 提交次数：一次分析可以分多次调用写回，它们都属于这一个 run。
    submissions: 0,
    createdAt: now,
    updatedAt: now,
  }
  await insightTable(state, 'runs').put(run.id, run)
  return run
}

/**
 * 紧凑事实：保留判定条件所需的字段，删掉源码正文。
 * @param {object | undefined} facts - `parseSelection` 给出的事实。
 * @returns {object} 可持久化的副本。
 */
function compactFacts(facts) {
  if (facts === null || typeof facts !== 'object') return {}
  const out = { ...facts }
  if (Array.isArray(out.sites)) {
    out.sites = out.sites.map((site) => {
      const copy = { ...site }
      delete copy.text
      return copy
    })
  }
  return out
}

/**
 * 批注只保留「锚点 → 非空字符串」：写入前再收一道口，避免旧版本或手工写入的
 * 记录把非字符串塞进任务说明。
 * @param {unknown} notes - 路由解析出的批注表。
 * @returns {object} 可持久化的批注表。
 */
function compactNotes(notes) {
  if (notes === null || typeof notes !== 'object' || Array.isArray(notes)) return {}
  const out = {}
  for (const [targetKey, note] of Object.entries(notes)) {
    if (typeof note !== 'string') continue
    const text = note.trim()
    if (text.length > 0) out[targetKey] = text
  }
  return out
}

/**
 * 读一条运行登记。
 * @param {object} state - 分析存储状态。
 * @param {string} runId - 运行 id。
 * @returns {object | undefined} 记录。
 */
export function getRun(state, runId) {
  return insightTable(state, 'runs').get(runId)
}

/**
 * 列出全部运行登记，按创建时间倒序。
 * @param {object} state - 分析存储状态。
 * @returns {object[]} 记录。
 */
export function listRuns(state) {
  return [...insightTable(state, 'runs').entries()]
    .map(([, run]) => run)
    .sort((left, right) => right.createdAt - left.createdAt)
}

/**
 * 推进运行状态。
 *
 * 状态由工具与客户端写入推进，不在读取时推断：`dispatched` → `saved`（有结论）/
 * `empty`（结束但没写结论）/ `dispatch-failed`（首句没发出去）。会话被删只反映在
 * 会话侧，结论不跟着消失。
 * @param {object} state - 分析存储状态。
 * @param {string} runId - 运行 id。
 * @param {string} status - 新状态。
 * @param {object} [extra] - 附加字段（如 `summary`）。
 * @returns {Promise<object | undefined>} 更新后的记录。
 */
export async function updateRun(state, runId, status, extra = {}) {
  const run = getRun(state, runId)
  if (run === undefined) return undefined
  const next = { ...run, ...extra, status, updatedAt: Date.now() }
  await insightTable(state, 'runs').put(runId, next)
  return next
}

/**
 * 追加一条结论。
 *
 * 改写不是单独的「更新」动作：对同一个 `targetKey` 再写一条，当前值取最新；
 * 旧结论留在历史里，撤回也只需给当前那条打标记。
 * @param {object} state - 分析存储状态。
 * @param {object} draft - 结论字段；`kind` / `payload` 仅在结构化结论时出现，`resolved`
 *   是 summary 装不下的完整内容（模型推出，工具已限长）。
 * @returns {Promise<object>} 写入的记录。
 */
export async function appendFinding(state, draft) {
  const revision = nextRevision(state, draft.targetKey)
  const record = {
    id: newFindingId(),
    runId: draft.runId,
    scope: draft.scope,
    targetKey: draft.targetKey,
    revision,
    // 同一 run 的第几次提交：一次分析可分多批写回，靠它把「哪一批写的」追溯回来。
    ...(Number.isInteger(draft.submission) && draft.submission > 0 ? { submission: draft.submission } : {}),
    anchor: draft.anchor ?? {},
    summary: draft.summary,
    conditions: Array.isArray(draft.conditions) ? draft.conditions : [],
    caveats: Array.isArray(draft.caveats) ? draft.caveats : [],
    confidence: draft.confidence,
    evidence: Array.isArray(draft.evidence) ? draft.evidence : [],
    // 结论里只存摘要、条件与证据行号，不存源码全文；`resolved` 是模型推出的
    // 「这段代码实际会得到什么」，由工具限长写入，界面单列并标明是推断。
    sourceStamp: draft.sourceStamp,
    // 结论是谁写的：随结论落库，历史版本各自保留自己的模型。
    ...(typeof draft.model === 'string' && draft.model.length > 0 ? { model: draft.model } : {}),
    // 人工改写是另一种作者：它同样是一条修订，但不带模型名——把模型写在
    // 人工改写的文字上，等于把「谁说的」这件事抹平。
    ...(draft.editedBy === 'user' ? { editedBy: 'user' } : {}),
    ...(typeof draft.kind === 'string' ? { kind: draft.kind } : {}),
    ...(draft.payload !== undefined ? { payload: draft.payload } : {}),
    ...(typeof draft.resolved === 'string' && draft.resolved.length > 0 ? { resolved: draft.resolved } : {}),
    createdAt: Date.now(),
  }
  await insightTable(state, 'findings').put(record.id, record)
  return record
}

/**
 * 读一组条目的当前结论。
 *
 * 会话开启时要把「选中的这几条现在有什么结论」注入 section：只取本次清单命中的
 * targetKey，避免整个插件的历史结论都挤进提示词。
 * @param {object} state - 分析存储状态。
 * @param {string[]} targetKeys - 清单里的目标键。
 * @returns {Map<string, object>} `targetKey` → 当前结论。
 */
export function currentForTargets(state, targetKeys) {
  const keys = new Set(Array.isArray(targetKeys) ? targetKeys : [])
  return currentOf(readAllFindings(state).filter((finding) => keys.has(finding?.targetKey)))
}

/**
 * 按会话找最近一次分析运行。resume 时用它重放 section 与工具。
 * @param {object} state - 分析存储状态。
 * @param {string} sessionId - 会话 id。
 * @returns {object | undefined} 运行记录。
 */
export function findRunBySession(state, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
  let latest
  for (const [, run] of insightTable(state, 'runs').entries()) {
    if (run?.sessionId !== sessionId) continue
    // 已撤回的运行不再重放：否则 resume 会把已删掉的 section 与写工具重新装回去，
    // 撤回就变成了「删完还能继续写」。
    if (run.status === 'retracted') continue
    if (latest === undefined || run.createdAt > latest.createdAt) latest = run
  }
  return latest
}

/**
 * 运行登记的精简视图：会话页据此打「AI 分析」标签、筛选与列出分析会话。
 * @param {object} state - 分析存储状态。
 * @returns {object[]} `{ id, sessionId, status, modules, itemCount, savedCount, createdAt, updatedAt }`。
 */
export function runsSummary(state) {
  // 按「目标键」去重：一个条目写过几版修订仍只算一条结论，与「结论 N/M」的
  // M（清单条数）同一口径；删除条目会把它从所有写过它的运行里一并扣掉。
  const saved = new Map()
  for (const [, finding] of insightTable(state, 'findings').entries()) {
    if (typeof finding.runId !== 'string' || typeof finding.targetKey !== 'string') continue
    let keys = saved.get(finding.runId)
    if (keys === undefined) {
      keys = new Set()
      saved.set(finding.runId, keys)
    }
    keys.add(finding.targetKey)
  }
  return listRuns(state).map((run) => ({
    id: run.id,
    sessionId: run.sessionId,
    status: run.status,
    // 只给插件名：列表要用它写出「分析的是哪个插件」，不把条目或源码带到会话页。
    modules: [...new Set((Array.isArray(run.selection) ? run.selection : [])
      .map((item) => item?.moduleName)
      .filter((name) => typeof name === 'string' && name.length > 0))],
    itemCount: Array.isArray(run.selection) ? run.selection.length : 0,
    savedCount: saved.get(run.id)?.size ?? 0,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  }))
}

/**
 * 删除一个条目的全部结论（页面上的「删除这条」）。
 *
 * 这是硬删除：把该 `targetKey` 下的所有版本从 findings 表里移除。只删最新一条
 * 会让更早的版本重新成为当前值，等于用户以为删掉了、旧结论又冒出来；条目级
 * 删除必须一次清干净。
 * @param {object} state - 分析存储状态。
 * @param {string} targetKey - 目标键。
 * @returns {Promise<number>} 删掉的记录数。
 */
export async function deleteTarget(state, targetKey) {
  if (typeof targetKey !== 'string' || targetKey.length === 0) return 0
  const table = insightTable(state, 'findings')
  let removed = 0
  for (const [key, finding] of [...table.entries()]) {
    if (finding?.targetKey !== targetKey) continue
    await table.delete(key)
    removed++
  }
  return removed
}

/** 一次批量删除最多认多少个目标键。 */
export const MAX_BULK_TARGETS = 200

/**
 * 删除一组条目的全部结论（「删除全部失效」）。
 *
 * 与单条删除同一口径：每条目标硬删全部版本。去重并限条数，避免一次请求
 * 把整张表扫成百上千遍。
 * @param {object} state - 分析存储状态。
 * @param {unknown} targetKeys - 目标键列表。
 * @returns {Promise<number>} 删掉的记录数。
 */
export async function deleteTargets(state, targetKeys) {
  const keys = [...new Set((Array.isArray(targetKeys) ? targetKeys : [])
    .filter((key) => typeof key === 'string' && key.length > 0))]
    .slice(0, MAX_BULK_TARGETS)
  let removed = 0
  for (const key of keys) removed += await deleteTarget(state, key)
  return removed
}

/**
 * 读一个模块的全部结论（含历史）。
 * @param {object} state - 分析存储状态。
 * @param {string} moduleName - 包名。
 * @returns {object[]} 记录。
 */
export function findingsOfModule(state, moduleName) {
  return readAllFindings(state).filter((finding) => finding?.anchor?.moduleName === moduleName)
}

/** 一次分析最多把多少条已有结论编进「可修改 / 删除」目录。 */
export const MAX_CATALOG = 40

/**
 * 已有结论目录：本次分析涉及的模块里，每个目标当前的结论。
 *
 * 跨会话修改 / 删除靠它：这些结论可能来自任意一次更早的分析，那次的选中清单早就不在了，
 * 但目标（`targetKey` 锚点）仍然稳定。目录在建立 run 时固定下来，之后
 * 即使目标被改写，锚点也一直指向同一个目标。
 * 只收本次 `packages` 覆盖的模块：工具校验证据要用包目录，模型也要能读到源码。
 * @param {object} state - 分析存储状态。
 * @param {string[]} moduleNames - 本次分析涉及的模块。
 * @returns {object[]} `{ targetKey, scope, moduleName, anchor, summary, confidence }`。
 */
export function catalogOf(state, moduleNames) {
  const wanted = new Set(Array.isArray(moduleNames) ? moduleNames : [])
  if (wanted.size === 0) return []
  const current = currentOf(readAllFindings(state).filter(
    (finding) => wanted.has(finding?.anchor?.moduleName),
  ))
  return [...current.values()]
    .sort((left, right) => rankOf(left.scope) - rankOf(right.scope) || left.targetKey.localeCompare(right.targetKey))
    .slice(0, MAX_CATALOG)
    .map((finding) => ({
      targetKey: finding.targetKey,
      scope: finding.scope,
      moduleName: finding.anchor?.moduleName,
      anchor: finding.anchor ?? {},
      summary: typeof finding.summary === 'string' ? finding.summary : '',
      confidence: typeof finding.confidence === 'string' ? finding.confidence : 'low',
    }))
}

/**
 * 推导当前值：同一 `targetKey` 下的最新一条。
 *
 * 删除是硬删除，表里已经不存在旧版本，所以这里不需要任何「已撤回」过滤。
 * @param {object[]} findings - 该模块的全部结论。
 * @returns {Map<string, object>} `targetKey` → 当前结论。
 */
export function currentOf(findings) {
  const current = new Map()
  for (const finding of findings) {
    if (typeof finding?.targetKey !== 'string') continue
    const previous = current.get(finding.targetKey)
    // 同一毫秒内写两条时，时间戳分不出先后；修订号是按 `targetKey` 单调递增的，
    // 用它兜底才不会让「随机 id 的字典序」决定哪条是最新值。
    if (previous === undefined || finding.createdAt > previous.createdAt
      || (finding.createdAt === previous.createdAt && finding.revision > previous.revision)) {
      current.set(finding.targetKey, finding)
    }
  }
  return current
}

/**
 * 历史版本：同一 `targetKey` 下被新修订覆盖掉的旧结论。
 *
 * 覆盖只是逻辑关系（`currentOf` 取最新一条），旧记录仍留在表里。AI 分析页要把
 * 它们标成「旧版本」而不是当作没发生过；状态仍按当前扫描重新判定，`supersededBy`
 * 只回答「当前值是哪一版、由哪个运行写的」。
 * @param {object} state - 分析存储状态。
 * @param {object[]} entries - 当前快照条目。
 * @returns {object[]} `{ moduleName, scope, key, status, finding, supersededBy }`。
 */
export function resolveHistory(state, entries) {
  const findings = readAllFindings(state)
  const current = currentOf(findings)
  const byModule = indexEntriesByModule(entries)
  const indexes = new Map()
  const rows = []
  for (const finding of findings) {
    const key = finding?.targetKey
    if (typeof key !== 'string' || key.length === 0) continue
    const latest = current.get(key)
    // 当前值本身不是历史版本；没有当前值说明表里只剩这一条，也不是「被覆盖」。
    if (latest === undefined || latest.id === finding.id) continue
    const moduleName = finding?.anchor?.moduleName
    if (typeof moduleName !== 'string' || moduleName.length === 0) continue
    const entry = byModule.get(moduleName)
    if (!indexes.has(moduleName)) indexes.set(moduleName, scanIndexOf(entry))
    rows.push({
      moduleName,
      scope: finding.scope,
      key,
      status: resolveStatus(entry, finding, indexes.get(moduleName)),
      finding,
      supersededBy: {
        id: latest.id,
        revision: latest.revision,
        createdAt: latest.createdAt,
        runId: latest.runId,
      },
    })
  }
  // 同一个目标的旧版本按修订号排在一起，读起来是「这一条被改写过几次」。
  rows.sort((left, right) => String(left.moduleName).localeCompare(String(right.moduleName))
    || rankOf(left.scope) - rankOf(right.scope)
    || left.key.localeCompare(right.key)
    || (left.finding.revision ?? 0) - (right.finding.revision ?? 0))
  return rows
}

/**
 * 把结论挂回当前扫描结果，输出页面要的扁平列表。
 *
 * 四档状态刻意不合并：`attached` 可以当事实用；`shifted` 说明行号漂了；
 * `stale` 说明插件升级过；`orphan` 说明条目已经不存在。界面必须分别标出来，
 * 不能让「过期的推断」看起来像「当前的事实」。
 * @param {object} state - 分析存储状态。
 * @param {object} entry - 当前快照条目。
 * @returns {object[]} `{ scope, key, status, finding }` 列表。
 */
export function resolveForModule(state, entry) {
  return resolveWith(entry, currentOf(findingsOfModule(state, entry?.moduleName)))
}

/**
 * 一次读完所有模块的结论并挂回各自条目。
 *
 * 能力面一次请求要覆盖全部插件容器：逐模块调 `resolveForModule` 会把同一张
 * findings 表反复扫一遍，这里只读一次、按模块分组后再解析。
 *
 * 模块已经不在当前快照里时仍要输出（状态一律 `orphan`）：那些结论既挂不回任何
 * 行、又还占着存储，AI 分析页必须能看见并删除它们。丢在服务端会让「删不掉的
 * 历史结论」在界面上凭空消失。
 * @param {object} state - 分析存储状态。
 * @param {object[]} entries - 当前快照条目。
 * @returns {object[]} `{ moduleName, scope, key, status, finding }` 列表。
 */
export function resolveAll(state, entries) {
  const grouped = new Map()
  for (const finding of currentOf(readAllFindings(state)).values()) {
    const moduleName = finding?.anchor?.moduleName
    if (typeof moduleName !== 'string' || moduleName.length === 0) continue
    const rows = grouped.get(moduleName) ?? new Map()
    rows.set(finding.targetKey, finding)
    grouped.set(moduleName, rows)
  }

  const seen = new Set()
  const out = []
  // 与清单解析同一份选择规则：模块名相同、先出现的是分组行时，不能用它解析状态。
  const byModule = indexEntriesByModule(entries)
  for (const entry of Array.isArray(entries) ? entries : []) {
    const moduleName = entry?.moduleName
    // 同一个模块可能有分组行与真实行两份；只按第一次出现解析一次。
    if (typeof moduleName !== 'string' || moduleName.length === 0 || seen.has(moduleName)) continue
    seen.add(moduleName)
    const current = grouped.get(moduleName)
    if (current === undefined) continue
    for (const row of resolveWith(byModule.get(moduleName), current)) out.push({ moduleName, ...row })
  }
  for (const [moduleName, current] of grouped) {
    if (seen.has(moduleName)) continue
    for (const row of resolveWith(undefined, current)) out.push({ moduleName, ...row })
  }
  return out
}

/**
 * 把一组当前结论挂回一个条目。
 * @param {object} entry - 当前快照条目。
 * @param {Map<string, object>} current - `targetKey` → 当前结论。
 * @returns {object[]} `{ scope, key, status, finding }` 列表。
 */
function resolveWith(entry, current) {
  const index = scanIndexOf(entry)
  const rows = []
  for (const [targetKey, finding] of current) {
    rows.push({ scope: finding.scope, key: targetKey, status: resolveStatus(entry, finding, index), finding })
  }
  rows.sort((left, right) => rankOf(left.scope) - rankOf(right.scope) || left.key.localeCompare(right.key))
  return rows
}

/**
 * 一个目标当前的结论。
 *
 * 人工改写要读出原结论的锚点、运行归属与证据行号；这些字段不该由客户端回传，
 * 否则一次改写就能把结论挪到另一个目标或编造证据。
 * @param {object} state - 分析存储状态。
 * @param {string} targetKey - 目标键。
 * @returns {object | undefined} 当前结论。
 */
export function currentFindingOf(state, targetKey) {
  if (typeof targetKey !== 'string' || targetKey.length === 0) return undefined
  return currentOf(readAllFindings(state)).get(targetKey)
}

/**
 * 删掉一次分析的结论（撤回这次分析）。运行登记本身保留，界面据此说明「已撤回」。
 * @param {object} state - 分析存储状态。
 * @param {string} runId - 运行 id。
 * @returns {Promise<number>} 删掉的结论条数。
 */
export async function deleteRunFindings(state, runId) {
  const table = insightTable(state, 'findings')
  let removed = 0
  for (const [key, finding] of [...table.entries()]) {
    if (finding?.runId !== runId) continue
    await table.delete(key)
    removed++
  }
  return removed
}

/**
 * 清空全部分析数据。
 * @param {object} state - 分析存储状态。
 * @returns {Promise<{runs: number, findings: number}>} 删掉的条数。
 */
export async function clearInsights(state) {
  const runs = insightTable(state, 'runs')
  const findings = insightTable(state, 'findings')
  let runCount = 0
  let findingCount = 0
  for (const key of [...runs.keys()]) {
    await runs.delete(key)
    runCount++
  }
  for (const key of [...findings.keys()]) {
    await findings.delete(key)
    findingCount++
  }
  return { runs: runCount, findings: findingCount }
}

/** 一次分析能写出的最大修订号 + 1。修订号跨运行递增，历史才是连续的。 */
function nextRevision(state, targetKey) {
  let max = 0
  for (const [, finding] of insightTable(state, 'findings').entries()) {
    if (finding?.targetKey !== targetKey) continue
    if (finding.revision > max) max = finding.revision
  }
  return max + 1
}

/** 读出全部结论。 */
function readAllFindings(state) {
  return [...insightTable(state, 'findings').entries()].map(([, finding]) => finding)
}

/**
 * 一条结论与当前扫描的关系。
 * @param {object} entry - 当前快照条目。
 * @param {object} finding - 结论。
 * @param {object} index - `scanIndexOf` 的结果。
 * @returns {string} `attached | shifted | stale | orphan`。
 */
function resolveStatus(entry, finding, index) {
  if (index.items.has(finding.targetKey)) {
    // 条目还在，但包版本或源码内容变了：结论可能已经过期，交给界面标 stale，
    // 不自动重跑，也不静默隐藏。
    return stampMatches(finding.sourceStamp, sourceStampOf(entry)) ? 'attached' : 'stale'
  }
  if (finding.scope === 'site') {
    const file = finding.anchor?.file
    const label = finding.anchor?.label
    const hits = index.sites.filter((row) => row.site.file === file && row.site.label === label)
    // 唯一命中才叫「行号漂了」；多处同名分不清是哪一个，按孤儿处理更诚实。
    return hits.length === 1 ? 'shifted' : 'orphan'
  }
  if (finding.scope === 'patch') {
    const file = finding.anchor?.file
    const name = finding.anchor?.name
    const hits = index.patches.filter((row) => row.patch.file === file && row.patch.name === name)
    // 改写点的地址会随源码编辑漂移；同一个文件里同一种改写只能有一个才敢认。
    return hits.length === 1 ? 'shifted' : 'orphan'
  }
  if (finding.scope === 'route') {
    // 路由的身份就是路径：路径没了就是没了，不存在「漂到哪去了」这一档。
    return 'orphan'
  }
  if (finding.scope === 'origin') {
    const members = Array.isArray(finding.anchor?.members) ? finding.anchor.members : []
    const known = new Set(index.sites.map((row) => row.key))
    return members.some((member) => known.has(member)) ? 'shifted' : 'orphan'
  }
  if (finding.scope === 'prompt') {
    // 同名换了注册种类：条目还能找到，但已经不是原来那一条。
    for (const fact of index.items.values()) {
      if (fact.scope === 'prompt' && fact.name === finding.anchor?.name) return 'shifted'
    }
    return 'orphan'
  }
  return 'orphan'
}

/** scope 的排序权重。 */
function rankOf(scope) {
  const rank = SCOPE_ORDER.indexOf(scope)
  return rank === -1 ? SCOPE_ORDER.length : rank
}

/**
 * 结论写下的戳与当前条目是否一致。
 *
 * 戳有两段（`module@version#内容指纹`）。旧结论没有指纹、或当前包读不到指纹时，
 * 只比 `module@version`：不能因为存储格式升级就把整批旧结论一次标成过期；
 * 两边都有指纹时，内容改过就是 stale。`#` 只作分隔符，版本号本身不含它。
 * @param {string | undefined} saved - 结论落库时的戳。
 * @param {string} current - 当前条目的戳。
 * @returns {boolean} 是否一致。
 */
function stampMatches(saved, current) {
  if (typeof saved !== 'string' || typeof current !== 'string') return false
  if (saved === current) return true
  if (!saved.includes('#') || !current.includes('#')) {
    return saved.split('#')[0] === current.split('#')[0]
  }
  return false
}
