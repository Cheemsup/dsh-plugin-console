/**
 * AI 分析的清单、运行与结论出口。
 *
 * 结论是**每请求现读**的 extras，不拼进 20 秒聚合缓存：否则新结论要等缓存过期
 * 才出现。快照本身仍走缓存——这里只需要它给出当前扫描事实，用来解析结论的
 * `attached / shifted / stale / orphan` 四档。
 *
 * 四段语义各不相同：
 *   - `plan` 只解析、不调模型、不建会话；
 *   - `run` 校验清单仍有效、解析逐条批注，把清单与批注写进 `runs`，并在**已存在的**
 *     agent scope 上注册任务说明与写工具；它不调模型，首句由客户端发；
 *   - `edit-target` 是人工改写：追加一条修订，事实底座（锚点 / 运行 / 置信度 / 证据）
 *     全部沿用原结论，不需要快照；
 *   - `list` 只读。
 * 业务性的「没有结论 / 清单过期 / 会话还没起来」不是 HTTP 错误，一律 200 + 结构化结果。
 * @module dsh-plugin-console/host/routes/insights
 */

import { jsonError, jsonOk, readJsonBody, wantsFresh } from '../http.js'
import { readSnapshot } from '../snapshot.js'
import { parseSelection, sourceStampOf } from '../insights/items.js'
import {
  catalogOf,
  clearInsights,
  createRun,
  deleteRunFindings,
  deleteTarget,
  findRunBySession,
  getRun,
  resolveAll,
  resolveHistory,
  runsSummary,
  updateRun,
} from '../insights/repository.js'
import { dropSelection, getSelection, normalizeAnnotations, publicItemOf, putSelection, readsOf } from '../insights/selection.js'
import { applyManualEdit } from '../insights/manual-edit.js'
import { ensureInsightStore } from '../insights/store.js'
import {
  applyInsightSession,
  disposeAllInsightSessions,
  disposeInsightSession,
} from '../insight-session.js'
import { readModel } from '../preview-conditions.js'

/** 确认层必须原样告诉用户的那句话：源码会离开本机、并留在会话记录里。 */
const PRIVACY_NOTE = '开启分析后将会新建会话并将选中条目交由模型，与此相关的源码将被读取和用于分析'

/** 等 agent 发布的轮询：客户端 create 返回时理论上已在册，仍留一点余量。 */
const AGENT_WAIT_MS = 1500
const AGENT_POLL_MS = 100

/**
 * @param {object} ctx - host 插件上下文。
 * @param {object} insightState - 分析存储状态。
 * @returns {Function} fetch 处理函数。
 */
