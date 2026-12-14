/** 插件控制台 client 半的共享工具箱：路由常量、归一/格式化、请求与原子节点。 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.shared.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useEffect, useRef, useState } = React

    /** 侧边栏入口与主面板共享的 id。 */
    const PANEL_ID = 'plugin-console'

    /**
     * 「未归属」的统一解释。
     *
     * 运行时注册表不记 owner：条目确实存在、可用，只是这个控制台无法把它接回
     * Cordis Loader 里的任何一行组合配置。host 半 `host/constants.js` 有一份同名
     * 常量，两半不能互相 import，改动要同步。
     */
    const UNOWNED_REASON = '从运行时条目无法溯源和对应到 Cordis Loader 中的任何一个插件。常见原因：源码不在常规入口目录、扫描被文件数/字符数/时间上限截断、注册名在运行时生成等'
    /** 快照路由，相对于应用 base。 */
    const SNAPSHOT_ROUTE = 'api/plugin-console/snapshot'
    /** 预测装配路由。 */
    const PREVIEW_ROUTE = 'api/plugin-console/preview'
    /** 提示词模板列表路由。 */
    const TEMPLATES_ROUTE = 'api/plugin-console/templates'
    /** 单提示词模板路由。 */
    const TEMPLATE_ROUTE = 'api/plugin-console/template'
    /** 把提示词模板物化到一个会话的路由。 */
    const APPLY_ROUTE = 'api/plugin-console/apply'
    /** 每会话启用开关路由。 */
    const ACTIVATION_ROUTE = 'api/plugin-console/activation'
    /** 清除提示词定制模板快照数据路由：按工作区清绑定，或清空全部。 */
    const CLEANUP_ROUTE = 'api/plugin-console/cleanup'
    /** 单会话实际请求摘要路由（按会话懒读取）。 */
    const SESSION_INFLUENCE_ROUTE = 'api/plugin-console/session-influence'
    const ACTIVITY_ROUTE = 'api/plugin-console/activity'
    const IMPACT_ROUTE = 'api/plugin-console/impact'
    /** 禁用效果预演：影响面 + 逐层 config + 诊断（只读）。 */
    const DISABLE_PREVIEW_ROUTE = 'api/plugin-console/disable-preview'
    const CONTROL_ROUTE = 'api/plugin-console/control'
    const OPERATIONS_ROUTE = 'api/plugin-console/operations'
    /** 单个 prompt 注册点的源码片段（按需读取，不进快照）。 */
    const REGISTRATION_SITE_ROUTE = 'api/plugin-console/registration-site'
    /** 一个源码定位点（模块 + 包内路径 + 行号）附近的几行（按需读取）。 */
    const SOURCE_SITE_ROUTE = 'api/plugin-console/source-site'
    const SKILLS_ROUTE = 'api/plugin-console/skills'
    const SKILL_CONTENT_ROUTE = 'api/plugin-console/skill-content'
    const COMMANDS_ROUTE = 'api/plugin-console/commands'
    const NETWORK_ROUTE = 'api/plugin-console/network'
    /** AI 分析结论：清单、读取与撤销都走这条路由。 */
    const INSIGHTS_ROUTE = 'api/plugin-console/insights'
    /** 清缓存：让宿主的包扫描与聚合结果立即失效（页头「刷新」用）。 */
    const CACHE_ROUTE = 'api/plugin-console/cache'

    /**
     * 给路由补上「强制重算」查询参数。
     *
     * 客户端自己也有一层缓存（新鲜期内不发请求）；「重新读取」「重新加载」这类
     * 显式动作要同时穿过两层，否则宿主仍会把上一次的聚合结果还回来。
     * @param {string} route - 路由（可已带查询串）。
     * @param {boolean} fresh - 是否强制重算。
     * @returns {string} 补好参数的路由。
     */
    function withFresh(route, fresh) {
      if (fresh !== true) return route
      return route + (route.includes('?') ? '&' : '?') + 'fresh=1'
    }

    /** 内置模式的本地化名；自定义模式回退到它自己声明的 name，再回退到 id。 */
    const BUILTIN_MODE_LABELS = {
      standard: '标准模式',
      ptc: 'PTC 模式',
      minimal: '极简模式',
      cordis: '创造模式',
    }

    /** 面板外观：跟随 DSH、固定明亮、固定夜间。 */
    const THEMES = ['follow', 'light', 'dark']
    /** 外观偏好的本地存储键；只作用于本面板，不写宿主存储域。 */
    const THEME_STORAGE_KEY = 'dsh-plugin-console/theme'

    /**
     * 把任意存储值归一成受支持的外观。
     *
     * 旧版本、手改存储或私密窗口都可能给到别的值；退回「跟随 DSH」而不是报错，
     * 因为外观只是显示偏好，不值得让面板失去颜色。
     * @param {unknown} value - 存储里的原始值。
     * @returns {'follow' | 'light' | 'dark'} 受支持的外观。
     */
    function normalizeTheme(value) {
      return THEMES.includes(value) ? value : 'follow'
    }

    /** 读一次已保存的外观；存储不可用（私密窗口、禁 cookie）时退回跟随。 */
    function storedTheme() {
      try {
        if (typeof window === 'undefined' || window.localStorage === undefined) return 'follow'
        return normalizeTheme(window.localStorage.getItem(THEME_STORAGE_KEY))
      } catch {
        return 'follow'
      }
    }

    /**
     * 外观偏好：读取、切换并写回本地存储。
     *
     * 存储写入失败只影响「下次是否记得」，不影响本次切换，所以吞掉异常。
     * @returns {[string, Function]} `[theme, setTheme]`。
     */
    function useThemePreference() {
      const [theme, setTheme] = useState(storedTheme)
      useEffect(() => {
        try {
          if (typeof window === 'undefined' || window.localStorage === undefined) return
          window.localStorage.setItem(THEME_STORAGE_KEY, normalizeTheme(theme))
        } catch {
          // 存储不可用：本次切换仍然生效，只是不会记住。
        }
      }, [theme])
      return [theme, setTheme]
    }

    /** 插件能力类别：面向用户的问法，而不是包的命名。 */
    const CATEGORY_LABELS = {
      tool: '工具',
      ui: '界面',
      model: '模型',
      session: '会话与时序',
      safety: '安全与权限',
      transport: '传输与网关',
      extend: '扩展能力',
      client: '客户端内核',
      infra: '宿主基础设施',
      structure: '结构行',
      other: '其他',
    }

    /**
     * 源码网络调用点的规则族 → 展示分组与悬停说明。
     *
     * 插件详情与能力面渲染的是同一批调用点：分组名和解释只在这里定义一份，
     * 否则同一个 config 条目会在两页得到不同的标签或提示。一个条目只挂一个
     * 类别标签（类别本身已经回答「是调用还是配置键」），不再另加「调用」。
     */
    const NETWORK_SITE_GROUPS = {
      http: { label: 'HTTP', tip: '源码里的 HTTP 调用（fetch / axios / node:http 等）' },
      socket: { label: 'Socket', tip: '源码里的套接字调用（net / tls / dgram / http2）' },
      websocket: { label: 'WebSocket', tip: '源码里的 WebSocket 客户端（ws / socket.io-client）' },
      browser: { label: '浏览器', tip: '源码里的浏览器请求 API（XMLHttpRequest / EventSource / sendBeacon）' },
      config: { label: '配置', tip: '源码里的网络配置键（baseURL / endpoint / host / url 等）' },
    }

    /**
     * 插件条目的展示名：组合行 id。
     *
     * 同一个包会被挂载成多行（多个 preset、多个 MCP 客户端），本地化标题和包名
     * 都会重复；只有 Loader 行 id 能把它们区分开。结构行不是插件，保留固定别名。
     */
    function shortName(entry) {
      if (entry.moduleName && entry.moduleName.startsWith('cordis:')) {
        return entry.moduleName === 'cordis:include' ? '包含根（include）' : `分组（${entry.moduleName.slice(7)}）`
      }
      if (typeof entry.rowId === 'string' && entry.rowId !== '') return entry.rowId
      // 旧快照或合成条目可能没有 rowId：退回标题、包名，最后才是运行时 id。
      if (entry.title) return entry.title
      const raw = entry.packageName ?? entry.moduleName ?? entry.entryId
      return String(raw)
        .replace(/^@[^/]+\//, '')
        .replace(/^dsh-(client-ui-|client-|host-|api-|tool-)?/, '')
        .replace(/^cordis-plugin-/, '')
    }

    /** 结构行（cordis:include 等）不是插件，不参与状态与依赖展示。 */
    function isStructural(entry) {
      return typeof entry.moduleName === 'string' && entry.moduleName.startsWith('cordis:')
    }

    /**
     * 条目真正缺少的必需服务。
     *
     * 快照的 `services` 只收录 Loader 行的提供者；`loader`、`profileContext` 这类
     * 由宿主上下文提供的服务没有提供者行，采集时用 `entry.hostRequires` 标出。
     * 旧快照没有这个字段，回退到只看服务表（与旧行为一致）。
     * @param {object} entry - 插件条目。
     * @param {object} snapshot - 快照。
     * @returns {string[]} 没有提供者、也不在树外提供的服务名。
     */
    function missingServicesOf(entry, snapshot) {
      const hostProvided = new Set(entry?.hostRequires ?? [])
      return (entry?.requires ?? []).filter((name) => !hostProvided.has(name) && (snapshot?.services?.[name]?.providers ?? []).length === 0)
    }

    /** 焦点在输入类元素里时，全局快捷键不该抢走按键。 */
    function isTypingTarget(target) {
      if (target === null || target === undefined) return false
      const tag = target.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true
    }

    /** 模式的展示名。 */
    function modeTitle(mode) {
      return BUILTIN_MODE_LABELS[mode.id] ?? mode.name ?? mode.id
    }

    /**
     * 模块名 → 在哪些模式的预设里另有挂载。
     *
     * 全局行被禁用不等于这个包没有运行：工具类插件被迁到每个模式的 agent scope，
     * 会话跑的是那一份。活动又按工具名归并，所以禁用的全局行会出现调用记录；
     * 行上必须能看出这层关系，否则「已禁用 + 有调用」看起来自相矛盾。
     * @param {object} snapshot - 快照。
     * @returns {Map<string, Array<{label: string, conditional: boolean}>>} 模块名 → 模式挂载。
     */
    function modeMountsOf(snapshot) {
      const mounts = new Map()
      for (const mode of snapshot?.modes ?? []) {
        const label = modeTitle(mode)
        for (const row of mode.rows ?? []) {
          // 声明禁用的行不会挂载；条件行按平台求值，这里保留条件标记交给页面说明。
          if (row?.enabled === false) continue
          if (typeof row?.moduleName !== 'string' || row.moduleName === '') continue
          const list = mounts.get(row.moduleName) ?? []
          if (list.some((mount) => mount.label === label)) continue
          list.push({ label, conditional: row.enabled === null })
          mounts.set(row.moduleName, list)
        }
      }
      return mounts
    }

    /** 模式行里的模块短名。 */
    function shortModule(moduleName) {
      return String(moduleName)
        .replace(/^@[^/]+\//, '')
        .replace(/^dsh-(client-ui-|client-|host-|api-|tool-)?/, '')
        .replace(/^cordis:/, 'cordis:')
        .replace(/^cordis-plugin-/, '')
    }

    /** 层级归属的展示名。 */
    function layerLabel(layer) {
      if (!layer) return 'profile'
      if (layer === 'cordis') return 'cordis 结构行'
      if (layer === 'runtime') return '运行时挂载'
      if (layer === 'mode') return '模式挂载'
      return layer.replace(/^@[^/]+\//, '')
    }

    /** DSH 的 skill source 固定桶；自定义桶不在这里，原样显示。 */
    const SOURCE_LAYERS = {
      'project-dsh': { label: '项目', title: '来源是当前选定工作区里的 skills 目录（source: project-*）' },
      'project-agents': { label: '项目', title: '来源是当前选定工作区里的 skills 目录（source: project-*）' },
      'user-dsh': { label: '本机', title: '来源是本机的用户 skills 目录（如 ~/.dsh/skills）（source: user-*）' },
      'user-agents': { label: '本机', title: '来源是本机的用户 skills 目录（如 ~/.dsh/skills）（source: user-*）' },
      bundled: { label: 'DSH', title: '随 DSH 安装包分发（source: bundled）' },
      custom: { label: '配置', title: '来源是 profile / 模式配置的 skills 目录（例如标准模式自带的技能）（source: custom）' },
      runtime: { label: '运行时', title: '由插件在加载时注册，随插件启停，没有可定位的技能目录或路径（source: runtime）' },
    }

    /**
     * DSH 的 skill `source` 桶 → 界面词汇。
     *
     * 只翻译 DSH 的固定桶（项目 / 本机 / DSH / 配置 / 运行时）；provider 自定义的
     * source 原样显示，不硬归到某一层。技能页的标签与展开项、命令页的技能入口行
     * 共用这一份，避免两处对同一个桶用不同的词。
     * @param {string} source - 原始 source 值。
     * @returns {{ label: string, title: string }} 标签文字与悬浮提示。
     */
    function skillSourceLayer(source) {
      const known = SOURCE_LAYERS[source]
      if (known !== undefined) return known
      return source.length === 0
        ? { label: '未知来源', title: '发现来源未知' }
        : { label: source, title: `发现来源：${source}（provider 自定义，未归入固定层级）` }
    }

    /**
     * 一次 JSON 请求。
     *
     * 只用于提示词模板路由：它们返回 5xx 时也带 JSON body，所以先读 body 再判状态，
     * 这样错误信息能原样透出而不是变成「HTTP 500」。
     * @param {string} route - 相对路由。
     * @param {object} [init] - fetch 选项。
     * @returns {Promise<object>} 解析后的 JSON。
     */
    async function fetchJson(route, init) {
      const response = await fetch(new URL(route, document.baseURI).href, {
        credentials: 'same-origin',
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      })
      const data = await response.json()
      if (!response.ok || data.error !== undefined) throw new Error(data.error ?? 'HTTP ' + response.status)
      return data
    }

    /** 一次快照读取。 */
    async function fetchSnapshot() {
      const url = new URL(SNAPSHOT_ROUTE, document.baseURI)
      const response = await fetch(url.href, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`快照读取失败（HTTP ${response.status}）`)
      return await response.json()
    }

    /** 详情里的一行事实；`title` 是字段名的一句话解释，悬停即见。 */
    function fact(label, value, title) {
      if (value === undefined || value === null || value === '') return null
      return h(React.Fragment, { key: label }, h('dt', { title }, label), h('dd', null, value))
    }

    /** 依赖列表：键 + 若干条目。 */
    function depList(items) {
      if (!items.length) return h('div', { className: 'ptDepValue' }, '（无）')
      return h('ul', { className: 'ptDepList' }, items.map((item) => h('li', { key: item.key }, item.node)))
    }

    /** 依赖里的运行时条目 id 显示成插件 id；查不到就保留原值。 */
    function shortId(entryId, byId) {
      const entry = byId.get(entryId)
      return entry ? shortName(entry) : entryId
    }

    /**
     * 把归属 id 解析回快照里的行。
     *
     * 先按身份（rowId / entryId）找，再按模块名找：模式专属的合成条目 rowId 就是
     * 模块名，能力面的 owners 也用同一个 id。两步分开是为了避免一个恰好等于
     * 别的行模块名的 id 被认错。
     * @param {object} snapshot - 快照。
     * @param {string} id - Loader 行 id、entryId 或模块名。
     * @returns {object | undefined} 行。
     */
    function entryForOwner(snapshot, id) {
      const rows = snapshot?.entries ?? []
      return rows.find((row) => row.rowId === id || row.entryId === id)
        ?? rows.find((row) => row.moduleName === id)
    }

    /**
     * 归属行 id 的展示名：标题 → 包名 → 模块名 → 原 id。
     *
     * 能力面的 owner chip 与「只看插件」横幅都用它。查不到时保留原 id 而不是空串：
     * 模式专属模块的 rowId 就是模块名，没有条目可查时那个名字本身仍是对的。
     * @param {object} snapshot - 快照。
     * @param {string} rowId - Loader 行 id（或运行时 entryId）。
     * @returns {string} 展示名。
     */
    function ownerLabel(snapshot, rowId) {
      const entry = entryForOwner(snapshot, rowId)
      if (entry === undefined) return rowId
      if (typeof entry.title === 'string' && entry.title.length > 0) return entry.title
      if (typeof entry.packageName === 'string' && entry.packageName.length > 0) return entry.packageName
      if (typeof entry.moduleName === 'string' && entry.moduleName.length > 0) return entry.moduleName
      return rowId
    }

    /**
     * owner 筛选条件的展示名。
     *
     * `__none` 是筛选值、不是行 id；直接交给 `ownerLabel` 会把 `__none` 原样
     * 念给用户。所有段的「只看插件」横幅都走这一份，措辞才不会各写一套。
     * @param {object} snapshot - 快照。
     * @param {string | null} id - owner 条件。
     * @returns {string} 展示名。
     */
    function ownerFilterLabel(snapshot, id) {
      if (id === '__none') return '未归属'
      return ownerLabel(snapshot, id)
    }

    /** 判断一个带 owners 的行是否通过当前来源筛选。 */
    function passesOwner(row, toolOwner) {
      if (toolOwner === null) return true
      const owners = row.owners ?? []
      if (toolOwner === '__none') return owners.length === 0
      return owners.includes(toolOwner)
    }

    /**
     * 一个可切换的筛选胶囊。
     * @param {string} label - 显示文本。
     * @param {boolean} active - 是否选中。
     * @param {Function} onClick - 点击回调。
     * @returns {object} React 节点。
     */
    function chip2(label, active, onClick) {
      return h(
        'button',
        { key: label, type: 'button', className: 'ptChip', 'aria-pressed': active ? 'true' : 'false', onClick },
        label,
      )
    }

    function formatBytes(bytes) {
      if (!bytes) return '0B'
      if (bytes < 1024) return `${bytes}B`
      return `${(bytes / 1024).toFixed(1)}KB`
    }

    /**
     * 主标签按钮。
     *
     * 数字是这一栏的总量，让「值不值得点进去」在点之前就能判断；
     * 左右方向键在同一组标签之间移动并切换，和原生 tablist 的预期一致。
     * @param {string} id - 视图 id。
     * @param {string} label - 显示名。
     * @param {string} current - 当前视图 id。
     * @param {Function} set - 切换视图。
     * @param {number} [count] - 可选的计数。
     * @param {object} [opts] - `{ prefix, controls }`：次级标签用另一套 id 前缀，避免与主标签撞 id。
     * @returns {object} React 节点。
     */
    function tabButton(id, label, current, set, count, opts) {
      const selected = current === id
      const domId = (opts?.prefix ?? 'pt-tab-') + id
      const controls = opts?.controls === undefined ? (opts?.prefix === undefined ? 'pt-panel' : undefined) : opts.controls
      return h(
        'button',
        {
          type: 'button',
          className: 'ptTab',
          role: 'tab',
          id: domId,
          'aria-selected': selected ? 'true' : 'false',
          'aria-controls': controls,
          tabIndex: selected ? 0 : -1,
          onClick: () => set(id),
          onKeyDown: (event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            const buttons = [...event.currentTarget.parentElement.querySelectorAll('.ptTab')]
            if (!buttons.length) return
            const at = buttons.indexOf(event.currentTarget)
            const next = event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : (at + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
            event.preventDefault()
            buttons[next].focus()
            buttons[next].click()
          },
        },
        label,
        count !== undefined && count !== null ? h('span', { className: 'ptTabCount' }, String(count)) : null,
      )
    }

    /** 会话 id 略缩：保留可辨识的前后段。 */
    function formatSessionId(id) {
      const text = String(id)
      if (text.length <= 32) return text
      return text.slice(0, 18) + '…' + text.slice(-6)
    }

    /**
     * 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前 / 日期。
     * @param {number} timestamp - 毫秒时间戳。
     * @returns {string} 可读的相对时间。
     */
    function formatAge(timestamp) {
      const delta = Date.now() - timestamp
      if (!Number.isFinite(delta) || delta < 0) return formatTime(new Date(timestamp).toISOString())
      const minutes = Math.floor(delta / 60000)
      if (minutes < 1) return '刚刚'
      if (minutes < 60) return minutes + ' 分钟前'
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return hours + ' 小时前'
      const days = Math.floor(hours / 24)
      if (days < 30) return days + ' 天前'
      return formatTime(new Date(timestamp).toISOString())
    }

    /** AI 分析运行状态 → 可读说法与色调；会话行与「AI 分析」页共用，避免两处各写一套。 */
    const INSIGHT_RUN_STATUS = {
      dispatched: ['分析中', ''],
      saved: ['已产出结论', ''],
      empty: ['已结束 · 没有结论', 'warn'],
      'dispatch-failed': ['首句发送失败', 'warn'],
      retracted: ['已撤回', 'warn'],
    }
    /** @param {string | undefined} status - 运行状态码。 @returns {[string, string]} 文案与色调。 */
    function insightRunStatus(status) {
      return INSIGHT_RUN_STATUS[status] ?? ['状态未知', 'warn']
    }
    /** AI 分析条目层级 → 展示名；清单与确认层共用。 */
    const INSIGHT_SCOPE_LABELS = {
      site: '网络',
      patch: '全局改写',
      route: '入站入口',
      origin: '端点组',
      prompt: '提示词',
      plugin: '插件',
    }
    /** @param {string | undefined} scope - 条目层级。 @returns {string} 展示名。 */
    function insightScopeLabel(scope) {
      return INSIGHT_SCOPE_LABELS[scope] ?? String(scope ?? '')
    }

    /** 时间戳的本地化展示；解析失败时原样返回。 */
    function formatTime(iso) {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return iso
      return date.toLocaleString()
    }

    /**
     * 段结果的「有多新」读数。
     *
     * 缓存命中时页面上是旧数据：只要正文还在，就必须有一句说清它是多久以前取的、
     * 是不是正在刷新、上次刷新有没有失败。没有取回时间时不给这句话。
     * @param {{updatedAt?: number, refreshing?: boolean, error?: string | null}} state - 段状态。
     * @returns {string | undefined} 读数文本。
     */
    function freshnessText(state) {
      if (state === undefined || state === null || typeof state.updatedAt !== 'number') return undefined
      if (state.refreshing === true) return formatAge(state.updatedAt) + ' · 刷新中…'
      if (typeof state.error === 'string' && state.error.length > 0) return formatAge(state.updatedAt) + ' · 刷新失败，显示上次结果'
      return formatAge(state.updatedAt)
    }

    /** 选择器实例 id 的递增源；用于 `aria-controls` / `aria-activedescendant`。 */
    let selectSeq = 0

    /**
     * 多行选择器。
     *
     * 原生 `<select>` 的选项不换行，宽度又被固定上限卡住；插件 id、工作区路径一长就只剩
     * 省略号。这里用按钮 + listbox：选项按可用宽度换行，关闭态也允许显示多行。
     * @param {object} props - `{ label, value, options, onChange, opts }`。
     * @returns {object} React 节点。
     */
    function SelectControl(props) {
      const { label, value, options, onChange, opts } = props
      const [open, setOpen] = useState(false)
      const [active, setActive] = useState(-1)
      const [placement, setPlacement] = useState({ left: 0, right: 'auto', maxWidth: 360 })
      const rootRef = useRef(null)
      const idRef = useRef(null)
      if (idRef.current === null) idRef.current = 'pt-select-' + (++selectSeq)
      const listId = idRef.current
      const all = (options ?? []).filter(Boolean)
      const selected = all.find((option) => option.value === value)
      // 值不在选项里（旧状态、刚选中的路径）时照原值显示，不能假装选中了别的项。
      const text = selected === undefined ? String(value ?? '') : String(selected.label ?? selected.value ?? '')
      const disabled = opts?.disabled === true

      useEffect(() => {
        if (!open) return undefined
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onPointerDown = (event) => {
          const root = rootRef.current
          if (root !== null && root.contains?.(event.target) === true) return
          setOpen(false)
          setActive(-1)
        }
        document.addEventListener('mousedown', onPointerDown)
        return () => document.removeEventListener('mousedown', onPointerDown)
      }, [open])

      useEffect(() => {
        if (!open || active < 0) return undefined
        const node = typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById(`${listId}-${active}`)
          : null
        // 键盘移动时让当前项始终在列表里可见，和原生 select 的行为一致。
        node?.scrollIntoView?.({ block: 'nearest' })
        return undefined
      }, [open, active, listId])

      /** 从某个下标开始找第一个可用项；方向为 ±1。 */
      const enabledFrom = (from, step) => {
        for (let index = from; index >= 0 && index < all.length; index += step) {
          if (all[index].disabled !== true) return index
        }
        return -1
      }

      /** 展开；列表放到空间更大的一侧，并把宽度限制在视口内。 */
      const openMenu = () => {
        if (disabled) return
        const root = rootRef.current
        if (root !== null && typeof root.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
          const rect = root.getBoundingClientRect()
          const right = Math.max(160, window.innerWidth - rect.left - 16)
          const left = Math.max(160, rect.right - 16)
          setPlacement(right >= left
            ? { left: 0, right: 'auto', maxWidth: Math.min(560, right) }
            : { left: 'auto', right: 0, maxWidth: Math.min(560, left) })
        }
        const current = all.findIndex((option) => option.disabled !== true && option.value === value)
        setActive(current >= 0 ? current : enabledFrom(0, 1))
        setOpen(true)
      }

      const closeMenu = () => {
        setOpen(false)
        setActive(-1)
      }

      const choose = (option) => {
        if (option === undefined || option.disabled === true) return
        closeMenu()
        if (option.value !== value) onChange(option.value)
      }

      const moveBy = (step) => {
        if (!open) {
          openMenu()
          return
        }
        if (active < 0) {
          setActive(enabledFrom(step > 0 ? 0 : all.length - 1, step))
          return
        }
        const next = enabledFrom(active + step, step)
        if (next >= 0) setActive(next)
      }

      const onKeyDown = (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          moveBy(event.key === 'ArrowDown' ? 1 : -1)
          return
        }
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
          event.preventDefault()
          if (open) choose(all[active])
          else openMenu()
          return
        }
        if (event.key === 'Escape') {
          if (!open) return
          event.preventDefault()
          closeMenu()
          return
        }
        if (event.key === 'Tab') {
          if (open) closeMenu()
          return
        }
        if (!open) return
        if (event.key === 'Home') {
          event.preventDefault()
          setActive(enabledFrom(0, 1))
        } else if (event.key === 'End') {
          event.preventDefault()
          setActive(enabledFrom(all.length - 1, -1))
        }
      }

      const trigger = h(
        'button',
        {
          type: 'button',
          className: 'ptSelect ptSelectTrigger',
          role: 'combobox',
          'aria-label': opts?.ariaLabel ?? label ?? opts?.title,
          'aria-haspopup': 'listbox',
          'aria-expanded': open,
          'aria-controls': open ? listId : undefined,
          'aria-activedescendant': open && active >= 0 ? `${listId}-${active}` : undefined,
          'aria-busy': opts?.busy === true ? 'true' : undefined,
          disabled,
          title: opts?.title,
          onClick: () => {
            if (open) closeMenu()
            else openMenu()
          },
          onKeyDown,
        },
        h('span', { className: 'ptSelectValue' }, text.length > 0 ? text : ' '),
        h('span', { className: 'ptSelectCaret', 'aria-hidden': 'true' }),
      )

      const menu = open
        ? h(
            'div',
            { id: listId, className: 'ptSelectMenu', role: 'listbox', style: placement },
            all.map((option, index) => (option.disabled === true
              ? h('div', {
                  key: option.value + ':' + index,
                  className: 'ptSelectOption',
                  role: 'option',
                  'aria-disabled': true,
                  'data-disabled': 'true',
                }, option.label)
              : h(
                  'button',
                  {
                    key: option.value + ':' + index,
                    id: `${listId}-${index}`,
                    type: 'button',
                    className: 'ptSelectOption',
                    role: 'option',
                    'aria-selected': option.value === value,
                    'data-active': index === active,
                    // 按下时不抢按钮焦点，click 才能正常命中。
                    onMouseDown: (event) => event.preventDefault(),
                    onMouseEnter: () => setActive(index),
                    onClick: () => choose(option),
                  },
                  option.label,
                ))),
          )
        : null

      return h(
        'span',
        { className: 'ptField ptFieldSelect', title: opts?.title, ref: rootRef },
        label ? h('span', { className: 'ptFieldLabel' }, label) : null,
        h('span', { className: 'ptSelectWrap' }, trigger, menu),
        opts?.trailing ?? null,
      )
    }

    /**
     * 一个带标题的下拉筛选。
     *
     * 之前每个筛选维度都是一排胶囊：类别 10 个、来源 5 个、状态 4 个，
     * 210 个插件的页面因此先被筛选条占掉三行。下拉把「当前选了什么」和
     * 「有哪些可选项」分开，默认只占一个控件的宽度；长选项交给多行选择器展开。
     * @param {string} label - 控件前的说明文字。
     * @param {string | null} value - 当前值；null 归一成空串（= 全部）。
     * @param {Array<{value: string, label: string, disabled?: boolean}>} options - 选项。
     * @param {Function} onChange - 值变化回调，收到原始字符串。
     * @param {object} [opts] - `{ title, disabled, busy, ariaLabel, trailing }`。
     * @returns {object} React 节点。
     */
    function selectField(label, value, options, onChange, opts) {
      return h(SelectControl, {
        label,
        value: value ?? '',
        options,
        onChange,
        opts,
      })
    }

    /**
     * 无边框的文字按钮，用于「展开全部」「重命名」「返回」这类次要动作。
     * @param {string} label - 显示文本。
     * @param {Function} onClick - 点击回调。
     * @param {object} [opts] - `{ title, tone, disabled }`。
     * @returns {object} React 节点。
     */
    function textButton(label, onClick, opts) {
      return h(
        'button',
        {
          type: 'button',
          className: 'ptTextBtn',
          'data-tone': opts?.tone,
          title: opts?.title,
          disabled: opts?.disabled === true,
          onClick,
        },
        label,
      )
    }

    /**
     * 一个开关。用于「每会话提示词模板是否生效」与「物化后自动发送」。
     *
     * 用 `role="switch"` 而不是把状态塞进文案：文案会跟着状态变长变短，
     * 按钮宽度一跳，整行都在晃。开关的视觉状态与 `aria-checked` 保持一致。
     * @param {boolean} checked - 是否开启。
     * @param {string} label - 开关后的说明文字。
     * @param {Function} onClick - 点击回调。
     * @param {object} [opts] - `{ title, disabled }`。
     * @returns {object} React 节点。
     */
    function switchButton(checked, label, onClick, opts) {
      return h(
        'button',
        {
          type: 'button',
          className: 'ptSwitch',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          title: opts?.title,
          disabled: opts?.disabled === true,
          onClick,
        },
        h('span', { className: 'ptSwitchTrack', 'aria-hidden': 'true' }, h('span', { className: 'ptSwitchKnob' })),
        label ? h('span', { className: 'ptSwitchLabel' }, label) : null,
      )
    }

    /**
     * 一行用「·」分隔的次要信息。比一排彩色标签安静，也更省横向空间。
     * @param {Array<object | string | null | undefined>} parts - 片段。
     * @param {boolean} [wrap] - 允许在窄屏折行（页内摘要用）；行内元信息保持单行。
     * @returns {object} React 节点。
     */
    function inlineMeta(parts, wrap) {
      const visible = parts.filter((part) => part !== null && part !== undefined && part !== false)
      return h(
        'span',
        { className: wrap ? 'ptMeta ptMetaWrap' : 'ptMeta' },
        visible.map((part, index) =>
          h(
            React.Fragment,
            { key: index },
            index === 0 ? null : h('span', { className: 'ptMetaSep' }, '·'),
            part,
          ),
        ),
      )
    }

    /**
     * 一行末尾的读数簇。
     *
     * 数量、长度、序号与时间统一靠右，且不再用胶囊包数字：左边只回答「这是什么」，
     * 右边回答「多少」。空簇返回 null，不占一行。
     * @param {...object} children - 读数节点。
     * @returns {object | null} 右簇。
     */
    function rowEnd(...children) {
      const visible = children.filter((child) => child !== null && child !== undefined && child !== false)
      return visible.length === 0 ? null : h('span', { className: 'ptEnd' }, visible)
    }

    /** 结果行：「显示 37 / 210」。unit 用于补「个会话」这类量词。 */
    function resultText(shown, total, unit) {
      return h('span', { className: 'ptResult' }, '显示 ', h('b', null, String(shown)), ' / ' + String(total) + (unit ?? ''))
    }

    /** 端点正文的展示上限；host 传来的 target 是完整值，这里只决定正文怎么省略。 */
    const TARGET_DISPLAY_LIMIT = 160

    /**
     * 端点正文的短展示。
     *
     * 只截正文；悬停与搜索用完整值。放在展示端而不是扫描端，是因为扫描结果
     * 还要供能力面 / 禁用预演复用，任何一处提前截断都会让悬停也拿不到后半段。
     * @param {string | undefined} value - 完整端点。
     * @returns {string | undefined} 展示文本。
     */
    function shortTarget(value) {
      if (typeof value !== 'string' || value.length <= TARGET_DISPLAY_LIMIT) return value
      return value.slice(0, TARGET_DISPLAY_LIMIT) + '…'
    }

    /** 一次性展开或收起 `<details>`：details 的开关归浏览器，用 DOM 改比造受控状态更合适。 */
    function setDetailsOpen(nodes, open) {
      for (const node of nodes) {
        if (open) node.setAttribute('open', '')
        else node.removeAttribute('open')
      }
    }

    /**
     * 当前面板里的可折叠块。
     *
     * 默认返回所有 `ptFoldable`；传 selector 可以只作用于某一组（例如请求结构里的
     * `details.ptRawBlock`），避免「折叠全部」误伤同页其它折叠块。
     * @param {string} [selector] - CSS 选择器。
     * @returns {NodeList | Array} 可折叠节点。
     */
    function foldNodes(selector = '.ptBody details.ptFoldable') {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return []
      return document.querySelectorAll(selector)
    }

    /** 让可点的非按钮容器响应键盘：Enter / Space 等价于点击。 */
    function activateOnKey(event, action) {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      action()
    }

    /**
     * 在折叠集合里切换一个 key。
     *
     * 集合是 state，必须换新引用才会触发重渲染；就地 add/delete 不会。
     * @param {Function} setter - 该集合的 setState。
     * @param {string} key - 要切换的 key。
     */
    function toggleIn(setter, key) {
      setter((previous) => {
        const next = new Set(previous)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
    }

    /**
     * 一次性折叠或展开所有分组。
     * @param {Function} setter - 折叠集合的 setState。
     * @param {Array<string>} keys - 所有分组 key。
     * @param {boolean} collapse - true 表示全部折叠。
     */
    function setAll(setter, keys, collapse) {
      setter(() => new Set(collapse ? keys : []))
    }

    /**
     * 浏览器时区。
     *
     * 模型看到的 time-context 用它解释未限定时区的时间；拿不到就不上报，
     * 由宿主退回服务端时区并在结果里标「推测」。预演页与定制页都要用同一份。
     * @returns {string | undefined} IANA 时区名。
     */
    function browserTimeZone() {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
      } catch {
        return undefined
      }
    }

    return function createShared() {
      // 视图壳只需要这一份原子集合；各视图 chunk 共用同一个对象。
      // 顶层导出与它大部分重合，只额外带上路由常量与模式标签，所以先建这份再展开。
      const viewHelpers = {
        h,
        React,
        UNOWNED_REASON,
        shortName,
        isStructural,
        missingServicesOf,
        isTypingTarget,
        modeTitle,
        modeMountsOf,
        shortModule,
        layerLabel,
        skillSourceLayer,
        fetchJson,
        fetchSnapshot,
        ACTIVITY_ROUTE,
        IMPACT_ROUTE,
        DISABLE_PREVIEW_ROUTE,
        CONTROL_ROUTE,
        OPERATIONS_ROUTE,
        REGISTRATION_SITE_ROUTE,
        SOURCE_SITE_ROUTE,
        SKILLS_ROUTE,
        SKILL_CONTENT_ROUTE,
        COMMANDS_ROUTE,
        NETWORK_ROUTE,
        INSIGHTS_ROUTE,
        CACHE_ROUTE,
        withFresh,
        fact,
        depList,
        shortId,
        entryForOwner,
        ownerLabel,
        ownerFilterLabel,
        passesOwner,
        chip2,
        selectField,
        textButton,
        switchButton,
        inlineMeta,
        resultText,
        shortTarget,
        rowEnd,
        setDetailsOpen,
        foldNodes,
        formatBytes,
        tabButton,
        formatSessionId,
        formatAge,
        insightRunStatus,
        insightScopeLabel,
        formatTime,
        freshnessText,
        activateOnKey,
        toggleIn,
        setAll,
        browserTimeZone,
        useThemePreference,
        normalizeTheme,
        THEMES,
        CATEGORY_LABELS,
        NETWORK_SITE_GROUPS,
      }
      return {
        ...viewHelpers,
        PANEL_ID,
        SNAPSHOT_ROUTE,
        PREVIEW_ROUTE,
        TEMPLATES_ROUTE,
        TEMPLATE_ROUTE,
        APPLY_ROUTE,
        ACTIVATION_ROUTE,
        CLEANUP_ROUTE,
        SESSION_INFLUENCE_ROUTE,
        BUILTIN_MODE_LABELS,
        helpers: viewHelpers,
      }
    }
  },
})
