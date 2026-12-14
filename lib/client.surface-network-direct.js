/**
 * 网络段「直连出口」的数据与渲染：站点归类、全局改写、调用点列表。
 *
 * 从 `client.surface-network.js` 拆出来，原因只有一条：那个文件已经贴着 1000 行
 * 上限，而直连出口的展示（按站点分组、全局改写、调用点列表）还要继续长。这里只认
 * 「一组调用点」，AI 结论只改行内文本，不参与分组。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.surface-network-direct.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.surface-network-direct.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    return function create(deps) {
      const { search, sourceSite } = deps

      /** 全局改写目标 → 展示名。 */
      const PATCH_LABELS = {
        fetch: '改写 fetch',
        WebSocket: '改写 WebSocket',
        'child-process': '代理子进程',
      }

      /**
       * 展示名：标题 → 包名 → 模块名 → Loader id。
       *
       * 与主 chunk 的同名函数一致；两个 chunk 不能互相 import，这里只保留这一份
       * 六行实现，不为了共用去加一层注册。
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
       * 从可读端点里取站点：绝对地址取 scheme + host，裸主机名原样，相对路径归为本地。
       *
       * 与 `lib/host/insights/items.js` 的 `originOf` 必须逐字一致：宿主用它解析
       * 端点组成员，客户端用它分组。自检里比对两段源码。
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
       * 插件内部按站点分子组：同一站点的调用与配置排在一起。
       *
       * 分组只按静态扫描求出的 origin 算；AI 结论只改行内文本，不参与分组。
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
       * 一条源码调用点：行与「查看源码」都由 `client.source-site.js` 提供。
       * @param {object} site - 调用点。
       * @param {string} origin - 组站点。
       * @param {string} prefix - 组 key，用于 React key 去重。
       * @param {string} query - 页头搜索词。
       * @param {object} insightView - 结论读取状态。
       * @param {object} selectionView - 清单状态。
       * @returns {object} React 节点。
       */
      function siteLine(site, origin, prefix, query, insightView, selectionView) {
        return sourceSite.networkSiteLine(site, origin, prefix, query, insightView, selectionView)
      }

      /**
       * 全局改写（静态证据）：不证明请求发生过，只说明源码动过入口。
       *
       * 与直连调用点同一套行语义：整行是开关，展开后先挂 AI 结论、再挂这一行的
       * 源码窗口（改写点有文件行号，读得到就读）。改写行的身份是「文件 + 行号 +
       * 改写目标」，由宿主同一套锚点解析。
       * @param {Array<object>} patches - 改写点。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @param {object} insightView - 结论读取状态。
       * @param {object} selectionView - 清单状态。
       * @returns {object} React 节点。
       */
      function patchList(patches, entries, query, insightView, selectionView) {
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
            patches.map((patch) => {
              const insightRow = typeof patch.moduleName === 'string' && typeof insightView?.patchRow === 'function'
                ? insightView.patchRow(patch)
                : undefined
              const pick = typeof patch.moduleName === 'string' && typeof selectionView?.patchTarget === 'function'
                ? selectionView.patchTarget(patch)
                : undefined
              return h(
                'li',
                { key: [patch.file, patch.line, patch.name, patch.expression].join('|') },
                h(sourceSite.SourceSiteEntry, {
                  moduleName: patch.moduleName,
                  file: patch.file,
                  line: patch.line,
                  extra: insightView?.block?.(insightRow, insightView) ?? null,
                  renderRow: ({ onToggle, open }) => sourceSite.entryRow({
                    onToggle,
                    open,
                    title: `点击查看以第 ${patch.line} 行为中心的源码（前 2 行、后 5 行）`,
                    children: [
                      selectionView?.box?.(pick) ?? null,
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
                      insightView?.tag?.(insightRow) ?? null,
                      h('span', { className: 'ptTag', title: '源码静态证据：改写是否生效取决于运行时，不证明实际发生过' },
                        PATCH_LABELS[patch.name] ?? patch.name),
                      ...(patch.owners ?? []).map((rowId) => h(
                        'span',
                        { key: 'owner:' + rowId, className: 'ptTag' },
                        displayName(entries, rowId),
                      )),
                    ],
                  }),
                }),
              )
            }),
          ),
        )
      }

      /**
       * 直连出口：按站点分组列调用点，再附上这个插件安装的全局改写。
       * @param {object} group - 插件分组。
       * @param {Map<string, object>} entries - 行索引。
       * @param {string} query - 页头搜索词。
       * @param {object} insightView - 结论读取状态。
       * @param {object} selectionView - 清单状态。
       * @returns {object} React 节点。
       */
      function directBody(group, entries, query, insightView, selectionView) {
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
            h('div', { className: 'ptSubBlocks' }, siteGroup.sites.map((site) => siteLine(site, siteGroup.origin, group.rowId + '|' + siteGroup.origin, query, insightView, selectionView))),
          )),
          group.patches.length > 0 ? patchList(group.patches, entries, query, insightView, selectionView) : null,
        )
      }

      return { originOf, originRank, managedOwnerSet, sitesByOrigin, patchList, directBody }
    }
  },
})
