/**
 * 分析会话唯一的写工具：`plugin_console_save_findings`；删除结论是另一个工具
 * `plugin_console_delete_findings`——写回只追加，删除只清空，两件事不合并。
 *
 * 模型只给锚点（`target`）与结论内容；`scope`、`anchor`、`moduleName` 全部由宿主
 * 全部由宿主按清单解析——工具不接受路径、行号或 targetKey，避免模型把结论挂到
 * 一个不存在的锚点上。
 *
 * 逐条校验、逐条落库：20 条里坏 1 条不该让另外 19 条白做；`runId` 本身能整批撤销。
 * 一次分析允许分多次调用提交（长结论不该挤在一个 JSON 里），每一批都记在同一个
 * run 下：run 上累计 `submissions`，结论上记 `submission` + `revision`，可追溯。
 * 证据只做「包内 + 行存在」的核对，对不上的保留并标 `verified: false`，不静默删除。
 * @module dsh-plugin-console/host/insight-tools
 */

import path from 'node:path'

import { readTextFile } from './fs.js'
import { SOURCE_EXTENSIONS } from './package-entry.js'
import {
  appendFinding,
  currentOf,
  deleteTarget,
  findingsOfModule,
  getRun,
  updateRun,
} from './insights/repository.js'
import { FINDING_KINDS } from './insight-prompt.js'

/** 工具名；会话级注册，普通会话看不到。 */
export const SAVE_FINDINGS_TOOL = 'plugin_console_save_findings'
export const DELETE_FINDINGS_TOOL = 'plugin_console_delete_findings'

const CONFIDENCE_LEVELS = ['high', 'medium', 'low']
// 要点维度：界面按它分组，所以值必须稳定。`behavior` 是「实际会做什么」，
// `fact` 是「静态事实」（默认端口、优先级链），两者都不是触发条件，但同样需要
// 自己的位置——否则模型只能把它们硬塞进 config / runtime 或 summary。
const CONDITION_KINDS = ['scope', 'preset', 'mode', 'config', 'runtime', 'session', 'behavior', 'fact', 'unknown']

// 结论正文（summary 与 resolved）不设字数上限：源码里只有求值表达式时，
// 把求值后的完整原始内容带回来正是 AI 分析的主要用途，长度由模型按内容判断。
// 只保留结构上限（要点条数、caveats 条数），避免一次提交变成一张无边界清单。
const MAX_CONDITIONS = 8
const MAX_CAVEATS = 3
// 每条要点 / 结论级证据各自最多核对多少行。与要点条数上限分开：共用一个常量会让
// 「要点越多、每条能带的证据越少」，那是由结构上限派生出来的限制，不是本意。
const MAX_EVIDENCE_PER_LIST = 8

// `network-endpoint` 的 payload 是页面直接渲染的字段（行内端点覆盖 + 结论块里的
// 「携带数据」）。只收认识的三样、不截断：长 URL 与多参数请求正是要完整看到的内容，
// 字数由模型判断；不认识的键不入库，免得自由字段堆进行内展示。
/**
 * 归一化 `network-endpoint` 的 payload。
 *
 * 用户对网络条目最关心的三件事就是「完整地址 / 方法 / 带什么数据」，其余键不入库。
 * 缺的字段直接省略，由界面按「有没有」决定显示，而不是留空字符串。
 * @param {string} kind - 结论种类。
 * @param {object} raw - 模型提交的 payload。
 * @returns {object} 归一化后的 payload。
 */
function normalizePayload(kind, raw) {
  if (kind !== 'network-endpoint') return raw
  const endpoint = typeof raw.endpoint === 'string' ? raw.endpoint.trim() : ''
  const method = typeof raw.method === 'string' ? raw.method.trim().toUpperCase() : ''
  const data = (Array.isArray(raw.data) ? raw.data : [])
    .filter((text) => typeof text === 'string' && text.trim().length > 0)
    .map((text) => text.trim())
  return {
    ...(endpoint.length === 0 ? {} : { endpoint }),
    ...(method.length === 0 ? {} : { method }),
    ...(data.length === 0 ? {} : { data }),
  }
}

