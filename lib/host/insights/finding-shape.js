/**
 * 一条结论的结构形状：模型写入与人工改写共用的枚举、上限与归一化。
 *
 * 单独一个模块，是为了让两个写入方（会话里的工具、页面上的改写）拿的是**同一份**
 * 约束：要点维度枚举、条数上限、`network-endpoint` 的 payload 归一化只要出现两套，
 * 同一条结论在「谁能写什么」上就会出现两种答案。
 * @module dsh-plugin-console/host/insights/finding-shape
 */

/** 置信度档位。人工改写不重新评估它，只沿用原结论的。 */
export const CONFIDENCE_LEVELS = ['high', 'medium', 'low']

/**
 * 要点维度：界面按它分组，所以值必须稳定。
 *
 * `behavior` 是「实际会做什么」，`fact` 是「静态事实」（默认端口、优先级链），
 * 两者都不是触发条件，但同样需要自己的位置——否则只能被硬塞进 config / runtime
 * 或 summary。
 */
export const CONDITION_KINDS = ['scope', 'preset', 'mode', 'config', 'runtime', 'session', 'behavior', 'fact', 'unknown']

// 结论正文（summary 与 resolved）不设字数上限：源码里只有求值表达式时，把求值后的
// 完整原始内容带回来正是 AI 分析的主要用途，长度由写作者按内容判断。只保留结构上限
// （要点条数、caveats 条数），避免一次提交变成一张无边界清单。
export const MAX_CONDITIONS = 8
export const MAX_CAVEATS = 3

// 每条要点 / 结论级证据各自最多核对多少行。与要点条数上限分开：共用一个常量会让
// 「要点越多、每条能带的证据越少」，那是由结构上限派生出来的限制，不是本意。
export const MAX_EVIDENCE_PER_LIST = 8

/**
 * 归一化 `network-endpoint` 的 payload。
 *
 * 用户对网络条目最关心的三件事就是「完整地址 / 方法 / 带什么数据」，其余键不入库。
 * 缺的字段直接省略，由界面按「有没有」决定显示，而不是留空字符串。
 * @param {string} kind - 结论种类。
 * @param {object} raw - 提交的 payload。
 * @returns {object} 归一化后的 payload。
 */
export function normalizePayload(kind, raw) {
  if (kind !== 'network-endpoint') return raw
  const source = raw === null || typeof raw !== 'object' || Array.isArray(raw) ? {} : raw
  const endpoint = typeof source.endpoint === 'string' ? source.endpoint.trim() : ''
  const method = typeof source.method === 'string' ? source.method.trim().toUpperCase() : ''
  const data = (Array.isArray(source.data) ? source.data : [])
    .filter((text) => typeof text === 'string' && text.trim().length > 0)
    .map((text) => text.trim())
  return {
    ...(endpoint.length === 0 ? {} : { endpoint }),
    ...(method.length === 0 ? {} : { method }),
    ...(data.length === 0 ? {} : { data }),
  }
}
