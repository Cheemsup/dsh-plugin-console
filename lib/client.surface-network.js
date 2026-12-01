/**
 * 能力面 · 网络段：部署视角的网络面。
 *
 * 页面先按插件来源分组（与工具段同一套 `ptOwnerGroup`），每个插件容器内再按
 * 三个问题排成段落：
 *   1. 受控出口：经 Cordis 内核注册或配置的受控通道；
 *   2. 直连出口：源码里直接构建的调用点，静态扫描发现，可能绕过 DSH 受控出口；
 *   3. 入站入口：本机对外开放的路由。
 * 段是插件容器内的段落，保留原来的标题与悬停说明；插件容器是唯一的折叠层。
 * 规模放在插件容器头（受控 / 直连 / 入站）与各段段头；页首只放部署级降级原因与
 * 截断提示。插件名跳插件页；网络页不提供禁用预演入口。
 * 页头搜索与统一的插件条件并列生效：搜索覆盖端点、调用名、路径、证据词与插件名，
 * 命中处标出来。不展示 endpoint、headers、env、args。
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
      const { rowEnd, textButton, UNOWNED_REASON, setDetailsOpen, foldNodes, search, resultText, freshnessText, NETWORK_SITE_GROUPS, shortTarget } = deps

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

      /** provider 类型的悬停说明；写清它由哪个注册表登记。 */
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
       *
       * 取不到端点时不叫「未识别」：静态扫描看不见的是运行时值，不是数据缺失，
       * 统一归到「运行时端点」，每行用 `targetHint` 说明它由什么决定。
       * 裸字符串只有像主机名（含点、localhost 或端口）才算站点；`api/...` 这类
       * 没有前导斜杠的相对路径不能因此冒出一个叫 `api` 的假站点。
       * @param {string | undefined} target - 脱敏后的端点。
       * @returns {string} 站点标签。
       */
      function originOf(target) {
        if (typeof target !== 'string' || target.length === 0) return '（运行时端点）'
        const absolute = /^([a-z][a-z0-9+.-]*:\/\/)([^/]+)/i.exec(target)
        if (absolute !== null) return (absolute[1] + absolute[2]).toLowerCase()
        if (target.startsWith('//')) {
          const relative = /^\/\/([^/]+)/.exec(target)
          return relative === null ? '（运行时端点）' : ('//' + relative[1]).toLowerCase()
        }
        const host = /^([\w.-]+)(?::(\d+))?(?:\/|$)/.exec(target)
        if (host !== null && (host[1].includes('.') || /^localhost$/i.test(host[1]) || host[2] !== undefined)) {
          return (host[1] + (host[2] === undefined ? '' : ':' + host[2])).toLowerCase()
        }
        if (target.startsWith('/') || /^[\w.-]+\//.test(target)) return '（本地路径）'
        return '（运行时端点）'
      }

      /**
       * 站点排序：外部站点在前，本地路径与运行时端点在后。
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
            // 正文按展示宽度省略；悬停用完整端点。
            ? h('span', { className: 'ptSub', title: site.target }, search.markQuery(shortTarget(detail), query))
            // 端点取不到时把「为什么」放在同一个位置：变量 / 成员 / 调用 / 选项对象。
            : typeof site.targetHint === 'string' && site.targetHint.length > 0
              ? h('span', { className: 'ptSub', title: '静态扫描无法求值：' + site.targetHint }, search.markQuery('端点值：' + site.targetHint, query))
              : null,
          kindTag(
            NETWORK_SITE_GROUPS[site.group]?.label ?? site.group,
            NETWORK_SITE_GROUPS[site.group]?.tip ?? '源码里匹配到的网络调用点',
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
       * 一个归属分组的主键。
       *
       * 收窄到某个插件时，过滤掉的行都归到这个插件名下——否则一条多归属的记录
       * 会跑到第一个 owner 的分组里，看起来像「插件条件没生效」。未归属条件统一
       * 落到空串分组，与真实行 id 分开。
       * @param {object} row - 带 owners 的行。
       * @param {string | null} selected - 插件条件。
       * @returns {string} 分组主键。
       */
      function ownerKeyOf(row, selected) {
        if (selected !== null) return selected === '__none' ? '' : selected
        return Array.isArray(row.owners) && row.owners.length > 0 ? row.owners[0] : ''
      }

      /**
       * 插件内部按站点分子组：同一站点的调用与配置排在一起。
       * @param {Array<object>} sites - 源码调用点。
       * @returns {Array<object>} 站点分组。
       */
      function sitesByOrigin(sites) {
        const groups = new Map()
        for (const site of sites) {
          const origin = originOf(site.target)
          let group = groups.get(origin)
          if (group === undefined) {
            group = { origin, sites: [], calls: 0, configs: 0 }
            groups.set(origin, group)
          }
          group.sites.push(site)
          if (site.kind === 'config') group.configs += 1
          else group.calls += 1
        }
        return [...groups.values()].sort((left, right) => originRank(left.origin) - originRank(right.origin)
          || left.origin.localeCompare(right.origin))
      }

      /**
       * 按插件归拢三段的行：每个插件一个一级容器，受控 / 直连 / 入站作为容器内的段落。
       *
       * 分组主键优先用筛选条件，其次用第一个归属行；三段共用一个 owner 索引，
       * 同一个插件不会在三段里出现三个同名容器。
       * @param {object} facts - `networkFactsOf` 的结果。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string | null} selected - 插件条件。
       * @returns {Array<object>} 插件分组。
       */
      function networkGroupsOf(facts, entries, selected) {
        const groups = new Map()
        const ensure = (row) => {
          const rowId = ownerKeyOf(row, selected)
          let group = groups.get(rowId)
          if (group === undefined) {
            const consoleEntry = rowId.length > 0 && isConsoleEntry(entries, rowId)
            group = {
              rowId,
              name: rowId.length > 0 ? displayName(entries, rowId) : '未归属',
              console: consoleEntry,
              builtin: rowId.length > 0 && !consoleEntry && isBuiltinEntry(entries, rowId),
              managed: rowId.length > 0 && facts.managed.has(rowId),
              providers: [],
              servers: [],
              declared: [],
              sites: [],
              patches: [],
              routes: [],
            }
            groups.set(rowId, group)
          }
          return group
        }
        for (const item of facts.providerRows) ensure(item.row).providers.push(item)
        for (const row of facts.servers) ensure(row).servers.push(row)
        for (const row of facts.declaredMcp) ensure(row).declared.push(row)
        for (const row of facts.sites) ensure(row).sites.push(row)
        for (const row of facts.globalPatches) ensure(row).patches.push(row)
        for (const row of facts.routes) ensure(row).routes.push(row)
        return [...groups.values()]
          .map((group) => {
            const controlled = group.providers.length + group.servers.length + group.declared.length
            const direct = group.sites.length + group.patches.length
            const inbound = group.routes.length
            return {
              ...group,
              controlled,
              direct,
              inbound,
              total: controlled + direct + inbound,
              // 内置包的直连是宿主自己的实现：再标「未提供受控通道」等于说宿主自己的包
              // 绕过宿主，与同一行的「DSH 内置」自相矛盾，所以这条推断只给第三方插件。
              externalUnmanaged: group.rowId.length > 0
                && !group.console
                && !group.builtin
                && !group.managed
                && group.sites.some((site) => !originOf(site.target).startsWith('（')),
              siteGroups: sitesByOrigin(group.sites),
              routes: [...group.routes].sort((left, right) => left.path.localeCompare(right.path)),
            }
          })
          .sort((left, right) => groupRank(left) - groupRank(right)
            || right.total - left.total
            || left.name.localeCompare(right.name))
      }

      /**
       * 插件容器内的段标题。段本身不再折叠：外层插件容器已经可折叠，两层折叠
       * 只会让「展开看全部」变成两次点击；段标题与悬停说明保持原样。
       * @param {string} title - 段名。
       * @param {string} tip - 悬停说明。
       * @param {string} count - 段头计数。
       * @returns {object} React 节点。
       */
      function sectionHead(title, tip, count) {
        return h(
          'div',
          { className: 'ptSectionHead' },
          h('span', { className: 'ptSectionTitle', title: tip }, title),
          h('span', { className: 'ptCount' }, count),
        )
      }

      /**
       * 受控出口：Provider 与 MCP server 两张表。
       * @param {object} group - 插件分组。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function controlledBody(group, vc, entries, query) {
        return h(
          'div',
          { className: 'ptSubSection' },
          group.providers.length > 0
            ? h(
                React.Fragment,
                null,
                h('p', { className: 'ptSubTitle' }, `Provider（${group.providers.length}）`),
                h('ul', { className: 'ptList' }, group.providers.map((item) => providerRow(item.row, vc, entries, item.type, query))),
              )
            : null,
          group.servers.length + group.declared.length > 0
            ? h(
                React.Fragment,
                null,
                h('p', { className: 'ptSubTitle', style: group.providers.length > 0 ? { marginTop: '10px' } : undefined }, `MCP server（${group.servers.length}）`),
                h('ul', { className: 'ptList' }, [
                  ...group.servers.map((row) => mcpRow(row, vc, entries, query)),
                  // 声明的桥接没在跑：与运行时行放在同一张表里，靠标签区分证据来源。
                  ...group.declared.map((row) => declaredMcpRow(row, vc, entries, query)),
                ]),
              )
            : null,
        )
      }

      /**
       * 全局网络入口改写：`globalThis.fetch = …`、WebSocket 属性替换、代理子进程。
       * 它不是「谁发起了请求」，而是「谁改了所有出口的行为」，所以单独成组。
       * @param {Array<object>} patches - `source.globalPatches`。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function patchList(patches, entries, query) {
        return h(
          'div',
          { className: 'ptSubSection', style: { marginTop: '10px' } },
          h(
            'div',
            { className: 'ptSectionHead' },
            h('span', { className: 'ptSubTitle', title: '源码里改写了全局网络入口：会影响同一进程里所有出口的行为' }, '全局改写（静态证据）'),
            h('span', { className: 'ptCount' }, `${patches.length} 处`),
          ),
          h(
            'ul',
            { className: 'ptList' },
            patches.map((patch) => h(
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
      }

      /**
       * 直连出口：按站点分组列调用点，再附上这个插件安装的全局改写。
       * @param {object} group - 插件分组。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function directBody(group, entries, query) {
        return h(
          'div',
          { className: 'ptSubSection' },
          group.siteGroups.map((siteGroup) => h(
            'div',
            { key: siteGroup.origin, className: 'ptSubSection', style: { marginTop: '8px' } },
            h(
              'div',
              { className: 'ptSurfaceRow' },
              // 组头展示的是从调用点字面量里提取出的站点，不是调用名；加前缀避免被读成
              // 又一条「名字 + 数量」的聚合行。
              h('span', { className: 'ptSub' }, '请求端点：'),
              h(
                'span',
                { className: 'ptName' },
                h('code', {
                  title: siteGroup.origin === '（运行时端点）'
                    ? '静态扫描只读字面量与同包常量；这里的端点由变量、函数返回值或运行时配置决定，每一行写明它由什么决定'
                    : undefined,
                }, siteGroup.origin),
              ),
              h('span', { className: 'ptCount' }, [
                siteGroup.sites.length + ' 处',
                siteGroup.calls > 0 ? '调用 ' + siteGroup.calls : null,
                siteGroup.configs > 0 ? '配置 ' + siteGroup.configs : null,
              ].filter((part) => part !== null).join(' · ')),
            ),
            h('div', { className: 'ptSubBlocks' }, siteGroup.sites.map((site) => siteLine(site, siteGroup.origin, group.rowId + '|' + siteGroup.origin, query))),
          )),
          group.patches.length > 0 ? patchList(group.patches, entries, query) : null,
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
       * 一个插件的网络容器：一级按插件分组，内部再按受控 / 直连 / 入站分段。
       *
       * 容器头只提供回插件页的入口；禁用预演仍从插件详情 / 控制区进入，
       * 不在网络页重复一份动作。
       * @param {object} group - 插件分组。
       * @param {object} vc - 视图上下文。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function ownerGroupNode(group, vc, entries, query) {
        const owned = group.rowId.length > 0
        const moduleName = owned ? moduleNameOf(entries, group.rowId) : '没有找到归属'
        const counts = [
          group.controlled > 0 ? `受控 ${group.controlled}` : null,
          group.direct > 0 ? `直连 ${group.direct}` : null,
          group.inbound > 0 ? `入站 ${group.inbound}` : null,
        ].filter((part) => part !== null).join(' · ')
        return h(
          'details',
          { key: 'owner:' + (group.rowId || 'unowned'), className: 'ptOwnerGroup ptNetworkOwner', open: true },
          h(
            'summary',
            { className: 'ptOwnerHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            owned
              ? h('button', {
                  type: 'button',
                  className: 'ptOwnerName',
                  title: moduleName + (moduleName === group.rowId ? '' : ' · ' + group.rowId) + ' · 点击查看插件',
                  onClick: (event) => {
                    event.stopPropagation()
                    vc.gotoPlugin(group.rowId)
                  },
                }, group.name)
              : h('span', { className: 'ptOwnerName', title: UNOWNED_REASON }, '未归属'),
            h('span', { className: 'ptMeta ptMetaWrap' }, moduleName),
            group.console
              ? kindTag('本控制台', '本控制台自己注册的网络能力与连接')
              : group.builtin
                ? kindTag('DSH 内置', '来自 @deepseek-ai 包，非第三方插件')
                : null,
            // 「未提供」是注册事实：名下没有 provider / MCP server。它只能说明这个插件
            // 自己没有可归属的受控通道，不能据此断定下面的直连调用绕过了 DSH——多数插件
            // 是通道的使用者而不是提供者。
            group.externalUnmanaged
              ? attentionTag('未提供受控通道', '该插件中存在非受控出口的网络行为，可能存在绕过DSH的直连行为')
              : null,
            h('span', { className: 'ptCount' }, counts),
          ),
          h(
            'div',
            { className: 'ptOwnerBody' },
            group.controlled > 0
              ? h(
                  React.Fragment,
                  null,
                  sectionHead(
                    '受控出口',
                    '经 Cordis 内核注册或配置的受控通道',
                    `${group.providers.length} provider · ${group.servers.length} MCP${group.declared.length > 0 ? ` · ${group.declared.length} 未运行` : ''}`,
                  ),
                  controlledBody(group, vc, entries, query),
                )
              : null,
            group.direct > 0
              ? h(
                  React.Fragment,
                  null,
                  sectionHead(
                    '直连出口',
                    '源码里直接构建的调用点，可能绕过 DSH 受控出口，通过静态扫描发现（不记录行为是否发生）；相对路径归为本地路径，运行时变量的端点无法静态识别',
                    `${group.sites.length} 处${group.patches.length > 0 ? ` · 全局改写 ${group.patches.length}` : ''}`,
                  ),
                  directBody(group, entries, query),
                )
              : null,
            group.inbound > 0
              ? h(
                  React.Fragment,
                  null,
                  sectionHead('入站入口', '本机对外开放的路由', `${group.routes.length} 条`),
                  h('ul', { className: 'ptList' }, group.routes.map((route) => routeRow(route, query))),
                )
              : null,
          ),
        )
      }

      /** 一键展开 / 收起网络页的插件容器；缺 DOM 或 setter 时静默。 */
      function foldOwners(open) {
        if (typeof setDetailsOpen !== 'function' || typeof foldNodes !== 'function') return
        setDetailsOpen(foldNodes('.ptBody details.ptNetworkOwner'), open)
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
            row.label, row.target, row.targetHint, row.file, row.moduleName,
            // 文件:行号是调用点的唯一地址：跳转时用「端点 + 地址」两个词收窄到一条。
            `${row.file}:${row.line}`,
            NETWORK_SITE_GROUPS[row.group]?.label ?? row.group,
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
        const groups = networkGroupsOf(facts, entries, selected)
        const sourceTruncated = data.source?.truncated === true
        // 服务降级是部署级事实，不属于某个插件；放在页首，别让每个插件容器都重复一遍。
        const providerIssues = [...new Set([
          data.llm?.available === false ? data.llm.reason ?? '模型 provider 不可用' : undefined,
          data.web?.search?.available === false ? data.web.search.reason ?? data.web?.reason ?? '搜索 provider 不可用' : undefined,
          data.web?.fetch?.available === false ? data.web.fetch.reason ?? data.web?.reason ?? '抓取 provider 不可用' : undefined,
          data.mcp?.available === false ? data.mcp.reason ?? 'MCP 连接状态不可用' : undefined,
        ].filter((line) => typeof line === 'string' && line.length > 0))]
        // 空状态只看有没有行：服务降级原因单独显示，不能因为一句「provider 不可用」
        // 就把「这个插件在当前条件下没有网络条目」的事实吞掉。
        const anyVisible = groups.length > 0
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
          providerIssues.map((line, index) => h('div', { key: 'provider-issue:' + index }, unavailable(line))),
          anyVisible ? null : emptyNode,
          groups.map((group) => ownerGroupNode(group, vc, entries, query)),
          sourceTruncated
            ? h('p', { className: 'ptHint', style: { color: 'var(--pt-warn)' } }, '源码调用点总数超过 150 条，已截断；插件详情不受此上限影响。')
            : null,
        )
      }


      /**
       * 网络段的条件：结果数 + 折叠全部 / 展开全部 + 重读；插件条件由页面壳统一提供。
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
          // 插件容器是页面上唯一的一级折叠：收起 / 展开只作用于这张图，不碰页头。
          data !== null ? h(React.Fragment, null, textButton('折叠全部', () => foldOwners(false), { title: '收起所有插件的网络容器' }), textButton('展开全部', () => foldOwners(true), { title: '展开所有插件的网络容器' })) : null,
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
