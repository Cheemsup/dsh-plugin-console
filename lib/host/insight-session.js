/**
 * 把分析任务说明与写工具注册到**目标会话的 agent scope**。
 *
 * 普通会话的工具列表必须完全不变，所以不做全局注册；会话结束或撤销 run 时，
 * 注册随 scope 一起消失。resume（从首页、侧边栏、搜索打开同一会话）会触发
 * `agent/created`，监听器按 sessionId 查 `runs` 重放一次。
 *
 * 监听器不能抛错：`agent/created` 是串行生命周期，一次失败会挡住后面的监听器。
 * @module dsh-plugin-console/host/insight-session
 */

import { buildInsightSection, SECTION_NAME, SECTION_ORDER } from './insight-prompt.js'
import { createDeleteFindingsTool, createSaveFindingsTool } from './insight-tools.js'
import { currentForTargets, findRunBySession } from './insights/repository.js'

/**
 * 进程级句柄表：键是 sessionId，值是撤销函数。
 *
 * 用独立的 `Symbol.for`，不与模板物化的 `appliedHandles` 混用——两份注册
 * 生命周期不同，互相 `await` 会串台。
 */
const HANDLE_KEY = Symbol.for('dsh-plugin-console.insightSessions')
const handles = globalThis[HANDLE_KEY] ?? (globalThis[HANDLE_KEY] = new Map())

/**
 * 安装 resume 重放监听器。
 * @param {object} ctx - host 插件上下文。
 * @param {object} insightState - 分析存储状态。
 * @returns {void}
 */
export function installInsightSessions(ctx, insightState) {
  ctx.on('agent/created', async ({ agent } = {}) => {
    try {
      const sessionId = agent?.id ?? agent?.session?.id
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      const run = findRunBySession(insightState, sessionId)
      if (run === undefined) return
      await applyInsightSession(agent, run, insightState)
    } catch (error) {
      ctx.logger?.warn?.('plugin-console: AI 分析会话注册失败：'
        + (error instanceof Error ? error.message : String(error)))
    }
  })
}

/**
 * 标题里允许出现的模块名字符数上限。
 *
 * 宿主按 `maxTitleBytes`（基础 bundle 是 80）截断标题；先把长包名压住，
 * 「等 N 个插件」才不会被截掉。
 */
const TITLE_MODULE_CHARS = 32

/**
 * 给分析会话一个确定的标题。
 *
 * 宿主的自动标题（`session-title-first-prompt-llm`）只读首条人类消息；分析会话的
 * 默认首句是固定的那句请求，无论选了什么条目，标题模型都只能写成「分析选定条目」
 * 这类通用句子。这里用选中的插件名显式命名一次——`rename` 记成用户来源，之后的
 * 自动修订就此停住，不会过一会儿又被模型改掉。
 * @param {object} ctx - host 插件上下文。
 * @param {string} sessionId - 分析会话 id。
 * @param {object} run - 运行记录（`selection` 里带模块名）。
 * @returns {void}
 */
export function titleInsightSession(ctx, sessionId, run) {
  try {
    const service = ctx?.get?.('sessionTitle')
    const session = ctx?.get?.('sessions')?.get?.(sessionId)
    if (typeof service?.rename !== 'function' || session === undefined) return
    service.rename(session, insightSessionTitleOf(run?.selection))
  } catch {
    // 标题只影响侧边栏可读性：服务缺席、会话还没进 store、标题为空都不该挡住发起。
  }
}

/**
 * 标题文本：`AI 分析 · 模块名`，多模块时补「等 N 个插件」。
 * @param {object[]} selection - run 的清单条目。
 * @returns {string} 标题。
 */
function insightSessionTitleOf(selection) {
  const modules = []
  for (const item of Array.isArray(selection) ? selection : []) {
    const name = item?.moduleName
    if (typeof name === 'string' && name.length > 0 && !modules.includes(name)) modules.push(name)
  }
  if (modules.length === 0) return 'AI 分析'
  const head = modules[0].length > TITLE_MODULE_CHARS
    ? modules[0].slice(0, TITLE_MODULE_CHARS - 1) + '…'
    : modules[0]
  return 'AI 分析 · ' + head + (modules.length > 1 ? ' 等 ' + modules.length + ' 个插件' : '')
}

