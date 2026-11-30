/**
 * 清缓存：POST /api/plugin-console/cache，请求体 `{ scope }`。
 *
 * 页头「刷新」用它：那是一个显式动作，用户要的是「现在重新取一遍」。宿主侧的
 * 两类缓存都在这里失效：
 *   - `scan`   包入口缓存 + 源码扫描缓存（新增文件不在旧的文件清单里，戳校验发现不了）；
 *   - `aggregate` 聚合结果缓存（快照 / 禁用预演 / 能力面三段），并把版本计数 +1；
 *   - `all`（默认）两者都清。
 *
 * 只清不算：下一次 GET 自然重新采集，避免一次刷新同时触发多份并行采集。
 * @module dsh-plugin-console/host/routes/cache
 */

import { clearAggregates } from '../cache.js'
import { jsonOk, readJsonBody } from '../http.js'
import { clearEntryCache } from '../package-entry.js'
import { clearScanCache } from '../source-scan.js'

/** 允许的清理范围；未知值按 `all` 处理。 */
const SCOPES = new Set(['all', 'aggregate', 'scan'])

/**
 * @param {object} ctx - host 插件上下文。
 * @returns {Function} fetch 处理函数。
 */
export function createCacheRoute(ctx) {
  return async (request) => {
    const body = await readJsonBody(request)
    const requested = typeof body?.scope === 'string' ? body.scope : 'all'
    const scope = SCOPES.has(requested) ? requested : 'all'

    const scanCleared = scope === 'scan' || scope === 'all'
      ? clearEntryCache() + clearScanCache()
      : 0
    // 扫描缓存一变，已有的聚合结果就是基于旧扫描算出来的；两种范围都清聚合。
    const aggregates = clearAggregates('aggregate')
    return jsonOk({
      scope,
      clearedScan: scanCleared,
      clearedAggregates: aggregates.cleared,
      revision: aggregates.revision,
    })
  }
}