/**
 * 解析一条写入的目标：本轮清单条目或已有结论，**同一个锚点字符串**。
 *
 * 模型只认任务说明里出现过的锚点（每条标题 / 目录行的那一串），拿不到自由路径：
 * 锚点必须在本次选中集合或已有结论目录里，否则拒绝。选中与已有结论走同一个解析
 * 入口，所以「改上一条结论」和「写选中条目」没有第二套参数。
 * @param {string} key - 模型给的锚点。
 * @param {object} context - `{ items, catalog, insightState }`。
 * @returns {{target?: object, reason?: string}} 目标或拒绝原因。
 */
function resolveTarget(key, { items, catalog, insightState }) {
  if (typeof key !== 'string' || key.length === 0) return { reason: 'missing-target' }
  const item = items.get(key)
  if (item !== undefined) return { target: item }
  const entry = catalog.get(key)
  if (entry === undefined) return { reason: 'unknown-target' }
  // 已有结论必须仍然存在：已经删掉的目标不该借一次写入「复活」。
  const current = currentOf(findingsOfModule(insightState, entry.moduleName)).get(entry.targetKey)
  return current === undefined ? { reason: 'unknown-target' } : { target: entry }
}

/**
 * 一次工具调用的执行体。
 * @param {object} args - 模型参数。
 * @param {object} context - `{ run, insightState, packageDirs }`。
 * @returns {Promise<object>} `{ written, rejected, active }`。
 */
async function saveFindings(args, { run, insightState, packageDirs }) {
  const rejected = []
  const written = []
  if (typeof args?.runId !== 'string' || args.runId !== run.id) {
    return { written: [], rejected: [{ target: null, reason: 'run-mismatch' }], active: {} }
  }
  // 撤回 / 清空之后旧会话里的工具还挂着，必须在执行时再看一眼运行登记：
  // 登记不存在或已撤回，就不允许再写回结论。
  const stored = getRun(insightState, run.id)
  if (stored === undefined || stored.status === 'retracted') {
    return { written: [], rejected: [{ target: null, reason: 'run-retracted' }], active: {} }
  }
  const items = new Map(run.selection.map((item) => [item.targetKey, item]))
  // 已有结论也是同一套锚点：目录与选中集合共用 `resolveTarget`。
  const catalog = new Map((Array.isArray(run.catalog) ? run.catalog : []).map((entry) => [entry.targetKey, entry]))
  const cache = new Map()
  // 这一批是同一个 run 的第几次提交：模型可以分多次调用，结论仍全部挂在
  // 这一个 run 下，靠 `submission` + `revision` 能追回「哪次调用写的哪一版」。
  const submission = (typeof stored.submissions === 'number' ? stored.submissions : 0) + 1

  for (const raw of Array.isArray(args?.findings) ? args.findings : []) {
    const resolved = resolveTarget(raw?.target, { items, catalog, insightState })
    if (resolved.reason !== undefined) {
      rejected.push({ target: typeof raw?.target === 'string' ? raw.target : null, reason: resolved.reason })
      continue
    }
    const item = resolved.target
    const checked = await validateFinding(item, raw, packageDirs, cache)
    if (checked.reason !== undefined) {
      rejected.push({ target: item.targetKey, reason: checked.reason })
      continue
    }
    const record = await appendFinding(insightState, {
      runId: run.id,
      scope: item.scope,
      targetKey: item.targetKey,
      anchor: item.anchor,
      summary: checked.summary,
      conditions: checked.conditions,
      caveats: checked.caveats,
      confidence: checked.confidence,
      evidence: checked.evidence,
      submission,
      sourceStamp: typeof run.stamps?.[item.moduleName] === 'string' ? run.stamps[item.moduleName] : '',
      ...(typeof run.model === 'string' && run.model.length > 0 ? { model: run.model } : {}),
      ...(checked.kind === undefined ? {} : { kind: checked.kind }),
      ...(checked.payload === undefined ? {} : { payload: checked.payload }),
      ...(checked.resolved === undefined ? {} : { resolved: checked.resolved }),
    })
    written.push({ target: item.targetKey, findingId: record.id, revision: record.revision })
  }

  // 写了结论才算 saved；全被拒时保持 dispatched，界面还能显示「分析中」。
  // `submissions` 记在 run 上：分多次提交不会分裂出第二个运行登记。
  if (written.length > 0) await updateRun(insightState, run.id, 'saved', { submissions: submission })

  const active = {}
  for (const item of run.selection) {
    const current = currentOf(findingsOfModule(insightState, item.moduleName)).get(item.targetKey)
    if (current !== undefined) active[item.targetKey] = current.id
  }
  return { written, rejected, active }
}

