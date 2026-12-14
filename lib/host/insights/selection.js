/**
 * 分析清单的短时句柄与「将要读什么」的说明。
 *
 * `selectionId` 只活在宿主内存里：它回答「用户刚才圈定了哪几条」，活过确认层就够。
 * 真正落库的是 `runs` 与 `findings`（阶段 4），这里不做持久化——句柄过期后用户
 * 重新选择即可，不会留下一条指向不存在的清单的记录。
 * @module dsh-plugin-console/host/insights/selection
 */

import { anchorKeyOf, anchorOfKey } from './items.js'

/** 句柄有效期：够用户读完确认层、切个标签再回来；过期后重新选择。 */
export const SELECTION_TTL_MS = 10 * 60 * 1000

/**
 * 单条批注的长度上限。
 *
 * 批注会逐条写进会话级任务说明，是提示词的一部分；上限只用来挡住误粘贴的整段
 * 源码，不限制用户表达。客户端用同一个数字限制输入框，两边不各定一套。
 */
export const MAX_NOTE_LENGTH = 500

/** 同时保留的句柄上限：连点确认不该让内存无限增长。 */
const MAX_SELECTIONS = 20

/** 生成一个清单句柄。 */
export function newSelectionId() {
  return 'sel-' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4)
}

/**
 * 保存一份已解析的清单。
 * @param {object} state - 分析存储状态（`selections` 挂在它上面）。
 * @param {object[]} items - `parseSelection` 的结果。
 * @returns {object} 句柄记录。
 */
export function putSelection(state, items) {
  const now = Date.now()
  prune(state, now)
  const record = { id: newSelectionId(), items, createdAt: now }
  state.selections.set(record.id, record)
  while (state.selections.size > MAX_SELECTIONS) {
    let oldest
    for (const entry of state.selections.values()) {
      if (oldest === undefined || entry.createdAt < oldest.createdAt) oldest = entry
    }
    state.selections.delete(oldest.id)
  }
  return record
}

/**
 * 清掉过期句柄；每次写入前跑一次，读路径只检查自己那一条。
 * @param {object} state - 分析存储状态。
 * @param {number} now - 当前时间。
 * @returns {void}
 */
function prune(state, now) {
  for (const [key, record] of state.selections) {
    if (now - record.createdAt > SELECTION_TTL_MS) state.selections.delete(key)
  }
}

/**
 * 读一份清单；过期即作废。
 * @param {object} state - 分析存储状态。
 * @param {string} id - 句柄。
 * @returns {object | undefined} 记录。
 */
export function getSelection(state, id) {
  if (typeof id !== 'string' || id.length === 0) return undefined
  const record = state.selections.get(id)
  if (record === undefined) return undefined
  if (Date.now() - record.createdAt > SELECTION_TTL_MS) {
    state.selections.delete(id)
    return undefined
  }
  return record
}

/**
 * 主动丢掉一个句柄（取消确认、发起完成）。
 * @param {object} state - 分析存储状态。
 * @param {string} id - 句柄。
 * @returns {void}
 */
export function dropSelection(state, id) {
  if (typeof id === 'string') state.selections.delete(id)
}

/**
 * 把客户端提交的逐条批注解析成「锚点 → 批注」。
 *
 * 客户端只带 `{ moduleName, kind, key, note }`；身份用与清单解析同一套规则
 * （`anchorOfKey` + `anchorKeyOf`）换算成规范锚点，因此批注只能落在本次清单里
 * 的条目上——不认客户端自造的锚点串。
 *
 * 空批注直接忽略（用户点开输入框又清空，不该成为一条错误）；认不出的条目与
 * 超长批注按条拒绝并带原因，让确认层能说清「哪一条没交上去」。
 * @param {object[]} items - 本次清单项（`parseSelection` 的结果）。
 * @param {unknown} input - 请求里的 `annotations`。
 * @returns {{notes: object, rejected: object[]}} 锚点 → 批注，以及被拒的条目。
 */