export function createInsightsRoute(ctx, insightState) {
  return async (request) => {
    const body = await readJsonBody(request)
    const action = typeof body?.action === 'string' && body.action.length > 0 ? body.action : 'list'
    if (action !== 'list' && action !== 'plan' && action !== 'run' && action !== 'run-status'
      && action !== 'delete-target' && action !== 'delete-run' && action !== 'clear'
      && action !== 'edit-target') {
      return jsonError(400, 'unknown action')
    }

    await ensureInsightStore(ctx, insightState)

    // 清空是独立的显式动作：它不跟随模板清理，也不会被快照刷新捎带触发。
    // 同时卸载活会话上的 section 与写工具，避免清空后旧会话又写回结论。
    if (action === 'clear') {
      const removed = await clearInsights(insightState)
      await disposeAllInsightSessions()
      return jsonOk({ ok: true, removed })
    }

    // 人工改写只动结论文字，不需要快照：它回答的是「这条结论现在写了什么」，
    // 与当前扫描是否还挂得上无关（挂不上的条目同样允许改写）。
    if (action === 'edit-target') {
      return jsonOk(await applyManualEdit(insightState, body))
    }

    // 删除与撤回只动结论，不需要快照：结论已经不在了才是它要回答的事。
    if (action === 'delete-target') {
      const targetKey = typeof body?.targetKey === 'string' ? body.targetKey : ''
      const removed = await deleteTarget(insightState, targetKey)
      return jsonOk({ ok: removed > 0, removed })
    }
    if (action === 'delete-run') {
      const runId = typeof body?.runId === 'string' ? body.runId : ''
      const run = getRun(insightState, runId)
      const removed = await deleteRunFindings(insightState, runId)
      if (run !== undefined) {
        await updateRun(insightState, runId, 'retracted')
        // 只有这个会话已经没有其它有效运行时才卸载：同一会话若还有更新的一次
        // 分析，卸载会把它的 section 与工具一起摘掉。
        if (findRunBySession(insightState, run.sessionId) === undefined) {
          await disposeInsightSession(run.sessionId)
        }
      }
      return jsonOk({ ok: true, removed })
    }

    // 首句没发出去只改运行状态：它不需要快照，也不该因快照失败而丢掉这次登记。
    if (action === 'run-status') {
      const runId = typeof body?.runId === 'string' ? body.runId : ''
      // 客户端只能上报「首句失败」；其它状态由工具写入推进，不接受外部指定。
      if (body?.status !== 'dispatch-failed') return jsonError(400, 'unsupported status')
      if (getRun(insightState, runId) === undefined) return jsonOk({ ok: false, reason: 'unknown-run' })
      await updateRun(insightState, runId, 'dispatch-failed')
      return jsonOk({ ok: true })
    }

    const snapshot = await readSnapshot(ctx, { fresh: wantsFresh(request) })
    const entries = snapshot?.entries

    if (action === 'plan') {
      const parsed = parseSelection(entries, body?.targets)
      // 有一条解析不出来就整份拒绝：确认层必须能解释「为什么这几条不行」，
      // 静默丢掉会让用户以为选中的都发出去了。
      if (parsed.rejected.length > 0) {
        return jsonOk({ ok: false, reason: 'selection-invalid', items: [], rejected: parsed.rejected })
      }
      const warnings = []
      const model = readModel(ctx, warnings)
      const record = putSelection(insightState, parsed.items)
      return jsonOk({
        ok: true,
        selectionId: record.id,
        items: parsed.items.map(publicItemOf),
        reads: readsOf(parsed.items),
        model,
        warnings,
        // 分析会话建在默认工作区里，否则它会落到「未分组」——那是宿主给没有归属的
        // 会话留的兜底位置，不是用户日常看的分组。取第一个工作区：首次使用时创建的
        // 默认工作区会被注册表排在最前。
        workspace: defaultWorkspaceOf(ctx),
        privacy: PRIVACY_NOTE,
      })
    }

    if (action === 'run') {
      const selection = getSelection(insightState, body?.selectionId)
      if (selection === undefined) return jsonOk({ ok: false, reason: 'selection-expired' })
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
      if (sessionId.length === 0) return jsonError(400, 'missing sessionId')
      // 批注在确认层里现写，所以随 `run` 提交而不是随 `plan`：有一条认不出就整份拒绝，
      // 与清单校验同一口径——静默丢掉会让用户以为批注已经发给模型了。
      const annotations = normalizeAnnotations(selection.items, body?.annotations)
      if (annotations.rejected.length > 0) {
        return jsonOk({ ok: false, reason: 'bad-annotations', rejected: annotations.rejected })
      }
      const agent = await waitForAgent(ctx, sessionId)
      if (agent === undefined) return jsonOk({ ok: false, reason: 'no-agent' })

      const { packages, stamps } = moduleFactsOf(entries, selection.items)
      // 已有结论目录：本次涉及的插件里，之前任意一次分析写下的当前结论。
      // 选中条目本身已经能按锚点写回，不必再进目录。
      const selectedKeys = new Set(selection.items.map((item) => item.targetKey))
      const catalog = catalogOf(insightState, packages.map((pkg) => pkg.moduleName))
        .filter((entry) => !selectedKeys.has(entry.targetKey))
      // 会话由客户端用默认设置新建，所以这次分析用的就是宿主默认模型。把它记在
      // run 上，工具写结论时再落到每条结论里——页面上要能写出「谁说的」。
      const model = readModel(ctx, [])
      const run = await createRun(insightState, {
        sessionId,
        selection: selection.items,
        packages,
        stamps,
        catalog,
        notes: annotations.notes,
        ...(typeof snapshot?.profile?.home === 'string' ? { home: snapshot.profile.home } : {}),
        ...(model === null ? {} : { model: model.provider + ' / ' + model.model }),
        summary: `AI 分析 · ${new Set(selection.items.map((item) => item.moduleName)).size} 个插件`,
      })
      const applied = await applyInsightSession(agent, run, insightState)
      dropSelection(insightState, body.selectionId)
      if (applied.applied !== true) {
        return jsonOk({ ok: false, reason: 'apply-failed', detail: applied.reason, runId: run.id })
      }
      return jsonOk({ ok: true, runId: run.id, sessionId })
    }

    const moduleName = typeof body?.moduleName === 'string' && body.moduleName.length > 0
      ? body.moduleName
      : undefined
    const items = resolveAll(insightState, entries)
    // 被新修订覆盖掉的旧结论单独返回：能力面只挂当前值，AI 分析页要标成
    // 「旧版本」并保留可以查阅的历史。
    const history = resolveHistory(insightState, entries)
    return jsonOk({
      ok: true,
      items: moduleName === undefined ? items : items.filter((row) => row.moduleName === moduleName),
      history: moduleName === undefined ? history : history.filter((row) => row.moduleName === moduleName),
      // 会话页的「AI 分析」标签与筛选读这一份；结论仍按模块懒取。
      runs: runsSummary(insightState).filter((run) => typeof run.sessionId === 'string' && run.sessionId.length > 0),
      // 存储不可用时结论只活到本进程结束，界面要能说清这一点。
      storage: insightState.domain === undefined ? 'memory' : 'domain',
    })
  }
}