/**
 * 校验一条结论。
 * @param {object} item - 清单项。
 * @param {object} raw - 模型提交的结论。
 * @param {Map<string, string>} packageDirs - 模块 → 包目录。
 * @param {Map<string, number | null>} cache - 文件行数缓存。
 * @returns {Promise<object>} 校验后的字段，或 `{ reason }`。
 */
async function validateFinding(item, raw, packageDirs, cache) {
  const summary = typeof raw?.summary === 'string' ? raw.summary.trim() : ''
  if (summary.length === 0) return { reason: 'missing-summary' }

  const confidence = CONFIDENCE_LEVELS.includes(raw?.confidence) ? raw.confidence : 'low'

  let kind
  let payload
  if (raw?.kind !== undefined) {
    if (!FINDING_KINDS.includes(raw.kind)) return { reason: 'unknown-kind' }
    if (raw.payload === null || typeof raw.payload !== 'object' || Array.isArray(raw.payload)) {
      return { reason: 'missing-payload' }
    }
    kind = raw.kind
    payload = normalizePayload(kind, raw.payload)
  }

  const conditions = []
  for (const condition of Array.isArray(raw?.conditions) ? raw.conditions.slice(0, MAX_CONDITIONS) : []) {
    const text = typeof condition?.text === 'string' ? condition.text.trim() : ''
    if (text.length === 0) continue
    const sanitized = await sanitizeEvidence(item.moduleName, condition?.evidence, packageDirs, cache)
    conditions.push({
      kind: CONDITION_KINDS.includes(condition?.kind) ? condition.kind : 'unknown',
      text,
      evidence: sanitized.evidence,
      ...(sanitized.unverified > 0 ? { unverified: sanitized.unverified } : {}),
    })
  }

  const caveats = (Array.isArray(raw?.caveats) ? raw.caveats : [])
    .filter((text) => typeof text === 'string' && text.trim().length > 0)
    .slice(0, MAX_CAVEATS)
    .map((text) => text.trim())

  // 完整内容原样保留：它往往是从源码求值 / 拼接出来的原始内容，截断等于把用户
  // 最想看到的那部分削掉。长度由模型自己判断。
  const resolvedText = typeof raw?.resolved === 'string' ? raw.resolved.trim() : ''
  const resolved = resolvedText.length === 0 ? undefined : resolvedText

  const evidence = (await sanitizeEvidence(item.moduleName, raw?.evidence, packageDirs, cache)).evidence

  return { summary, confidence, conditions, caveats, evidence, kind, payload, resolved }
}

/**
 * 证据核对：只接受包内真实文件与存在的行号。
 *
 * 包外的路径直接丢掉（那一定是编的）；包内但读不到 / 行号越界的保留并标
 * `verified: false`，让页面上「有一条没核实」可见，而不是假装它成立。
 * @param {string} moduleName - 包名。
 * @param {unknown} list - `[{ file, line }]`。
 * @param {Map<string, string>} packageDirs - 模块 → 包目录。
 * @param {Map<string, number | null>} cache - 文件行数缓存。
 * @returns {Promise<{evidence: object[], unverified: number}>} 证据与未核实条数。
 */
