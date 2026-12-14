/**
 * 网络调用点的源码证据：一行（调用点）与一窗（相邻源码）。
 *
 * 能力面网络段的每一行只带 `moduleName / file / line`（快照口径），正文按需读取：
 * 调用点可能上百条，源码不该随列表一起下发。窗口固定为「中心行前 2 行、后 5 行」，
 * 每行左侧标真实行号，中心行高亮——行号是证据的一部分，不只是装饰。
 *
 * `SourceSiteEntry` 与行本体分开：行怎么排由调用方决定，展开区与读取逻辑只有这一份，
 * 插件详情与禁用预演的同类行可以直接接上。行本身就是开关（行内不再另设按钮）。
 *
 * 读取结果在内存里按「模块 + 文件 + 行」留 30 秒：同一个调用点反复开合不该重复
 * 读盘，也不写浏览器存储（与能力面其它按需数据同一口径）。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.source-site.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.source-site.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useEffect, useState } = React

    return function create(deps) {
      const { fetchJson, search, shortTarget, NETWORK_SITE_GROUPS, SOURCE_SITE_ROUTE, insight } = deps

      /** 窗口缓存：键是「模块 + 文件 + 行」，值就是响应本身。 */
      const CACHE = new Map()
      const CACHE_TTL = 30 * 1000

      /** 一个窗口的缓存键；同一行在同一文件里只会有一个窗口。 */
      function cacheKey(moduleName, file, line) {
        return `${moduleName}|${file}|${line}`
      }

      /** 读缓存；过期就顺手删掉，避免长时间挂着的面板越攒越多。 */
      function cachedWindow(key) {
        const hit = CACHE.get(key)
        if (hit === undefined) return undefined
        if (Date.now() - hit.at > CACHE_TTL) {
          CACHE.delete(key)
          return undefined
        }
        return hit.data
      }

      /**
       * 一窗源码：懒加载、带行号、中心行高亮。
       * @param {object} props - `moduleName / file / line`。
       * @returns {object} React 节点。
       */
      function SourceWindow({ moduleName, file, line }) {
        const key = cacheKey(moduleName, file, line)
        const [state, setState] = useState(() => {
          const hit = cachedWindow(key)
          return hit === undefined ? { status: 'loading' } : { status: 'ready', data: hit }
        })
        useEffect(() => {
          const hit = cachedWindow(key)
          if (hit !== undefined) {
            setState({ status: 'ready', data: hit })
            return undefined
          }
          if (typeof fetchJson !== 'function' || typeof SOURCE_SITE_ROUTE !== 'string') {
            setState({ status: 'empty', reason: '当前环境不支持读取源码' })
            return undefined
          }
          let live = true
          setState({ status: 'loading' })
          fetchJson(SOURCE_SITE_ROUTE, {
            method: 'POST',
            body: JSON.stringify({ moduleName, file, line }),
          })
            .then((data) => {
              if (!live) return
              if (data?.found === true && Array.isArray(data.lines)) {
                CACHE.set(key, { at: Date.now(), data })
                setState({ status: 'ready', data })
              } else {
                setState({ status: 'empty', reason: typeof data?.reason === 'string' ? data.reason : '没有找到这段源码' })
              }
            })
            .catch((error) => {
              if (live) setState({ status: 'error', reason: error instanceof Error ? error.message : String(error) })
            })
          return () => { live = false }
        }, [key, moduleName, file, line])

        if (state.status === 'loading') return h('p', { className: 'ptSub', style: { margin: '4px 0 0' } }, '读取源码…')
        if (state.status !== 'ready') {
          return h('p', { className: 'ptSub', style: { margin: '4px 0 0' } }, state.reason)
        }
        const data = state.data
        return h(
          'div',
          { className: 'ptSourceView' },
          h(
            'p',
            { className: 'ptSub', style: { margin: '0 0 4px' }, title: '来自包源码的静态读取，不是运行时执行结果' },
            h('code', null, `${file}:${data.startLine}–${data.endLine}`),
            data.truncated === true ? ' · 单行已按字符上限截断' : '',
          ),
          h(
            'div',
            { className: 'ptSourceLines' },
            data.lines.map((row) => h(
              'div',
              {
                key: row.line,
                className: 'ptSourceLine',
                'data-center': row.line === data.centerLine ? 'true' : undefined,
              },
              h('span', { className: 'ptSourceNo' }, String(row.line)),
              h('span', { className: 'ptSourceText' }, row.text.length === 0 ? ' ' : row.text),
            )),
          ),
        )
      }

      /**
       * 一行可折叠条目的行本体：整行就是开关，行首给折叠箭头。
       *
       * 直连调用点、全局改写、入站路由共用这一份：三者的「行」回答的是同一件事
       * （这条证据在哪、是什么），展开区才是结论与源码。分开写三遍迟早只改了一处，
       * 于是有的行点得开、有的行只能看。
       * @param {{onToggle?: Function, open?: boolean, title?: string, children: Array<object>}} props - 行描述。
       * @returns {object} React 节点。
       */
      function entryRow({ onToggle, open, title, children }) {
        const toggleable = typeof onToggle === 'function'
        return h(
          'div',
          {
            className: 'ptSurfaceRow',
            'data-toggle': toggleable ? 'true' : undefined,
            role: toggleable ? 'button' : undefined,
            tabIndex: toggleable ? 0 : undefined,
            'aria-expanded': toggleable ? (open ? 'true' : 'false') : undefined,
            title: toggleable ? title : undefined,
            onClick: onToggle,
            onKeyDown: toggleable
              ? (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  // 空格默认会滚动页面：在行上按空格应当开合，而不是把页面带走。
                  event.preventDefault()
                  onToggle()
                }
              : undefined,
          },
          toggleable
            ? h('span', { className: 'ptChevron', 'aria-hidden': 'true', 'data-open': open ? 'true' : undefined }, '▶')
            : null,
          ...(Array.isArray(children) ? children : [children]),
        )
      }

      /**
       * 一条源码证据行：行本体由调用方渲染，展开区由这里负责。
       *
       * `renderRow` 收到 `onToggle` / `open`：行本身是可读源码、或带着结论（`extra`）
       * 时才有开关，否则只显示行——「读不到源码」不该等于「这条事实不存在」，
       * 也不该等于「结论要直接摊在行外」。
       * @param {object} props - `moduleName / file / line / renderRow / extra`。
       * @returns {object} React 节点。
       */
      function SourceSiteEntry({ moduleName, file, line, renderRow, extra }) {
        const [open, setOpen] = useState(false)
        const canRead = typeof moduleName === 'string' && moduleName.length > 0
          && typeof file === 'string' && file.length > 0
          && Number.isInteger(line) && line > 0
        const hasExtra = extra !== undefined && extra !== null && extra !== false
        const toggleable = canRead || hasExtra
        const onToggle = toggleable ? () => setOpen((value) => !value) : undefined
        const row = typeof renderRow === 'function' ? renderRow({ onToggle, open: toggleable && open }) : null
        if (row === null || row === undefined) return null
        return h(
          'div',
          { className: 'ptSourceEntry' },
          row,
          // 结论是这一行的二级内容：行先回答「哪一行、哪个端点」，展开后才挂出
          // AI 结论（它自己还是一层可折叠的条幅）与源码窗口。没有源码可读的行
          // （例如入站路由）仍然可以因为带着结论而展开：折叠层由内容决定，
          // 不由「有没有源码窗口」决定。
          toggleable && open
            ? h(
                React.Fragment,
                null,
                hasExtra ? extra : null,
                canRead ? h(SourceWindow, { moduleName, file, line }) : null,
              )
            : null,
        )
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
       * 一条源码调用点（网络段的行）。
       * @param {object} site - 调用点。
       * @param {string} origin - 组站点。
       * @param {string} prefix - 组 key，用于 React key 去重。
       * @param {string} query - 页头搜索词。
       * @returns {object} React 节点。
       */
      function networkSiteLine(site, origin, prefix, query, insightView, selectionView) {
        const detail = targetDetail(site.target, origin)
        // AI 结论按「模块 + 文件 + 行 + 调用名」命中；没有结论时这一行保持原样。
        const insightRow = typeof insightView?.siteRow === 'function' ? insightView.siteRow(site) : undefined
        // 选择模式下的勾选目标：端点组与具体调用点都是可选条目；
        // 没有模块名的未归属调用点没有包目录可读，不给勾选框。
        const pick = typeof site.moduleName === 'string' && typeof selectionView?.siteTarget === 'function'
          ? selectionView.siteTarget(site)
          : undefined
        // 结构化结论：高 / 中置信覆盖行内端点，低置信只在后面追加「可能」。
        const claim = typeof insight?.claimOf === 'function' ? insight.claimOf(insightRow) : undefined
        const claimEndpoint = claim?.kind === 'network-endpoint'
          && typeof claim.payload.endpoint === 'string' && claim.payload.endpoint.length > 0
          ? claim.payload.endpoint
          : undefined
        const claimWins = claimEndpoint !== undefined && claim.confidence !== 'low'
        const staticValue = typeof site.target === 'string' && site.target.length > 0
          ? site.target
          : typeof site.targetHint === 'string' && site.targetHint.length > 0 ? site.targetHint : undefined
        // 模块名 + 包内路径 + 行号：一行就能拿去定位文件。只用包内相对路径会
        // 丢掉「哪个包」，同名文件在多个插件里无法区分。
        const address = (typeof site.moduleName === 'string' && site.moduleName.length > 0
          ? site.moduleName + '/'
          : '') + site.file + ':' + site.line
        return h(SourceSiteEntry, {
          key: [prefix, site.file, site.line, site.label, site.kind].join('|'),
          moduleName: site.moduleName,
          file: site.file,
          line: site.line,
          extra: insight?.block?.(insightRow, insightView) ?? null,
          renderRow: ({ onToggle, open }) => entryRow({
            onToggle,
            open,
            title: `点击查看以第 ${site.line} 行为中心的源码（前 2 行、后 5 行）`,
            children: [
              selectionView?.box?.(pick) ?? null,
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
              claimWins
                // AI 端点替换行内主文本；原静态值退到悬停，事实与推断仍然分得开。
                ? h('span', {
                    className: 'ptSub',
                    'data-ai': 'true',
                    title: 'AI 推断：' + claimEndpoint + (staticValue === undefined ? '' : '（静态值：' + staticValue + '）'),
                  }, search.markQuery(shortTarget(claimEndpoint), query))
                : detail !== undefined
                  // 正文按展示宽度省略；悬停用完整端点。
                  ? h('span', { className: 'ptSub', title: site.target }, search.markQuery(shortTarget(detail), query))
                  // 端点取不到时把「为什么」放在同一个位置：变量 / 成员 / 调用 / 选项对象。
                  : typeof site.targetHint === 'string' && site.targetHint.length > 0
                    ? h('span', { className: 'ptSub', title: '静态扫描无法求值：' + site.targetHint }, search.markQuery('端点值：' + site.targetHint, query))
                    : null,
              claimEndpoint !== undefined && !claimWins
                ? h('span', { className: 'ptSub', title: 'AI 推断，置信度低' }, '可能：' + shortTarget(claimEndpoint))
                : null,
              insight?.tag?.(insightRow) ?? null,
              h(
                'span',
                {
                  className: 'ptTag',
                  title: NETWORK_SITE_GROUPS[site.group]?.tip ?? '源码里匹配到的网络调用点',
                },
                NETWORK_SITE_GROUPS[site.group]?.label ?? site.group,
              ),
            ],
          }),
        })
      }

      /** 显式刷新时作废窗口缓存：页头「刷新」之后不该再显示刷新前读到的源码。 */
      function clearCache() {
        CACHE.clear()
      }

      return { SourceSiteEntry, SourceWindow, entryRow, networkSiteLine, clearCache }
    }
  },
})
