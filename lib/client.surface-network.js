/**
 * 能力面 · 网络段：部署视角的网络面。
 *
 * 页面按三个问题组织，而不是按数据来源平铺：
 *   1. 受控出口：经 Cordis 内核注册或配置的受控通道；
 *   2. 直连出口：源码里直接构建的调用点，静态扫描发现，可能绕过 DSH 受控出口；
 *   3. 入站入口：本机对外开放的路由。
 * 三段都是整段可折叠的 `ptSectionFold`，默认展开：并列的段用同一种容器形态，
 * 直连与入站内部再按插件分组（每个插件一个可折叠容器）。
 * 规模只放在各段段头：顶部不再重复一份总览，也不放证据图例——每一行自带证据标签。
 * 页头搜索与统一的插件条件并列生效：搜索覆盖端点、调用名、路径、证据词与插件名，
 * 三段一起收窄，命中的字面量标出来。不展示 endpoint、headers、env、args。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.surface-network.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.surface-network.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    return function create(deps) {
      const { rowEnd, textButton, UNOWNED_REASON, setDetailsOpen, foldNodes, search, resultText, freshnessText } = deps

      /** 源码规则族 → 展示分组。 */
      const GROUP_LABELS = {
        http: 'HTTP',
        socket: 'Socket',
        websocket: 'WebSocket',
        browser: '浏览器',
        config: '配置',
      }

      /** 全局改写目标 → 展示名。 */
      const PATCH_LABELS = {
        fetch: '改写 fetch',
        WebSocket: '改写 WebSocket',
        'child-process': '代理子进程',
      }

      /**
       * 标签按性质分色：颜色只表达可信度，类别靠文字区分。
       *   类别（中性）：模型 / 搜索 / 抓取，HTTP / Socket / WebSocket / 浏览器 / 配置；
       *   证据（accent）：运行时 / 注册标签 / 源码扫描；
       *   留意（warn）：推断（未提供受控通道）与缺失（未归属）；
       *   故障（error）：MCP 连接失败。
       * `data-tone=user` 是主题里唯一的 accent 色，这里只当「证据」用，与「用户改动」无关。
       * 数量一律走 `ptCount` 文本，不做胶囊。
       */

      /** provider 类型的悬停说明；写清它由哪个注册表登记。 */
      const PROVIDER_TIPS = {
        模型: 'LLM provider：由 ctx.llm 注册',
        搜索: 'web 搜索 provider：由 ctx.web.registerSearchProvider 注册',
        抓取: 'web 抓取 provider：由 ctx.web.registerFetchProvider 注册',
      }

      /** 源码调用与配置键的悬停说明；静态证据的边界由页底 note 统一说明，不在每个条目里重复。 */
      const SITE_TIPS = {
        http: '源码里的 HTTP 调用（fetch / axios / node:http 等）',
        socket: '源码里的套接字调用（net / tls / dgram / http2）',
        websocket: '源码里的 WebSocket 客户端（ws / socket.io-client）',
        browser: '源码里的浏览器请求 API（XMLHttpRequest / EventSource / sendBeacon）',
        config: '源码里的网络配置键（baseURL / endpoint / host / url 等）',
      }

      /** MCP 连接状态：文字用中文，原始值留在悬停里。 */
      const MCP_STATES = {
        ready: { text: '就绪' },
        starting: { text: '启动中', tone: 'warn' },
        failed: { text: '失败', tone: 'error' },
        disabled: { text: '已禁用' },
        stopped: { text: '已停止', tone: 'warn' },
        unknown: { text: '未知', tone: 'warn' },
      }

      /**
       * 类别标签：中性色，回答「这条东西是什么」。
       * @param {string} text - 标签文字。
       * @param {string} title - 悬停说明。
       * @returns {object} React 节点。
       */
      function kindTag(text, title) {
        return h('span', { className: 'ptTag', title }, text)
      }

      /**
       * 证据标签：accent 色，回答「这个事实从哪来」。
       * @param {string} text - 标签文字。
       * @param {string} title - 悬停说明（「证据：」前缀按需由调用方给出，这里不自动添加）。
       * @returns {object} React 节点。
       */
      function evidenceTag(text, title) {
        return h('span', { className: 'ptTag', 'data-tone': 'user', title }, text)
      }

      /**
       * 留意标签：warn 色，只用于推断结论或缺失数据。
       * @param {string} text - 标签文字。
       * @param {string} title - 悬停说明。
       * @returns {object} React 节点。
       */
      function attentionTag(text, title) {
        return h('span', { className: 'ptTag', 'data-tone': 'warn', title }, text)
      }

      /**
       * MCP 连接状态标签：颜色跟严重程度走，文字用中文。
       * @param {string} state - 运行时状态值。
       * @returns {object} React 节点。
       */
      function mcpStateTag(state) {
        const known = MCP_STATES[state]
        const title = known === undefined
          ? 'MCP 运行时连接状态（未识别的状态值）'
          : `MCP 运行时连接状态（原始值：${state}）`
        return h('span', { className: 'ptTag', 'data-tone': known?.tone, title }, known?.text ?? state)
      }

      /**
       * rowId / entryId → Loader 行；同一行被两种 id 引用时都能查到。
       * @param {object} vc - 视图上下文。
       * @returns {Map<string, object>} 行索引。
       */
      function entryNameMap(vc) {
        const map = new Map()
        const add = (key, entry) => {
          if (typeof key !== 'string' || key.length === 0 || map.has(key)) return
          map.set(key, entry)
        }
        for (const entry of vc.snapshot?.entries ?? []) {
          add(entry.rowId, entry)
          add(entry.entryId, entry)
        }
        return map
      }

      /**
       * 展示名优先用本地化标题，再退包名与模块名；最后才是 Loader id。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} rowId - Loader 行 id。
       * @returns {string} 展示名。
       */
      function displayName(entries, rowId) {
        const entry = entries.get(rowId)
        if (typeof entry?.title === 'string' && entry.title.length > 0) return entry.title
        if (typeof entry?.packageName === 'string' && entry.packageName.length > 0) return entry.packageName
        if (typeof entry?.moduleName === 'string' && entry.moduleName.length > 0) return entry.moduleName
        return rowId
      }

      /**
       * 模块名；分组头的技术说明用，缺失时退回 Loader id。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} rowId - Loader 行 id。
       * @returns {string} 模块名。
       */
      function moduleNameOf(entries, rowId) {
        const entry = entries.get(rowId)
        return typeof entry?.moduleName === 'string' && entry.moduleName.length > 0 ? entry.moduleName : rowId
      }

      /**
       * 是否为控制台自己；它的直连是读自己的 API，不按「未提供受控通道」标注。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} rowId - Loader 行 id。
       * @returns {boolean} 是否控制台自己。
       */
      function isConsoleEntry(entries, rowId) {
        const entry = entries.get(rowId)
        const label = String(entry?.moduleName ?? '') + ' ' + String(entry?.packageName ?? '')
        return rowId === 'plugin-console' || label.includes('dsh-plugin-console')
      }

      /**
       * 是否为 DSH 自带的包；用于把内置入口和用户插件分开。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} rowId - Loader 行 id。
       * @returns {boolean} 是否 DSH 内置。
       */
      function isBuiltinEntry(entries, rowId) {
        const entry = entries.get(rowId)
        const moduleName = String(entry?.moduleName ?? '')
        const packageName = String(entry?.packageName ?? '')
        return moduleName.startsWith('@deepseek-ai/') || packageName.startsWith('@deepseek-ai/')
      }

      /**
       * 分组排序：第三方插件 → DSH 内置 → 本控制台 → 未归属。
       * @param {object} group - 已归一化的插件分组。
       * @returns {number} 排序权重。
       */
      function groupRank(group) {
        if (group.rowId.length === 0) return 3
        if (group.console) return 2
        if (group.builtin) return 1
        return 0
      }

      /**
       * 归属 chip：显示插件名，悬停保留 loader id，点击跳到插件页。
       * @param {object} row - 带 owners 的行。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @returns {Array<object>} React 节点。
       */
      function ownerChips(row, vc, entries) {
        if (Array.isArray(row.owners) && row.owners.length > 0) {
          return row.owners.map((rowId) => h(
            'button',
            {
              key: rowId,
              type: 'button',
              className: 'ptTag ptLink',
              title: '来源插件：' + rowId,
              onClick: () => vc.gotoPlugin(rowId),
            },
            displayName(entries, rowId),
          ))
        }
        return [attentionTag('未归属', row.ownerReason ?? UNOWNED_REASON)]
      }

      /**
       * 一个 provider。
       * @param {object} row - provider 行。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} type - 模型 / 搜索 / 抓取。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function providerRow(row, vc, entries, type, query) {
        const detail = row.name ?? row.title
        return h(
          'li',
          { key: type + ':' + row.id, className: 'ptSurfaceRow' },
          h(
            'span',
            { className: 'ptName' },
            h('code', null, search.markQuery(row.id, query)),
            typeof detail === 'string'
              ? h('span', { className: 'ptModule', style: { display: 'block' }, title: detail }, search.markQuery(detail, query))
              : null,
          ),
          row.description !== undefined
            ? h('span', { className: 'ptSub', title: typeof row.description === 'string' ? row.description : undefined }, search.markQuery(row.description, query))
            : null,
          kindTag(type, PROVIDER_TIPS[type] ?? ('provider 类型：' + type)),
          evidenceTag('运行时', '证据：来自运行时服务注册表'),
          rowEnd(...ownerChips(row, vc, entries)),
        )
      }

      /**
       * 一个 MCP server。
       * @param {object} row - server 行。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function mcpRow(row, vc, entries, query) {
        const state = row.status?.state ?? 'unknown'
        const detail = row.status?.lastError ?? row.status?.reason
        return h(
          'li',
          { key: 'mcp:' + row.name, className: 'ptSurfaceRow' },
          h(
            'span',
            { className: 'ptName' },
            search.markQuery(row.name, query),
            detail !== undefined
              ? h('span', { className: 'ptModule', style: { display: 'block' }, title: typeof detail === 'string' ? detail : undefined }, search.markQuery(detail, query))
              : null,
          ),
          kindTag(
            row.configured ? '已配置' : '仅注册',
            row.configured ? '配置里声明了这个 server' : '配置里没有它，只在运行时注册',
          ),
          evidenceTag('运行时', '证据：来自运行时 mcpManager.list()'),
          mcpStateTag(state),
          rowEnd(...ownerChips(row, vc, entries)),
        )
      }

      /**
       * 一个「声明了但没在运行」的 MCP 桥接。
       *
       * `mcpManager.list()` 只报已装载的服务器；停用的 mcp-client 行仍然声明了
       * serverName，于是整条连接不存在。这一行回答「配置里明明有，为什么用不了」。
       * @param {object} row - `mcp.declared` 的一行。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function declaredMcpRow(row, vc, entries, query) {
        return h(
          'li',
          { key: 'mcp-declared:' + row.name, className: 'ptSurfaceRow' },
          h(
            'span',
            { className: 'ptName' },
            search.markQuery(row.name, query),
            h('span', { className: 'ptModule', style: { display: 'block' } },
              search.markQuery(row.moduleName ?? '', query)),
          ),
          evidenceTag('Loader 行', '证据：这个包的 Loader 行声明了 serverName，但运行时列表里没有它'),
          h('span', { className: 'ptTag', 'data-tone': 'warn', title: row.enabled ? '这一行启用着，但没有出现在运行时列表里' : '这一行被停用，所以连接不存在' },
            row.enabled ? '未装载' : '行已停用'),
          rowEnd(...ownerChips(row, vc, entries)),
        )
      }

      /**
       * 从可读端点里取站点：绝对地址取 scheme + host，裸主机名原样，相对路径归为本地。
       * @param {string | undefined} target - 脱敏后的端点。
       * @returns {string} 站点标签。
       */
      function originOf(target) {
        if (typeof target !== 'string' || target.length === 0) return '（未识别端点）'
        const absolute = /^([a-z][a-z0-9+.-]*:\/\/)([^/]+)/i.exec(target)
        if (absolute !== null) return (absolute[1] + absolute[2]).toLowerCase()
        if (target.startsWith('//')) {
          const relative = /^\/\/([^/]+)/.exec(target)
          return relative === null ? '（未识别端点）' : ('//' + relative[1]).toLowerCase()
        }
        const host = /^([\w.-]+(?::\d+)?)(?:\/|$)/.exec(target)
        if (host !== null) return host[1].toLowerCase()
        if (target.startsWith('/')) return '（本地路径）'
        return '（未识别端点）'
      }

      /**
       * 站点排序：外部站点在前，本地路径与未识别端点在后。
       * @param {string} origin - 站点。
       * @returns {number} 排序权重。
       */
      function originRank(origin) {
        if (!origin.startsWith('（')) return 0
        return origin === '（本地路径）' ? 1 : 2
      }

      /**
       * 组内只展示站点之后的路径，避免每行重复站点；完整值仍在 title 里。
       * @param {string | undefined} target - 脱敏端点。
       * @param {string} origin - 组站点。
       * @returns {string | undefined} 展示值。
       */
      function targetDetail(target, origin) {
        if (typeof target !== 'string' || target.length === 0) return undefined
        if (target === origin) return '/'
        if (target.startsWith(origin + '/')) return target.slice(origin.length)
        return target
      }

      /**
       * 一条源码调用点。
       * @param {object} site - 调用点。
       * @param {string} origin - 组站点。
       * @param {string} prefix - 组 key，用于 React key 去重。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function siteLine(site, origin, prefix, query) {
        const detail = targetDetail(site.target, origin)
        // 模块名 + 包内路径 + 行号：一行就能拿去定位文件。只用包内相对路径会
        // 丢掉「哪个包」，同名文件在多个插件里无法区分。
        const address = (typeof site.moduleName === 'string' && site.moduleName.length > 0
          ? site.moduleName + '/'
          : '') + site.file + ':' + site.line
        return h(
          'div',
          { key: [prefix, site.file, site.line, site.label, site.kind].join('|'), className: 'ptSurfaceRow' },
          h(
            'span',
            { className: 'ptName' },
            h('code', null, search.markQuery(site.label, query)),
            h(
              'span',
              { className: 'ptModule', style: { display: 'inline-block', marginLeft: '6px', maxWidth: '100%', verticalAlign: 'bottom' }, title: address },
              search.markQuery(address, query),
            ),
          ),
          detail !== undefined
            ? h('span', { className: 'ptSub', title: site.target }, search.markQuery(detail, query))
            : null,
          kindTag(
            GROUP_LABELS[site.group] ?? site.group,
            SITE_TIPS[site.group] ?? '源码里匹配到的网络调用点',
          ),
        )
      }

      /**
       * 受控通道的提供者：运行时 provider / MCP 的 owner，加上源码里注册过它们的行。
       * 只用于给直连分组加「推断」标签，不代表调用真的绕过了通道。
       * @param {Map<string, object>} entries - 行索引。
       * @param {Array<object>} providers - 运行时 provider 行。
       * @param {Array<object>} servers - 运行时 MCP 行。
       * @returns {Set<string>} Loader 行 id。
       */
      function managedOwnerSet(entries, providers, servers) {
        const owners = new Set()
        for (const row of [...providers, ...servers]) {
          for (const owner of row.owners ?? []) owners.add(owner)
        }
        for (const entry of new Set(entries.values())) {
          const regs = entry.registrations ?? {}
          const count = (regs.llmProviders?.length ?? 0)
            + (regs.webSearch?.length ?? 0)
            + (regs.webFetch?.length ?? 0)
            + (regs.mcpServers?.length ?? 0)
          if (count === 0) continue
          if (typeof entry.rowId === 'string') owners.add(entry.rowId)
          if (typeof entry.entryId === 'string') owners.add(entry.entryId)
        }
        return owners
      }

      /**
       * 按插件聚合源码调用点；插件内部再按站点分子组，所有调用点都留在容器里。
       * @param {Array<object>} sites - `source.sites`。
       * @param {Map<string, object>} entries - 行索引。
       * @param {Set<string>} managed - 受控通道提供者。
       * @returns {Array<object>} 插件分组。
       */
      function groupSourcePlugins(sites, entries, managed) {
        const plugins = new Map()
        for (const site of sites) {
          const rowId = Array.isArray(site.owners) && site.owners.length > 0 ? site.owners[0] : ''
          let plugin = plugins.get(rowId)
          if (plugin === undefined) {
            const consoleEntry = rowId.length > 0 && isConsoleEntry(entries, rowId)
            plugin = {
              rowId,
              name: rowId.length > 0 ? displayName(entries, rowId) : '未归属',
              console: consoleEntry,
              builtin: rowId.length > 0 && !consoleEntry && isBuiltinEntry(entries, rowId),
              managed: rowId.length > 0 && managed.has(rowId),
              sites: new Map(),
              count: 0,
            }
            plugins.set(rowId, plugin)
          }
          plugin.count += 1
          const origin = originOf(site.target)
          let group = plugin.sites.get(origin)
          if (group === undefined) {
            group = { origin, sites: [], calls: 0, configs: 0 }
            plugin.sites.set(origin, group)
          }
          group.sites.push(site)
          if (site.kind === 'config') group.configs += 1
          else group.calls += 1
        }
        return [...plugins.values()]
          .map((plugin) => ({
            ...plugin,
            siteGroups: [...plugin.sites.values()].sort((left, right) => originRank(left.origin) - originRank(right.origin)
              || left.origin.localeCompare(right.origin)),
            // 内置包的直连是宿主自己的实现：再标「未提供受控通道」等于说宿主自己的包绕过宿主，
            // 与同一行的「DSH 内置」自相矛盾，所以这条推断只给第三方插件。
            externalUnmanaged: plugin.rowId.length > 0
              && !plugin.console
              && !plugin.builtin
              && !plugin.managed
              && [...plugin.sites.keys()].some((origin) => !origin.startsWith('（')),
          }))
          .sort((left, right) => groupRank(left) - groupRank(right)
            || right.count - left.count
            || left.name.localeCompare(right.name))
      }

      /**
       * 按所有者聚合入站路由；插件内部按路径排序。
       * @param {Array<object>} routes - `inbound.routes`。
       * @param {Map<string, object>} entries - 行索引。
       * @returns {Array<object>} 插件分组。
       */
      function groupRoutes(routes, entries) {
        const groups = new Map()
        for (const route of routes) {
          const rowId = Array.isArray(route.owners) && route.owners.length > 0 ? route.owners[0] : ''
          const key = rowId.length > 0 ? rowId : '∅'
          let group = groups.get(key)
          if (group === undefined) {
            group = { rowId, routes: [] }
            groups.set(key, group)
          }
          group.routes.push(route)
        }
        return [...groups.values()]
          .map((group) => {
            const consoleEntry = group.rowId.length > 0 && isConsoleEntry(entries, group.rowId)
            return {
              ...group,
              name: group.rowId.length > 0 ? displayName(entries, group.rowId) : '未归属',
              console: consoleEntry,
              builtin: group.rowId.length > 0 && !consoleEntry && isBuiltinEntry(entries, group.rowId),
              routes: [...group.routes].sort((left, right) => left.path.localeCompare(right.path)),
            }
          })
          .sort((left, right) => groupRank(left) - groupRank(right)
            || right.routes.length - left.routes.length
            || left.name.localeCompare(right.name))
      }

      /**
       * 一个插件的直连容器：默认展开，标题可跳到插件详情。
       * @param {object} plugin - 插件分组。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词（传给调用点做高亮）。
       * @returns {object} React 节点。
       */
      function sourcePluginNode(plugin, vc, entries, query) {
        const owned = plugin.rowId.length > 0
        const moduleName = owned ? moduleNameOf(entries, plugin.rowId) : '没有找到归属'
        return h(
          'details',
          { key: 'direct:' + (plugin.rowId || 'unowned'), className: 'ptOwnerGroup ptNetworkDirect', open: true },
          h(
            'summary',
            { className: 'ptOwnerHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            owned
              ? h('button', {
                  type: 'button',
                  className: 'ptOwnerName',
                  title: moduleName + ' · 点击查看插件',
                  onClick: (event) => {
                    event.stopPropagation()
                    vc.gotoPlugin(plugin.rowId)
                  },
                }, plugin.name)
              : h('span', { className: 'ptOwnerName', title: UNOWNED_REASON }, '未归属'),
            h('span', { className: 'ptMeta ptMetaWrap' }, moduleName),
            plugin.console
              ? kindTag('本控制台', '本控制台自己发起的调用')
              : plugin.builtin
                ? kindTag('DSH 内置', '来自 @deepseek-ai 包，非第三方插件')
                : null,
            // 「未提供」是注册事实：名下没有 provider / MCP server。它只能说明这个插件
            // 自己没有可归属的受控通道，不能据此断定下面的直连调用绕过了 DSH——多数插件
            // 是通道的使用者而不是提供者。
            plugin.externalUnmanaged
              ? attentionTag('未提供受控通道', '该插件中存在非受控出口的网络行为，可能存在绕过DSH的直连行为')
              : null,
            h('span', { className: 'ptCount' }, `${plugin.siteGroups.length} 站点 · ${plugin.count} 处`),
          ),
          h(
            'div',
            { className: 'ptOwnerBody' },
            plugin.siteGroups.map((group) => h(
              'div',
              { key: group.origin, className: 'ptSubSection', style: { marginTop: '8px' } },
              h(
                'div',
                { className: 'ptSurfaceRow' },
                // 组头展示的是从调用点字面量里提取出的站点，不是调用名；加前缀避免被读成
                // 又一条「名字 + 数量」的聚合行。
                h('span', { className: 'ptSub' }, '请求端点：'),
                h('span', { className: 'ptName' }, h('code', null, group.origin)),
                h('span', { className: 'ptCount' }, [
                  group.sites.length + ' 处',
                  group.calls > 0 ? '调用 ' + group.calls : null,
                  group.configs > 0 ? '配置 ' + group.configs : null,
                ].filter((part) => part !== null).join(' · ')),
              ),
              h('div', { className: 'ptSubBlocks' }, group.sites.map((site) => siteLine(site, group.origin, plugin.rowId + '|' + group.origin, query))),
            )),
          ),
        )
      }

      /**
       * 一条入站路由。
       * @param {object} route - 路由行。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function routeRow(route, query) {
        return h(
          'li',
          { key: route.path + '|' + route.evidence, className: 'ptSurfaceRow' },
          // 路径是路由声明的结论，原始 label 才是证据本身：label 里的 token 可能是前缀，
          // 悬停保留原文，读者能自己判断这条路径是完整路由还是前缀。
          h(
            'span',
            { className: 'ptName', title: typeof route.label === 'string' ? '原始 label：' + route.label : undefined },
            h('code', null, search.markQuery(route.path, query)),
          ),
          evidenceTag(
            route.evidence === 'label' ? '注册标签' : '源码扫描',
            route.evidence === 'label'
              ? '运行时 effect label 里的路由声明'
              : '包源码里 fetch.register / webServer.register 的 path 字面量（作为 label 未覆盖路径的补充，不代表运行时注册状态）',
          ),
        )
      }

      /**
       * 一个插件的入站容器：默认展开，标题可跳到插件详情。
       * @param {object} group - 插件分组。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词（传给路由行做高亮）。
       * @returns {object} React 节点。
       */
      function routePluginNode(group, vc, entries, query) {
        const owned = group.rowId.length > 0
        const moduleName = owned ? moduleNameOf(entries, group.rowId) : '没有找到归属'
        return h(
          'details',
          { key: 'inbound:' + (group.rowId || 'unowned'), className: 'ptOwnerGroup ptNetworkRoute', open: true },
          h(
            'summary',
            { className: 'ptOwnerHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            owned
              ? h('button', {
                  type: 'button',
                  className: 'ptOwnerName',
                  title: moduleName + ' · 点击查看插件',
                  onClick: (event) => {
                    event.stopPropagation()
                    vc.gotoPlugin(group.rowId)
                  },
                }, group.name)
              : h('span', { className: 'ptOwnerName', title: UNOWNED_REASON }, '未归属'),
            h('span', { className: 'ptMeta ptMetaWrap' }, moduleName),
            group.console
              ? kindTag('本控制台', '本控制台自己注册的路由')
              : group.builtin
                ? kindTag('DSH 内置', '来自 @deepseek-ai 包，非第三方插件')
                : null,
            h('span', { className: 'ptCount' }, group.routes.length + ' 条'),
          ),
          h(
            'div',
            { className: 'ptOwnerBody' },
            h('ul', { className: 'ptList' }, group.routes.map((route) => routeRow(route, query))),
          ),
        )
      }

      /**
       * 一键展开/收起某个区块里的插件容器；缺 DOM 或 setter 时静默。
       * @param {string} selector - 只选这个区块的插件容器。
       * @param {boolean} open - 展开还是收起。
       */
      function foldPluginGroups(selector, open) {
        if (typeof setDetailsOpen !== 'function' || typeof foldNodes !== 'function') return
        setDetailsOpen(foldNodes(selector), open)
      }

      /**
       * 一组不可用原因。
       * @param {string} reason - 原因。
       * @returns {object} React 节点。
       */
      function unavailable(reason) {
        return h('p', { className: 'ptHint', style: { color: 'var(--pt-warn)' } }, reason)
      }

      /**
       * 路由行的证据词：界面上的标签本来就是可搜的字段，搜索「源码扫描」应当
       * 只留下扫描补出的路由，而不是要求用户记住 evidence 的原始英文值。
       * @param {object} route - 路由行。
       * @returns {string} 标签文字。
       */
      function routeEvidenceLabel(route) {
        return route.evidence === 'label' ? '注册标签' : '源码扫描'
      }

      /**
       * 当前条件（插件 + 页头搜索）下留下的网络行。
       *
       * 视图与筛选条共用这一份谓词：两处各写一遍 `includes`，迟早只改了一处。
       * `managed` 只按插件条件算、不吃页头搜索——搜索词滤掉某个 provider 时，
       * 同一插件的直连不该突然被标成「未提供受控通道」，那只是筛选造成的假象。
       * @param {object} data - 网络段响应。
       * @param {Map<string, object>} entries - rowId / entryId → Loader 行。
       * @param {string | null} selected - 插件条件（'__none' = 未归属）。
       * @param {string} query - 页头搜索词。
       * @returns {object} 过滤后的各段行、总数与控制通道提供者。
       */
      function networkFactsOf(data, entries, selected, query) {
        const matchesOwner = (row) => selected === null
          || (selected === '__none'
            ? !Array.isArray(row.owners) || row.owners.length === 0
            : Array.isArray(row.owners) && row.owners.includes(selected))
        const ownerNames = (row) => (row.owners ?? []).map((rowId) => displayName(entries, rowId))
        const keep = (fields) => search.matchesQuery(query, fields)

        const allProviders = [
          ...(data.llm?.providers ?? []).map((row) => ({ row, type: '模型' })),
          ...(data.web?.search?.providers ?? []).map((row) => ({ row, type: '搜索' })),
          ...(data.web?.fetch?.providers ?? []).map((row) => ({ row, type: '抓取' })),
        ]
        const allServers = data.mcp?.servers ?? []
        const allDeclared = data.mcp?.declared ?? []
        const allRoutes = data.inbound?.routes ?? []
        const allSites = data.source?.sites ?? []
        const allPatches = data.source?.globalPatches ?? []

        const ownerProviders = allProviders.filter((item) => matchesOwner(item.row))
        const ownerServers = allServers.filter(matchesOwner)

        return {
          providerRows: ownerProviders.filter(({ row, type }) => keep([
            row.id, row.name, row.title, row.description, type, '运行时', ...ownerNames(row),
          ])),
          // MCP 的中文状态也是界面文字：搜「失败」要能找到失败的 server。
          servers: ownerServers.filter((row) => keep([
            row.name, row.status?.state, MCP_STATES[row.status?.state ?? 'unknown']?.text,
            row.status?.lastError, row.status?.reason, '运行时', ...ownerNames(row),
          ])),
          // 声明了但没运行：搜「未装载」要能找到它。
          declaredMcp: allDeclared.filter(matchesOwner).filter((row) => keep([
            row.name, row.moduleName, row.enabled ? '未装载' : '行已停用', 'Loader 行', ...ownerNames(row),
          ])),
          routes: allRoutes.filter(matchesOwner).filter((row) => keep([
            row.path, row.label, routeEvidenceLabel(row), ...ownerNames(row),
          ])),
          sites: allSites.filter(matchesOwner).filter((row) => keep([
            row.label, row.target, row.file, row.moduleName, GROUP_LABELS[row.group] ?? row.group,
            '源码扫描', ...ownerNames(row),
          ])),
          // 全局网络入口改写：`globalThis.fetch = …`、WebSocket 属性替换、代理子进程。
          // 它不是「谁发起了请求」，而是「谁改了所有出口的行为」，所以单独成组。
          globalPatches: allPatches.filter(matchesOwner).filter((row) => keep([
            row.name, row.expression, row.file, row.moduleName, '全局改写', ...ownerNames(row),
          ])),
          managed: managedOwnerSet(entries, ownerProviders.map((item) => item.row), ownerServers),
          totals: {
            providers: allProviders.length,
            servers: allServers.length,
            routes: allRoutes.length,
            sites: allSites.length,
            globalPatches: allPatches.length,
          },
        }
      }

      /**
       * 网络段正文。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderNetworkSegment(vc) {
        const surface = vc.surface
        const state = surface.network ?? { status: 'idle' }
        // 有旧结果就继续显示它：重新校验不该把已经读到的网络事实清空。
        if (state.status === 'loading' && (state.data === null || state.data === undefined)) {
          return h('div', { className: 'ptEmpty' }, '读取网络能力…')
        }
        if (state.status === 'error') {
          return h(
            'div',
            { className: 'ptEmpty' },
            state.error ?? '读取失败',
            h('div', { style: { marginTop: '10px' } }, textButton('重试', () => void surface.loadNetwork({ force: true }), { title: '重新读取网络事实' })),
          )
        }
        const data = state.data
        if (data === null || data === undefined) return h('div', { className: 'ptEmpty' }, '读取网络能力与连接。')

        const entries = entryNameMap(vc)
        // 插件筛选只收窄视图，不重读路由；选中的行没出现在结果里就是空区段。
        // '__none' 是「未归属」条件，匹配 owners 为空的条目，不是一个真实行 id。
        const selected = typeof surface.focusOwner === 'string' && surface.focusOwner.length > 0
          ? surface.focusOwner
          : null
        const query = typeof vc.query === 'string' ? vc.query : ''
        // 页头搜索与插件条件共用一份谓词：筛选条的结果数也走这里，两处不会各算一套。
        const facts = networkFactsOf(data, entries, selected, query)
        const { providerRows, servers, routes, sites: sourceSites, globalPatches, declaredMcp } = facts
        const sourcePlugins = groupSourcePlugins(sourceSites, entries, facts.managed)
        const routeGroups = groupRoutes(routes, entries)
        const sourceTruncated = data.source?.truncated === true
        const providerIssues = [...new Set([
          data.llm?.available === false ? data.llm.reason ?? '模型 provider 不可用' : undefined,
          data.web?.search?.available === false ? data.web.search.reason ?? data.web?.reason ?? '搜索 provider 不可用' : undefined,
          data.web?.fetch?.available === false ? data.web.fetch.reason ?? data.web?.reason ?? '抓取 provider 不可用' : undefined,
        ].filter((line) => typeof line === 'string' && line.length > 0))]
        // 某一段在当前条件下没有任何条目就不创建容器；服务不可用仍要创建，
        // 因为那条降级原因本身是用户需要看到的事实。
        const providerBlockVisible = providerRows.length > 0 || providerIssues.length > 0
        const mcpBlockVisible = servers.length > 0 || declaredMcp.length > 0 || data.mcp?.available === false
        const controlledVisible = providerBlockVisible || mcpBlockVisible
        const directVisible = sourceSites.length > 0 || globalPatches.length > 0
        const inboundVisible = routes.length > 0
        const anyVisible = controlledVisible || directVisible || inboundVisible
        // 搜索生效时先说清「是筛掉了，不是没有」；插件条件与搜索可以同时存在，
        // 所以空状态里也给出两个清除出口。
        const emptyNode = search.queryTerms(query).length > 0
          ? search.renderQueryEmpty({
              noun: '网络条目',
              onClear: () => vc.setQuery?.(''),
              extra: selected === null ? undefined : textButton('清除插件筛选', () => surface.setFocusOwner?.(null)),
            })
          : h('p', { className: 'ptHint' }, selected === null
              ? '没有识别到网络能力与连接。'
              : selected === '__none'
                ? '当前条件下没有未归属的网络条目。'
                : `当前条件下没有归属插件「${displayName(entries, selected)}」的网络行为条目`)

        return h(
          React.Fragment,
          null,
          (data.warnings ?? []).map((line) => h('p', { key: line, className: 'ptHint', style: { color: 'var(--pt-warn)' } }, line)),
          anyVisible ? null : emptyNode,

          controlledVisible ? h(
            'details',
            { key: 'controlled-out', className: 'ptSectionFold', open: true },
            h(
              'summary',
              { className: 'ptSectionHead' },
              h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
              h('span', { className: 'ptSectionTitle', title: '经 Cordis 内核注册或配置的受控通道' }, '受控出口'),
              h('span', { className: 'ptCount' }, `${providerRows.length} provider · ${servers.length} MCP${declaredMcp.length > 0 ? ` · ${declaredMcp.length} 未运行` : ''}`),
            ),
            h(
              'div',
              { className: 'ptSectionBody' },
              providerBlockVisible
                ? h(
                    React.Fragment,
                    null,
                    h('p', { className: 'ptSubTitle' }, `Provider（${providerRows.length}）`),
                    providerIssues.map((line, index) => h('div', { key: 'provider-issue:' + index }, unavailable(line))),
                    providerRows.length > 0
                      ? h('ul', { className: 'ptList' }, providerRows.map((item) => providerRow(item.row, vc, entries, item.type, query)))
                      : null,
                  )
                : null,
              mcpBlockVisible
                ? h(
                    React.Fragment,
                    null,
                    h('p', { className: 'ptSubTitle', style: providerBlockVisible ? { marginTop: '10px' } : undefined }, `MCP server（${servers.length}）`),
                    data.mcp?.available === false
                      ? unavailable(data.mcp.reason)
                      : h('ul', { className: 'ptList' }, [
                          ...servers.map((row) => mcpRow(row, vc, entries, query)),
                          // 声明的桥接没在跑：与运行时行放在同一张表里，靠标签区分证据来源。
                          ...declaredMcp.map((row) => declaredMcpRow(row, vc, entries, query)),
                        ]),
                  )
                : null,
            ),
          ) : null,

          directVisible ? h(
            'details',
            { key: 'direct-out', className: 'ptSectionFold', open: true },
            h(
              'summary',
              { className: 'ptSectionHead' },
              h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
              h('span', { className: 'ptSectionTitle', title: '源码里直接构建的调用点，可能绕过 DSH 受控出口，通过静态扫描发现（不记录行为是否发生），相对路径与运行时变量不计入扫描结果' }, '直连出口'),
              h('span', { className: 'ptCount' }, `${sourcePlugins.length} 个来源 · ${sourceSites.length}${sourceTruncated ? '+' : ''} 处${globalPatches.length > 0 ? ` · 全局改写 ${globalPatches.length}` : ''}`),
              h(
                'span',
                { className: 'ptActions', onClick: (event) => event.stopPropagation() },
                textButton('折叠全部', () => foldPluginGroups('.ptBody details.ptNetworkDirect', false), { title: '收起「直连出口」里的所有插件分组' }),
                textButton('展开全部', () => foldPluginGroups('.ptBody details.ptNetworkDirect', true), { title: '展开「直连出口」里的所有插件分组' }),
              ),
            ),
            h(
              'div',
              { className: 'ptSectionBody' },
              sourcePlugins.map((plugin) => sourcePluginNode(plugin, vc, entries, query)),
              // 全局改写不是「某插件发起的请求」，而是「改了所有出口」：它挂在直连出口
              // 内部单独成组，不进插件分组，也不改「谁绕过了受控通道」的推断。
              globalPatches.length > 0
                ? h(
                    'div',
                    { className: 'ptSubSection', style: { marginTop: '10px' } },
                    h(
                      'div',
                      { className: 'ptSectionHead' },
                      h('span', { className: 'ptSubTitle', title: '源码里改写了全局网络入口：会影响同一进程里所有出口的行为' }, '全局改写（静态证据）'),
                      h('span', { className: 'ptCount' }, `${globalPatches.length} 处`),
                    ),
                    h(
                      'ul',
                      { className: 'ptList' },
                      globalPatches.map((patch) => h(
                        'li',
                        { key: [patch.file, patch.line, patch.name, patch.expression].join('|'), className: 'ptSurfaceRow' },
                        h(
                          'span',
                          { className: 'ptName' },
                          h('code', null, search.markQuery(patch.expression, query)),
                          h(
                            'span',
                            { className: 'ptModule', style: { display: 'block' } },
                            search.markQuery(`${patch.moduleName ?? ''}/${patch.file}:${patch.line}`, query),
                          ),
                        ),
                        h('span', { className: 'ptTag', title: '源码静态证据：改写是否生效取决于运行时，不证明实际发生过' },
                          PATCH_LABELS[patch.name] ?? patch.name),
                        ...(patch.owners ?? []).map((rowId) => h(
                          'span',
                          { key: 'owner:' + rowId, className: 'ptTag' },
                          displayName(entries, rowId),
                        )),
                      )),
                    ),
                  )
                : null,
              sourceTruncated
                ? h('p', { className: 'ptHint', style: { color: 'var(--pt-warn)' } }, '源码调用点总数超过 150 条，已截断；插件详情不受此上限影响。')
                : null,
            ),
          ) : null,

          inboundVisible ? h(
            'details',
            { key: 'inbound', className: 'ptSectionFold', open: true },
            h(
              'summary',
              { className: 'ptSectionHead' },
              h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
              h('span', { className: 'ptSectionTitle', title: '本机对外开放的路由' }, '入站入口'),
              h('span', { className: 'ptCount' }, `${routes.length} 条 · ${routeGroups.length} 个来源`),
              h(
                'span',
                { className: 'ptActions', onClick: (event) => event.stopPropagation() },
                textButton('折叠全部', () => foldPluginGroups('.ptBody details.ptNetworkRoute', false), { title: '收起「入站入口」里的所有插件分组' }),
                textButton('展开全部', () => foldPluginGroups('.ptBody details.ptNetworkRoute', true), { title: '展开「入站入口」里的所有插件分组' }),
              ),
            ),
            h(
              'div',
              { className: 'ptSectionBody' },
              routeGroups.map((group) => routePluginNode(group, vc, entries, query)),
            ),
          ) : null,
        )
      }


      /**
       * 网络段的条件：结果数 + 重读；插件条件由页面壳统一提供。
       * 结果数与正文共用 `networkFactsOf`，页头搜索在五段里都有同一句「显示 X / 总数」。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderNetworkSegmentFilters(vc) {
        const surface = vc.surface
        const data = surface.network?.status === 'ready' ? surface.network.data : null
        let count = null
        if (data !== null && data !== undefined) {
          const selected = typeof surface.focusOwner === 'string' && surface.focusOwner.length > 0
            ? surface.focusOwner
            : null
          const facts = networkFactsOf(data, entryNameMap(vc), selected, typeof vc.query === 'string' ? vc.query : '')
          const shown = facts.providerRows.length + facts.servers.length + facts.routes.length + facts.sites.length
          const total = facts.totals.providers + facts.totals.servers + facts.totals.routes + facts.totals.sites
          count = resultText(shown, total, ' 条网络条目')
        }
        return h(
          'div',
          { className: 'ptActions' },
          count,
          // 缓存命中时正文是旧数据：把「多久以前取的」放在动作旁边，不占正文。
          freshnessText(surface.network) !== undefined
            ? h('span', { className: 'ptHint', style: { margin: 0 } }, freshnessText(surface.network))
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'ptBtn',
              // 显式动作绕过 30 秒新鲜期：点了就应该真的重取。
              onClick: () => void surface.loadNetwork({ force: true }),
              disabled: surface.network?.status === 'loading' || surface.network?.refreshing === true,
            },
            surface.network?.status === 'loading' || surface.network?.refreshing === true ? '读取中…' : '重新读取',
          ),
        )
      }

      return { renderNetworkSegment, renderNetworkSegmentFilters }
    }
  },
})