/**
 * 默认工作区：注册表里排第一的那个。
 *
 * 首次使用时创建的默认工作区会被 `createCanonical` 前插到显示顺序最前；用户之后
 * 手动调整顺序时，这里跟随当前顺序——「默认分组」以用户在侧边栏看到的第一个为准。
 * 没有工作区时返回 null，客户端退回不指定分组（宿主会把它放进「未分组」）。
 * @param {object} ctx - host 插件上下文。
 * @returns {{id: string, title: string} | null} 工作区身份与展示名。
 */
export function defaultWorkspaceOf(ctx) {
  let list
  try {
    list = ctx.get('workspaceRegistry')?.list?.()
  } catch {
    list = undefined
  }
  const first = Array.isArray(list) ? list[0] : undefined
  if (first === undefined || typeof first.id !== 'string') return null
  const title = typeof first.title === 'string' && first.title.length > 0
    ? first.title
    : (typeof first.path === 'string' && first.path.length > 0 ? first.path : first.id)
  return { id: first.id, title }
}

/**
 * 清单涉及的模块 → 包目录与扫描戳。
 *
 * 工具校验证据、提示词给包目录都要用；同一模块只取第一条有包目录的条目。
 * @param {object[]} entries - 当前快照条目。
 * @param {object[]} items - 已解析的清单项。
 * @returns {{packages: object[], stamps: object}} 包目录与扫描戳。
 */
function moduleFactsOf(entries, items) {
  const byModule = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (typeof entry?.moduleName !== 'string') continue
    if (!byModule.has(entry.moduleName)) byModule.set(entry.moduleName, entry)
  }
  const packages = []
  const stamps = {}
  for (const moduleName of new Set(items.map((item) => item.moduleName))) {
    const entry = byModule.get(moduleName)
    if (entry === undefined) continue
    if (typeof entry.packageDir === 'string') packages.push({ moduleName, packageDir: entry.packageDir })
    stamps[moduleName] = sourceStampOf(entry)
  }
  return { packages, stamps }
}

/**
 * 等会话的 agent 发布。
 * @param {object} ctx - host 插件上下文。
 * @param {string} sessionId - 会话 id。
 * @returns {Promise<object | undefined>} 活的 agent。
 */
async function waitForAgent(ctx, sessionId) {
  const deadline = Date.now() + AGENT_WAIT_MS
  for (;;) {
    const agent = ctx.get('agents')?.get?.(sessionId)
    if (agent !== undefined) return agent
    if (Date.now() >= deadline) return undefined
    await new Promise((resolve) => setTimeout(resolve, AGENT_POLL_MS))
  }
}