async function sanitizeEvidence(moduleName, list, packageDirs, cache) {
  const evidence = []
  let unverified = 0
  const dir = packageDirs.get(moduleName)
  for (const entry of Array.isArray(list) ? list.slice(0, MAX_EVIDENCE_PER_LIST) : []) {
    const file = typeof entry?.file === 'string' ? entry.file : ''
    const line = Number(entry?.line)
    if (file.length === 0 || !Number.isInteger(line) || line < 1) {
      unverified++
      continue
    }
    const check = await checkLine(dir, file, line, cache)
    if (check === 'outside') {
      // 包外路径一律丢弃：留着它只会把编造的证据当成事实展示。
      unverified++
      continue
    }
    if (check === 'ok') evidence.push({ file, line })
    else {
      unverified++
      evidence.push({ file, line, verified: false })
    }
  }
  return { evidence, unverified }
}

/**
 * 一个证据行的核对结果。
 * @param {string | undefined} dir - 包目录。
 * @param {string} file - 包内相对路径。
 * @param {number} line - 行号。
 * @param {Map<string, number | null>} cache - 文件行数缓存。
 * @returns {Promise<'ok' | 'unverified' | 'outside'>} 结果。
 */
async function checkLine(dir, file, line, cache) {
  if (typeof dir !== 'string' || dir.length === 0) return 'unverified'
  const root = path.resolve(dir)
  const absolute = path.resolve(root, file)
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return 'outside'
  if (!SOURCE_EXTENSIONS.some((ext) => absolute.endsWith(ext))) return 'unverified'
  const key = absolute
  let count = cache.get(key)
  if (count === undefined) {
    const text = await readTextFile(absolute)
    count = text === null ? null : text.split('\n').length
    cache.set(key, count)
  }
  if (count === null) return 'unverified'
  return line <= count ? 'ok' : 'unverified'
}

/**
 * 构造会话级工具定义。宿主强制 `output` 声明，缺了会在注册时抛错。
 * @param {{run: object, insightState: object, packageDirs: Map<string, string>}} context - 执行上下文。
 * @returns {object} 工具定义。
 */
export function createSaveFindingsTool(context) {
  return {
    name: SAVE_FINDINGS_TOOL,
    description: '当需要把新增持久化的结论或者更新已有旧结论时使用（只追加，旧版本留在历史里）。runId 与 target 取自任务说明；一次对话中可多次使用以分批提交结论。除 target / summary 外的字段都可省略不写（只写最重要的即可，在精不在多）',
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '任务说明里的 runId' },
        summary: { type: 'string', description: '这次分析的总体结论（可选）' },
        findings: {
          type: 'array',
          description: '有变化的条目；未提交的保持原结论',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: '条目锚点，就是任务说明里每条标题 / 目录行的那一串' },
              summary: { type: 'string', description: '一句话总述：直接回答用户对这一类条目最关心的问题，让不读源码的人也能看懂；不在这里分节或堆条件' },
              resolved: { type: 'string', description: '结构字段装不下的完整内容：整段提示词正文、大段常量、请求体全文等；网络端点只写进 payload.endpoint，不要在这里重复' },
              kind: { type: 'string', enum: FINDING_KINDS, description: '网络条目能定位请求时用 network-endpoint，其它结论省略' },
              payload: {
                type: 'object',
                description: 'network-endpoint 专用：请求打到哪、带什么',
                properties: {
                  endpoint: { type: 'string', description: '完整请求地址（含 query）' },
                  method: { type: 'string', description: 'HTTP 方法' },
                  data: { type: 'array', items: { type: 'string' }, description: '携带的数据：query 参数 / body 字段 / header，一条一项，界面逐条展示' },
                },
              },
              conditions: {
                type: 'array',
                description: '结论要点，一条一个维度；通常 1～3 条即可，界面按 kind 分组、组内逐条展示',
                items: {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: CONDITION_KINDS, description: '这条要点属于哪个维度' },
                    text: { type: 'string', description: '这一维度下的具体内容（事实 / 条件 / 行为）' },
                    evidence: { type: 'array', items: { type: 'object' }, description: '支持这条要点的源码行 [{ file, line }]；只挂最能支撑结论的那一行即可' },
                  },
                  required: ['text'],
                },
              },
              caveats: { type: 'array', items: { type: 'string' }, description: '没弄清的地方（最多 3 条），一条一项' },
              confidence: { type: 'string', enum: CONFIDENCE_LEVELS, description: '结论把握' },
              evidence: { type: 'array', items: { type: 'object' }, description: '结论级证据：不属于任何单一要点的源码行 [{ file, line }]' },
            },
            required: ['target', 'summary'],
          },
        },
      },
      required: ['runId'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          written: { type: 'array' },
          rejected: { type: 'array' },
          active: { type: 'object' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: (args) => saveFindings(args, context),
  }
}

