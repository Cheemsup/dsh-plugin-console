/**
 * 「AI 分析」页：选择入口、分析会话与每次会话产出的条目。
 *
 * 条目本身在插件能力面勾选（那里才有源码事实与归属）。已选清单与确认层由
 * 页面壳渲染成固定入口，用户切到能力面之后仍能查看、移除并确认；这一页负责
 * 「去选择」这一步、历次分析会话的登记，以及**每个会话写下了什么结论**。
 *
 * 结论按会话（run）收进可折叠容器，条目再从 `vc.insight.items` 现读：每条都能
 * 展开读正文、跳到它现在实际所在的位置、或单独删除。挂不回当前扫描的三档
 * （行号漂了 / 可能过期 / 条目不存在）另在页首汇总成「失效的结论」块：它们散落
 * 在几十个会话里就等于看不见，插件被移除后更是只剩存储。汇总块只读当前值，
 * 提供单条删除与带确认的「删除全部失效」，不把任何条目从会话里藏起来。
 *
 * 结论的读取仍由 `client.ai-note.js` 提供（`vc.insight`），这里只消费
 * `runs / items / deleteTarget / deleteTargets / status / armWithdraw / confirmWithdraw`，
 * 不另发请求。单条删除留在条目上；整批撤回只在分析会话容器上发起，并先经过确认层。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.insight-page.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.insight-page.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    /** 条目的展示排序：与能力面的段序无关，这里只按「行 → 组 → 提示词 → 插件」。 */
    const SCOPE_RANK = { site: 0, patch: 1, route: 2, origin: 3, prompt: 4, plugin: 5 }

    /** 失效条目的排列顺序：最需要清理的（挂不回去）在前。 */
    const INVALID_RANK = { orphan: 0, stale: 1, shifted: 2 }

    /** 提示词条目内部的注册种类；会话清单里不带这一层，条目标题要自己说明。 */
    const PROMPT_KIND_LABEL = { section: '提示词段', context: '运行时上下文', variable: '变量' }

    return function create(deps) {
      const {
        textButton, rowEnd, formatAge, insightRunStatus, insightScopeLabel,
        entryForOwner, setDetailsOpen, foldNodes,
      } = deps

      /** 一次分析的标题：插件与条目数。首句是固定的一句请求，标题只属于管理页。 */
      function runTitle(run) {
        const modules = Array.isArray(run?.modules) ? run.modules : []
        const who = modules.length === 0
          ? '选定条目'
          : modules.length === 1 ? modules[0] : modules.length + ' 个插件'
        const count = typeof run?.itemCount === 'number' ? run.itemCount : 0
        return 'AI 分析 · ' + who + ' · ' + count + ' 项'
      }

      /** 会话标题：宿主快照里查得到才显示，查不到时不编一个名字。 */
      function sessionTitleOf(vc, run) {
        const session = vc?.allSessions?.get?.(run?.sessionId)
        return typeof session?.title === 'string' ? session.title : ''
      }

      /**
       * 条目在行内可读的名字；会话清单里只有锚点，没有页面上的展示名。
       * @param {object} row - 已解析的结论行。
       * @returns {string} 展示文本。
       */
      function entryText(row) {
        const anchor = row?.finding?.anchor ?? {}
        if (row?.scope === 'plugin') {
          return typeof row?.moduleName === 'string' && row.moduleName.length > 0 ? row.moduleName : '整个插件'
        }
        if (row?.scope === 'site') {
          const address = Number.isInteger(anchor.line) && typeof anchor.file === 'string'
            ? anchor.file + ':' + anchor.line
            : (typeof anchor.file === 'string' ? anchor.file : '')
          return [address, typeof anchor.label === 'string' ? anchor.label : '']
            .filter((part) => part.length > 0)
            .join(' ')
        }
        if (row?.scope === 'patch') {
          const address = Number.isInteger(anchor.line) && typeof anchor.file === 'string'
            ? anchor.file + ':' + anchor.line
            : (typeof anchor.file === 'string' ? anchor.file : '')
          return [address, typeof anchor.name === 'string' ? '改写 ' + anchor.name : '']
            .filter((part) => part.length > 0)
            .join(' ')
        }
        if (row?.scope === 'route') return typeof anchor.path === 'string' ? anchor.path : ''
        if (row?.scope === 'origin') return typeof anchor.origin === 'string' ? anchor.origin : ''
        if (row?.scope === 'prompt') {
          const kind = PROMPT_KIND_LABEL[anchor.kind] ?? ''
          return [kind, typeof anchor.name === 'string' ? anchor.name : '']
            .filter((part) => part.length > 0)
            .join(': ')
        }
        return typeof row?.key === 'string' ? row.key : ''
      }

      /**
       * 条幅上的身份行：层级 + 名字 + 模块名。
       *
       * 这里没有承载结论的插件行可借位置，所以条幅本身必须回答「这是哪个条目」。
       * @param {object} row - 已解析的结论行。
       * @returns {object} React 节点。
       */
      function entryLabel(row) {
        const text = entryText(row)
        const scope = insightScopeLabel(row?.scope)
        return h(
          'span',
          { className: 'ptName' },
          h('code', null, scope + ' · ' + (text.length > 0 ? text : '（条目身份缺失）')),
          row?.scope === 'plugin'
            ? null
            : h('span', { className: 'ptModule', style: { marginLeft: '6px' } }, String(row?.moduleName ?? '')),
        )
      }

      /** 模块名 → 能力面 / 插件页使用的 Loader 行 id；查不到时用模块名兜底。 */
      function rowIdOf(vc, moduleName) {
        const entry = typeof entryForOwner === 'function' ? entryForOwner(vc?.snapshot, moduleName) : undefined
        return typeof entry?.rowId === 'string' && entry.rowId.length > 0 ? entry.rowId : moduleName
      }

      /**
       * 条目的「去实际位置查看」动作。
       *
       * `orphan` 表示当前扫描里已经找不到这个条目，不给一个点了只会落到空页面上的
       * 按钮；`shifted / stale` 仍能定位到同一个条目现在的位置，所以照常提供。
       * @param {object} vc - 视图上下文。
       * @param {object} row - 已解析的结论行。
       * @returns {{run: Function, title: string} | undefined} 动作与悬停说明。
       */
      function jumpOf(vc, row) {
        if (row?.status === 'orphan') return undefined
        const moduleName = typeof row?.moduleName === 'string' && row.moduleName.length > 0
          ? row.moduleName
          : row?.finding?.anchor?.moduleName
        if (typeof moduleName !== 'string' || moduleName.length === 0) return undefined
        const anchor = row?.finding?.anchor ?? {}
        if (row?.scope === 'plugin') {
          if (typeof vc.gotoPlugin !== 'function') return undefined
          return { run: () => vc.gotoPlugin(moduleName), title: '在插件页展开这个插件' }
        }
        if (typeof vc.gotoSurface !== 'function') return undefined
        const owner = rowIdOf(vc, moduleName)
        if (row?.scope === 'site') {
          const file = typeof anchor.file === 'string' ? anchor.file : ''
          // 行号漂过时按「文件 + 调用名」定位：旧行号留在清单里只是证据，不再是落点。
          const address = row.status === 'shifted' || !Number.isInteger(anchor.line)
            ? file
            : file + ':' + anchor.line
          const query = [address, typeof anchor.label === 'string' ? anchor.label : '']
            .filter((part) => part.length > 0).join(' ')
          return {
            run: () => vc.gotoSurface('network', { owner, ...(query.length > 0 ? { query } : {}) }),
            title: '在插件能力面 · 网络段按文件与调用名定位这个调用点',
          }
        }
        if (row?.scope === 'patch') {
          const file = typeof anchor.file === 'string' ? anchor.file : ''
          // 行号漂过时按「文件 + 改写目标」定位：旧行号只是证据，不再是落点。
          const address = row.status === 'shifted' || !Number.isInteger(anchor.line)
            ? file
            : file + ':' + anchor.line
          const query = [address, typeof anchor.name === 'string' ? anchor.name : '']
            .filter((part) => part.length > 0).join(' ')
          return {
            run: () => vc.gotoSurface('network', { owner, ...(query.length > 0 ? { query } : {}) }),
            title: '在插件能力面 · 网络段按文件与改写目标定位这个全局改写',
          }
        }
        if (row?.scope === 'route') {
          const path = typeof anchor.path === 'string' ? anchor.path : ''
          return {
            run: () => vc.gotoSurface('network', { owner, ...(path.length > 0 ? { query: path } : {}) }),
            title: '在插件能力面 · 网络段定位这条入站路由',
          }
        }
        if (row?.scope === 'origin') {
          const origin = typeof anchor.origin === 'string' ? anchor.origin : ''
          return {
            run: () => vc.gotoSurface('network', { owner, ...(origin.length > 0 ? { query: origin } : {}) }),
            title: '在插件能力面 · 网络段定位这个端点组',
          }
        }
        if (row?.scope === 'prompt') {
          const name = typeof anchor.name === 'string' ? anchor.name : ''
          return {
            run: () => vc.gotoSurface('prompts', { owner, ...(name.length > 0 ? { name } : {}) }),
            title: '在插件能力面 · 上下文注入段定位这个条目',
          }
        }
        return undefined
      }

      /**
       * 一个会话的当前结论，按模块与层级排序后交给条目条幅。
       * @param {object | undefined} insight - 结论读取状态。
       * @param {string} runId - 运行 id。
       * @returns {object[]} 结论行。
       */
      function entriesOfRun(insight, runId) {
        const rows = (Array.isArray(insight?.items) ? insight.items : []).filter(
          (row) => typeof runId === 'string' && row?.finding?.runId === runId,
        )
        rows.sort((left, right) => String(left?.moduleName ?? '').localeCompare(String(right?.moduleName ?? ''))
          || (SCOPE_RANK[left?.scope] ?? 9) - (SCOPE_RANK[right?.scope] ?? 9)
          || entryText(left).localeCompare(entryText(right)))
        return rows
      }

      /**
       * 一个会话写下的旧版本：同一 `targetKey` 已被更新修订覆盖的记录。
       * 排序由宿主给出（模块 → 层级 → 目标 → 修订号），这里只按运行归属过滤。
       * @param {object | undefined} insight - 结论读取状态。
       * @param {string} runId - 运行 id。
       * @returns {object[]} 历史结论行。
       */
      function historyOfRun(insight, runId) {
        return (Array.isArray(insight?.history) ? insight.history : []).filter(
          (row) => typeof runId === 'string' && row?.finding?.runId === runId,
        )
      }

      /**
       * 页面要渲染的会话组。
       *
       * 登记列表通常已经覆盖全部 run；若某条结论的 runId 不在登记里（登记按会话过滤
       * 过，或旧数据缺会话号），补一个只含结论的分组，避免「有结论但页面上没有容器」。
       * @param {object | undefined} insight - 结论读取状态。
       * @returns {{run: object, rows: object[], older: object[]}[]} 会话组。
       */
      function runGroupsOf(insight) {
        const runs = Array.isArray(insight?.runs) ? insight.runs : []
        const known = new Set(runs.map((run) => run?.id).filter((id) => typeof id === 'string'))
        const groups = runs.map((run) => ({
          run,
          rows: entriesOfRun(insight, run?.id),
          older: historyOfRun(insight, run?.id),
        }))
        const extra = new Map()
        // 旧版本也可能来自一个不在登记里的运行：它同样需要一个容器。
        const all = [
          ...(Array.isArray(insight?.items) ? insight.items : []),
          ...(Array.isArray(insight?.history) ? insight.history : []),
        ]
        for (const row of all) {
          const runId = row?.finding?.runId
          if (typeof runId !== 'string' || runId.length === 0 || known.has(runId)) continue
          known.add(runId)
          const at = typeof row?.finding?.createdAt === 'number' ? row.finding.createdAt : undefined
          extra.set(runId, {
            id: runId,
            sessionId: '',
            modules: [],
            savedCount: 0,
            status: 'unknown',
            ...(at === undefined ? {} : { updatedAt: at }),
          })
        }
        for (const [runId, run] of extra) {
          const rows = entriesOfRun(insight, runId)
          const older = historyOfRun(insight, runId)
          groups.push({
            run: {
              ...run,
              modules: [...new Set([...rows, ...older]
                .map((row) => row?.moduleName)
                .filter((name) => typeof name === 'string'))],
              itemCount: rows.length,
            },
            rows,
            older,
          })
        }
        return groups
      }

      /**
       * 「挂不回当前扫描」与「可能已过期」必须分开计数。
       *
       * `stale` 的条目还在、行还在（按锚点仍能挂上），只是包版本或源码内容变过；
       * 把它算进「无法正确挂载」会让插件每次改动代码都显示成一片挂不上的结论。
       * @param {object[]} rows - 一次分析的当前结论。
       * @returns {{detached: number, stale: number}} 挂不上与可能过期的条数。
       */
      function attachCountsOf(rows) {
        let detached = 0
        let stale = 0
        for (const row of rows) {
          if (row?.status === 'shifted' || row?.status === 'orphan') detached++
          else if (row?.status === 'stale') stale++
        }
        return { detached, stale }
      }

      /**
       * 当前结论里挂不回扫描结果的条目（失效的结论）。
       *
       * 只取当前值：旧版本属于同一个目标，删除当前值会连同历史一起删掉，单列一遍
       * 只会让同一件事出现两次。宿主已经按当前快照算好四档，这里不再重新判定。
       * @param {object | undefined} insight - 结论读取状态。
       * @returns {object[]} 失效行。
       */
      function invalidRowsOf(insight) {
        const rows = (Array.isArray(insight?.items) ? insight.items : [])
          .filter((row) => typeof row?.status === 'string' && row.status !== 'attached')
        rows.sort((left, right) => (INVALID_RANK[left.status] ?? 9) - (INVALID_RANK[right.status] ?? 9)
          || String(left?.moduleName ?? '').localeCompare(String(right?.moduleName ?? ''))
          || entryText(left).localeCompare(entryText(right)))
        return rows
      }

      /**
       * 「失效的结论」管理区块。
       *
       * 失效结论散落在各个分析会话容器里，同一个插件被移除后可能会有十几条只剩
       * 存储、页面上再也见不到——这正是需要集中一处管理的原因。区块只是**汇总**
       * 已存在的当前值，不隐藏、不搬移任何条目；单条删除仍在条幅上，批量删除走
       * 页面级的确认层（见 `invalidDeleteLayer`）。
       * @param {object} vc - 视图上下文。
       * @param {object[]} rows - 失效行。
       * @returns {object | null} React 节点。
       */
      function invalidSection(vc, rows) {
        if (rows.length === 0) return null
        const insight = vc.insight ?? {}
        // 状态文案只在 `client.ai-note.js` 定义一份，这里经 vc 取用，不另抄。
        const statusOf = typeof insight.findingStatus === 'function'
          ? insight.findingStatus
          : () => ['状态未知', 'warn', '']
        const counts = new Map()
        for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
        const keys = [...new Set(rows
          .map((row) => row?.finding?.targetKey)
          .filter((key) => typeof key === 'string' && key.length > 0))]
        return h(
          'details',
          { key: 'insight-invalid', className: 'ptSectionFold', open: true },
          h(
            'summary',
            { className: 'ptSectionHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            h('span', {
              className: 'ptSectionTitle',
              title: '这些结论与当前扫描对不上：行号漂移、插件代码或版本变化，或条目已经不存在；'
                + '结论仍留在原来的分析会话里，这里只集中列出，方便读取与清理',
            }, '失效的结论'),
            h('span', { className: 'ptCount' }, rows.length + ' 条'),
            ...[...counts].map(([status, count]) => h('span', {
              key: 'invalid-count-' + status,
              className: 'ptTag',
              'data-tone': 'warn',
              title: statusOf(status)[0],
            }, statusOf(status)[2] + ' ' + count)),
            h(
              'span',
              { className: 'ptActions', onClick: (event) => event.stopPropagation() },
              typeof insight.armInvalidDelete === 'function' && keys.length > 0
                ? textButton('删除全部失效', () => insight.armInvalidDelete(keys), {
                  title: '删除这些目标的全部结论版本（含已被覆盖的旧版本）；会先要求确认',
                  tone: 'danger',
                })
                : null,
            ),
          ),
          h(
            'div',
            { className: 'ptSectionBody' },
            h('p', { className: 'ptHint', style: { margin: '0 0 6px' } },
              '条目已不存在的结论无法在插件能力面或插件页里定位，只能在这里读取与删除。'),
            rows.map((row) => {
              const jump = jumpOf(vc, row)
              return insight.block?.(row, {
                key: row?.finding?.id ?? row?.key,
                label: entryLabel(row),
                ...(jump === undefined ? {} : { onOpen: jump.run, openTitle: jump.title }),
                ...(typeof insight.deleteTarget === 'function' ? { deleteTarget: insight.deleteTarget } : {}),
              }) ?? null
            }),
          ),
        )
      }

      /**
       * 「删除全部失效」的确认层：整批删除必须先把作用域说清楚。
       * @param {object | undefined} insight - 结论读取状态。
       * @returns {object | null} React 节点。
       */
      function invalidDeleteLayer(insight) {
        const pending = insight?.pendingInvalidDelete
        if (pending === null || pending === undefined) return null
        const count = Array.isArray(pending.targetKeys) ? pending.targetKeys.length : 0
        return h(
          'div',
          { className: 'ptModalOverlay', onClick: insight.cancelInvalidDelete },
          h(
            'div',
            {
              className: 'ptModal',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '确认删除失效结论',
              onClick: (event) => event.stopPropagation(),
            },
            h('p', { className: 'ptModalTitle' }, '删除 ' + count + ' 条失效结论？'),
            h(
              'p',
              { className: 'ptHint', style: { margin: 0 } },
              '会按目标删除它们的全部结论版本（含已被覆盖的旧版本），不可撤销。'
                + '插件、分析会话与其余结论不受影响。',
            ),
            h(
              'div',
              { className: 'ptModalActions' },
              textButton('取消', insight.cancelInvalidDelete),
              h('button', {
                type: 'button',
                className: 'ptBtn',
                'data-tone': 'danger',
                onClick: () => void insight.confirmInvalidDelete?.(),
              }, '删除全部失效'),
            ),
          ),
        )
      }

      /** summary 里的按钮：拦下默认激活，否则点「打开会话」会顺带开合容器。 */
      function stopClick(run) {
        return (event) => {
          event.preventDefault()
          event.stopPropagation()
          run()
        }
      }

      /**
       * 没有任何条目的会话不再生成折叠容器：只留一行会话标题与「打开会话」。
       *
       * 没有结论可读时，状态、计数与撤回都没有意义；会话本身仍能从这一行进入。
       * @param {object} vc - 视图上下文。
       * @param {{run: object}} group - 空会话。
       * @returns {object} React 节点。
       */
      function emptyRunRow(vc, group) {
        const run = group.run
        const open = typeof vc.openInsightSession === 'function' ? vc.openInsightSession : undefined
        const title = sessionTitleOf(vc, run) || runTitle(run)
        return h(
          'div',
          { key: run?.id ?? title, className: 'ptSurfaceRow' },
          h('span', { className: 'ptName' }, title),
          rowEnd(
            open !== undefined && typeof run?.sessionId === 'string' && run.sessionId.length > 0
              ? textButton('打开会话', () => open(run.sessionId), { title: '在宿主里打开这次分析会话' })
              : null,
          ),
        )
      }

      /**
       * 分析会话容器：标题行 + 可折叠的条目列表。
       * @param {object} vc - 视图上下文。
       * @param {{run: object, rows: object[], older: object[]}} group - 会话与它的结论。
       * @returns {object} React 节点。
       */
      function runContainer(vc, group) {
        const { run, rows, older } = group
        const insight = vc.insight ?? {}
        const [label, tone] = insightRunStatus(run?.status)
        const at = typeof run?.updatedAt === 'number'
          ? run.updatedAt
          : (typeof run?.createdAt === 'number' ? run.createdAt : undefined)
        const open = typeof vc.openInsightSession === 'function' ? vc.openInsightSession : undefined
        const title = runTitle(run)
        const sessionTitle = sessionTitleOf(vc, run)
        const { detached, stale } = attachCountsOf(rows)
        const itemCount = typeof run?.itemCount === 'number' ? run.itemCount : rows.length
        return h(
          'details',
          { key: run?.id ?? title, className: 'ptOwnerGroup ptInsightRun', open: true },
          h(
            'summary',
            {
              className: 'ptOwnerHead ptInsightRunHead',
              title: '展开 / 收起这次分析写下的条目',
            },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            h('span', { className: 'ptName' }, sessionTitle.length > 0 ? sessionTitle : title),
            sessionTitle.length > 0 && sessionTitle !== title
              ? h('span', { className: 'ptMeta' }, title)
              : null,
            h('span', { className: 'ptTag', 'data-tone': tone.length > 0 ? tone : undefined }, label),
            h('span', { className: 'ptCount' }, '结论 ' + rows.length + '/' + itemCount),
            detached > 0
              ? h('span', {
                  className: 'ptTag',
                  'data-tone': 'warn',
                  title: '行号漂移或条目已经不存在：这些结论在当前扫描里找不到落点',
                }, '无法正确挂载 ' + detached + ' 条')
              : null,
            stale > 0
              ? h('span', {
                  className: 'ptTag',
                  'data-tone': 'warn',
                  title: '包版本或扫描到的源码变过：结论仍挂在条目上，但可能需要重新分析',
                }, '可能已过期 ' + stale + ' 条')
              : null,
            rowEnd(
              at === undefined
                ? null
                : h('span', { className: 'ptMeta', title: '最近一次状态变化的时间' }, formatAge(at)),
              open !== undefined && typeof run?.sessionId === 'string' && run.sessionId.length > 0
                ? textButton('打开会话', stopClick(() => open(run.sessionId)), { title: '在宿主里打开这次分析会话' })
                : null,
              typeof insight.deleteRun === 'function' && typeof run?.id === 'string'
                && run?.status !== 'retracted'
                ? textButton('撤回这次分析', stopClick(() => insight.armWithdraw?.(run)), {
                  title: '删除这次运行写下的全部结论；会话本身仍归宿主管理',
                  tone: 'danger',
                })
                : null,
            ),
          ),
          h(
            'div',
            { className: 'ptInsightRunBody' },
            rows.length === 0
              ? h('p', { className: 'ptHint', style: { margin: '0 0 6px' } },
                '这次分析没有当前结论；以下条目已被后续版本覆盖。')
              : rows.map((row) => {
                const jump = jumpOf(vc, row)
                return insight.block?.(row, {
                  // 当前值与旧版本可能共用同一个 targetKey，key 必须用记录 id。
                  key: row?.finding?.id ?? row?.key,
                  label: entryLabel(row),
                  ...(jump === undefined ? {} : { onOpen: jump.run, openTitle: jump.title }),
                  ...(typeof insight.deleteTarget === 'function' ? { deleteTarget: insight.deleteTarget } : {}),
                }) ?? null
              }),
            // 旧版本只保留「读」：跳转指向的是同一目标现在的位置，删除会连带删掉
            // 当前值，两者放在一条历史记录上都容易误导。
            older.map((row) => insight.block?.(row, {
              key: row?.finding?.id ?? ('old:' + row?.key),
              label: entryLabel(row),
              superseded: true,
              version: row?.finding?.revision,
            }) ?? null),
          ),
        )
      }

      /**
       * 页面底部的选择入口：点它进入选择模式并跳到能力面。
       * 已选清单不在这里，固定入口（`vc.insightSelection.dock()`）负责展示。
       * @param {object} vc - 视图上下文。
       * @returns {object | null} React 节点。
       */
      function selectionEntry(vc) {
        const selection = vc.insightSelection
        if (selection === undefined) return null
        const goPick = () => {
          if (typeof selection.setMode === 'function') selection.setMode(true)
          vc.setView?.('surface')
        }
        return h(
          'div',
          { className: 'ptInsightEntry' },
          h('button', {
            type: 'button',
            className: 'ptBtnLarge',
            'data-tone': 'primary',
            onClick: goPick,
          }, '开始进行AI分析'),
        )
      }

      /**
       * 分析会话：运行登记、状态、结论数与按会话分组的条目。
       *
       * 分析会话由控制台创建，通常不落在工作区里；这里按 `runs` 单独列出，
       * 用户不必在会话页里猜哪一条是分析会话。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function runsSection(vc) {
        const insight = vc.insight
        const groups = runGroupsOf(insight)
        const status = insight?.status
        const selection = vc.insightSelection
        return h(
          'details',
          { key: 'insight-runs', className: 'ptSectionFold', open: true },
          h(
            'summary',
            { className: 'ptSectionHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            h('span', {
              className: 'ptSectionTitle',
              title: '每次分析一个会话；展开容器看它写下的当前结论与被覆盖的旧版本',
            }, '分析会话'),
            h('span', { className: 'ptCount' }, groups.length + ' 个'),
            // 动作放在 summary 里会连带开关这一节，所以整组截断冒泡。
            h(
              'span',
              { className: 'ptActions', onClick: (event) => event.stopPropagation() },
              // 批量动作只作用于会话容器，不动条目自身的折叠状态：与工具 / 注入页一致。
              groups.length === 0
                ? null
                : textButton('折叠全部', () => setDetailsOpen(foldNodes('.ptBody details.ptInsightRun'), false), {
                  title: '收起所有分析会话',
                }),
              groups.length === 0
                ? null
                : textButton('展开全部', () => setDetailsOpen(foldNodes('.ptBody details.ptInsightRun'), true), {
                  title: '展开所有分析会话',
                }),
              typeof insight?.load === 'function'
                ? textButton('刷新', () => void insight.load({ force: true }), { title: '绕过 30 秒新鲜期重读运行登记与结论' })
                : null,
              typeof selection?.clearAll === 'function'
                ? textButton(
                    selection.clearArmed === true ? '再次点击确认清空' : '清空全部数据',
                    selection.clearAll,
                    { title: '删除本机全部 AI 分析结论与运行登记', tone: 'danger' },
                  )
                : null,
            ),
          ),
          h(
            'div',
            { className: 'ptSectionBody' },
            insight?.storage === 'memory'
              ? h('p', { className: 'ptHint' }, '存储不可用：结论只在本次运行内有效。')
              : null,
            status === 'error'
              ? h(
                  'p',
                  { className: 'ptHint', style: { color: 'var(--pt-warn)' } },
                  '分析登记读取失败：' + (insight?.error ?? '未知原因') + '。可以重试读取。',
                )
              : groups.length === 0
                ? h(
                    'p',
                    { className: 'ptHint' },
                    status === 'loading' || status === 'idle'
                      ? '正在读取分析登记…'
                      : '还没有分析会话。选好条目后点「查看清单并开始分析」发起一次。',
                  )
                : h('div', { className: 'ptInsightRuns' }, groups.map((group) => (
                    group.rows.length === 0 && group.older.length === 0
                      ? emptyRunRow(vc, group)
                      : runContainer(vc, group)
                  ))),
          ),
        )
      }

      /**
       * 「撤回这次分析」的确认层：整批动作必须先说清作用域。
       * @param {object | undefined} insight - 结论读取状态。
       * @returns {object | null} React 节点。
       */
      function withdrawLayer(insight) {
        const run = insight?.pendingWithdraw
        if (run === null || run === undefined) return null
        const modules = Array.isArray(run.modules) ? run.modules : []
        return h(
          'div',
          { className: 'ptModalOverlay', onClick: insight.cancelWithdraw },
          h(
            'div',
            {
              className: 'ptModal',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '确认撤回这次分析',
              onClick: (event) => event.stopPropagation(),
            },
            h('p', { className: 'ptModalTitle' }, '撤回这次分析？'),
            h(
              'p',
              { className: 'ptHint', style: { margin: 0 } },
              '将删除这次分析写下的 ' + (run.savedCount ?? 0) + ' 条结论（清单共 '
                + (run.itemCount ?? 0) + ' 项' + (modules.length > 0 ? '，涉及 ' + modules.length + ' 个插件' : '')
                + '）。分析会话不会被删除，但撤回后它不能再写回结论。',
            ),
            modules.length > 0
              ? h('p', { className: 'ptHint', style: { margin: 0 } }, '插件：' + modules.join('、'))
              : null,
            h(
              'div',
              { className: 'ptModalActions' },
              textButton('取消', insight.cancelWithdraw),
              h('button', {
                type: 'button',
                className: 'ptBtn',
                'data-tone': 'danger',
                onClick: () => void insight.confirmWithdraw?.(),
              }, '撤回这次分析'),
            ),
          ),
        )
      }

      /**
       * AI 分析页正文：选择入口、会话条目与撤回确认层。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderInsightPage(vc) {
        return h(
          'div',
          null,
          // 失效结论单列一块、放在会话之前：它们是维护入口，藏在上百条会话里就等于没有。
          invalidSection(vc, invalidRowsOf(vc.insight)),
          runsSection(vc),
          selectionEntry(vc),
          // 发起前确认层挂在页面壳（任何视图都能弹出）；两个删除确认层只属于这一页。
          invalidDeleteLayer(vc.insight),
          withdrawLayer(vc.insight),
        )
      }

      return { renderInsightPage }
    }
  },
})