export function normalizeAnnotations(items, input) {
  const allowed = new Set((Array.isArray(items) ? items : []).map((item) => item.targetKey))
  const notes = {}
  const rejected = []
  if (input === undefined || input === null) return { notes, rejected }
  if (!Array.isArray(input)) return { notes, rejected: [{ targetKey: '', reason: 'bad-request' }] }
  for (const row of input) {
    const note = typeof row?.note === 'string' ? row.note.trim() : ''
    if (note.length === 0) continue
    const moduleName = typeof row?.moduleName === 'string' ? row.moduleName : ''
    const kind = typeof row?.kind === 'string' ? row.kind : ''
    const key = typeof row?.key === 'string' ? row.key : ''
    const anchor = anchorOfKey(kind, key)
    const targetKey = anchor === undefined || moduleName.length === 0
      ? ''
      : anchorKeyOf(kind, moduleName, anchor)
    if (targetKey.length === 0 || !allowed.has(targetKey)) {
      rejected.push({ moduleName, kind, key, reason: 'unknown-target' })
      continue
    }
    if (note.length > MAX_NOTE_LENGTH) {
      rejected.push({ moduleName, kind, key, reason: 'note-too-long' })
      continue
    }
    notes[targetKey] = note
  }
  return { notes, rejected }
}

/**
 * 确认层展示的公开条目：只给身份、展示名与锚点，不带 `facts`。
 *
 * `facts` 里的提示词正文属于源码片段，确认层不需要它，也不该让它多走一趟客户端。
 * @param {object} item - 解析出的清单项。
 * @returns {object} 公开条目。
 */
export function publicItemOf(item) {
  const anchor = item.anchor ?? {}
  let label
  if (item.scope === 'site') label = `${anchor.file}:${anchor.line} ${anchor.label ?? ''}`.trim()
  else if (item.scope === 'patch') label = `${anchor.file}:${anchor.line} ${anchor.name ?? ''}`.trim()
  else if (item.scope === 'route') label = String(anchor.path ?? '')
  else if (item.scope === 'origin') label = String(anchor.origin ?? '')
  else if (item.scope === 'prompt') label = String(anchor.name ?? '')
  else label = item.moduleName
  return {
    scope: item.scope,
    moduleName: item.moduleName,
    targetKey: item.targetKey,
    label,
    anchor,
  }
}

/**
 * 「将要读取的源码范围」。
 *
 * 具体行是静态扫描给出的锚点；包目录单独列一条，因为 Agent 会按需翻页，
 * 范围不由这里的行号封顶。确认层据此如实说明，而不是给出一个假装精确的文件清单。
 * @param {object[]} items - 解析出的清单项。
 * @returns {object[]} `{ moduleName, file?, line?, wholePackage? }` 列表。
 */
export function readsOf(items) {
  const out = []
  const seen = new Set()
  const modules = []
  const push = (moduleName, file, line) => {
    const key = moduleName + '|' + file + '|' + line
    if (seen.has(key)) return
    seen.add(key)
    out.push({ moduleName, file, line })
  }
  for (const item of items) {
    if (!modules.includes(item.moduleName)) modules.push(item.moduleName)
    if (item.scope === 'site') {
      push(item.moduleName, item.anchor?.file, item.anchor?.line)
    } else if (item.scope === 'patch') {
      // 改写点有明确的行：确认层把它写进「将要读取的源码范围」。
      push(item.moduleName, item.anchor?.file, item.anchor?.line)
    } else if (item.scope === 'origin') {
      for (const member of item.anchor?.members ?? []) {
        const parsed = /^([^:]+):([^:]+):(\d+):(.+)$/.exec(member)
        if (parsed !== null) push(parsed[1], parsed[2], Number(parsed[3]))
      }
    } else if (item.scope === 'prompt') {
      for (const site of item.anchor?.sites ?? []) push(item.moduleName, site.file, site.line)
    }
  }
  for (const moduleName of modules) out.push({ moduleName, wholePackage: true })
  return out
}