/**
 * 一次删除调用的执行体。
 *
 * 与写回分开之后，两件事各自只有一种语义：写回永远只追加，删除永远清空历史。
 * 删除的粒度是条目而不是单条 revision——`deleteTarget` 按 `targetKey` 硬删，
 * 连前几次分析写过的版本一起清掉，所以这个动作必须由模型显式调用。
 * @param {object} args - 模型参数 `{ runId, targets }`。
 * @param {object} context - `{ run, insightState }`。
 * @returns {Promise<object>} `{ deleted, rejected }`。
 */
async function deleteFindings(args, { run, insightState }) {
  if (typeof args?.runId !== 'string' || args.runId !== run.id) {
    return { deleted: [], rejected: [{ target: null, reason: 'run-mismatch' }] }
  }
  // 撤回之后连删除也不放行：运行登记已经不成立，任何写回旧会话的动作都该失败。
  const stored = getRun(insightState, run.id)
  if (stored === undefined || stored.status === 'retracted') {
    return { deleted: [], rejected: [{ target: null, reason: 'run-retracted' }] }
  }
  const items = new Map(run.selection.map((item) => [item.targetKey, item]))
  const catalog = new Map((Array.isArray(run.catalog) ? run.catalog : []).map((entry) => [entry.targetKey, entry]))
  const deleted = []
  const rejected = []
  for (const key of Array.isArray(args?.targets) ? args.targets : []) {
    // 选中条目与已有结论共用同一套锚点，删除也只需要一个列表。
    const target = items.get(key) ?? catalog.get(key)
    if (target === undefined) {
      rejected.push({ target: typeof key === 'string' ? key : null, reason: 'unknown-target' })
      continue
    }
    deleted.push({ target: target.targetKey, removed: await deleteTarget(insightState, target.targetKey) })
  }
  return { deleted, rejected }
}

/**
 * 构造删除工具定义。
 * @param {{run: object, insightState: object}} context - 执行上下文。
 * @returns {object} 工具定义。
 */
export function createDeleteFindingsTool(context) {
  return {
    name: DELETE_FINDINGS_TOOL,
    description: '删除条目对应的已有结论（含历史版本）。只在旧结论完全作废、且没有可写的新结论时使用；要更新结论请用 '
      + SAVE_FINDINGS_TOOL,
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: '任务说明里的 runId' },
        targets: {
          type: 'array',
          items: { type: 'string' },
          description: '条目锚点（选中条目或已有结论都可以）；每个会连同它的全部历史版本一起删除',
        },
      },
      required: ['runId', 'targets'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          deleted: { type: 'array' },
          rejected: { type: 'array' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: (args) => deleteFindings(args, context),
  }
}
