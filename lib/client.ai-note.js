/**
 * AI 分析结论的读取与只读展示。
 *
 * 本阶段只显示「已经写进宿主存储域的结论」：读取按能力面 / 插件页懒取，
 * 30 秒新鲜期内切标签不重发请求；显式刷新走 `invalidate()`。
 *
 * 结论与运行时事实**分开显示**：这里渲染的全是模型对源码的推断，标签固定写
 * 「AI 推断」，`shifted / stale / orphan` 三档失效状态各有可见标记——不能让一条
 * 过期的推断看起来像当前事实。
 *
 * 结论挂在行上的身份是**规范锚点**（`client.anchor.js`）：与宿主 `targetKey`、
 * 模型工具里的 `target` 是同一串。页面从当前行算出锚点，命中不了时表现为
 * 「找不到结论」而不是错挂。
 *
 * 它也持有「分析清单」的页面级状态（右下角固定入口、逐条批注、首句选择），但
 * 发起前的定稿弹窗在 `client.ai-launch.js`：本文件已经贴着行数上限。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.ai-note.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.ai-note.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React

    /** 结论缓存：只放内存，不写浏览器存储。挂工厂作用域以撑过面板重挂。 */
    const CACHE = new Map()
    const CACHE_KEY = 'insights'
    const FRESH_MS = 30_000

    /**
     * 结论与当前扫描的关系 → 文案、色调与短文案；`attached` 不告警，其余三档
     * 必须显式说明。AI 分析页的「失效的结论」区块也读这一份，标签不各写一套。
     */
    const STATUS_LABEL = {
      attached: ['已挂回当前扫描', '', ''],
      shifted: ['行号已变化', 'warn', '行号已变'],
      stale: ['可能已过期', 'warn', '可能过期'],
      orphan: ['条目已不存在', 'warn', '条目不存在'],
    }

    /** 结论状态的展示口径：文案、色调、短文案。 */
    function findingStatus(status) {
      return STATUS_LABEL[status] ?? ['状态未知', 'warn', '']
    }

    const CONFIDENCE_LABEL = { high: '高置信', medium: '中置信', low: '低置信' }

    /** 单次分析清单的条数上限，与宿主 `MAX_SELECTION` 保持一致。 */
    const MAX_TARGETS = 20

    /** 时间戳写成可读的一行；不做本地化，避免同一份结论在不同时区显示成不同日期。 */
    function timeText(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
      return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
    }

    /**
     * 按规范锚点建索引（与宿主 `targetKey` 同一串）。
     * @param {object[] | undefined} items - 路由返回的结论行。
     * @param {Function} anchorKeyOf - 共享的锚点函数。
     * @returns {object} 四类条目的映射。
     */
    function indexOf(items, anchorKeyOf) {
      const site = new Map()
      const origin = new Map()
      const prompt = new Map()
      const plugin = new Map()
      for (const row of Array.isArray(items) ? items : []) {
        const anchor = row?.finding?.anchor ?? {}
        const moduleName = typeof row?.moduleName === 'string' ? row.moduleName : anchor.moduleName
        if (typeof moduleName !== 'string' || moduleName.length === 0) continue
        const key = anchorKeyOf(row.scope, moduleName, anchor)
        if (key.length === 0) continue
        if (row.scope === 'site') site.set(key, row)
        else if (row.scope === 'origin') origin.set(key, row)
        else if (row.scope === 'prompt') prompt.set(key, row)
        else if (row.scope === 'plugin') plugin.set(key, row)
      }
      return { site, origin, prompt, plugin }
    }

    return function create(deps) {
      const { fetchJson, INSIGHTS_ROUTE, insightScopeLabel, rowEnd, textButton } = deps.shared
      // 条目身份与宿主 targetKey 同一串；规则在 client.anchor.js 里只有一份。
      const { anchorKeyOf } = deps.anchor
      // 结论正文按字段分层渲染：summary / payload / 要点 / 完整原文 / 证据 / 注意。
      // 版式放在单独 chunk，避免本文件再撞 1000 行上限。
      const { body: findingBody } = deps.finding
      // 发起前定稿层（批注 / 首句）另立一个 chunk：清单去重键与默认首句都从那里取，
      // 弹窗变宽也不会把本文件的读取逻辑挤到行数上限之外。
      const launch = deps.launch
      const { targetKeyOf } = launch
      // 人工改写的编辑器同样单列：它读写的是同一份结论，但状态与版式都属于「编辑」，
      // 塞进这里只会把读取逻辑推过行数上限。
      const edit = deps.edit

      /**
       * 结论的读取状态。
       * @param {{active: boolean}} options - `active` 为假时不发请求。
       * @returns {object} 状态与按锚点取行的函数。
       */
      function useInsights({ active }) {
        const [state, setState] = useState(() => {
          const hit = CACHE.get(CACHE_KEY)
          return hit === undefined
            ? { status: 'idle', data: null, error: null, updatedAt: null, refreshing: false }
            : { status: 'ready', data: hit.data, error: null, updatedAt: hit.updatedAt, refreshing: false }
        })
        const ticket = useRef(0)
        // 待确认的整批撤回：一次只可能有一个，弹窗由 AI 分析页渲染。
        const [pendingWithdraw, setPendingWithdraw] = useState(null)
        // 待确认的「删除全部失效」：目标键由 AI 分析页按当前扫描列出。
        const [pendingInvalidDelete, setPendingInvalidDelete] = useState(null)

        const load = useCallback(async (options = {}) => {
          const hit = CACHE.get(CACHE_KEY)
          if (options.force !== true && hit !== undefined && Date.now() - hit.updatedAt < FRESH_MS) {
            setState({ status: 'ready', data: hit.data, error: null, updatedAt: hit.updatedAt, refreshing: false })
            return
          }
          const mine = ++ticket.current
          setState((current) => current.data === null
            ? { status: 'loading', data: null, error: null, updatedAt: null, refreshing: false }
            : { ...current, refreshing: true })
          try {
            const data = await fetchJson(INSIGHTS_ROUTE, {
              method: 'POST',
              body: JSON.stringify({ action: 'list' }),
            })
            const updatedAt = Date.now()
            CACHE.set(CACHE_KEY, { data, updatedAt })
            if (mine !== ticket.current) return
            setState({ status: 'ready', data, error: null, updatedAt, refreshing: false })
          } catch (error) {
            if (mine !== ticket.current) return
            const message = error instanceof Error ? error.message : String(error)
            // 有旧结果就继续显示它并挂上失败原因；没有才是错误态。失败不进缓存。
            setState((current) => current.data === null
              ? { status: 'error', data: null, error: message, updatedAt: null, refreshing: false }
              : { ...current, status: 'ready', error: message, refreshing: false })
          }
        }, [])

        useEffect(() => {
          if (active) void load()
        }, [active, load])

        // 人工改写：宿主按「同一目标再写一条」追加修订，保存后重读一次，
        // 行上与 AI 分析页同时换到新值，原结论落到历史里。
        const useEditor = edit?.useInsightEditor
        const editor = typeof useEditor === 'function'
          ? useEditor({ fetchJson, route: INSIGHTS_ROUTE, onSaved: () => load({ force: true }) })
          : null

        const index = useMemo(() => indexOf(state.data?.items, anchorKeyOf), [state.data, anchorKeyOf])

        const invalidate = useCallback(() => {
          CACHE.delete(CACHE_KEY)
          setState({ status: 'idle', data: null, error: null, updatedAt: null, refreshing: false })
          // 显式刷新时关掉待确认的撤回：它引用的运行可能已经不在列表里。
          setPendingWithdraw(null)
          setPendingInvalidDelete(null)
          if (active) void load({ force: true })
        }, [active, load])

        /**
         * 删除一个条目的结论 / 撤回一次运行。
         *
         * 删除失败不吞掉旧结果：下一次显式刷新会重试，用户不会以为「已经删了」。
         * @param {object} payload - `delete-target` 或 `delete-run` 请求体。
         * @returns {Promise<void>} 删除并重读。
         */
        const removeBy = useCallback(async (payload) => {
          try {
            await fetchJson(INSIGHTS_ROUTE, { method: 'POST', body: JSON.stringify(payload) })
            await load({ force: true })
          } catch {
            // 失败保留旧结果；下一次刷新会重试。
          }
        }, [load])
        const deleteTarget = useCallback((targetKey) => removeBy({ action: 'delete-target', targetKey }), [removeBy])
        const deleteRun = useCallback((runId) => removeBy({ action: 'delete-run', runId }), [removeBy])
        const deleteTargets = useCallback(
          (targetKeys) => removeBy({ action: 'delete-targets', targetKeys }),
          [removeBy],
        )

        /**
         * 「删除全部失效」的待确认状态。
         *
         * 一次删多条的判定在客户端（它拿着当前扫描解析出的失效清单），宿主只按目标键
         * 硬删；确认层必须先把「哪些结论、多少个版本」说清楚，不能一键静默清空。
         */
        const armInvalidDelete = useCallback((targetKeys) => {
          const keys = [...new Set((Array.isArray(targetKeys) ? targetKeys : [])
            .filter((key) => typeof key === 'string' && key.length > 0))]
          if (keys.length === 0) return
          setPendingInvalidDelete({ targetKeys: keys })
        }, [])
        const cancelInvalidDelete = useCallback(() => setPendingInvalidDelete(null), [])
        const confirmInvalidDelete = useCallback(async () => {
          const pending = pendingInvalidDelete
          if (pending === null) return
          setPendingInvalidDelete(null)
          await deleteTargets(pending.targetKeys)
        }, [pendingInvalidDelete, deleteTargets])
        const clearAll = useCallback(async () => {
          try {
            await fetchJson(INSIGHTS_ROUTE, { method: 'POST', body: JSON.stringify({ action: 'clear' }) })
            CACHE.delete(CACHE_KEY)
            await load({ force: true })
          } catch {
            // 清空失败保留旧结果；下一次刷新会重试。
          }
        }, [load])

        /** 打开「撤回这次分析」的确认层；只保存摘要，弹窗不重新读数据。 */
        const armWithdraw = useCallback((run) => {
          if (run === null || run === undefined || typeof run.id !== 'string') return
          setPendingWithdraw({
            id: run.id,
            sessionId: run.sessionId,
            modules: Array.isArray(run.modules) ? run.modules : [],
            itemCount: typeof run.itemCount === 'number' ? run.itemCount : 0,
            savedCount: typeof run.savedCount === 'number' ? run.savedCount : 0,
          })
        }, [])
        const cancelWithdraw = useCallback(() => setPendingWithdraw(null), [])
        const confirmWithdraw = useCallback(async () => {
          const run = pendingWithdraw
          if (run === null) return
          setPendingWithdraw(null)
          await deleteRun(run.id)
        }, [pendingWithdraw, deleteRun])

        // 会话页的「AI 分析」标签与筛选按 sessionId 命中运行登记。
        const runIndex = useMemo(() => {
          const map = new Map()
          for (const run of Array.isArray(state.data?.runs) ? state.data.runs : []) {
            if (typeof run?.sessionId === 'string' && run.sessionId.length > 0) map.set(run.sessionId, run)
          }
          return map
        }, [state.data])
        const runOf = useCallback((sessionId) => runIndex.get(sessionId), [runIndex])
        // 会话页与 AI 分析页共用这份登记与结论：标签、筛选和按 run 分组的条目
        // 都读同一份，不再各自发请求；`items` 是当前值，`history` 是被覆盖的旧版本。
        const runs = useMemo(() => (Array.isArray(state.data?.runs) ? state.data.runs : []), [state.data])
        const items = useMemo(() => (Array.isArray(state.data?.items) ? state.data.items : []), [state.data])
        const history = useMemo(() => (Array.isArray(state.data?.history) ? state.data.history : []), [state.data])

        return {
          status: state.status,
          error: state.error,
          updatedAt: state.updatedAt,
          refreshing: state.refreshing,
          deleteTarget,
          deleteRun,
          deleteTargets,
          pendingInvalidDelete,
          armInvalidDelete,
          cancelInvalidDelete,
          confirmInvalidDelete,
          // 改写入口与它的弹窗：没挂上编辑器 chunk 时整块缺席，行上就不会出现
          // 一个点了没反应的按钮。
          ...(editor === null ? {} : {
            editTarget: editor.open,
            editLayer: () => edit.layer(editor),
          }),
          pendingWithdraw,
          armWithdraw,
          cancelWithdraw,
          confirmWithdraw,
          clearAll,
          runOf,
          runs,
          items,
          history,
          storage: state.data?.storage ?? null,
          load,
          invalidate,
          siteRow: useCallback((site) => (
            typeof site?.moduleName === 'string'
              ? index.site.get(anchorKeyOf('site', site.moduleName, site))
              : undefined
          ), [index]),
          originRow: useCallback((moduleName, origin) => (
            typeof moduleName === 'string' ? index.origin.get(anchorKeyOf('origin', moduleName, { origin })) : undefined
          ), [index]),
          promptRow: useCallback((moduleName, kind, name) => (
            typeof moduleName === 'string' ? index.prompt.get(anchorKeyOf('prompt', moduleName, { kind, name })) : undefined
          ), [index]),
          pluginRow: useCallback((moduleName) => (
            typeof moduleName === 'string' ? index.plugin.get(anchorKeyOf('plugin', moduleName, {})) : undefined
          ), [index]),
        }
      }

      /**
       * 结论里的结构化部分：只有带 `kind` + `payload` 的当前结论才是 claim。
       * 页面覆盖只认这一层，纯说明性结论仍只显示在块里。
       * @param {object | undefined} row - 结论行。
       * @returns {object | undefined} `{ kind, payload, confidence }`。
       */
      function claimOf(row) {
        const finding = row?.finding
        if (finding === null || typeof finding !== 'object') return undefined
        if (typeof finding.kind !== 'string') return undefined
        if (finding.payload === null || typeof finding.payload !== 'object' || Array.isArray(finding.payload)) return undefined
        return {
          kind: finding.kind,
          payload: finding.payload,
          confidence: typeof finding.confidence === 'string' ? finding.confidence : 'low',
        }
      }

      /**
       * 结论的作者标签。
       *
       * 人工改写过的结论仍然挂在这块「AI 分析」区域里，但**它不是模型说的**：
       * 作者标签必须跟着当前值走，否则一条人写的结论会被读成模型推断。
       * @param {object | undefined} finding - 当前结论。
       * @returns {string} `AI 推断` 或 `人工改写`。
       */
      function authorLabel(finding) {
        return finding?.editedBy === 'user' ? '人工改写' : 'AI 推断'
      }

      /**
       * 行尾的作者标记：只说明有结论，不替代静态事实。
       * @param {object | undefined} row - 结论行。
       * @returns {object | null} React 节点。
       */
      function tag(row) {
        if (row === undefined || row === null) return null
        const [label, tone, short] = findingStatus(row.status)
        const finding = row.finding ?? {}
        const confidence = CONFIDENCE_LABEL[finding.confidence] ?? '置信度未知'
        const author = authorLabel(finding)
        return h('span', {
          className: 'ptTag',
          'data-tone': tone.length > 0 ? tone : undefined,
          title: `${author} · ${label} · ${confidence}`,
        }, short.length === 0 ? author : author + ' · ' + short)
      }

      /**
       * 结论块：条幅（标签 / 状态 / 置信度）就是二级折叠的摘要，正文在条幅下展开。
       *
       * 挂在行上时是二级内容：先展开行，再展开结论。`AI 分析` 页另给 `label`，
       * 因为那里没有承载结论的行；`onOpen` 是「去实际位置查看」；`superseded`
       * 表示这是一条已被新修订覆盖的旧版本（`version` 是它的修订号）。
       * @param {object | undefined} row - 结论行。
       * @param {object} [actions] - `{ key, label, onOpen, openTitle, deleteTarget, superseded, version }`。
       * @returns {object | null} React 节点。
       */
      function block(row, actions) {
        if (row === undefined || row === null) return null
        const finding = row.finding ?? {}
        const [label] = findingStatus(row.status)
        const confidence = CONFIDENCE_LABEL[finding.confidence] ?? '置信度未知'
        const meta = [confidence, timeText(finding.createdAt)].filter((part) => part.length > 0).join(' · ')
        // `attached` 是默认状态，逐条写「已挂回当前扫描」只是噪音；失效三档用警示色标签。
        const stateLabel = row.status === 'attached' ? '' : label
        const canDelete = typeof actions?.deleteTarget === 'function' && typeof finding.targetKey === 'string'
        // 旧版本是历史：只读，不给改写入口——改写会以它为基础再写一条新修订，
        // 而「旧版本」本身已经不在当前值上了。`superseded` 只由 AI 分析页设置。
        const canEdit = typeof actions?.editTarget === 'function'
          && typeof finding.targetKey === 'string'
          && actions?.superseded !== true
        const openTitle = typeof actions?.openTitle === 'string' && actions.openTitle.length > 0
          ? actions.openTitle
          : '跳到这个条目在当前页面里的位置'
        // 旧版本只在 AI 分析页出现：条幅仍可展开读历史正文，但不再提供跳转与删除。
        const versionTitle = '此结论版本号：'
          + (Number.isInteger(actions?.version) ? actions.version : '未知') + ' 已被覆盖'
        // 条幅本身是 summary：按钮必须拦下默认激活，否则动作会顺带开合这一块。
        const act = (run) => (event) => { event.preventDefault(); event.stopPropagation(); run() }
        const author = authorLabel(finding)
        const edited = finding.editedBy === 'user'
        return h('details', { key: actions?.key, className: 'ptAiNote', 'data-status': row.status },
          h('summary', { className: 'ptAiHead', title: author + '：展开查看结论正文、条件与证据' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            actions?.label ?? null,
            h('span', {
              className: 'ptTag',
              title: edited
                ? '这条结论的当前值由人工改写，原始结果保留在旧版本里'
                : '由模型阅读源码后写下，不是运行时事实',
            }, author),
            canEdit
              ? textButton('改写分析', act(() => actions.editTarget(row)), {
                  title: '手动改写这条分析的正文；保存后原结论保留为旧版本',
                })
              : null,
            actions?.superseded === true
              ? h('span', { className: 'ptTag', title: versionTitle }, '旧版本')
              : null,
            stateLabel.length > 0
              ? h('span', {
                  className: 'ptTag',
                  'data-tone': 'warn',
                  title: author + '与当前扫描结果不一致',
                }, stateLabel)
              : null,
            h('span', { className: 'ptAiMeta' }, meta),
            typeof actions?.onOpen === 'function'
              ? textButton('查看位置', act(() => actions.onOpen()), { title: openTitle })
              : null,
            canDelete
              ? textButton('删除此条分析', act(() => actions.deleteTarget(finding.targetKey)), {
                  title: '删除这个条目的全部 AI 分析结论（含历史版本）',
                  tone: 'danger',
                })
              : null),
          h('div', { className: 'ptAiBody' },
            findingBody(finding),
            h('p', { className: 'ptHint', style: { margin: '4px 0 0' } },
              edited
                ? '此纪录经过人工改写'
                : 'AI 推断，可能不准确'
                  + (typeof finding.model === 'string' && finding.model.length > 0 ? '  模型：' + finding.model : '')),
          ))
      }

      // ---------------------------------------------------------------- 选择清单

      /** 插件级条目：容器头「选择本插件」。 */
      function pluginTarget(moduleName) {
        return { moduleName, kind: 'plugin', key: moduleName, label: '整个插件' }
      }

      /** 一条源码调用点。 */
      function siteTarget(site) {
        return {
          moduleName: site.moduleName,
          kind: 'site',
          key: site.file + ':' + site.line + ':' + site.label,
          label: site.label,
        }
      }

      /** 一个端点组。 */
      function originTarget(moduleName, origin) {
        return { moduleName, kind: 'origin', key: origin, label: origin }
      }

      /** 一条提示词段 / 运行时上下文。 */
      function promptTarget(moduleName, row) {
        return {
          moduleName,
          kind: 'prompt',
          key: row.kind + ':' + row.rawName,
          label: typeof row.display === 'string' && row.display.length > 0 ? row.display : row.rawName,
        }
      }

      /**
       * 「模糊条目」：扫描不完整或端点取不到，最值得让模型读一遍源码的那几条。
       *
       * 判定只用快照里的既有事实（截断标志、动态注册名、`targetHint`），
       * 不在客户端另造一套「难度」评分。
       * @param {object} entry - 快照条目。
       * @returns {object[]} 可加入清单的条目。
       */
      function fuzzyTargetsOf(entry) {
        const out = []
        if (entry === undefined || typeof entry.moduleName !== 'string') return out
        const truncated = entry.scanCoverage?.truncated ?? {}
        const dynamic = entry.registrations?.dynamic ?? {}
        if (truncated.files === true || truncated.bytes === true || truncated.time === true
          || truncated.file === true || Object.keys(dynamic).length > 0) {
          out.push(pluginTarget(entry.moduleName))
        }
        for (const site of entry.registrations?.networkSites ?? []) {
          if (typeof site?.targetHint !== 'string') continue
          out.push(siteTarget({ ...site, moduleName: entry.moduleName }))
        }
        return out
      }

      /**
       * 首句投递：照抄模板应用链的做法——自己 retain 一次拿 binding，发完释放。
       *
       * 发送必须走 `binding.session.prompt()`：根 ctx 的 `conversation.send` 会抛
       * root-context 错误。
       * @param {object} runtimeCtx - 浏览器插件上下文。
       * @param {object} sessionsService - 宿主 sessions 服务。
       * @param {string} sessionId - 目标会话。
       * @param {string} text - 用户消息。
       * @returns {Promise<{sent: boolean, error: string | null}>} 投递结果。
       */
      async function deliverPrompt(runtimeCtx, sessionsService, sessionId, text) {
        let reference
        try {
          reference = sessionsService.retain?.(sessionId, { source: 'pluginConsole' })
          const binding = reference === undefined ? sessionsService.binding?.(sessionId) : await reference.ready
          if (binding === undefined) return { sent: false, error: '拿不到会话的 binding' }
          const result = await binding.session.prompt([{ type: 'text', text }], 'queue')
          if (result?.ok === true) return { sent: true, error: null }
          return { sent: false, error: result?.error?.message ?? '发送被拒绝' }
        } catch (error) {
          return { sent: false, error: error instanceof Error ? error.message : String(error) }
        } finally {
          reference?.release?.()
        }
      }

      /** 首次同意的浏览器本地状态键；值只可能是 granted / denied。 */
      const CONSENT_KEY = 'dsh-plugin-console:ai-consent:v1'

      /** 读同意状态；存储不可用时返回 null，按「尚未同意」处理。 */
      function readConsent() {
        try {
          const value = globalThis.localStorage?.getItem?.(CONSENT_KEY)
          return value === 'granted' || value === 'denied' ? value : null
        } catch {
          return null
        }
      }

      /** 写同意状态；写不进去时本次运行内仍然按已同意处理（调用方持有状态）。 */
      function writeConsent(value) {
        try {
          globalThis.localStorage?.setItem?.(CONSENT_KEY, value)
        } catch {
          // 浏览器禁用存储：只在内存里生效，不影响本次运行。
        }
      }

      /**
       * 底部清单与确认层的状态。
       *
       * 清单是页面级状态：不写存储、切标签不丢、刷新即空。条目失效由宿主在 `plan`
       * 时统一判定，客户端只负责把被拒的条目摆出来，让用户移除后重试。
       *
       * 逐条批注与首句定稿也活在这里：确认层只是它们的编辑器，重开弹窗不该丢掉
       * 已经写下的内容；批注按清单键存，条目被移除时批注留着（重新加入仍能看到），
       * 但只会发送当前仍在清单里的那几条。
       * @param {{max?: number, runtimeCtx?: object, insights?: object}} options - 条数上限、宿主上下文与结论读取状态。
       * @returns {object} 清单状态与动作。
       */
      function useInsightSelection({ max = MAX_TARGETS, runtimeCtx, insights } = {}) {
        const [mode, setMode] = useState(false)
        const [targets, setTargets] = useState([])
        // 清单键 → 批注正文；空批注不占位，`noteCount` 据此统计。
        const [notes, setNotes] = useState({})
        // 哪些条目展开了批注输入框：默认收起，点「添加批注」才展开，不占清单高度。
        const [openNotes, setOpenNotes] = useState(() => new Set())
        // 首句定稿：默认句还是自己写的那一条。正文为空时按「还没写完」拦住发起。
        const [firstPrompt, setFirstPromptState] = useState({ mode: 'default', text: '' })
        // 右下角固定入口的展开状态：入口本身在页面壳渲染，跨视图保持。
        const [dockOpen, setDockOpen] = useState(false)
        const [plan, setPlan] = useState({ status: 'idle', data: null, error: null })
        const [planOpen, setPlanOpen] = useState(false)
        const [notice, setNotice] = useState(null)
        const [startState, setStartState] = useState({ status: 'idle', error: null, sessionId: null })
        // 首次同意与「清空」的两步确认都只活在本页面：同意状态另存浏览器本地。
        const [consent, setConsentState] = useState(() => readConsent())
        const [clearArmed, setClearArmed] = useState(false)
        const ticket = useRef(0)
        const toggleDock = useCallback(() => setDockOpen((open) => !open), [])

        const has = useCallback((target) => (
          target !== undefined && target !== null && targets.some((row) => targetKeyOf(row) === targetKeyOf(target))
        ), [targets])

        const toggle = useCallback((target) => {
          if (target === undefined || target === null) return
          const key = targetKeyOf(target)
          if (targets.some((row) => targetKeyOf(row) === key)) {
            setTargets(targets.filter((row) => targetKeyOf(row) !== key))
            setNotice(null)
            return
          }
          if (targets.length >= max) {
            setNotice('清单最多 ' + max + ' 条，请先移除一些')
            return
          }
          setTargets([...targets, target])
          setNotice(null)
        }, [targets, max])

        const addMany = useCallback((list) => {
          if (!Array.isArray(list) || list.length === 0) return
          const next = [...targets]
          let full = false
          for (const target of list) {
            if (next.some((row) => targetKeyOf(row) === targetKeyOf(target))) continue
            if (next.length >= max) {
              full = true
              break
            }
            next.push(target)
          }
          if (next.length !== targets.length) setTargets(next)
          setNotice(full ? '清单最多 ' + max + ' 条，部分条目没有加入' : null)
        }, [targets, max])

        const remove = useCallback((target) => {
          setTargets(targets.filter((row) => targetKeyOf(row) !== targetKeyOf(target)))
        }, [targets])

        /** 一条条目的批注；没有写过时返回空串（输入框直接绑定它）。 */
        const noteOf = useCallback((target) => {
          if (target === undefined || target === null) return ''
          const note = notes[targetKeyOf(target)]
          return typeof note === 'string' ? note : ''
        }, [notes])

        /**
         * 改一条批注。空串等于删除：点开输入框又清空，不该留下一个「有批注」的标记。
         * 长度上限与宿主同一数字；`maxLength` 只是第一道，粘贴再被截一次也不会超。
         */
        const setNote = useCallback((target, text) => {
          if (target === undefined || target === null) return
          const key = targetKeyOf(target)
          const value = typeof text === 'string' ? text.slice(0, launch.MAX_NOTE) : ''
          setNotes((previous) => {
            const next = { ...previous }
            if (value.trim().length === 0) delete next[key]
            else next[key] = value
            return next
          })
        }, [])

        const noteCount = targets.reduce((count, target) => (noteOf(target).trim().length > 0 ? count + 1 : count), 0)

        /** 这条条目的批注框是否展开；编辑状态只活在本次页面。 */
        const noteOpenOf = useCallback((target) => (
          target === undefined || target === null ? false : openNotes.has(targetKeyOf(target))
        ), [openNotes])

        const toggleNote = useCallback((target) => {
          if (target === undefined || target === null) return
          const key = targetKeyOf(target)
          setOpenNotes((previous) => {
            const next = new Set(previous)
            if (next.has(key)) next.delete(key)
            else next.add(key)
            return next
          })
        }, [])

        const setFirstPrompt = useCallback((patch) => {
          setFirstPromptState((previous) => ({ ...previous, ...(patch ?? {}) }))
        }, [])

        const clear = useCallback(() => {
          setTargets([])
          setNotes({})
          setOpenNotes(new Set())
          setFirstPromptState({ mode: 'default', text: '' })
          setPlan({ status: 'idle', data: null, error: null })
          setPlanOpen(false)
          setNotice(null)
          setStartState({ status: 'idle', error: null, sessionId: null })
        }, [])

        /**
         * 解析一份给定的清单。
         *
         * 单独抽出来是因为弹窗里的「移除」要在**下一份**清单上立即重解析：等 React
         * 把 `targets` 更新完再调用会拿到旧列表，失效条目就清不掉。
         * 解析失败也不抛到页面上：确认层自己显示错误行。
         * @param {object[]} list - 要解析的清单。
         * @returns {Promise<void>} 解析完成。
         */
        const requestPlanOf = useCallback(async (list) => {
          if (!Array.isArray(list) || list.length === 0) return
          const mine = ++ticket.current
          setPlanOpen(true)
          setPlan({ status: 'loading', data: null, error: null })
          // 新一次解析先把上一次的发起结果清掉，否则确认层会挂着上一轮的错误。
          setStartState({ status: 'idle', error: null, sessionId: null })
          try {
            const data = await fetchJson(INSIGHTS_ROUTE, {
              method: 'POST',
              body: JSON.stringify({
                action: 'plan',
                targets: list.map(({ moduleName, kind, key }) => ({ moduleName, kind, key })),
              }),
            })
            if (mine !== ticket.current) return
            setPlan({ status: data?.ok === true ? 'ready' : 'rejected', data, error: null })
          } catch (error) {
            if (mine !== ticket.current) return
            setPlan({ status: 'error', data: null, error: error instanceof Error ? error.message : String(error) })
          }
        }, [fetchJson])

        /** 只看清单、不建会话。 */
        const requestPlan = useCallback(() => requestPlanOf(targets), [requestPlanOf, targets])

        /**
         * 确认层里就地移除一条，并按剩下的清单重新解析。
         *
         * 只能从弹窗里点：此时 `plan` 与清单是同一份口径，移除后必须立刻重算，
         * 不能让确认层继续显示已经被移除的条目。
         */
        const removeInPlan = useCallback((target) => {
          const key = targetKeyOf(target)
          const next = targets.filter((row) => targetKeyOf(row) !== key)
          setTargets(next)
          if (next.length === 0) {
            setPlan({ status: 'idle', data: null, error: null })
            setPlanOpen(false)
            return
          }
          void requestPlanOf(next)
        }, [targets, requestPlanOf])

        const closePlan = useCallback(() => {
          setPlanOpen(false)
          setClearArmed(false)
        }, [])

        /** 退出分析：清空清单、收起入口并结束选择模式；不留下「看起来还能发起」的状态。 */
        const exitAnalysis = useCallback(() => {
          clear()
          setMode(false)
          setDockOpen(false)
        }, [clear])

        /** 全局关闭：清掉同意并收起确认层；重新开启需要重新读一次提示。 */
        const denyConsent = useCallback(() => {
          writeConsent('denied')
          setConsentState('denied')
          setPlanOpen(false)
        }, [])

        const resetConsent = useCallback(() => {
          writeConsent('')
          setConsentState(null)
        }, [])

        /** 清空全部结论：第一次点只进入待确认，第二次才真的删。 */
        const clearAll = useCallback(() => {
          if (clearArmed !== true) {
            setClearArmed(true)
            return
          }
          setClearArmed(false)
          void insights?.clearAll?.()
        }, [clearArmed, insights])

        /**
         * 发起一次分析：建会话 → 宿主登记 run 与注册 section/工具 → 发首句 → 跳过去。
         *
         * 首句失败不回滚 run：会话已经建好、清单已经登记，标 `dispatch-failed` 后
         * 用户可以在确认层重试。
         * @param {object} planData - `plan` 的响应。
         * @returns {Promise<void>} 完成后更新 `startState`。
         */
        const startAnalysis = useCallback(async (planData) => {
          const sessionsService = runtimeCtx?.get?.('sessions')
          if (sessionsService === undefined) {
            setStartState({ status: 'error', error: '宿主没有 sessions 服务，无法新建会话', sessionId: null })
            return
          }
          // 确认层已经摆出源码外发说明；点「开始分析」本身即视为同意，写进浏览器本地。
          // 「关闭 AI 分析」仍能把入口重新关上，重新开启要先读一次提示。
          if (consent === 'denied') {
            setStartState({ status: 'error', error: 'AI 分析已关闭', sessionId: null })
            return
          }
          if (consent !== 'granted') {
            writeConsent('granted')
            setConsentState('granted')
          }
          setStartState({ status: 'running', error: null, sessionId: null })
          try {
            // 有默认工作区就建在里面：分析会话应当出现在用户日常看的分组里，
            // 而不是宿主给无归属会话留的「未分组」。
            const sessionId = await sessionsService.create(
              typeof planData?.workspace?.id === 'string' && planData.workspace.id.length > 0
                ? { workspaceId: planData.workspace.id }
                : {},
            )
            const runData = await fetchJson(INSIGHTS_ROUTE, {
              method: 'POST',
              body: JSON.stringify({
                action: 'run',
                selectionId: planData?.selectionId,
                sessionId,
                // 批注随发起提交：只有仍在清单里的条目会带上，空批注不占位。
                annotations: targets
                  .map((target) => ({
                    moduleName: target.moduleName,
                    kind: target.kind,
                    key: target.key,
                    note: noteOf(target).trim(),
                  }))
                  .filter((row) => row.note.length > 0),
              }),
            })
            if (runData?.ok !== true) {
              const reason = runData?.reason === 'selection-expired'
                ? '清单已过期，请返回重新选择'
                : runData?.reason === 'bad-annotations'
                  ? launch.annotationErrorText(runData.rejected)
                  : runData?.detail ?? runData?.reason ?? '发起失败'
              setStartState({ status: 'error', error: reason, sessionId })
              return
            }
            // 运行已经登记：立刻重读一次，让 AI 分析页的会话列表接上这次的「分析中」。
            void insights?.load?.({ force: true })
            const delivered = await deliverPrompt(
              runtimeCtx,
              sessionsService,
              sessionId,
              launch.firstMessageOf({ firstPrompt }),
            )
            if (delivered.sent !== true) {
              // 只上报「首句失败」：其它状态由工具写入推进，客户端不指定。
              try {
                await fetchJson(INSIGHTS_ROUTE, {
                  method: 'POST',
                  body: JSON.stringify({ action: 'run-status', runId: runData.runId, status: 'dispatch-failed' }),
                })
              } catch {
                // 状态没写上不影响用户重试；结论与会话都还在。
              }
              setStartState({ status: 'dispatch-failed', error: delivered.error ?? '首句没有发出去', sessionId })
              return
            }
            setStartState({ status: 'done', error: null, sessionId })
            setPlanOpen(false)
            setTargets([])
            // 批注与自定义首句属于这一次发起：成功后就该回到默认，下一次重新定稿。
            setNotes({})
            setFirstPromptState({ mode: 'default', text: '' })
            setMode(false)
            setNotice(null)
            runtimeCtx?.get?.('uiWorkspace')?.openSession?.(sessionId)
          } catch (error) {
            setStartState({
              status: 'error',
              error: error instanceof Error ? error.message : String(error),
              sessionId: null,
            })
          }
        }, [runtimeCtx, fetchJson, consent, insights, targets, notes, noteOf, firstPrompt])

        /** 行首勾选框：只在选择模式出现；点它不触发行的折叠。 */
        const box = useCallback((target) => {
          if (mode !== true || target === undefined || target === null) return null
          const checked = has(target)
          return h('input', {
            type: 'checkbox',
            className: 'ptPick',
            checked,
            title: checked ? '从分析清单移除' : '加入分析清单',
            'aria-label': '选择 ' + target.label + ' 参与 AI 分析',
            onClick: (event) => event.stopPropagation(),
            onChange: () => toggle(target),
          })
        }, [mode, has, toggle])

        /** 容器头的批量动作：同样只在选择模式出现。 */
        const button = useCallback((label, list) => {
          if (mode !== true || !Array.isArray(list) || list.length === 0) return null
          return h('button', {
            type: 'button',
            className: 'ptTextBtn',
            onClick: (event) => {
              event.preventDefault()
              event.stopPropagation()
              addMany(list)
            },
          }, label)
        }, [mode, addMany])

        const api = {
          mode,
          setMode,
          targets,
          toggle,
          has,
          addMany,
          remove,
          removeInPlan,
          notes,
          noteOf,
          setNote,
          noteCount,
          noteOpenOf,
          toggleNote,
          firstPrompt,
          setFirstPrompt,
          clear,
          exitAnalysis,
          plan,
          planOpen,
          requestPlan,
          closePlan,
          notice,
          max,
          box,
          button,
          startState,
          start: startAnalysis,
          consent,
          denyConsent,
          resetConsent,
          clearAll,
          clearArmed,
          dockOpen,
          toggleDock,
          storage: insights?.storage ?? null,
          pluginTarget,
          siteTarget,
          originTarget,
          promptTarget,
          fuzzy: fuzzyTargetsOf,
        }
        api.dock = () => selectionDock(api)
        // 定稿层在独立 chunk 里：批注与首句的编辑状态由它渲染、由这里持有。
        api.layer = (options) => launch.planLayer(api, { onStart: api.start, ...(options ?? {}) })
        return api
      }

      /**
       * 右下角固定入口：收起时只显示已选条数，展开后是完整分析清单。
       * 由页面壳渲染，所以切到能力面之后仍然在。
       */
      function selectionDock(selection) {
        if (selection === undefined) return null
        const targets = selection.targets
        if (selection.mode !== true && targets.length === 0) return null
        const open = selection.dockOpen === true
        const hasTargets = targets.length > 0
        // 批注只在放大的确认层里编辑；这里只报数量，让用户知道清单已经带上定稿内容。
        const noteOf = typeof selection.noteOf === 'function' ? selection.noteOf : () => ''
        const noteOfTarget = (target) => {
          const text = noteOf(target)
          return typeof text === 'string' ? text : ''
        }
        const noteCount = typeof selection.noteCount === 'number'
          ? selection.noteCount
          : targets.filter((target) => noteOfTarget(target).trim().length > 0).length
        const panel = h(
          'div',
          { className: 'ptInsightDockPanel', role: 'dialog', 'aria-label': 'AI 分析清单' },
          h('div', { className: 'ptGroupHead' },
            h('span', null, '分析清单'),
            h('span', { className: 'ptCount' }, targets.length + ' 条'),
            noteCount > 0
              ? h('span', {
                  className: 'ptMeta',
                  title: '批注会写进这次分析的任务说明；在「查看清单并开始分析」的弹窗里编辑',
                }, '已写批注 ' + noteCount + ' 条')
              : null,
            rowEnd(textButton('收起', selection.toggleDock, { title: '收起分析清单' }))),
          hasTargets
            ? h('ul', { className: 'ptList' }, targets.map((target) => h('li', {
                key: targetKeyOf(target), className: 'ptSurfaceRow',
              },
              h('span', { className: 'ptTag' }, insightScopeLabel(target.kind)),
              h('span', { className: 'ptName' }, h('code', null, String(target.label ?? target.key ?? ''))),
              h('span', { className: 'ptMeta' }, String(target.moduleName ?? '')),
              noteOfTarget(target).trim().length > 0
                ? h('span', { className: 'ptTag', title: noteOfTarget(target) }, '有批注')
                : null,
              rowEnd(textButton('移除', () => selection.remove(target), { title: '从分析清单移除' })))))
            : h('p', { className: 'ptHint', style: { margin: '8px 0 0' } },
                selection.mode === true ? '暂未选择所需分析的条目' : '还没有选条目。'),
          h('div', { className: 'ptInsightDockActions' },
            hasTargets ? textButton('查看清单并开始分析', selection.requestPlan, { title: '确认源码外发提示后新建分析会话' }) : null,
            hasTargets ? textButton('清空清单', selection.clear, { title: '只清空这次选择，不影响已产出的结论' }) : null,
            selection.mode === true ? textButton('退出分析', selection.exitAnalysis, { title: '清空并退出 AI 分析' }) : null,
            selection.notice === null || selection.notice === undefined ? null
              : h('span', { className: 'ptHint', style: { margin: 0 } }, selection.notice)),
        )
        return h(
          'div',
          { className: 'ptInsightDock' },
          open ? panel : null,
          h('button', {
            type: 'button',
            className: 'ptInsightDockEntry',
            'aria-expanded': open,
            title: open ? '收起分析清单' : '查看已选条目',
            onClick: selection.toggleDock,
          },
          h('span', null, 'AI 分析'),
          h('span', { className: 'ptCount' }, '已选 ' + targets.length + ' 条'),
          h('span', { className: 'ptInsightDockCaret', 'aria-hidden': 'true' }, open ? '▾' : '▴')),
        )
      }

      return { useInsights, useInsightSelection, tag, block, claimOf, timeText, selectionDock, findingStatus }
    }
  },
})
