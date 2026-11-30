/**
 * 聚合结果的缓存：单飞（in-flight 去重）+ 新鲜期 + 版本指纹。
 *
 * 这一层缓存的是**投影结果**（快照、禁用预演、能力面三段），不是页面元素：
 * 每条结果都来自一次完整的采集/读取，重复请求不该各算一遍。三层约定：
 *
 *   1. **键**：`名称 + 条件 + 指纹`。指纹由 `aggregateFingerprint()` 给出——Loader 事件
 *      计数（`bumpCacheRevision`）+ 便宜的 Loader 行签名 + 活会话数。模板/掩码不参与：
 *      快照的 `bindings` / `templates` 是每请求现读的 extras，缓存的是不含它们的基础层。
 *   2. **新鲜期**：按年龄过期（不是时间桶），同一份结果在 `AGGREGATE_TTL_MS` 内反复请求
 *      都命中；过期后重新采集。文件被改动、会话新增这类没有事件的变化由新鲜期兜底。
 *   3. **失败不入缓存**：compute 抛错只影响这一次请求，下一次照常重试。
 *
 * 命中时保留原始 `generatedAt` 并额外带 `cached: true`——「这是什么时候算的」是数据
 * 的一部分，不能因为命中就伪造一个新时间。
 * @module dsh-plugin-console/host/cache
 */

/** 聚合结果的新鲜期：超过这个年龄重新采集。 */
export const AGGREGATE_TTL_MS = 20_000

/** 每个缓存名默认最多留多少条（条件组合可能很多，这里只防无界增长）。 */
const STORE_LIMIT = 12

/** name → Map(键 → { value, computedAt })；Map 的迭代顺序就是 LRU 顺序。 */
const STORES = new Map()

/** 正在计算的键 → Promise；同一键的并发请求共享一次计算。 */
const INFLIGHT = new Map()

let revision = 0

/**
 * 上下文身份：同一个 ctx 共用一份缓存，不同 ctx（隔离作用域、测试夹具）互不相干。
 *
 * 服务的形状随 ctx 变化（isolate / 不同部署），只按 Loader 指纹做键会让两个
 * 上下文互相读到对方的结果。生产里所有路由拿到的是同一个插件 ctx，这一项恒定；
 * 它只把「换了上下文」这件事显式写进键里。
 */
const CONTEXT_IDS = new WeakMap()
let nextContextId = 1

/**
 * @param {object} ctx - host 插件上下文。
 * @returns {number} 稳定的小整数 id。
 */
function contextId(ctx) {
  if (typeof ctx !== 'object' || ctx === null) return 0
  const known = CONTEXT_IDS.get(ctx)
  if (known !== undefined) return known
  const id = nextContextId++
  CONTEXT_IDS.set(ctx, id)
  return id
}

/**
 * 让所有聚合缓存立即失效。
 *
 * 由 Loader 事件与「清缓存」路由调用：`revision` 进指纹，旧键自然再也命中不到，
 * 不需要逐条删除；正在飞的计算结果仍会落库（它们反映的是这次变更之后的采集）。
 * @returns {void}
 */
export function bumpCacheRevision() {
  revision += 1
}

/** 当前版本计数（自检与诊断用）。 */
export function cacheRevision() {
  return revision
}

/**
 * Loader 行的轻量签名。
 *
 * 只看不评估的字段：行 id、模块名、fiber 阶段。配置里 JS 表达式的求值有副作用成本，
 * 留给真正的采集；这里只回答「结构变没变」。配置变更由 `loader/*` 事件覆盖。
 * @param {object} ctx - host 插件上下文。
 * @returns {number} 32 位哈希。
 */
function entriesSignature(ctx) {
  let hash = 2166136261
  try {
    for (const entry of ctx.loader?.entries?.() ?? []) {
      const text = `${entry.id ?? ''}|${entry.options?.name ?? ''}|${entry.fiber?.state ?? ''}`
      for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index)
        hash = Math.imul(hash, 16777619)
      }
    }
  } catch {
    // Loader 读不到时退化成「只看版本计数」：宁可少命中，也不要拿错键。
  }
  return hash >>> 0
}

