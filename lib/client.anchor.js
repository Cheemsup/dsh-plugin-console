/**
 * 条目锚点：页面、宿主与模型共用的条目身份。
 *
 * 结论挂在哪一行、清单解析出哪个目标、模型在工具里写回哪一条，用的是同一串：
 * `scope:moduleName:层级内的键`。宿主侧是 `host/insights/items.js` 的 `anchorKeyOf`，
 * 这里是它的镜像——client 是浏览器懒加载 chunk，拿不到 Node 模块，所以规则写两遍，
 * 由 `verify-insights` / `verify-chunks` 用同一组样例锁住两边，改一处必须改另一处。
 *
 * 字段不完整时返回空串而不是抛错：调用方（行索引、行查找）本来就要处理「这条
 * 结论挂不回去」的情况，返回空串让它统一按「没有结论」处理。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.anchor.js',
  factory: () => {
    /**
     * 规范锚点。
     * @param {string} scope - 条目层级（site / patch / route / origin / prompt / plugin）。
     * @param {string} moduleName - 包名。
     * @param {object} anchor - 锚点字段。
     * @returns {string} 锚点；未知层级或字段不完整时为空串。
     */
    function anchorKeyOf(scope, moduleName, anchor) {
      const at = anchor ?? {}
      if (scope === 'plugin') return 'plugin:' + moduleName
      if (scope === 'site') {
        if (typeof at.file !== 'string' || at.file.length === 0) return ''
        if (!Number.isInteger(at.line) || at.line < 1) return ''
        if (typeof at.label !== 'string' || at.label.length === 0) return ''
        return 'site:' + moduleName + ':' + at.file + ':' + at.line + ':' + at.label
      }
      if (scope === 'patch') {
        if (typeof at.file !== 'string' || at.file.length === 0) return ''
        if (!Number.isInteger(at.line) || at.line < 1) return ''
        if (typeof at.name !== 'string' || at.name.length === 0) return ''
        return 'patch:' + moduleName + ':' + at.file + ':' + at.line + ':' + at.name
      }
      if (scope === 'route') {
        return typeof at.path === 'string' && at.path.length > 0 ? 'route:' + moduleName + ':' + at.path : ''
      }
      if (scope === 'origin') {
        return typeof at.origin === 'string' && at.origin.length > 0 ? 'origin:' + moduleName + ':' + at.origin : ''
      }
      if (scope === 'prompt') {
        if (!['section', 'context', 'variable'].includes(at.kind)) return ''
        if (typeof at.name !== 'string' || at.name.length === 0) return ''
        return 'prompt:' + moduleName + ':' + at.kind + ':' + at.name
      }
      return ''
    }

    return { anchorKeyOf }
  },
})
