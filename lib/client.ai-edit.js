/**
 * 人工改写一条 AI 结论：编辑器状态与版式。
 *
 * 改写走宿主的 `edit-target`：宿主按既有语义追加一条修订（原结论留在历史里），
 * 所以这里只负责「把用户写的文字安全地交出去」——`scope`、锚点、运行归属、
 * 置信度与证据行都不由客户端决定，服务端从原结论复制。
 *
 * 证据不在这里编辑：每条要点保留它的 `source` 序号，宿主据此取回原要点的证据行。
 * 允许手填文件行号，等于让界面凭空造一条「源码证据」。
 *
 * 字段与写入方（`client.ai-finding.js` 的展示、宿主 `finding-shape.js` 的上限）
 * 一一对应：要点维度枚举与条数上限都从那边取，不另抄一份。
 *
 * 本文件是一个包内 chunk：`client.js` 加载后作为 `edit` 注入 `client.ai-note.js`。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.ai-edit.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useCallback, useState } = React

    /** 结构上限：与宿主 `host/insights/finding-shape.js` 同一组数字。 */
    const MAX_CONDITIONS = 8
    const MAX_CAVEATS = 3

    /** 保存失败的说法；认不出的原因原样显示。 */
    const SAVE_REASON = {
      'unknown-target': '这条结论已经不在了，可能已被删除',
      'missing-summary': '概述不能为空',
      'bad-payload': '请求信息的格式不对',
    }

    /**
     * 原结论 → 可编辑草稿。
     *
     * 要点的 `source` 是它在原结论里的下标，不是身份：用户增删要点时它跟着原样走，
     * 宿主管它叫「证据从哪来」。
     * @param {object | undefined} finding - 原结论。
     * @returns {object} 草稿。
     */
    function draftFromFinding(finding) {
      const payload = finding?.payload ?? {}
      return {
        summary: typeof finding?.summary === 'string' ? finding.summary : '',
        conditions: (Array.isArray(finding?.conditions) ? finding.conditions : []).map((item, index) => ({
          kind: typeof item?.kind === 'string' ? item.kind : 'unknown',
          text: typeof item?.text === 'string' ? item.text : '',
          source: index,
        })),
        caveats: (Array.isArray(finding?.caveats) ? finding.caveats : [])
          .filter((text) => typeof text === 'string'),
        resolved: typeof finding?.resolved === 'string' ? finding.resolved : '',
        endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : '',
        method: typeof payload.method === 'string' ? payload.method : '',
        data: (Array.isArray(payload.data) ? payload.data : []).filter((text) => typeof text === 'string'),
      }
    }

    /**
     * 草稿 → 请求体。
     *
     * 空要点、空 caveat 与空行都不发出去：它们只会让宿主多一条被过滤掉的数据。
     * @param {object} state - `{ row, draft }`。
     * @returns {object} 请求体。
     */
    function bodyOf(state) {
      const draft = state.draft
      const network = state.row?.finding?.kind === 'network-endpoint'
      return {
        action: 'edit-target',
        targetKey: String(state.row?.finding?.targetKey ?? ''),
        summary: draft.summary.trim(),
        conditions: draft.conditions
          .map((item) => ({ kind: item.kind, text: item.text.trim(), source: item.source }))
          .filter((item) => item.text.length > 0),
        caveats: draft.caveats.map((text) => text.trim()).filter((text) => text.length > 0),
        resolved: draft.resolved.trim(),
        ...(network
          ? {
              payload: {
                endpoint: draft.endpoint.trim(),
                method: draft.method.trim(),
                data: draft.data.map((text) => text.trim()).filter((text) => text.length > 0),
              },
            }
          : {}),
      }
    }

    /** 原结论里一处证据的展示值；没有证据的要点在编辑器里只写一句说明。 */
    function evidenceText(item, original) {
      const source = original?.[item?.source]
      const list = Array.isArray(source?.evidence) ? source.evidence : []
      if (list.length === 0) return '这条要点没有源码证据'
      return '证据沿用原结论：' + list.map((entry) => entry.file + ':' + entry.line).join(' · ')
    }

    return function create(deps) {
      const { textButton, selectField } = deps.shared
      const { CONDITION_LABEL, CONDITION_ORDER } = deps.finding

      const KIND_OPTIONS = CONDITION_ORDER.map((kind) => ({ value: kind, label: CONDITION_LABEL[kind] }))

      /**
       * 编辑器状态。
       *
       * 打开时把原结论抄成草稿：之后所有修改都只落在草稿上，取消不会碰到存储。
       * 保存成功后由调用方重读结论列表，因此这里不自己维护「保存后的新值」。
       * @param {{fetchJson: Function, route: string, onSaved?: Function}} options - 网络与刷新。
       * @returns {object} 状态与动作。
       */
      function useInsightEditor({ fetchJson, route, onSaved } = {}) {
        const [state, setState] = useState(null)
        const [status, setStatus] = useState('idle')
        const [error, setError] = useState(null)

        /** 打开一条结论的编辑器；旧版本（`superseded`）只是历史，不给入口。 */
        const open = useCallback((row) => {
          if (row?.finding === undefined || row?.finding === null) return
          setState({ row, draft: draftFromFinding(row.finding) })
          setStatus('idle')
          setError(null)
        }, [])

        const close = useCallback(() => {
          setState(null)
          setStatus('idle')
          setError(null)
        }, [])

        /** 改草稿顶层字段（`summary` / `resolved` / `endpoint` / `method`）。 */
        const patch = useCallback((next) => {
          setState((current) => (current === null ? current : { ...current, draft: { ...current.draft, ...next } }))
        }, [])

        /** 改 / 加 / 删一条要点；证据跟着它原来的下标走。 */
        const patchCondition = useCallback((index, next) => {
          setState((current) => {
            if (current === null) return current
            const conditions = current.draft.conditions.map((item, at) => (at === index ? { ...item, ...next } : item))
            return { ...current, draft: { ...current.draft, conditions } }
          })
        }, [])
        const addCondition = useCallback(() => {
          setState((current) => {
            if (current === null || current.draft.conditions.length >= MAX_CONDITIONS) return current
            // 新要点没有来源：`source: -1` 在宿主那里取不到证据，于是证据为空。
            const conditions = [...current.draft.conditions, { kind: 'fact', text: '', source: -1 }]
            return { ...current, draft: { ...current.draft, conditions } }
          })
        }, [])
        const removeCondition = useCallback((index) => {
          setState((current) => (current === null
            ? current
            : { ...current, draft: { ...current.draft, conditions: current.draft.conditions.filter((_item, at) => at !== index) } }))
        }, [])

        const setCaveat = useCallback((index, text) => {
          setState((current) => (current === null
            ? current
            : { ...current, draft: { ...current.draft, caveats: current.draft.caveats.map((item, at) => (at === index ? text : item)) } }))
        }, [])
        const addCaveat = useCallback(() => {
          setState((current) => (current === null || current.draft.caveats.length >= MAX_CAVEATS
            ? current
            : { ...current, draft: { ...current.draft, caveats: [...current.draft.caveats, ''] } }))
        }, [])
        const removeCaveat = useCallback((index) => {
          setState((current) => (current === null
            ? current
            : { ...current, draft: { ...current.draft, caveats: current.draft.caveats.filter((_item, at) => at !== index) } }))
        }, [])

        const setData = useCallback((index, text) => {
          setState((current) => (current === null
            ? current
            : { ...current, draft: { ...current.draft, data: current.draft.data.map((item, at) => (at === index ? text : item)) } }))
        }, [])
        const addData = useCallback(() => {
          setState((current) => (current === null ? current : { ...current, draft: { ...current.draft, data: [...current.draft.data, ''] } }))
        }, [])
        const removeData = useCallback((index) => {
          setState((current) => (current === null
            ? current
            : { ...current, draft: { ...current.draft, data: current.draft.data.filter((_item, at) => at !== index) } }))
        }, [])

        /**
         * 保存：交给宿主追加修订，成功后重读列表。
         *
         * 失败留在编辑器里并写明原因——关掉弹窗会让用户以为改好了。
         */
        const save = useCallback(async () => {
          if (state === null || status === 'saving') return
          if (state.draft.summary.trim().length === 0) {
            setError('概述不能为空')
            return
          }
          setStatus('saving')
          setError(null)
          try {
            const result = await fetchJson(route, { method: 'POST', body: JSON.stringify(bodyOf(state)) })
            if (result?.ok !== true) {
              setStatus('idle')
              setError(SAVE_REASON[result?.reason] ?? String(result?.reason ?? '保存失败'))
              return
            }
            await onSaved?.()
            setState(null)
            setStatus('idle')
          } catch (caught) {
            setStatus('idle')
            setError(caught instanceof Error ? caught.message : String(caught))
          }
        }, [state, status, fetchJson, route, onSaved])

        return {
          state,
          status,
          error,
          open,
          close,
          patch,
          patchCondition,
          addCondition,
          removeCondition,
          setCaveat,
          addCaveat,
          removeCaveat,
          setData,
          addData,
          removeData,
          save,
        }
      }

      /**
       * 一个带标签的文本域。
       *
       * 标签与「清除」同在一行：端点与方法都是可选字段，只给输入框就等于只给了一半
       * ——能写进去却抹不掉，用户只能关掉弹窗。
       */
      function field(label, value, onChange, opts = {}) {
        return h('div', { key: opts.key, className: 'ptAiEditField' },
          h('div', { className: 'ptLaunchItemHead' },
            h('span', { className: 'ptEditorLabel' }, label),
            opts.onClear === undefined
              ? null
              : h('div', { className: 'ptActions' },
                  textButton('清除', opts.onClear, { title: opts.clearTitle ?? '清空这一项' }))),
          h('textarea', {
            className: opts.className ?? 'ptEditor',
            style: opts.style,
            value,
            maxLength: opts.maxLength,
            placeholder: opts.placeholder,
            'aria-label': label,
            onChange: (event) => onChange(event.target.value),
          }))
      }

      /** 一段正文：只用文本域，标题由 `.ptSectionHead` 给。 */
      function plainField(label, value, onChange, opts = {}) {
        return h('textarea', {
          key: opts.key,
          className: 'ptEditor',
          style: opts.style,
          value,
          placeholder: opts.placeholder,
          'aria-label': label,
          onChange: (event) => onChange(event.target.value),
        })
      }

      /**
       * 改写弹窗。
       *
       * 与发起前定稿层同一个宽弹窗：字段多，正文自己滚，动作固定在脚部。
       * @param {object} editor - `useInsightEditor` 的返回值。
       * @returns {object | null} React 节点。
       */
      function layer(editor) {
        if (editor === undefined || editor === null || editor.state === null) return null
        const { row, draft } = editor.state
        const original = Array.isArray(row?.finding?.conditions) ? row.finding.conditions : []
        const network = row?.finding?.kind === 'network-endpoint'
        const saving = editor.status === 'saving'
        const canSave = draft.summary.trim().length > 0 && !saving

        // 组标题走 `.ptSectionHead` + `.ptSectionTitle`（与发起前定稿层同一个标题语法），
        // 动作放 `.ptActions` 靠右：正文里既有可读文字又有可点动作，两者必须一眼分开。
        const head = (title, meta, actions) => h('div', { className: 'ptSectionHead' },
          h('span', { className: 'ptSectionTitle' }, title),
          meta === undefined ? null : meta,
          actions === undefined ? null : h('div', { className: 'ptActions' }, actions))

        const summaryBlock = h('div', { className: 'ptAiEditGroup' },
          head('概述'),
          plainField('概述', draft.summary, (value) => editor.patch({ summary: value }), {
            key: 'summary',
            placeholder: '一句话总述',
          }))

        const resolvedBlock = h('div', { className: 'ptAiEditGroup' },
          head('完整内容', h('span', { className: 'ptMeta' }, '可选')),
          plainField('完整内容', draft.resolved, (value) => editor.patch({ resolved: value }), {
            key: 'resolved',
            placeholder: '结构字段装不下的完整文本，例如整段提示词正文',
          }))

        const conditionsBlock = h('div', { className: 'ptAiEditGroup' },
          head('要点',
            h('span', { className: 'ptCount' }, draft.conditions.length + ' / ' + MAX_CONDITIONS),
            textButton('添加一条', editor.addCondition, {
              title: '新增一条维度要点；新增的要点没有源码证据',
              disabled: draft.conditions.length >= MAX_CONDITIONS,
            })),
          draft.conditions.length === 0
            ? h('p', { className: 'ptHint', style: { margin: 0 } }, '没有要点')
            : h('ul', { className: 'ptLaunchList' }, draft.conditions.map((item, index) => h('li', {
                key: index, className: 'ptLaunchItem',
              },
              h('div', { className: 'ptLaunchItemHead' },
                selectField('维度', item.kind, KIND_OPTIONS, (value) => editor.patchCondition(index, { kind: value }), {
                  title: '这条要点属于哪个维度；界面按维度分组',
                }),
                h('div', { className: 'ptActions' },
                  textButton('移除', () => editor.removeCondition(index), { title: '删除这条要点' }))),
              h('textarea', {
                className: 'ptEditor',
                style: { minHeight: '44px' },
                value: item.text,
                placeholder: '这一维度下的具体内容',
                'aria-label': '第 ' + (index + 1) + ' 条要点的内容',
                onChange: (event) => editor.patchCondition(index, { text: event.target.value }),
              }),
              h('p', { className: 'ptHint', style: { margin: 0 } }, evidenceText(item, original))))))

        const caveatsBlock = h('div', { className: 'ptAiEditGroup' },
          head('注意',
            h('span', { className: 'ptCount' }, draft.caveats.length + ' / ' + MAX_CAVEATS),
            textButton('添加一条', editor.addCaveat, {
              title: '新增一条没弄清的地方',
              disabled: draft.caveats.length >= MAX_CAVEATS,
            })),
          draft.caveats.length === 0
            ? h('p', { className: 'ptHint', style: { margin: 0 } }, '没有注意项')
            : h('ul', { className: 'ptLaunchList' }, draft.caveats.map((text, index) => h('li', {
                key: index, className: 'ptLaunchItem',
              },
              h('div', { className: 'ptLaunchItemHead' },
                h('span', { className: 'ptMeta' }, '第 ' + (index + 1) + ' 条'),
                h('div', { className: 'ptActions' },
                  textButton('移除', () => editor.removeCaveat(index), { title: '删除这一条' }))),
              h('textarea', {
                className: 'ptEditor',
                style: { minHeight: '40px' },
                value: text,
                'aria-label': '第 ' + (index + 1) + ' 条注意',
                onChange: (event) => editor.setCaveat(index, event.target.value),
              })))))

        // 端点三件套只对网络结论出现：其它结论没有结构化请求，凭空给一组空字段
        // 会让用户以为改写会补出地址。
        // 每一条都是「输入框 + 移除」同一行：输入框自带 width:100%，不压掉它就会
        // 把按钮挤到下一行，读起来像是两条内容。
        const dataList = draft.data.length === 0
          ? h('p', { className: 'ptHint', style: { margin: 0 } }, '没有记录携带的数据')
          : h('ul', { className: 'ptLaunchList' }, draft.data.map((text, index) => h('li', {
              key: index, className: 'ptLaunchItemHead',
            },
            h('input', {
              className: 'ptEditor',
              style: { minHeight: '0', flex: '1 1 120px', width: 'auto' },
              value: text,
              placeholder: 'query 参数 / body 字段 / header',
              'aria-label': '第 ' + (index + 1) + ' 条携带数据',
              onChange: (event) => editor.setData(index, event.target.value),
            }),
            textButton('移除', () => editor.removeData(index), { title: '删除这一条' }))))
        const payloadBlock = network
          ? h('div', { className: 'ptAiEditGroup' },
              head('请求信息'),
              field('方法', draft.method, (value) => editor.patch({ method: value }), {
                key: 'method',
                style: { minHeight: '32px' },
                placeholder: 'GET / POST',
                onClear: () => editor.patch({ method: '' }),
                clearTitle: '清空方法；这一项不写进 payload',
              }),
              field('完整地址', draft.endpoint, (value) => editor.patch({ endpoint: value }), {
                key: 'endpoint',
                style: { minHeight: '32px' },
                placeholder: 'https://…',
                onClear: () => editor.patch({ endpoint: '' }),
                clearTitle: '清空端点；清空后不再有行内端点覆盖',
              }),
              // 添加动作贴着它添加的那一组：组标题上的按钮说不清加的是端点还是数据。
              h('div', { className: 'ptLaunchItemHead' },
                h('span', { className: 'ptEditorLabel' }, '携带数据'),
                h('div', { className: 'ptActions' },
                  textButton('添加一条', editor.addData, { title: '新增一条携带的数据' }))),
              dataList)
          : null

        return h('div', { className: 'ptModalOverlay', onClick: editor.close },
          h('div', {
            // `ptAiEdit` 是这个弹窗的样式作用域：组标题与动作按钮要比正文 / 提示显眼一档。
            className: 'ptModal ptModalWide ptAiEdit',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '改写 AI 分析结论',
            onClick: (event) => event.stopPropagation(),
          },
          h('div', { className: 'ptLaunchHead' },
            h('p', { className: 'ptModalTitle' }, '改写分析结论')),
          h('div', { className: 'ptLaunchBody' },
            summaryBlock,
            payloadBlock,
            conditionsBlock,
            resolvedBlock,
            caveatsBlock,
            editor.error === null
              ? null
              : h('p', { className: 'ptError', style: { margin: 0 } }, '保存失败：' + editor.error)),
          h('div', { className: 'ptLaunchFoot' },
            h('div', { className: 'ptModalActions' },
              h('button', { type: 'button', className: 'ptTextBtn', onClick: editor.close }, '取消'),
              h('button', {
                type: 'button',
                className: 'ptTextBtn',
                'data-tone': 'primary',
                disabled: !canSave,
                title: saving ? '正在保存' : canSave ? '追加一条修订并重读结论' : '概述不能为空',
                onClick: canSave ? () => void editor.save() : undefined,
              }, saving ? '保存中…' : '保存改写')))))
      }

      return { MAX_CONDITIONS, MAX_CAVEATS, draftFromFinding, bodyOf, useInsightEditor, layer }
    }
  },
})
