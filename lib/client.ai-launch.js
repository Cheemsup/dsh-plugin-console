/**
 * AI 分析的发起前定稿层：逐条批注与首句选择。
 *
 * 从 `client.ai-note.js` 拆出来的原因有两个：那里已经贴着行数上限；批注与首句是
 * 「发起前的一次性定稿」，生命周期只到确认层关闭，和清单 / 结论读取不是同一类状态。
 *
 * 三条口径都在这里定义，宿主与页面壳都从这里取，不各写一套：
 * - 清单去重键 `targetKeyOf`（`run` 请求里的批注身份用同一组字段）；
 * - 默认首句 `ANALYSIS_PROMPT`；
 * - 单条批注长度上限 `MAX_NOTE`（与宿主 `MAX_NOTE_LENGTH` 同一个数字）。
 *
 * 批注只进会话级任务说明（`host/insight-prompt.js`），不拼进首句：首句是聊天记录
 * 里的一行，批注属于「这一条到底想问什么」，写进说明才不会随会话记录散掉。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.ai-launch.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.ai-launch.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    /**
     * 默认首句：一句固定请求，不随清单变化。
     *
     * 条目、锚点与规则都在会话级 section 里；首句只负责启动这次会话，写进插件名 /
     * 条目数只会和标题重复，还会被会话记录原样留成另一份「清单」。
     */
    const ANALYSIS_PROMPT = '帮助分析我选定的各个条目，分别给出各自的结论'

    /** 单条批注的长度上限，与宿主 `MAX_NOTE_LENGTH` 保持一致。 */
    const MAX_NOTE = 500

    /**
     * 清单内部的去重键，也是 `run` 请求里批注的身份。
     *
     * 只用于清单增删与批注归位，不参与结论身份——结论身份是 `anchorKeyOf`
     * （`client.anchor.js`，与宿主同一串）。宿主用同一组字段换算出规范锚点。
     */
    function targetKeyOf(target) {
      return target.kind + '|' + target.moduleName + '|' + target.key
    }

    /** 清单解析的拒绝原因；未列出的原因原样显示。 */
    const REASON_LABEL = {
      'bad-request': '格式不对',
      'unknown-module': '插件不在当前快照',
      'unknown-item': '条目已不存在',
      'too-many': '超过清单上限',
    }

    /** 批注被拒的原因：与清单失效分开说，用户才能判断该移除条目还是改短批注。 */
    const NOTE_REASON_LABEL = {
      'bad-request': '批注格式不对',
      'unknown-target': '条目不在这次清单里',
      'note-too-long': '批注超过 ' + MAX_NOTE + ' 字',
    }

    /**
     * 首句定稿：自定义有内容就用它，否则退回默认句。
     * @param {object} selection - 清单状态。
     * @returns {string} 要发给会话的那一句。
     */
    function firstMessageOf(selection) {
      const text = typeof selection?.firstPrompt?.text === 'string' ? selection.firstPrompt.text.trim() : ''
      return selection?.firstPrompt?.mode === 'custom' && text.length > 0 ? text : ANALYSIS_PROMPT
    }

    /**
     * 自定义首句被选中但还空着。
     *
     * 这种情况下不悄悄换回默认句：用户明确选了「自己写一条」，空着就说明还没写完，
     * 开始按钮应当停住并说明原因。
     * @param {object} selection - 清单状态。
     * @returns {boolean} 是否为空。
     */
    function customFirstEmpty(selection) {
      if (selection?.firstPrompt?.mode !== 'custom') return false
      const text = typeof selection.firstPrompt.text === 'string' ? selection.firstPrompt.text.trim() : ''
      return text.length === 0
    }

    /**
     * 宿主拒绝批注时的可读说法。
     * @param {object[] | undefined} rejected - `run` 返回的 `rejected`。
     * @returns {string} 一句能直接放进错误行的话。
     */
    function annotationErrorText(rejected) {
      const row = Array.isArray(rejected) ? rejected[0] : undefined
      const reason = NOTE_REASON_LABEL[row?.reason] ?? '批注没有提交成功'
      return reason + '；请返回修改后重试'
    }

    return function create(deps) {
      const { insightScopeLabel, rowEnd, textButton } = deps.shared

      /**
       * 发起前的定稿层：宽弹窗里逐条写批注、选首句，失效条目就地移除。
       *
       * 读取范围、模型、会话分组仍是分析会话内部的事实，不摆进来；这里只放用户
       * 必须自己定稿的三件事：分析哪几条、每条想问什么、聊天里第一句说什么。
       * @param {object} selection - 清单状态（含 `notes` / `firstPrompt` / `removeInPlan`）。
       * @param {{onStart?: Function}} options - 发起回调。
       * @returns {object | null} React 节点。
       */
      function planLayer(selection, options = {}) {
        if (selection === undefined || selection.planOpen !== true) return null
        const data = selection.plan.data
        const rejected = Array.isArray(data?.rejected) ? data.rejected : []
        const targets = Array.isArray(selection.targets) ? selection.targets : []
        const onStart = options.onStart
        const startState = selection.startState ?? { status: 'idle', error: null }
        const running = startState.status === 'running'
        const denied = selection.consent === 'denied'
        const consented = selection.consent === 'granted'
        const noteOf = typeof selection.noteOf === 'function' ? selection.noteOf : () => ''
        const noteTextOf = (target) => {
          const text = noteOf(target)
          return typeof text === 'string' ? text : ''
        }
        const noteCount = targets.filter((target) => noteTextOf(target).trim().length > 0).length
        const customEmpty = customFirstEmpty(selection)
        const canStart = selection.plan.status === 'ready' && rejected.length === 0
          && typeof onStart === 'function' && !running && !denied && !customEmpty

        // 失效原因按清单键落到行上；连行都对不上的（格式错误、超限）另列一份，
        // 不能让它们只体现为「开始分析」点不动。
        const rejectedByTarget = new Map()
        const orphanRejected = []
        for (const row of rejected) {
          const target = row?.target
          if (target === null || target === undefined || typeof target !== 'object') {
            orphanRejected.push(row)
            continue
          }
          const key = targetKeyOf(target)
          if (targets.some((item) => targetKeyOf(item) === key)) rejectedByTarget.set(key, row.reason)
          else orphanRejected.push(row)
        }

        /** 移除后自动重解析：用户不必为了改清单关掉弹窗再回来。 */
        const removeTarget = (target) => {
          if (typeof selection.removeInPlan === 'function') selection.removeInPlan(target)
          else if (typeof selection.remove === 'function') selection.remove(target)
        }

        const firstMode = selection.firstPrompt?.mode === 'custom' ? 'custom' : 'default'

        const itemsBlock = targets.length === 0
          ? h('p', { className: 'ptHint', style: { margin: 0 } }, '清单已经空了，关闭后重新选择条目。')
          : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'ptSectionHead' },
                h('p', { className: 'ptSectionTitle', style: { margin: 0 } }, '条目与批注'),
                h('span', { className: 'ptCount' }, targets.length + ' 条'),
                h('span', { className: 'ptMeta' }, noteCount > 0 ? '已写批注 ' + noteCount + ' 条' : '批注可选'),
              ),
              h('ul', { className: 'ptLaunchList' }, targets.map((target) => {
                const key = targetKeyOf(target)
                const bad = rejectedByTarget.get(key)
                // 批注默认收起：清单先读得清楚，想写的条目再点「添加批注」展开输入框。
                const noteOpen = typeof selection.noteOpenOf === 'function' ? selection.noteOpenOf(target) : false
                const noteText = noteTextOf(target)
                const noteLabel = noteOpen
                  ? '收起'
                  : noteText.trim().length > 0 ? '编辑批注' : '添加批注'
                return h(
                  'li',
                  { key, className: 'ptLaunchItem' },
                  h(
                    'div',
                    { className: 'ptLaunchItemHead' },
                    h('span', { className: 'ptTag' }, insightScopeLabel(target.kind)),
                    h('span', { className: 'ptLaunchName' }, String(target.label ?? target.key ?? '')),
                    h('span', { className: 'ptMeta' }, String(target.moduleName ?? '')),
                    !noteOpen && noteText.trim().length > 0
                      ? h('span', { className: 'ptTag', title: noteText }, '有批注')
                      : null,
                    bad === undefined
                      ? null
                      : h('span', {
                          className: 'ptTag',
                          'data-tone': 'warn',
                          title: '这条在当前快照里已经定位不到；移除后可以发起',
                        }, REASON_LABEL[bad] ?? String(bad)),
                    rowEnd(
                      textButton(noteLabel, () => selection.toggleNote?.(target), {
                        title: noteOpen ? '收起批注输入框' : '给这一条写批注',
                      }),
                      textButton('移除', () => removeTarget(target), { title: '从这次分析中移除这个条目' }),
                    ),
                  ),
                  noteOpen
                    ? h('textarea', {
                        className: 'ptEditor ptLaunchNote',
                        value: noteText,
                        maxLength: MAX_NOTE,
                        // 点开就落光标：这一步就是「接着写」，不该再点一次输入框。
                        autoFocus: true,
                        placeholder: '想着重了解这条的哪件事？',
                        'aria-label': '给「' + String(target.label ?? target.key ?? '') + '」的批注',
                        onChange: (event) => {
                          if (typeof selection.setNote === 'function') selection.setNote(target, event.target.value)
                        },
                      })
                    : null,
                )
              })),
            )

        const orphanBlock = orphanRejected.length === 0
          ? null
          : h(
              React.Fragment,
              null,
              h('p', { className: 'ptSubTitle' }, '无法解析（' + orphanRejected.length + '）'),
              h('ul', { className: 'ptPlanList' }, orphanRejected.map((row, index) => h(
                'li',
                { key: index },
                h('span', { className: 'ptTag', 'data-tone': 'warn' }, REASON_LABEL[row.reason] ?? String(row.reason)),
                h('span', { className: 'ptPlanName' }, String(row.target?.moduleName ?? '')),
              ))),
            )

        const firstBlock = h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'ptSectionHead' },
            h('p', { className: 'ptSectionTitle', style: { margin: 0 } }, '首句消息'),
            h('span', { className: 'ptMeta' }, '发起后出现在聊天里的第一条消息'),
          ),
          h(
            'div',
            { className: 'ptCardRow' },
            h(
              'label',
              { className: 'ptRadio' },
              h('input', {
                type: 'radio',
                name: 'ptLaunchFirst',
                checked: firstMode === 'default',
                onChange: () => selection.setFirstPrompt?.({ mode: 'default' }),
              }),
              h('span', null, '默认'),
            ),
            h(
              'label',
              { className: 'ptRadio' },
              h('input', {
                type: 'radio',
                name: 'ptLaunchFirst',
                checked: firstMode === 'custom',
                onChange: () => selection.setFirstPrompt?.({ mode: 'custom' }),
              }),
              h('span', null, '自己写一条'),
            ),
          ),
          firstMode === 'custom'
            ? h('textarea', {
                className: 'ptEditor',
                style: { minHeight: '64px' },
                value: typeof selection.firstPrompt?.text === 'string' ? selection.firstPrompt.text : '',
                onChange: (event) => selection.setFirstPrompt?.({ mode: 'custom', text: event.target.value }),
              })
            : null,
        )

        return h(
          'div',
          { className: 'ptModalOverlay', onClick: selection.closePlan },
          h(
            'div',
            {
              className: 'ptModal ptModalWide',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '确认开始 AI 分析',
              onClick: (event) => event.stopPropagation(),
            },
            h(
              'div',
              { className: 'ptLaunchHead' },
              h('p', { className: 'ptModalTitle' }, '确认开始 AI 分析'),
            ),
            h(
              'div',
              { className: 'ptLaunchBody' },
              selection.plan.status === 'loading'
                ? h('p', { className: 'ptHint', style: { margin: 0 } }, '正在解析清单…')
                : null,
              selection.plan.status === 'error'
                ? h('p', { className: 'ptError', style: { margin: 0 } }, '解析失败：' + selection.plan.error)
                : null,
              itemsBlock,
              rejected.length > 0
                ? h('p', { className: 'ptHint', style: { margin: 0 } }, '带警示标记的条目在当前快照里定位不到，移除后会自动重新解析；失效条目不会发出去。')
                : null,
              orphanBlock,
              firstBlock,
              typeof data?.privacy === 'string'
                ? h('p', { className: 'ptHint', style: { margin: 0 } }, data.privacy)
                : null,
              selection.storage === 'memory'
                ? h('p', { className: 'ptHint', style: { margin: 0 } }, '存储不可用：结论只在本次运行内有效。')
                : null,
              // 说明与「开始分析」放在一起：点开始即视为同意，不再多一道勾选。
              // 只有显式点过「关闭 AI 分析」才需要先重新开启。
              denied
                ? h(
                    'div',
                    { className: 'ptAiActions' },
                    h('span', { className: 'ptHint', style: { margin: 0 } }, 'AI 分析已关闭。'),
                    h('button', { type: 'button', className: 'ptTextBtn', onClick: selection.resetConsent }, '重新开启'),
                  )
                : null,
            ),
            h(
              'div',
              { className: 'ptLaunchFoot' },
              startState.status === 'error' || startState.status === 'dispatch-failed'
                ? h('p', { className: 'ptError', style: { margin: 0 } }, '发起失败：' + startState.error)
                : null,
              h(
                'div',
                { className: 'ptModalActions' },
                !denied && consented
                  ? h('button', {
                      type: 'button',
                      className: 'ptTextBtn',
                      title: '清掉同意状态并关闭 AI 分析入口；重新开启需要再读一次提示',
                      onClick: selection.denyConsent,
                    }, '关闭 AI 分析')
                  : null,
                h('button', { type: 'button', className: 'ptTextBtn', onClick: selection.closePlan }, '取消'),
                h('button', {
                  type: 'button',
                  className: 'ptTextBtn',
                  disabled: !canStart,
                  title: running
                    ? '正在新建分析会话'
                    : denied
                      ? 'AI 分析已关闭'
                      : customEmpty
                        ? '自定义首句不能为空'
                        : canStart
                          ? '新建一个分析会话'
                          : rejected.length > 0 ? '请先移除失效条目' : '清单还没有解析完成',
                  onClick: canStart ? () => onStart(data) : undefined,
                }, running ? '发起中…' : '开始分析'),
              ),
            ),
          ),
        )
      }

      /**
       * 右下角固定入口：收起时只显示已选条数，展开后是完整分析清单。
       * 由页面壳渲染，所以切到能力面之后仍然在。与定稿层共用同一份清单状态，
       * 所以和发起链放在同一个 chunk。
       * @param {object} selection - 清单状态。
       * @returns {object | null} React 节点。
       */
      function selectionDock(selection) {
        if (selection === undefined || selection === null) return null
        const targets = Array.isArray(selection.targets) ? selection.targets : []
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

      return {
        ANALYSIS_PROMPT,
        MAX_NOTE,
        targetKeyOf,
        firstMessageOf,
        customFirstEmpty,
        annotationErrorText,
        planLayer,
        selectionDock,
      }
    }
  },
})
