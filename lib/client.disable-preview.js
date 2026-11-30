/**
 * 「插件禁用预演」页：被禁用的插件、连锁反应、依赖关系图、配置与覆盖。
 *
 * 页面正文只回答两个问题：被禁用的是谁；禁用后失去了哪些工具与提示词（含下游连带贡献），
 * 以及哪些下游插件会跟着不可用。依赖图与配置分层收在后面的独立区块里。
 *
 * 数据只来自两处：快照（插件、服务、工具、会话）与 `disable-preview` 路由
 * （级联影响 + 逐层 config + 诊断）。页面本身**不执行任何写操作**，也不猜测
 * 合并语义——「生效配置里没有」与「值与某层不同」是事实，原因属于推断。
 *
 * 关系图用固定几何的树布局（`client.impact-tree.js`）。图下不再附等价的
 * 文字明细：下游插件已由「受影响的下游插件」逐行给出，再列一遍只是同源
 * 信息的第二次搬运。
 * @module dsh-plugin-console/client-disable-preview
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.disable-preview.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, Fragment, useCallback, useRef, useState } = React

    /**
     * 禁用预演结果缓存：目标 rowId → `{ data, updatedAt }`。
     *
     * 每次请求在宿主侧都是一整份快照采集，来回切两个插件不该各算两遍。
     * 挂在 chunk 工厂里而不是 hook 的 `useRef`：入口每次挂载面板都会重建一套
     * store，那一层撑不过面板重新挂载。只放内存——结果里有配置原文，不写 localStorage。
     */
    const RESULT_CACHE = new Map()

    /** 新鲜期：与能力面一致，30 秒内切回同一目标直接用缓存。 */
    const FRESH_MS = 30_000

    /** 缓存条数上限：目标多也不会无限增长，超了丢最早放入的一条。 */
    const CACHE_LIMIT = 12

    return function create(deps) {
      const {
        DISABLE_PREVIEW_ROUTE,
        fact,
        fetchJson,
        formatSessionId,
        freshnessText,
        relationGraph,
        rowEnd,
        search,
        shortName,
        textButton,
        withFresh,
      } = deps
      // 名字分组与能力面明细在同一个 chunk 里：本文件已接近单文件上限，
      // 而这两块都是纯渲染，可以独立自检。
      const {
        tag,
        subBlock,
        firstLevelBlock,
        renderLostCapabilities,
      } = deps.disableCapabilities

      /** 证据级别 → 界面说法；与 README 的「数据可信度」保持同一套词。 */
      const EVIDENCE_LABELS = {
        runtime: '运行时事实',
        file: '文件事实',
        source: '源码扫描',
        inference: '推断',
        unknown: '未知',
      }

      /** 诊断的严重度 → 标签文案。 */
      const SEVERITY_LABELS = { warn: '警告', info: '提示' }

      /** 因果路径的读法；起点、服务、终点各是链条里的哪种节点。 */
      const PATH_HINT = '影响传导链：起点 → 服务 → 节点1 → 服务 → 节点2 → … → 终点'

      /** 服务影响标题：每行是什么，以及声明值的边界。 */
      const SERVICE_IMPACT_HINT = '条目：“服务名   提供者 · 声明依赖该服务的插件数”。依赖来自 fiber.inject 声明，包含已禁用与已 pending 的条目，不等于实际会停的数量'

      /** 逐层 config 的读法：列的是每层声明值与读取状态，不是合并结果。 */
      const CONFIG_LAYERS_HINT = '按覆盖链顺序显示每一层写出的 config 内容'

      /**
       * 禁用预演的状态。
       *
       * 每次请求带一个 ticket：快速切换目标时只有最后一次响应能落进状态，
       * 避免旧目标的影响面盖住新目标。结果按目标 id 缓存 30 秒（见文件头的
       * `RESULT_CACHE`）：来回切两个插件不会各重算一遍；换目标时先挂上该目标
       * 自己的缓存，绝不沿用上一个插件的数字。失败不自动重试，交给页面上的「重试」。
       * @returns {object} `{rowId, data, status, error, updatedAt, choose, reload}`。
       */
      function useDisablePreviewStore() {
        const [rowId, setRowId] = useState(null)
        const [data, setData] = useState(null)
        const [status, setStatus] = useState('idle')
        const [error, setError] = useState(null)
        // 上一次完整取回的时间：重算期间正文仍是旧结果，界面要靠它说清有多旧。
        const [updatedAt, setUpdatedAt] = useState(null)
        // 制图区两种视图：默认看禁用影响，切换后看以目标为中心的完整依赖链。
        const [graphMode, setGraphMode] = useState('impact')
        // 图缩放只影响显示尺寸，不重新布局；切换目标或视图时保留当前比例。
        const [graphZoom, setGraphZoom] = useState(1)
        // 非树边默认显示；线太多时可关掉，只留下生成树。
        const [graphCross, setGraphCross] = useState(true)
        // 几何与数据口径正交：'layered' 看因果方向，'net' 看簇与连接密度。
        const [graphLayout, setGraphLayout] = useState('layered')
        // 关系图的路径聚焦：{ kind: 'node' | 'edge', key }；点击节点/边切换，点空白取消。
        // 放在页面状态里而不是画布 chunk 里：拖拽/缩放之外的交互必须能触发重渲染。
        const [graphFocus, setGraphFocus] = useState(null)
        // 节点右键菜单：左键已改为聚焦路径，跳转插件页收进这个菜单。
        const [graphMenu, setGraphMenu] = useState(null)
        // 插件选择器：展开时输入框用于筛选，关闭时显示当前选择。
        const [targetQuery, setTargetQuery] = useState('')
        const [targetOpen, setTargetOpen] = useState(false)
        const [targetIndex, setTargetIndex] = useState(-1)
        const ticket = useRef(0)
        const current = useRef(null)
        // 界面上正在显示的是哪个目标的结果：失败时据此决定「保留旧图」还是「给错误页」。
        // 只看 `rowId` 不够——换目标时正文会先清空，旧目标的数据不能算在新目标头上。
        const shown = useRef({ rowId: null, data: null })

        /**
         * 写缓存并返回取回时间；超过上限丢最早放入的一条。
         *
         * `startedAt` 挡住乱序：同一目标并发两次请求时，先发出的响应可能后到，
         * 不能拿它覆盖后发出、已经写入的那一份。
         */
        const remember = (key, value, startedAt) => {
          const cached = RESULT_CACHE.get(key)
          if (cached !== undefined && cached.updatedAt > startedAt) return cached.updatedAt
          const updatedAt = Date.now()
          RESULT_CACHE.delete(key)
          RESULT_CACHE.set(key, { data: value, updatedAt })
          if (RESULT_CACHE.size > CACHE_LIMIT) RESULT_CACHE.delete(RESULT_CACHE.keys().next().value)
          return updatedAt
        }

        /** 把这个目标的结果接到界面上；同一次读取只发一次状态更新。 */
        const show = (id, cached) => {
          shown.current = { rowId: id, data: cached === undefined ? null : cached.data }
          setData(cached === undefined ? null : cached.data)
          setUpdatedAt(cached === undefined ? null : cached.updatedAt)
        }

        /**
         * 读一个目标的禁用影响面。
         *
         * `options.force` 为真时绕过新鲜期（「重新加载」按钮、快照刷新触发的重算）；
         * 否则同一目标 30 秒内直接复用缓存，来回切插件不再各算一遍。
         * @param {string} [target] - 目标 rowId；省略表示沿用当前目标。
         * @param {{force?: boolean}} [options] - 是否绕过缓存。
         * @returns {Promise<void>}
         */
        const load = useCallback(async (target, options = {}) => {
          const id = typeof target === 'string' ? target : current.current
          if (typeof id !== 'string' || id === '') return
          current.current = id
          const cached = RESULT_CACHE.get(id)
          if (options.force !== true && cached !== undefined && Date.now() - cached.updatedAt < FRESH_MS) {
            show(id, cached)
            setStatus('ready')
            setError(null)
            return
          }
          const startedAt = Date.now()
          const mine = ++ticket.current
          // 重算期间保留这个目标上一次的结果：目标没变时（快照刷新触发的 reload）不该把图清空。
          if (cached !== undefined) show(id, cached)
          setStatus('loading')
          setError(null)
          try {
            const encoded = typeof encodeURIComponent === 'function' ? encodeURIComponent(id) : id
            const next = await fetchJson(withFresh(DISABLE_PREVIEW_ROUTE + '?id=' + encoded, options.force === true))
            if (mine !== ticket.current) return
            const updatedAt = remember(id, next, startedAt)
            shown.current = { rowId: id, data: next }
            setData(next)
            setUpdatedAt(updatedAt)
            setStatus('ready')
          } catch (cause) {
            if (mine !== ticket.current) return
            setError(cause instanceof Error ? cause.message : String(cause))
            // 有本目标的旧结果就继续显示它，只把失败写进读数；没有才是错误页。
            setStatus(shown.current.rowId === id && shown.current.data !== null ? 'ready' : 'error')
          }
        }, [fetchJson])

        /** 选择目标；传空表示回到未选择状态。缓存命中时直接出结果，不发请求。 */
        const choose = useCallback((id) => {
          // 换目标等于换整张图：焦点与菜单都属于旧图，一起清掉。
          setGraphFocus(null)
          setGraphMenu(null)
          if (typeof id !== 'string' || id === '') {
            current.current = null
            ticket.current++
            shown.current = { rowId: null, data: null }
            setRowId(null)
            setData(null)
            setUpdatedAt(null)
            setStatus('idle')
            setError(null)
            return
          }
          current.current = id
          setRowId(id)
          // 先把这个目标缓存里的结果挂上去（没有就清空）：换目标绝不能显示上一个插件的数字。
          show(id, RESULT_CACHE.get(id))
          void load(id)
        }, [load])

        /** 显式重算：绕过新鲜期（「重新加载」按钮、快照刷新后的重算）。 */
        const reload = useCallback(() => {
          void load(current.current, { force: true })
        }, [load])

        /**
         * 清掉所有目标的缓存（页头「刷新」用）。
         *
         * 只清不取：新快照到达后页面自己的 stamp 监听会重算当前目标，
         * 这里再发一次只会变成两份并行的全量采集。
         */
        const invalidate = useCallback(() => {
          RESULT_CACHE.clear()
        }, [])

        /**
         * 换数据口径。
         *
         * 影响图与完整图的节点 key 不同（生成前缀与顺序都不一样），切过去之后旧焦点
         * 找不到对应元素，索性一起清掉。几何切换（分层 / 网状）的 key 不变，焦点保留。
         */
        const changeGraphMode = useCallback((mode) => {
          setGraphMode(mode)
          setGraphFocus(null)
          setGraphMenu(null)
        }, [])

        return {
          rowId,
          data,
          status,
          error,
          updatedAt,
          choose,
          reload,
          invalidate,
          graphMode,
          setGraphMode: changeGraphMode,
          graphZoom,
          setGraphZoom,
          graphCross,
          setGraphCross,
          graphLayout,
          setGraphLayout,
          graphFocus,
          setGraphFocus,
          graphMenu,
          setGraphMenu,
          targetPicker: {
            query: targetQuery,
            open: targetOpen,
            index: targetIndex,
            setQuery: setTargetQuery,
            setOpen: setTargetOpen,
            setIndex: setTargetIndex,
          },
        }
      }

      /** 可输入选择器在缺省状态下的空实现：视图被单独渲染（自检）时也能工作。 */
      const EMPTY_TARGET_PICKER = {
        query: '',
        open: false,
        index: -1,
        setQuery: () => {},
        setOpen: () => {},
        setIndex: () => {},
      }

      /**
       * 页头工具条：可输入的插件选择器 + 重新加载。
       *
       * 输入框同时是列表的筛选条件：聚焦时展开完整列表，输入即过滤；
       * 关闭时输入框显示当前选中的插件名。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderDisablePreviewFilters(vc) {
        const { entries, disablePreview } = vc
        // 读数只说正文的三件事：多久以前算的、是不是在重算、上次重算失败没有。
        const freshnessState = {
          updatedAt: disablePreview.updatedAt,
          refreshing: disablePreview.status === 'loading',
          error: disablePreview.status === 'ready' ? disablePreview.error : null,
        }
        const picker = disablePreview.targetPicker ?? EMPTY_TARGET_PICKER
        const chosen = disablePreview.rowId ?? ''
        const all = (entries ?? [])
          .slice()
          .sort((left, right) => shortName(left).localeCompare(shortName(right), 'zh-CN'))
          .map((entry) => ({
            value: entry.rowId,
            label: shortName(entry) + (entry.isGroup ? '（分组）' : entry.modeOnly ? '（模式专属）' : ''),
            // 选择器显示 id，但标题、包名与模块名仍应能搜到这一条。
            search: `${shortName(entry)} ${entry.title ?? ''} ${entry.rowId ?? ''} ${entry.packageName ?? ''} ${entry.moduleName ?? ''}`.toLowerCase(),
          }))
        const needle = picker.query.trim().toLowerCase()
        const items = needle === ''
          ? all
          : all.filter((item) => item.search.includes(needle))
        const selected = all.find((item) => item.value === chosen)
        const active = items.length === 0 ? -1 : Math.min(picker.index, items.length - 1)
        /** 收起列表并清空筛选词；输入框随后显示当前选中项。 */
        const close = () => {
          picker.setOpen(false)
          picker.setQuery('')
          picker.setIndex(-1)
        }
        const choose = (value) => {
          close()
          disablePreview.choose(value)
        }
        const onKeyDown = (event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            picker.setOpen(true)
            if (items.length === 0) {
              picker.setIndex(-1)
              return
            }
            const step = event.key === 'ArrowDown' ? 1 : -1
            const start = picker.index
            picker.setIndex(start < 0
              ? (step > 0 ? 0 : items.length - 1)
              : (start + step + items.length) % items.length)
          } else if (event.key === 'Enter' && picker.open === true && active >= 0) {
            event.preventDefault()
            choose(items[active].value)
          } else if (event.key === 'Escape') {
            close()
          }
        }
        return h(
          Fragment,
          null,
          h(
            'div',
            { className: 'ptField' },
            h('span', { className: 'ptFieldLabel' }, '选择禁用插件'),
            h(
              'div',
              { className: 'ptCombo' },
              h('input', {
                type: 'text',
                className: 'ptSelect ptComboInput',
                placeholder: '选择插件…',
                value: picker.open === true ? picker.query : (selected?.label ?? ''),
                role: 'combobox',
                'aria-label': '选择禁用插件',
                title: selected?.label,
                'aria-expanded': picker.open === true,
                'aria-controls': 'pt-disable-target-options',
                'aria-autocomplete': 'list',
                'aria-activedescendant': picker.open === true && active >= 0 ? `pt-disable-target-option-${active}` : undefined,
                onFocus: () => {
                  picker.setOpen(true)
                  picker.setQuery('')
                  picker.setIndex(-1)
                },
                onChange: (event) => {
                  picker.setOpen(true)
                  picker.setQuery(event.target.value)
                  picker.setIndex(0)
                },
                // 已经聚焦时再点一次也要能重新展开（例如刚按过 Esc）。
                onClick: () => {
                  if (picker.open === true) return
                  picker.setOpen(true)
                  picker.setQuery('')
                  picker.setIndex(-1)
                },
                onKeyDown,
                onBlur: () => picker.setOpen(false),
              }),
              picker.open === true
                ? h(
                    'div',
                    { id: 'pt-disable-target-options', className: 'ptComboList', role: 'listbox' },
                    items.length === 0
                      ? h('p', { className: 'ptComboEmpty' }, '没有匹配的插件')
                      : items.map((item, index) => h(
                          'button',
                          {
                            key: item.value,
                            id: `pt-disable-target-option-${index}`,
                            type: 'button',
                            className: 'ptComboOption',
                            role: 'option',
                            'data-active': index === active,
                            'aria-selected': item.value === chosen,
                            // 按下时不抢输入框焦点，click 才能正常命中。
                            onMouseDown: (event) => event.preventDefault(),
                            onClick: () => choose(item.value),
                          },
                          item.label,
                        )),
                  )
                : null,
            ),
          ),
          textButton('重新加载', () => disablePreview.reload(), {
            disabled: disablePreview.rowId === null || disablePreview.status === 'loading',
            title: '按当前快照重新计算',
          }),
          // 重算期间正文仍是上一次的结果：读数要说清它有多新、是不是在刷新。
          freshnessText(freshnessState) !== undefined
            ? h('span', { className: 'ptHint', style: { margin: 0 } }, freshnessText(freshnessState))
            : null,
        )
      }

      /**
       * 「连锁反应」的摘要：只回答失去了多少、波及谁，明细放在下面的能力块里。
       *
       * 四个读数与能力面的五段对应：工具 / 上下文注入 / 技能与命令 / 网络；
       * 技能与命令、网络依赖运行时目录，读不到时写「未读取」而不是 0。
       */
      function renderReactionSummary(data) {
        const { scale } = data
        const capability = data.capabilities?.available === true ? data.capabilities.scale : null
        const capabilityReason = data.capabilities?.reason
        const networkLoss = capability === null
          ? 0
          : capability.lostProviders + capability.lostMcp + capability.lostRoutes
        return h(
          'dl',
          { className: 'ptFacts' },
          fact('失去工具', scale.lostTools === 0 ? '无' : `${scale.lostTools}${scale.lostToolsViaChain > 0 ? `（其中链路 ${scale.lostToolsViaChain}）` : ''}`),
          (scale.unregisteredTools ?? 0) === 0
            ? null
            : fact('运行时未注册工具', `${scale.unregisteredTools} 个 · 源码扫描有注册调用，当前注册表没有`,
                '这些工具本来就不在运行时里，禁用不会让它们消失；在「会失去的能力」里单列，不计入失去'),
          fact('失去上下文注入', scale.lostSections + scale.lostContexts === 0 ? '无' : `段 ${scale.lostSections} · 上下文 ${scale.lostContexts}`),
          ((scale.unregisteredSections ?? 0) + (scale.unregisteredContexts ?? 0)) === 0
            ? null
            : fact('运行时未注册注入', `段 ${scale.unregisteredSections ?? 0} · 上下文 ${scale.unregisteredContexts ?? 0}`,
                '源码扫描有注册调用、当前提示词注册表没有；这些注入本来就不在运行时里，禁用不会让它们消失'),
          fact('失去技能与命令', capability === null
            ? '未读取'
            : (capability.lostSkills + capability.lostCommands === 0
              ? '无'
              : `技能 ${capability.lostSkills} · 命令 ${capability.lostCommands}`),
            capability === null ? capabilityReason : undefined),
          fact('失去的网络行为', capability === null
            ? '未读取'
            : (networkLoss === 0
              ? '无'
              : `provider ${capability.lostProviders} · MCP ${capability.lostMcp} · 入站路由 ${capability.lostRoutes}`)),
          fact('受影响的下游插件', scale.blockedEntries === 0 ? '无' : `${scale.blockedEntries} 个 · 最深第 ${scale.chainDepth} 层`),
          fact('影响范围', `模式 ${scale.modes} · 活会话 ${scale.liveSessions} · 冷会话 ${scale.coldSessionCount}`),
          fact('生效', data.hmr === true ? 'HMR 可用，可能立即生效' : '未检测到 HMR；可能需要重启'),
        )
      }

      /** 覆盖链：按真实应用顺序列出层，并可展开逐层 config。 */
      function renderLayersBody(config) {
        if (config?.available !== true) {
          return h('p', { className: 'ptSub', style: { margin: 0 } }, config?.reason ?? '配置分层不可用')
        }
        const layers = Array.isArray(config.layers) ? config.layers : []
        // 折叠只枚举层、不补内容：所有层都没写 config 时，展开后只剩一句「这一层没有写出
        // config 键」，空标题比空内容更占注意力。不可读 / 未解析 / 带 note 的层仍要保留——
        // 它们说的是「没读到」，与「没写」是两件事。
        const hasLayerDetail = layers.some((layer) => (
          (layer.configKeys ?? []).length > 0
          || layer.readable !== true
          || layer.parsed === false
          || (layer.kind !== 'effective' && typeof layer.note === 'string')
        ))
        return h(
          Fragment,
          null,
          h('p', { className: 'ptSub', style: { margin: 0 } }, `共 ${layers.length} 层，按 bundle → profile → home → 启动覆盖 → 生效排列`),
          h(
            'div',
            { className: 'ptFlow' },
            layers.map((layer) => h(
              'div',
              { key: layer.layerId, className: 'ptFlowStep', 'data-tone': layer.readable === true ? undefined : 'muted' },
              h('span', { className: 'ptFlowKey' }, layer.kind === 'effective' ? '生效' : layer.kind),
              h('span', { className: 'ptFlowValue' }, layer.label + (layer.version ? `@${layer.version}` : '')),
              layer.readable === true ? null : tag('不可读', 'warn', layer.reason),
              rowEnd((layer.configKeys ?? []).length === 0 ? null : `config ${layer.configKeys.length}`),
            )),
          ),
          hasLayerDetail
            ? h(
                'details',
                { className: 'ptFold ptFoldable' },
                h(
                  'summary',
                  null,
                  h('span', { title: CONFIG_LAYERS_HINT }, '逐层 config'),
                  rowEnd(`${layers.filter((layer) => layer.readable === true).length} 层可读`),
                ),
                h(
                  'div',
                  { className: 'ptConfigLayers' },
                  layers.map((layer) => h(
                    'div',
                    { key: layer.layerId, className: 'ptConfigLayer' },
                    h(
                      'p',
                      { className: 'ptSubTitle ptConfigLayerHead' },
                      h('span', null, `${layer.label} · `),
                      h('span', { className: 'ptConfigKind' }, layer.kind),
                    ),
                    h(
                      'div',
                      { className: 'ptConfigLayerBody' },
                      layer.readable !== true
                        ? h('p', { className: 'ptSub', style: { margin: 0 } }, layer.reason ?? '文件不可读')
                        : (layer.configKeys ?? []).length === 0
                          ? h('p', { className: 'ptSub', style: { margin: 0 } }, layer.note ?? '这一层没有写出 config 键')
                          : h(
                              'ul',
                              { className: 'ptConfigList' },
                              layer.configKeys.map((key) => h(
                                'li',
                                { key },
                                h('code', { className: 'ptConfigKey' }, key),
                                h('span', { className: 'ptConfigEquals' }, '='),
                                h('code', { className: 'ptConfigValue' }, layer.values?.[key] ?? '（未解析）'),
                              )),
                            ),
                      layer.parsed === false
                        ? h('p', { className: 'ptSub', style: { margin: 0 } }, '未解析：' + (layer.reason ?? '不支持的 YAML 写法') + (layer.rawText ? '；原文见下' : ''))
                        : null,
                      layer.parsed === false && layer.rawText
                        ? h('pre', { className: 'ptConfigRaw' }, layer.rawText)
                        : null,
                    ),
                  )),
                ),
              )
            : h('p', { className: 'ptHint', style: { margin: 0 } }, '覆盖链上的层都没有写出 config 键，生效配置也没有'),
          config.diagnostics.some((row) => row.kind === 'layers-truncated')
            ? h('p', { className: 'ptHint', style: { margin: 0 } }, '覆盖链过长，只展示了前若干层与生效层。')
            : null,
        )
      }

      /** 以 config 键为轴，逐层对照。 */
      function renderConfigKeysBody(config, matches) {
        if (config?.available !== true) return null
        const keys = new Set()
        for (const layer of config.layers) {
          for (const key of layer.configKeys ?? []) keys.add(key)
        }
        const visible = [...keys].filter((key) => (
          matches(key)
          || config.layers.some((layer) => (
            (layer.configKeys ?? []).includes(key)
            && (matches(layer.label) || matches(layer.values?.[key] ?? ''))
          ))
        ))
        if (keys.size === 0 || visible.length === 0) return null
        const effective = config.layers.find((layer) => layer.kind === 'effective')
        return h(
          Fragment,
          null,
          h('p', { className: 'ptSub', style: { margin: 0 } }, `共 ${keys.size} 个键，当前显示 ${visible.length} 个`),
          visible.sort().map((key) => {
            const declaring = config.layers
              .filter((layer) => layer.kind !== 'effective' && layer.readable === true && (layer.configKeys ?? []).includes(key))
              .map((layer) => ({ layer, value: layer.values?.[key] }))
            const diagnostics = config.diagnostics.filter((row) => row.key === key)
            return h(
              'details',
              { key, className: 'ptFold ptFoldable' },
              h(
                'summary',
                null,
                h('code', { className: 'ptConfigKey' }, key),
                diagnostics.some((row) => row.severity === 'warn') ? tag('差异', 'warn') : null,
                rowEnd(`${declaring.length} 层声明`),
              ),
              h(
                'ul',
                { className: 'ptDepList' },
                declaring.map((item) => h(
                  'li',
                  { key: item.layer.layerId },
                  h('span', { className: 'ptDepKey' }, item.layer.label),
                  h('code', { className: 'ptConfigValue' }, item.value ?? '（未解析）'),
                )),
                h(
                  'li',
                  { key: 'effective' },
                  h('span', { className: 'ptDepKey' }, '生效（运行时）'),
                  effective?.configKeys?.includes(key) === true
                    ? h('code', { className: 'ptConfigValue' }, effective.values?.[key] ?? '')
                    : h('span', { className: 'ptDepValue ptMissing' }, '（生效配置里没有这个键）'),
                ),
              ),
              diagnostics.map((row) => h('p', { key: row.id, className: row.severity === 'warn' ? 'ptError' : 'ptSub', style: { margin: 0 } }, row.message)),
            )
          }),
        )
      }

      /** 诊断列表；调用方只在有诊断时渲染这个子块。 */
      function renderDiagnosticsBody(diagnostics) {
        return h(
          'ul',
          { className: 'ptDepList' },
          diagnostics.map((row) => h(
            'li',
            { key: row.id },
            tag(SEVERITY_LABELS[row.severity] ?? row.severity, row.severity === 'warn' ? 'warn' : undefined),
            h('span', { className: 'ptDepValue' }, row.message),
            rowEnd(EVIDENCE_LABELS[row.evidence] ?? row.evidence),
          )),
        )
      }

      /** 受影响的下游插件与完整因果路径。 */
      function renderChainBody(chain, vc) {
        const rows = chain?.blocked ?? []
        const openPlugin = typeof vc.gotoPlugin === 'function' ? vc.gotoPlugin : () => {}
        const searching = search.normalizeQuery(vc.query) !== ''
        if (rows.length === 0) {
          return h('p', { className: 'ptSub', style: { margin: 0 } }, searching
            ? '没有匹配的下游插件'
            : '没有其他插件会因为这次禁用而失去必需服务')
        }
        return h(
          Fragment,
          null,
          h(
            'ul',
            { className: 'ptDepList' },
            rows.map((row) => {
              const pathServices = new Set(
                (row.path ?? []).filter((part) => part.kind === 'service').map((part) => part.name),
              )
              const extraMissing = (row.missingServices ?? []).filter((name) => !pathServices.has(name))
              return h(
                'li',
                { key: row.entryId },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ptTag ptLink',
                    title: '在插件页展开 ' + (row.rowId ?? row.title),
                    onClick: () => openPlugin(row.rowId),
                  },
                  search.markQuery(row.rowId ?? row.title, vc.query),
                ),
                row.causedByParent === true
                  ? tag('随父行', 'warn', '父行不可用，Loader 会把子行一起卸载')
                  : tag(row.alreadyPending ? '已 pending' : '将不可用', 'warn'),
                h(
                  'span',
                  { className: 'ptDepValue', title: PATH_HINT },
                  row.path.map((part) => (part.kind === 'service' ? `〔${part.name}〕` : (part.rowId ?? part.title))).join(' → '),
                ),
                extraMissing.length > 0
                  ? h('span', { className: 'ptDepValue', title: '这个插件同时缺少多条必需服务' }, `同时缺 ${extraMissing.join('、')}`)
                  : null,
                rowEnd(`第 ${row.distance} 层`),
              )
            }),
          ),
        )
      }

      /**
       * config 值里完全等于目标标识的插件。
       *
       * 这只是「配置里提过这个名字」的线索：config 键没有依赖语义，同一个值可能
       * 是展示名、名单或另一个同名实例。它不进入影响图，只在文字里提示。
       * @param {object} data - 预演响应。
       * @returns {Array<object>} 命中的条目。
       */
      function configReferenceRows(data) {
        const entries = Array.isArray(data?.graph?.entries) ? data.graph.entries : []
        const target = data?.target ?? {}
        const identifiers = new Set(
          [target.rowId, target.entryId, target.moduleName, target.packageName]
            .filter((name) => typeof name === 'string' && name !== ''),
        )
        if (identifiers.size === 0) return []
        const shown = new Set([
          ...(data?.descendants ?? []).map((row) => row.entryId),
          ...(data?.chain?.blocked ?? []).map((row) => row.entryId),
        ])
        return entries.filter((entry) => (
          entry.entryId !== target.entryId
          && !shown.has(entry.entryId)
          && !(typeof entry.moduleName === 'string' && entry.moduleName.startsWith('cordis:'))
          && (entry.configEntries ?? []).some((row) => identifiers.has(row.value))
        ))
      }

      /**
       * 服务行的提供者状态。
       *
       * `soleInSet` 是「可用提供者全部不可用」，不是「只有一个提供者」；
       * 已禁用的提供者重载后不会注册，不能算「仍有可用」。
       */
      function serviceProviderState(row, targetRowId) {
        const providers = Array.isArray(row.providers) ? row.providers : []
        const available = providers.filter((provider) => provider.enabled !== false)
        const availableCount = Number.isInteger(row.availableProviders) ? row.availableProviders : available.length
        const disabledCount = providers.length - availableCount
        const suffix = disabledCount > 0 ? `，另有 ${disabledCount} 个已禁用` : ''
        if (row.soleInSet === true) {
          if (availableCount === 1) {
            const provider = available[0] ?? providers[0]
            const isTarget = provider.rowId === targetRowId
            return {
              text: isTarget ? '本插件是唯一可用提供者' : `唯一可用提供者：${provider.rowId ?? provider.title ?? '未知插件'}${suffix}`,
              tag: isTarget ? '唯一提供者' : '链路内唯一提供',
              tone: 'warn',
            }
          }
          return { text: `可用提供者全部不可用（${availableCount} 个${suffix}）`, tag: '提供者全失', tone: 'warn' }
        }
        if (availableCount === 0) return { text: `没有可用提供者${suffix}`, tag: null, tone: undefined }
        return { text: `可用提供者 ${availableCount} 个（仍有可用）${suffix}`, tag: null, tone: undefined }
      }

      /** 服务影响：机制细节，默认收起，避免挤占「受影响的下游插件」正文。 */
      function renderServiceDetails(services, targetRowId, query) {
        const rows = (services.rows ?? []).filter((row) => row.soleInSet || (row.consumers ?? []).length > 0)
        const searching = search.normalizeQuery(query) !== ''
        return h(
          'details',
          { className: 'ptFold ptFoldable' },
          h(
            'summary',
            null,
            h('span', { title: SERVICE_IMPACT_HINT }, '服务影响'),
            rowEnd(`提供者全失 ${services.soleProviders.length} · pending ${services.pending.length}`),
          ),
          rows.length === 0
            ? h('p', { className: 'ptSub', style: { margin: 0 } }, searching ? '没有匹配的服务' : '这个条目没有提供任何服务')
            : h(
                'ul',
                { className: 'ptDepList' },
                rows.map((row) => {
                  const state = serviceProviderState(row, targetRowId)
                  const consumers = (row.consumers ?? []).length
                  return h(
                    'li',
                    { key: row.name },
                    h('span', { className: 'ptDepKey' }, search.markQuery(row.name, query)),
                    h('span', { className: 'ptDepValue' }, `${state.text} · 声明依赖的插件 ${consumers} 个`),
                    state.tag === null ? null : tag(state.tag, state.tone),
                  )
                }),
              ),
          services.pending.length === 0
            ? null
            : h(
                Fragment,
                null,
                h('p', { className: 'ptSub', style: { margin: 0 } }, `会停在 pending（${services.pending.length}）`),
                h(
                  'ul',
                  { className: 'ptDepList' },
                  services.pending.map((row) => h(
                    'li',
                    { key: row.rowId },
                    h('span', { className: 'ptDepKey' }, search.markQuery(row.rowId ?? row.title, query)),
                    h('span', { className: 'ptDepValue' }, `需要 ${row.services.join('、')}`),
                    tag(row.alreadyPending ? '已 pending' : '将停在 pending', 'warn'),
                  )),
                ),
              ),
        )
      }

      /** 模式与会话的一句话摘要，放在下游子块里，不再单开一节。 */
      function renderScopeLine(data) {
        const modes = (data.modes ?? []).map((mode) => mode.name).join('、') || '无'
        const live = (data.liveSessions ?? []).map((row) => formatSessionId(row.sessionId)).join('、') || '无'
        return h(
          'p',
          { className: 'ptSub', style: { margin: 0 } },
          `受影响模式：${modes} · 活会话：${live} · 冷会话：${data.coldSessionCount}`,
        )
      }

      /** 证据与边界：按页面区块逐条标注来源与限制，折叠在页尾。 */
      function renderEvidence(data) {
        const notes = Array.isArray(data.notes) ? data.notes : []
        return h(
          'details',
          { className: 'ptFold ptFoldable' },
          h('summary', null, h('span', null, '证据与边界'), rowEnd(`${notes.length} 项`)),
          h(
            'ul',
            { className: 'ptDepList' },
            notes.map((note) => h(
              'li',
              { key: note.id },
              h('span', { className: 'ptDepKey' }, note.area),
              h('span', { className: 'ptDepValue' }, note.text),
            )),
          ),
        )
      }

      /** 空态：还没选目标。 */
      function renderEmpty() {
        return h(
          'div',
          { className: 'ptEmpty' },
          '选择一个插件查看禁用影响。',
          h('p', { className: 'ptHint', style: { margin: '8px 0 0' } }, '在上方选择插件，或在插件详情里点「预演禁用」。本页只读，不会执行禁用。'),
        )
      }

      /**
       * 页面正文。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderDisablePreviewView(vc) {
        const { disablePreview, query } = vc
        if (disablePreview.rowId === null) return renderEmpty()
        if (disablePreview.status === 'error') {
          return h(
            'div',
            { className: 'ptNotice' },
            h('p', { className: 'ptError' }, disablePreview.error),
            textButton('重试', () => disablePreview.reload()),
          )
        }
        if (disablePreview.data === null) {
          return h('div', { 'aria-busy': 'true' }, Array.from({ length: 6 }, (_value, index) => h('div', { key: index, className: 'ptSkeleton' })))
        }
        const data = disablePreview.data
        if (data.found !== true) {
          return h('div', { className: 'ptNotice' }, h('p', { className: 'ptError' }, data.reason ?? '找不到这个插件条目'))
        }
        const matches = (value) => search.matchesQuery(query, [value])
        const searching = search.normalizeQuery(query) !== ''
        const config = data.config
        const diagnostics = (config?.diagnostics ?? []).filter((row) => query === '' || matches(row.message) || matches(row.kind))
        // 没有可对照的键、没有诊断时整块省略：空标题比空内容更占注意力。
        const keysBody = renderConfigKeysBody(config, matches)
        const diagnosticsBody = diagnostics.length === 0 ? null : renderDiagnosticsBody(diagnostics)
        const services = {
          ...data.services,
          rows: (data.services.rows ?? []).filter((row) => query === '' || matches(row.name)),
          pending: (data.services.pending ?? []).filter((row) => query === '' || matches(row.rowId) || matches(row.title) || matches(row.services.join(' '))),
        }
        // 页头搜索也筛下游插件链：这里只留下命中的行，图仍作为结构总览保留。
        const chainRows = (data.chain?.blocked ?? []).filter((row) => !searching || search.matchesQuery(query, [
          row.title,
          row.rowId,
          row.moduleName,
          row.causeService,
          ...(row.missingServices ?? []),
          ...(row.path ?? []).flatMap((part) => [part.name, part.title]),
        ]))
        const chainTotal = data.chain?.blocked?.length ?? 0
        const chain = { ...data.chain, blocked: chainRows }
        const configRefs = configReferenceRows(data)
        // 五段影响的可见条目数由同一份渲染器给出，搜索空态与正文不会各算一套。
        const lost = renderLostCapabilities(vc, data)
        const nothingMatched = searching
          && lost.count + services.rows.length + services.pending.length
            + chainRows.length + diagnostics.length === 0
          && keysBody === null
        return h(
          Fragment,
          null,
          h(
            'div',
            { className: 'ptSection' },
            h('p', { className: 'ptSectionTitle' }, '预禁用的插件信息'),
            h(
              'dl',
              { className: 'ptFacts' },
              fact('组合行 id', h('code', null, data.target.rowId)),
              data.target.title !== data.target.rowId ? fact('显示名', data.target.title) : null,
              data.target.entryId !== data.target.rowId ? fact('运行时 id', h('code', null, data.target.entryId)) : null,
              fact('模块', data.target.moduleName ? h('code', null, data.target.moduleName) : null),
              fact('层', data.target.layer),
              data.target.isGroup || data.descendants.length > 0
                ? fact('子行', `${data.descendants.length} 个会随它一起不可用`)
                : null,
            ),
          ),
          nothingMatched
            ? search.renderQueryEmpty({
                noun: '影响项、能力、配置键或诊断',
                onClear: typeof vc.setQuery === 'function' ? () => vc.setQuery('') : undefined,
              })
            : null,
          h(
            'div',
            { className: 'ptSection' },
            h('p', { className: 'ptSectionTitle' }, '连锁反应'),
            renderReactionSummary(data),
            searching && lost.count === 0 ? null : lost.node,
            firstLevelBlock(
              `受影响的下游插件（${searching && chainRows.length !== chainTotal ? `${chainRows.length} / ${chainTotal}` : chainTotal} 个）`,
              h(
                Fragment,
                null,
                renderServiceDetails(services, data.target.rowId, query),
                renderChainBody(chain, vc),
                configRefs.length > 0
                  ? h(
                      'p',
                      { className: 'ptHint', style: { margin: 0 } },
                      `另有 ${configRefs.length} 个插件在 config 中引用了目标标识；这只是线索，不构成服务依赖。`,
                    )
                  : null,
                (data.modes?.length ?? 0) + (data.liveSessions?.length ?? 0) + (data.coldSessionCount ?? 0) > 0
                  ? renderScopeLine(data)
                  : null,
              ),
              data.chain?.note,
            ),
          ),
          relationGraph.renderRelations(vc, data),
          h(
            'div',
            { className: 'ptSection' },
            h('p', { className: 'ptSectionTitle' }, '配置与覆盖'),
            config?.available !== true
              ? h('p', { className: 'ptSub', style: { margin: 0 } }, config?.reason ?? '配置分层不可用')
              : h(
                  Fragment,
                  null,
                  subBlock('覆盖链', renderLayersBody(config)),
                  keysBody === null ? null : subBlock('配置逐层对照', keysBody),
                  diagnosticsBody === null ? null : subBlock(`配置诊断（${diagnostics.length}）`, diagnosticsBody),
                ),
          ),
          renderEvidence(data),
        )
      }

      return { useDisablePreviewStore, renderDisablePreviewFilters, renderDisablePreviewView }
    }
  },
})
