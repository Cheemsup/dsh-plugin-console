/**
 * AI 结论正文的字段渲染：每一段回答的是不同问题，所以各用各的版式。
 *
 * 模型按字段写（见宿主 `insight-prompt.js` 的输出契约），这里按字段排：
 *   - `summary`    一句话总述；
 *   - `payload`    结构化请求（地址 / 方法 / 携带的数据逐条）；
 *   - `conditions` 结论要点，按 `kind` 聚成「维度 → 要点 → 证据」三层；
 *   - `resolved`   结构字段装不下的完整内容（整段提示词正文、大段常量），普通段落；
 *
 * 网络条目的完整请求地址只出现在 `payload.endpoint` 一处：两边都有时以结构化字段为准，
 * 不把同一串 URL 在结论块里再写一遍。旧结论可能只把地址写进 `resolved`，那时照常展示，
 * 否则升级前写下的完整端点会在界面上凭空消失。
 *   - `evidence`   结论级证据，只放没挂到任何要点上的行；
 *   - `caveats`    没弄清的地方，逐条。
 *
 * 这里**不解析 Markdown**：模型若把分节写进 summary，界面只按普通多行文本显示，
 * 不猜它想表达哪一级标题。段落之间的层级由字段决定，不由字符决定。
 *
 * 本文件是一个包内 chunk：`client.js` 加载后作为 `finding` 注入 `client.ai-note.js`。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.ai-finding.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    /**
     * 要点维度的展示名与顺序。
     *
     * 顺序即界面的组序：从「什么时候生效」到「实际做了什么」，最后是兜底。
     * 与服务端 `CONDITION_KINDS` 同一组值；这里多出来的只是展示名。改写编辑器
     * （`client.ai-edit.js`）也用这份顺序排维度选择器，不另抄一份。
     */
    const CONDITION_LABEL = {
      scope: '作用域',
      preset: '预设',
      mode: '模式',
      config: '配置',
      runtime: '运行时',
      session: '会话',
      behavior: '行为',
      fact: '事实',
      unknown: '未知',
    }

    const CONDITION_ORDER = ['scope', 'preset', 'mode', 'config', 'runtime', 'session', 'behavior', 'fact', 'unknown']

    /** 一条证据是否成立：只认 `{ file, line }` 形状。 */
    function isEvidence(entry) {
      return typeof entry?.file === 'string' && entry.file.length > 0 && Number.isInteger(entry.line)
    }

    /** 证据行的稳定键：去重与比较都用它。 */
    function evidenceKey(entry) {
      return entry.file + ':' + entry.line
    }

    /**
     * 把要点按维度分组。
     *
     * 服务端已保证 `text` 非空、`kind` 在枚举内；这里仍然过滤一遍，因为历史结论
     * 是旧契约写下的，可能缺字段。认不出的 kind 一律并入「未知」，不丢内容。
     * @param {object | undefined} finding - 结论。
     * @returns {object[]} `[{ kind, label, items: [{ text, evidence, unverified }] }]`。
     */
    function conditionGroups(finding) {
      const buckets = new Map()
      for (const item of Array.isArray(finding?.conditions) ? finding.conditions : []) {
        const text = typeof item?.text === 'string' ? item.text.trim() : ''
        if (text.length === 0) continue
        const raw = typeof item?.kind === 'string' ? item.kind : 'unknown'
        const kind = CONDITION_LABEL[raw] === undefined ? 'unknown' : raw
        const bucket = buckets.get(kind) ?? { kind, label: CONDITION_LABEL[kind], items: [] }
        bucket.items.push({
          text,
          evidence: (Array.isArray(item.evidence) ? item.evidence : []).filter(isEvidence),
          unverified: Number.isInteger(item.unverified) && item.unverified > 0 ? item.unverified : 0,
        })
        buckets.set(kind, bucket)
      }
      return CONDITION_ORDER.filter((kind) => buckets.has(kind)).map((kind) => buckets.get(kind))
    }

    /**
     * 一条证据的展示节点。
     *
     * `verified: false` 是宿主核对过、但包内读不到或行号越界的行：保留并标出来，
     * 让「模型说的」与「核对过的」在同一层可见，而不是静默删掉。
     * @param {object} entry - `{ file, line, verified? }`。
     * @param {number | string} key - React key。
     * @returns {object} 节点。
     */
    function evidenceNode(entry, key) {
      const unverified = entry.verified === false
      return h('code', {
        key,
        className: 'ptAiEvidence',
        title: unverified ? '未核实：包内读不到这一行，或行号越界' : '源码证据',
        'data-unverified': unverified ? 'true' : undefined,
      }, evidenceKey(entry))
    }

    /**
     * 结构化请求里的端点。归一化时已 trim；这里只读不判空，调用方按需比较。
     * @param {object | undefined} finding - 结论。
     * @returns {string} 端点或空串。
     */
    function endpointOf(finding) {
      if (finding?.kind !== 'network-endpoint') return ''
      const endpoint = finding.payload?.endpoint
      return typeof endpoint === 'string' ? endpoint.trim() : ''
    }

    /**
     * 结构化请求：方法 / 完整地址 / 携带的数据。
     *
     * 只有 `network-endpoint` 有这个结构；其它结论的正文全部走要点与 summary。
     * 分法与改写弹窗的「请求信息」一致（方法、完整地址各占一行，数据逐条），
     * 读的人不必在两套版式之间换眼睛。
     * @param {object | undefined} finding - 结论。
     * @returns {object | null} 区块节点，或没有结构化内容时的 null。
     */
    function claimRows(finding) {
      if (finding?.kind !== 'network-endpoint') return null
      const payload = finding.payload ?? {}
      const endpoint = endpointOf(finding)
      const method = typeof payload.method === 'string' ? payload.method.trim() : ''
      const data = (Array.isArray(payload.data) ? payload.data : [])
        .filter((text) => typeof text === 'string' && text.trim().length > 0)
      if (endpoint.length === 0 && method.length === 0 && data.length === 0) return null
      const rows = []
      if (method.length > 0) rows.push(fieldRow('method', '方法', method))
      if (endpoint.length > 0) rows.push(fieldRow('endpoint', '完整地址', endpoint))
      if (data.length > 0) {
        rows.push(h('div', { key: 'data', className: 'ptAiDataBlock' },
          h('span', { className: 'ptAiFieldLabel' }, '携带数据'),
          h('ul', { className: 'ptAiDataList' },
            data.map((text, index) => h('li', { key: index, className: 'ptAiDataItem' }, text)))))
      }
      return section({
        key: 'claim',
        title: '请求信息',
        titleTip: '来自结论的结构化请求：方法、完整地址与携带的数据',
        children: rows,
      })
    }

    /** 一行「字段名 + 值」；字段名的字号与字重和改写弹窗里的标签一致。 */
    function fieldRow(key, label, value) {
      return h('div', { key, className: 'ptAiFieldRow' },
        h('span', { className: 'ptAiFieldLabel' }, label),
        h('span', { className: 'ptAiFieldValue' }, value))
    }

    /**
     * 一个字段区块：标题走 `.ptSectionHead` + `.ptSectionTitle`，与改写弹窗同名同层。
     *
     * 展示区原来是一条条「标签：正文」的流水，标题与正文挤在同一行；改成区块之后，
     * 每个字段都有自己的分界线，和弹窗里正在编辑的那几块能一一对上。
     * @param {{key: string, title: string, titleTip?: string, meta?: object, className?: string, children: object[]}} options - 区块描述。
     * @returns {object} 区块节点。
     */
    function section(options) {
      return h('div', {
        key: options.key,
        className: options.className === undefined ? 'ptAiSection' : 'ptAiSection ' + options.className,
      },
      h('div', { className: 'ptSectionHead' },
        h('span', { className: 'ptSectionTitle', title: options.titleTip }, options.title),
        options.meta === undefined ? null : options.meta),
      ...options.children)
    }

    /**
     * 结论级证据里没挂到任何要点上的那些。
     *
     * 同一行既可能出现在要点里、也可能被模型再写进结论级证据；重复展示只会让
     * 「哪条证据支撑哪句话」变模糊。挂上去了就不再单列。
     * @param {object | undefined} finding - 结论。
     * @param {object[]} groups - `conditionGroups` 的结果。
     * @returns {object[]} 证据行。
     */
    function otherEvidence(finding, groups) {
      const seen = new Set()
      for (const group of Array.isArray(groups) ? groups : []) {
        for (const item of group.items) {
          for (const entry of item.evidence) seen.add(evidenceKey(entry))
        }
      }
      return (Array.isArray(finding?.evidence) ? finding.evidence : [])
        .filter((entry) => isEvidence(entry) && !seen.has(evidenceKey(entry)))
    }

    /** 一个维度组：标题 + 组内要点，证据跟在自己的要点后面。 */
    function groupBlock(group) {
      return h('div', { key: group.kind, className: 'ptTierGroup ptAiGroup' },
        h('div', { className: 'ptTierTitle' }, group.label),
        group.items.map((item, index) => h('div', { key: index, className: 'ptAiPoint' },
          h('p', { className: 'ptAiPointText' }, item.text),
          item.evidence.length > 0 || item.unverified > 0
            ? h('div', { className: 'ptAiFoot' },
                item.evidence.map((entry, position) => evidenceNode(entry, position)),
                item.unverified > 0
                  ? h('span', {
                      key: 'unverified',
                      className: 'ptHint',
                      style: { margin: 0 },
                      title: '发送的其它证据行在包内读不到或行号越界，未予展示',
                    }, '另有 ' + item.unverified + ' 条未核实')
                  : null)
            : null)))
    }

    /**
     * 完整内容：与要点同级的一段正文，不再折叠。
     *
     * 它已经由契约限定为「结构字段装不下的内容」，所以不该再藏一层：藏起来等于
     * 让用户先猜这里有没有东西。等宽与保留换行仍然必要——它常常是整段提示词或原文。
     * 标题的悬停说明内容可能是什么：同一个字段既可能是源码原文，也可能是替换 / 求值后的文本，
     * 名称里说不清，交给悬停。
     */
    function resolvedBlock(text) {
      return section({
        key: 'resolved',
        className: 'ptAiResolved',
        title: '完整内容',
        titleTip: '结构字段装不下的完整文本：可能是源码原文、字面量替换后的内容，或求值 / 拼接后的完整结果',
        children: [h('pre', { key: 'body', className: 'ptAiResolvedBody' }, text)],
      })
    }

    /**
     * 一条结论的正文。
     *
     * 返回节点数组而不是一个容器：调用方已经把它们放进 `.ptAiBody`，这里再包一层
     * 只会多一级缩进，读起来像是另一种层级。每个字段是一个独立区块（标题 + 分界线 +
     * 正文），与改写弹窗里可编辑的那几块同名同层。
     * @param {object | undefined} finding - 结论。
     * @returns {object[]} 带 key 的节点。
     */
    function body(finding) {
      const summary = typeof finding?.summary === 'string' ? finding.summary.trim() : ''
      const groups = conditionGroups(finding)
      const extra = otherEvidence(finding, groups)
      const caveats = (Array.isArray(finding?.caveats) ? finding.caveats : [])
        .filter((text) => typeof text === 'string' && text.trim().length > 0)
        .map((text) => text.trim())
      const resolved = typeof finding?.resolved === 'string' ? finding.resolved.trim() : ''
      // 只有 resolved 整段就是端点本身时才算重复（忽略空白）。旧模型常把请求体 /
      // 说明连同地址一起写进 resolved，那部分不是端点的重复，不能跟着一起消失。
      const resolvedIsDuplicate = finding?.kind === 'network-endpoint'
        && endpointOf(finding).length > 0
        && resolved.replace(/\s+/g, '') === endpointOf(finding).replace(/\s+/g, '')
      const rows = []
      if (summary.length > 0) {
        rows.push(section({
          key: 'summary',
          title: '概述',
          titleTip: '这条结论的一句话总述',
          children: [h('p', { key: 'text', className: 'ptAiSummary' }, summary)],
        }))
      }
      const claim = claimRows(finding)
      if (claim !== null) rows.push(claim)
      if (groups.length > 0) {
        const points = groups.reduce((count, group) => count + group.items.length, 0)
        rows.push(section({
          key: 'groups',
          title: '要点',
          titleTip: '按维度归类的结论要点；每条要点都带着支撑它的源码行',
          meta: h('span', { className: 'ptCount' }, points + ' 条'),
          children: [h('div', { key: 'list', className: 'ptAiGroupList' }, groups.map(groupBlock))],
        }))
      }
      if (resolved.length > 0 && !resolvedIsDuplicate) rows.push(resolvedBlock(resolved))
      if (extra.length > 0) {
        rows.push(section({
          key: 'evidence',
          title: '其它证据',
          titleTip: '不属于任何单一要点的源码行',
          children: [h('div', { key: 'list', className: 'ptAiFoot' },
            extra.map((entry, index) => evidenceNode(entry, index)))],
        }))
      }
      if (caveats.length > 0) {
        rows.push(section({
          key: 'caveats',
          title: '注意',
          titleTip: '没有弄清的地方，读结论时请一并留意',
          meta: h('span', { className: 'ptCount' }, caveats.length + ' 条'),
          children: [h('ul', { key: 'list', className: 'ptAiCaveatList' },
            caveats.map((text, index) => h('li', { key: index, className: 'ptAiCaveat' }, text)))],
        }))
      }
      return rows
    }

    return { CONDITION_LABEL, CONDITION_ORDER, conditionGroups, claimRows, otherEvidence, body }
  },
})
