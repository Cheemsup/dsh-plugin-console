/**
 * AI 分析的存储域：运行登记与结论。
 *
 * 与模板域分开是刻意的：`cleanup` 会把模板域整个单元删掉，分析结果是推断产物，
 * 不该跟着「清空模板」一起消失。域不可用时降级为内存表，绝不写 sidecar 文件。
 * @module dsh-plugin-console/host/insights/store
 */

/** 生成一个运行 id。记录键必须 path-safe（`[a-zA-Z0-9_-]+`），所以不带包名。 */
export function newRunId() {
  return 'run-' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4)
}

/** 生成一条结论 id。 */
export function newFindingId() {
  return 'f-' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4)
}

/**
 * 分析域的声明。
 *
 * `per-record`：结论是追加式的，`single` 每写一条都要重写整个文件；单条坏记录在
 * per-record 下只丢自己，配 `backup-and-skip` 后其余记录照常读出。
 * @returns {object} 域声明。
 */
export function insightDomain() {
  /** 与模板域同一套最小校验器：只查必填字段类型，够挡住损坏的记录。 */
  const shape = (checks) => ({
    parse(value) {
      if (value === null || typeof value !== 'object') throw new Error('record must be an object')
      for (const [key, test] of Object.entries(checks)) {
        if (!test(value[key])) throw new Error('field "' + key + '" has the wrong type')
      }
      return value
    },
  })
  const isString = (value) => typeof value === 'string'
  const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
  const isObject = (value) => value !== null && typeof value === 'object'
  const isArray = (value) => Array.isArray(value)

  return {
    name: 'plugin_console_insights',
    version: 1,
    layout: 'per-record',
    invalidRecords: 'backup-and-skip',
    tables: {
      // 一次分析：选中了什么、发到哪个会话、现在走到哪一步。
      runs: {
        valueSchema: shape({
          id: isString,
          sessionId: isString,
          selection: isArray,
          status: isString,
          createdAt: isNumber,
          updatedAt: isNumber,
        }),
      },
      // 结论只追加：改写=再写一条；当前值只认该条目的最新一条。删除是硬删除，
      // 该条目的全部版本会一起移除，读取侧不需要区分「已删除」状态。
      findings: {
        valueSchema: shape({
          id: isString,
          runId: isString,
          scope: isString,
          targetKey: isString,
          revision: isNumber,
          anchor: isObject,
          summary: isString,
          conditions: isArray,
          caveats: isArray,
          confidence: isString,
          evidence: isArray,
          sourceStamp: isString,
          createdAt: isNumber,
        }),
      },
    },
  }
}

/** 新建一份存储状态。`selections` 是发起前的短时句柄，与持久化域无关。 */
export function createInsightState() {
  return { domain: undefined, memory: undefined, ready: undefined, selections: new Map() }
}

/**
 * 打开（或复用）分析存储。
 * @param {object} ctx - host 插件上下文。
 * @param {object} state - 本插件持有的状态。
 * @returns {Promise<void>} 打开完成。
 */
export async function ensureInsightStore(ctx, state) {
  if (state.ready !== undefined) return state.ready
  state.ready = (async () => {
    const facility = ctx.get('storageDomain')
    if (facility === undefined || typeof facility.open !== 'function') {
      state.memory = { runs: new Map(), findings: new Map() }
      ctx.logger?.warn?.('plugin-console: storageDomain 不可用，AI 分析降级为内存存储（不持久化）')
      return
    }
    state.domain = await facility.open(insightDomain())
  })()
  return state.ready
}

/**
 * 取一张逻辑表。域可用时走域，否则走内存 Map 的同名接口。
 * @param {object} state - 插件状态。
 * @param {string} name - 表名。
 * @returns {object} 表句柄。
 */
export function insightTable(state, name) {
  if (state.domain !== undefined) return state.domain.table(name)
  const map = state.memory[name]
  return {
    get: (key) => map.get(key),
    put: async (key, value) => { map.set(key, value) },
    delete: async (key) => { map.delete(key) },
    entries: () => map.entries(),
    keys: () => map.keys(),
  }
}

/**
 * 关闭分析存储；重复关闭或从未打开都安全。
 * @param {object} state - 插件状态。
 * @returns {void}
 */
export function closeInsightStore(state) {
  if (state.domain !== undefined) void state.domain.close()
}

/**
 * 把存储状态退回「从未打开」。域已被删除（清空分析）后必须调用，
 * 下一次 `ensureInsightStore` 才会重新打开并读到空单元。
 * @param {object} state - 插件状态。
 * @returns {void}
 */
export function resetInsightStore(state) {
  state.domain = undefined
  state.memory = undefined
  state.ready = undefined
}
