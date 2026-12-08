/**
 * 源码行窗口：POST `{ moduleName, file, line }` → 中心行前后几行。
 *
 * 与注册点片段（`registration-site`）是两条路由：这里按「包内路径 + 行号」定位，
 * 不查注册表，所以调用点、全局改写这类源码事实都能读。本文件只做参数校验与序列化，
 * 读取逻辑见 `host/source-site.js`。
 * @module dsh-plugin-console/host/routes/source-site
 */

import { jsonError, jsonOk, readJsonBody } from '../http.js'
import { readSourceWindow } from '../source-site.js'

/** 模块名 / 包内路径 / 行号的上限：只接受代码里的短标识与有限行号。 */
const MAX_MODULE_LENGTH = 300
const MAX_FILE_LENGTH = 500
const MAX_LINE = 10_000_000

/**
 * @param {object} ctx - host 插件上下文。
 * @returns {Function} fetch 处理函数。
 */
export function createSourceSiteRoute(ctx) {
  return async (request) => {
    const body = await readJsonBody(request)
    const moduleName = body?.moduleName
    const file = body?.file
    const line = body?.line
    if (typeof moduleName !== 'string' || moduleName.length === 0 || moduleName.length > MAX_MODULE_LENGTH) {
      return jsonError(400, 'moduleName 不合法')
    }
    // 模块名允许 scope 斜杠，但不允许路径穿越。
    if (moduleName.includes('..')) return jsonError(400, 'moduleName 不合法')
    if (typeof file !== 'string' || file.length === 0 || file.length > MAX_FILE_LENGTH) {
      return jsonError(400, 'file 不合法')
    }
    // 包内相对路径由扫描器给出；`..` 与绝对路径都不该出现在这里，交给服务端再挡一次。
    if (file.includes('..')) return jsonError(400, 'file 不合法')
    if (!Number.isInteger(line) || line < 1 || line > MAX_LINE) return jsonError(400, 'line 不合法')
    try {
      return jsonOk(await readSourceWindow(ctx, { moduleName, file, line }))
    } catch (error) {
      // 源码只是补充证据，读不到不该让页面报错；把原因交给前端显示。
      return jsonOk({ found: false, reason: error instanceof Error ? error.message : String(error) })
    }
  }
}