/**
 * 聚合缓存的版本指纹。
 *
 * @param {object} ctx - host 插件上下文。
 * @returns {string} 版本计数 + Loader 行签名 + 活会话数。
 */
export function aggregateFingerprint(ctx) {
  let live = 0
  try {
    const list = ctx.get?.('sessions')?.list?.()
    live = Array.isArray(list) ? list.length : 0
  } catch {
    live = 0
  }
  return `c${contextId(ctx)}.${revision}.${entriesSignature(ctx)}.${live}`
}

/**
 * 读一份被缓存的聚合结果。
 *
 * @param {string} name - 缓存名（`snapshot` / `disable-preview` / `skills` / ...）。
 * @param {string} key - 条件 + 指纹；同一条目按这个键区分。
 * @param {Function} compute - 真正的采集，返回可序列化结果。
 * @param {{ fresh?: boolean, ttlMs?: number, limit?: number }} [options] - `fresh` 绕过缓存（强刷）；
 *   `limit` 覆盖该缓存名的条目上限（快照这类 MB 级结果只留少数几条）。
 * @returns {Promise<{ value: any, cached: boolean, computedAt: number }>} 结果与是否命中。
 */
export async function cachedAggregate(name, key, compute, options = {}) {
  const ttlMs = typeof options.ttlMs === 'number' && options.ttlMs > 0 ? options.ttlMs : AGGREGATE_TTL_MS
  const limit = typeof options.limit === 'number' && options.limit > 0 ? options.limit : STORE_LIMIT
  const fullKey = name + '\u0000' + key
  if (options.fresh !== true) {
    const store = STORES.get(name)
    if (store !== undefined) pruneStore(store)
    const cached = store?.get(fullKey)
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      // LRU：命中移到队尾，条件组合多的时候淘汰的是真的最久没用的。
      store.delete(fullKey)
      store.set(fullKey, cached)
      return { value: cached.value, cached: true, computedAt: cached.computedAt }
    }
    const inflight = INFLIGHT.get(fullKey)
    // 并发的同键请求共享一次采集：这一次的结果对双方都是「刚算出来的」。
    if (inflight !== undefined) return inflight
  }
  const promise = (async () => {
    const value = await compute()
    const computedAt = Date.now()
    remember(name, fullKey, { value, computedAt, expiresAt: computedAt + ttlMs }, limit)
    return { value, cached: false, computedAt }
  })()
  INFLIGHT.set(fullKey, promise)
  try {
    return await promise
  } finally {
    INFLIGHT.delete(fullKey)
  }
}

/** 写入一条结果；超过上限丢最久未用的。 */
function remember(name, fullKey, entry, limit) {
  const store = STORES.get(name) ?? new Map()
  STORES.set(name, store)
  store.delete(fullKey)
  store.set(fullKey, entry)
  while (store.size > limit) store.delete(store.keys().next().value)
}

/**
 * 丢掉已经过期的条目。
 *
 * 过期条目再也不可能命中；不清理的话，Loader 每变一次（版本计数 +1 → 新键）
 * 都会留下上一代的结果，快照这类 MB 级的对象积在那里只是占内存。
 * @param {Map<string, {expiresAt: number}>} store - 某个缓存名的条目表。
 * @returns {void}
 */
function pruneStore(store) {
  const now = Date.now()
  for (const [key, entry] of store) {
    if (entry.expiresAt > now) continue
    store.delete(key)
  }
}

/**
 * 清掉聚合缓存并让后续请求重新采集。
 *
 * @param {string} [scope] - `all`（默认）/ `aggregate` / 某一个缓存名。
 * @returns {{ cleared: number, revision: number }} 清掉的条数与新版本号。
 */
export function clearAggregates(scope = 'all') {
  let cleared = 0
  if (scope === 'all' || scope === 'aggregate') {
    for (const store of STORES.values()) cleared += store.size
    STORES.clear()
  } else {
    const store = STORES.get(scope)
    if (store !== undefined) {
      cleared += store.size
      STORES.delete(scope)
    }
  }
  bumpCacheRevision()
  return { cleared, revision }
}
