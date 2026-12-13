/**
 * 人工改写一条 AI 结论。
 *
 * 改写不是覆盖：它按「同一目标再写一条」的既有语义追加一条修订，当前值换成它，
 * 原来的模型结论留在历史里（AI 分析页的「旧版本」）。这样「模型说的」与「人改过的」
 * 始终能分开看，撤回一次分析也仍然是一次运行一个整体。
 *
 * 客户端只能改文字：`scope` / `anchor` / `runId` / `sourceStamp` 与证据行全部从
 * 原结论复制。证据按 `source` 序号回到原要点去取，人工无法凭空造一行源码证据。
 * 端点的归一化与结构上限直接复用 `insight-tools.js`，与模型写入同一套口径。
 * @module dsh-plugin-console/host/insights/manual-edit
 */

import { appendFinding, currentFindingOf } from './repository.js'
import { CONDITION_KINDS, MAX_CAVEATS, MAX_CONDITIONS, normalizePayload } from './finding-shape.js'

/**
 * 字段是不是一个普通的 payload 对象。数组与 null 都不算。
 * @param {unknown} value - 待判断的值。
 * @returns {boolean} 是否是对象。
 */
function isPayloadObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 把客户端提交的要点并回原结论：文字按提交的，证据按 `source` 序号取。
 * @param {object[]} submitted - 客户端提交的要点。
 * @param {object[]} original - 原结论的要点。
 * @returns {object[]} 可落库的要点。
 */
function mergeConditions(submitted, original) {
  const conditions = []
  for (const raw of Array.isArray(submitted) ? submitted.slice(0, MAX_CONDITIONS) : []) {
    const text = typeof raw?.text === 'string' ? raw.text.trim() : ''
    if (text.length === 0) continue
    const source = Number.isInteger(raw?.source) && raw.source >= 0 && raw.source < original.length
      ? original[raw.source]
      : undefined
    const evidence = Array.isArray(source?.evidence) ? source.evidence : []
    conditions.push({
      kind: CONDITION_KINDS.includes(raw?.kind) ? raw.kind : 'unknown',
      text,
      evidence,
      ...(Number.isInteger(source?.unverified) && source.unverified > 0 ? { unverified: source.unverified } : {}),
    })
  }
  return conditions
}

/**
 * 应用一次人工改写。
 *
 * 「没有这条结论」与「概述为空」都是业务结果：路由用 200 + `ok:false` 返回，
 * 让界面能说清失败原因，而不是把一条用户可修正的输入当成服务器错误。
 * @param {object} state - 分析存储状态。
 * @param {object} input - 请求体：`{ targetKey, summary, conditions?, caveats?, resolved?, payload? }`。
 * @returns {Promise<{ok: true, finding: object} | {ok: false, reason: string}>} 写入结果。
 */
export async function applyManualEdit(state, input) {
  const targetKey = typeof input?.targetKey === 'string' ? input.targetKey.trim() : ''
  const current = currentFindingOf(state, targetKey)
  if (current === undefined) return { ok: false, reason: 'unknown-target' }

  const summary = typeof input?.summary === 'string' ? input.summary.trim() : ''
  if (summary.length === 0) return { ok: false, reason: 'missing-summary' }

  const originalConditions = Array.isArray(current.conditions) ? current.conditions : []
  const conditions = mergeConditions(input?.conditions, originalConditions)

  const caveats = (Array.isArray(input?.caveats) ? input.caveats : [])
    .filter((text) => typeof text === 'string' && text.trim().length > 0)
    .slice(0, MAX_CAVEATS)
    .map((text) => text.trim())

  const resolvedText = typeof input?.resolved === 'string' ? input.resolved.trim() : ''
  const resolved = resolvedText.length === 0 ? undefined : resolvedText

  // 端点只属于 network-endpoint：旧结论没有这个结构时原样保留（通常是 undefined），
  // 不因为一次文字改写就把结构化请求悄悄丢掉。
  let payload
  if (current.kind === 'network-endpoint') {
    if (input?.payload === undefined) payload = current.payload
    else if (isPayloadObject(input.payload)) payload = normalizePayload(current.kind, input.payload)
    else return { ok: false, reason: 'bad-payload' }
  } else if (isPayloadObject(current.payload)) {
    payload = current.payload
  }

  const record = await appendFinding(state, {
    runId: current.runId,
    scope: current.scope,
    targetKey,
    anchor: current.anchor,
    summary,
    conditions,
    caveats,
    // 置信度、证据与扫描戳属于原结论的「事实底座」：人工改的是文字，不是事实来源。
    confidence: typeof current.confidence === 'string' ? current.confidence : 'low',
    evidence: Array.isArray(current.evidence) ? current.evidence : [],
    sourceStamp: typeof current.sourceStamp === 'string' ? current.sourceStamp : '',
    editedBy: 'user',
    ...(typeof current.kind === 'string' ? { kind: current.kind } : {}),
    ...(payload === undefined ? {} : { payload }),
    ...(resolved === undefined ? {} : { resolved }),
  })
  return { ok: true, finding: record }
}