/**
 * 把 run 上固定的目录条目补成提示词要的行。
 *
 * 锚点在建 run 时固定、之后不改；摘要按 targetKey 现读——这样模型改过一条结论后，
 * 会话里看到的仍是同一批锚点，不会因为版本变化而错位。目标已经被删掉的条目不再
 * 列出（工具那边也会拒绝）。
 * @param {object} run - 运行记录。
 * @param {object} insightState - 分析存储状态。
 * @returns {object[]} `{ targetKey, scope, moduleName, anchor, summary, confidence }`。
 */
function catalogForSection(run, insightState) {
  const entries = Array.isArray(run?.catalog) ? run.catalog : []
  if (entries.length === 0) return []
  const current = currentForTargets(insightState, entries.map((entry) => entry.targetKey))
  const rows = []
  for (const entry of entries) {
    const finding = current.get(entry.targetKey)
    if (finding === undefined) continue
    rows.push({
      targetKey: entry.targetKey,
      scope: entry.scope,
      moduleName: entry.moduleName,
      anchor: entry.anchor ?? {},
      summary: typeof finding.summary === 'string' ? finding.summary : '',
      confidence: typeof finding.confidence === 'string' ? finding.confidence : 'low',
    })
  }
  return rows
}

/**
 * 在一个活 agent 上注册 section 与工具。
 * @param {object} agent - 活的 agent（`ctx.get('agents').get(sessionId)`）。
 * @param {object} run - 运行记录。
 * @param {object} insightState - 分析存储状态。
 * @returns {Promise<{applied: boolean, reason?: string}>} 结果。
 */
export async function applyInsightSession(agent, run, insightState) {
  const sessionId = agent?.id ?? agent?.session?.id
  if (typeof sessionId !== 'string' || sessionId.length === 0) return { applied: false, reason: 'no-session' }
  await disposeHandle(sessionId)

  const current = currentForTargets(insightState, run.selection.map((item) => item.targetKey))
  const text = buildInsightSection(run, current, catalogForSection(run, insightState))
  const packageDirs = new Map(
    (Array.isArray(run.packages) ? run.packages : [])
      .map((pkg) => [pkg.moduleName, pkg.packageDir]),
  )

  const disposers = []
  let disposed = false
  const handle = {
    async dispose() {
      // 幂等：agent scope 结束时 effect 会再调一次，重复撤销不该抛错。
      if (disposed) return
      disposed = true
      // 倒序撤销：工具先走，段落后走，与注册顺序相反。
      for (const dispose of disposers.reverse()) {
        try {
          await dispose()
        } catch {
          // 旧句柄失效不该挡住新的一次注册。
        }
      }
    },
  }

  try {
    disposers.push(agent.ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      text,
      // 说明里没有宿主变量，关掉插值避免正文里的 `{{...}}` 被当成模板。
      interpolate: false,
    }))
    disposers.push(agent.ctx.tools.register(createSaveFindingsTool({ run, insightState, packageDirs })))
    // 删除是独立工具：它清空历史，不该藏在写回参数里被顺手用掉。
    disposers.push(agent.ctx.tools.register(createDeleteFindingsTool({ run, insightState })))
  } catch (error) {
    await handle.dispose()
    return { applied: false, reason: error instanceof Error ? error.message : String(error) }
  }

  handles.set(sessionId, handle.dispose)
  // 撤销挂在 agent 的 scope 上：会话一结束，段落与工具一起消失。
  agent.ctx.effect(() => () => {
    handles.delete(sessionId)
    void handle.dispose()
  }, 'plugin-console: insight session')
  return { applied: true }
}

/** 先撤掉同一会话的旧注册，同名段落在同一个 scope 里不能重复。 */
async function disposeHandle(sessionId) {
  const previous = handles.get(sessionId)
  if (previous === undefined) return
  handles.delete(sessionId)
  try {
    await previous()
  } catch {
    // 旧句柄失效是预期的：注册是替换，不是追加。
  }
}

/**
 * 卸载一个会话上的分析 section 与写工具。
 *
 * 「撤回这次分析」必须真的停写：只删 findings 而留着工具，会话继续追问时
 * 模型会把结论重新写回来，撤回等于没撤回。
 * @param {string} sessionId - 会话 id。
 * @returns {Promise<void>} 卸载完成。
 */
export function disposeInsightSession(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return Promise.resolve()
  return disposeHandle(sessionId)
}

/**
 * 卸载全部已注册的分析会话（「清空全部分析数据」用）。
 * @returns {Promise<void>} 全部卸载完成。
 */
export async function disposeAllInsightSessions() {
  await Promise.all([...handles.keys()].map((sessionId) => disposeHandle(sessionId)))
}
