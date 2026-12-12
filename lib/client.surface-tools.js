/**
 * 插件能力面 · 工具段：模型能看到哪些工具、谁给的。
 *
 * 两段：
 *   按插件来源分类工具集 —— 每个来源一个可折叠分组，工具挂在它下面；
 *   源码里注册、运行时未注册 —— 源码扫描有注册调用、当前注册表没有的工具，
 *     schema 由源码静态提取（可能不完整），与运行时分组分开计数；
 *   模式预设   —— DSH 四种模式在 agent scope 上挂的工具（默认折叠）。
 *
 * 不再列一个扁平的「工具集」：同一来源的工具原本每行都重复一遍归属标签，
 * 现在归到一个标题下，既省行数，也让「这个插件给了我哪些工具」一眼可答。
 * 相对全局的工具集差异与同模式会话差异已经移除：它们回答的是诊断问题，
 * 会话页的首次请求分析已经给出更接近实际的读数。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.surface-tools.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.surface-tools.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    return function create(deps) {
      const { modeTitle, modeMountsOf, resultText, passesOwner, activity, shortName, textButton, rowEnd, setDetailsOpen, schema, search } = deps

      /**
       * 本视图里的插件来源分组。
       *
       * 只选 owner 分组：工具行与「模式预设」也是可折叠块，一键展开/收起不该波及它们。
       * details 的开关归浏览器，直接改 DOM 比把展开状态提升成受控 state 更简单。
       * @returns {Array<object>} 分组节点。
       */
      function ownerFoldNodes() {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return []
        return document.querySelectorAll('.ptBody details.ptOwnerGroup')
      }

      /**
       * 按来源与搜索筛过的工具。
       *
       * 视图与筛选条共用同一个谓词：这页有两个工具集合，筛选条自己再写一遍
       * `includes` 的话，迟早只改了一处。插件展示名也参与匹配：分组头写着插件名，
       * 搜它却整组消失，会让人以为「这个插件没给工具」。
       * @param {object[]} list - 工具记录。
       * @param {string} query - 页头搜索词。
       * @param {string | null} toolOwner - 来源筛选。
       * @param {Map<string, object>} byRow - rowId → 条目。
       * @returns {object[]} 留下的工具。
       */
      function visibleToolsOf(list, query, toolOwner, byRow) {
        // 分组头显示 shortName（通常是行 id），但插件页与选择器用本地化标题：
        // 两种写法都要能搜到，否则同一份数据在不同入口用不同的名字。
        const ownerLabelsOf = (tool) => (tool.owners ?? []).flatMap((rowId) => {
          const entry = byRow === undefined ? undefined : byRow.get(rowId)
          return entry === undefined
            ? [rowId]
            : [shortName(entry), entry.title, entry.packageName, entry.moduleName]
        })
        return list.filter((tool) => passesOwner(tool, toolOwner)
          && search.matchesQuery(query, [
            tool.name,
            tool.description,
            // 行内可见的状态标签也要能搜到：搜「运行时未注册」应当留下这些行。
            tool.registry === 'missing' ? '运行时未注册 源码扫描' : null,
            (tool.owners ?? []).length === 0 ? '未归属' : null,
            ...ownerLabelsOf(tool),
          ]))
      }

      /**
       * 模式预设层按同一个词收窄；没有命中的层整层不返回。
       *
       * 预设层里只有工具名，没有描述可匹配；空卡片必须消失，否则上方的
       * 「没有匹配的工具」会和下方仍列出的同名卡片正面矛盾。
       * @param {object[] | undefined} layers - `tools.presetLayer`。
       * @param {string} query - 页头搜索词。
       * @returns {object[]} 收窄后的层。
       */
      function visiblePresetLayersOf(layers, query) {
        return (layers ?? [])
          .map((layer) => ({ ...layer, tools: layer.tools.filter((name) => search.matchesQuery(query, [name])) }))
          .filter((layer) => layer.tools.length > 0)
      }

      /** 两个集合去重后的工具名：计数按名字合并，否则同一个工具在每个模式里各算一次。 */
      function toolNameSet(...lists) {
        const names = new Set()
        for (const list of lists) for (const name of list) names.add(name)
        return names
      }

      /**
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderToolsSegment(vc) {
        const { snapshot, query } = vc
        // 插件条件由能力面统一提供：'__none' = 未归属；名字条件只用来打开目标行。
        const surface = vc.surface ?? {}
        const toolOwner = typeof surface.focusOwner === 'string' && surface.focusOwner.length > 0
          ? surface.focusOwner
          : null
        const focusName = typeof surface.focusName === 'string' && surface.focusName.length > 0
          ? surface.focusName
          : null
        const { activity: activityData, activityStatus, activityError } = vc
        const tools = snapshot.tools ?? { global: [] }
        const all = tools.attributed ?? (tools.global ?? []).map((name) => ({ name, owners: [], via: 'unknown' }))
        // 源码里有注册调用、运行时注册表没有的工具。它们不在 attributed 里，
        // 但能力面仍要能看见名字、描述与「尽量拼装」的 schema。
        const sourceOnly = Array.isArray(tools.sourceOnly) ? tools.sourceOnly : []
        const rawPresetLayers = tools.presetLayer ?? []
        const byRow = new Map((snapshot.entries ?? []).map((entry) => [entry.rowId, entry]))

        if (!all.length && !rawPresetLayers.length && !sourceOnly.length) {
          return h('p', { className: 'ptEmpty' }, '这个部署没有可读的工具注册表（或 tools 服务缺席）。')
        }

        const visible = visibleToolsOf(all, query, toolOwner, byRow)
        const visibleSourceOnly = visibleToolsOf(sourceOnly, query, toolOwner, byRow)
        const presetLayers = visiblePresetLayersOf(rawPresetLayers, query)

        // 三个集合都没有命中时才给统一的空状态。只在一个集合里没命中时不喊
        // 「没有匹配的工具」——它会和下方仍有内容的模式卡片正面矛盾。
        if (visible.length === 0 && presetLayers.length === 0 && visibleSourceOnly.length === 0) {
          return search.renderQueryEmpty({
            noun: '工具',
            onClear: search.normalizeQuery(query) === '' ? undefined : () => vc.setQuery(''),
            extra: toolOwner === null ? undefined : textButton('清除插件筛选', () => surface.setFocusOwner?.(null)),
          })
        }

        // 全局行禁用、但模式里另有同名挂载时，工具与调用来自后者。
        const modeMounts = modeMountsOf(snapshot)
        // 有来源的按插件分组；无来源的（运行时存在、源码扫不到）单独提升成一级容器。
        // 两者混在同一个「按来源」区块里时，未归属只能当最后一格，计数也说不清。
        const ownedVisible = visible.filter((tool) => (tool.owners ?? []).length > 0)
        const unownedVisible = visible.filter((tool) => (tool.owners ?? []).length === 0)
        const groups = new Map()
        for (const tool of ownedVisible) {
          for (const owner of [...new Set(tool.owners)]) {
            const list = groups.get(owner) ?? []
            list.push(tool)
            groups.set(owner, list)
          }
        }
        const orderedGroups = [...groups.entries()].sort((left, right) => right[1].length - left[1].length)
        // 未归属容器有内容时，不再留下一个「0 个工具 · 0 个来源」的来源区块；
        // 只有未归属没有命中、而预设层有时，保留来源区块的标题（沿用原行为）。
        const showOwnerSection = ownedVisible.length > 0 || unownedVisible.length === 0

        return h(
          'div',
          null,
          // 两段都是「区块」：同一个折叠头、同一种展开状态，不再一段像标题、一段像卡片。
          showOwnerSection
            ? h(
                'details',
                { key: 'tools-by-owner', className: 'ptSectionFold', open: true },
                h(
                  'summary',
                  { className: 'ptSectionHead' },
                  h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                  h('span', {
                    className: 'ptSectionTitle',
                    title: '一个工具若被多个插件注册会同时出现在多个来源里；未归属的工具在下一段单独列出',
                  }, '按插件来源分类工具集'),
                  h('span', { className: 'ptCount' }, `${ownedVisible.length} 个工具 · ${orderedGroups.length} 个来源`),
                  // 动作放在 summary 里会连带开关这一节，所以整组截断冒泡。
                  h(
                    'span',
                    { className: 'ptActions', onClick: (event) => event.stopPropagation() },
                    textButton('折叠全部', () => setDetailsOpen(ownerFoldNodes(), false), { title: '收起所有插件来源分组' }),
                    textButton('展开全部', () => setDetailsOpen(ownerFoldNodes(), true), { title: '展开所有插件来源分组' }),
                  ),
                ),
                h(
                  'div',
                  { className: 'ptSectionBody' },
                  // 来源分组为空、但模式预设层有命中时只留标题（计数写着 0 个工具）；
                  // 整页都没有命中的情况已经在上面统一处理。
                  orderedGroups.map(([owner, list]) => ownerGroup(owner, list, byRow, vc, focusName, activityData, activityStatus, activityError, modeMounts)),
                ),
              )
            : null,
          // 第二段：运行时注册表里有、源码扫描定位不到注册包的工具。
          // 它和「按来源分组」是同一个运行时平面，区别只在来源缺失；单独成一级容器，
          // 否则它只能当来源区块的最后一组，段头计数也说不清。
          unownedVisible.length === 0
            ? null
            : h(
                'details',
                { key: 'tools-unowned', className: 'ptSectionFold', open: true },
                h(
                  'summary',
                  { className: 'ptSectionHead' },
                  h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                  h('span', {
                    className: 'ptSectionTitle',
                    title: '运行时注册表里有这些工具，但源码扫描没有定位到注册它们的包；描述与参数 schema 来自运行时注册表',
                  }, '未归属'),
                  h('span', { className: 'ptCount' }, `${unownedVisible.length} 个工具`),
                  h('span', { className: 'ptMeta' }, '运行时存在 · 找不到来源'),
                ),
                h(
                  'div',
                  { className: 'ptSectionBody' },
                  h('p', { className: 'ptSub', style: { margin: '0 0 6px' } },
                    '这些工具在当前运行时注册表里，但源码扫描没有定位到注册它们的包；描述与参数 schema 来自运行时注册表。'),
                  h(
                    'ul',
                    { className: 'ptDepList' },
                    unownedVisible.map((tool) => toolRow(
                      tool, vc, focusName, activityData, activityStatus, activityError,
                      { unowned: true },
                    )),
                  ),
                ),
              ),
          // 第三段：源码里有注册调用、运行时注册表没有的工具。
          // 不塞进上面的来源分组：那一段回答「现在有哪些工具」，这一段回答
          // 「源码说要注册、但当前没注册」，混在一起会让分组计数看起来像运行时读数。
          visibleSourceOnly.length === 0
            ? null
            : h(
                'details',
                { key: 'tools-source-only', className: 'ptSectionFold', open: true },
                h(
                  'summary',
                  { className: 'ptSectionHead' },
                  h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                  h('span', {
                    className: 'ptSectionTitle',
                    title: '源码扫描有注册，但当前运行时工具注册表没有对应名字。描述与参数 schema 由源码静态提取，未经 defineTool 转换',
                  }, '运行时未注册'),
                  h('span', { className: 'ptCount' }, `${visibleSourceOnly.length} 个工具`),
                  h('span', { className: 'ptMeta' }, '源码扫描 · 运行时缺失'),
                ),
                h(
                  'div',
                  { className: 'ptSectionBody' },
                  h(
                    'ul',
                    { className: 'ptDepList' },
                    visibleSourceOnly.map((tool) => toolRow(
                      tool, vc, focusName, activityData, activityStatus, activityError,
                      { sourceStatic: true, owners: tool.owners ?? [], byRow },
                    )),
                  ),
                ),
              ),
          // 没有命中任何预设工具时整块不渲染：留着空壳等于把「没有匹配」说两遍。
          presetLayers.length === 0
            ? null
            : h(
                'details',
                { key: 'preset-tools', className: 'ptSectionFold' },
                h(
                  'summary',
                  { className: 'ptSectionHead' },
                  h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                  h('span', { className: 'ptSectionTitle' }, '模式预设工具集'),
                  h('span', { className: 'ptCount' }, presetLayers.length + ' 个模式'),
                  h('span', { className: 'ptMeta' }, '模式挂在 agent scope 上的工具'),
                ),
                h(
                  'div',
                  { className: 'ptSectionBody' },
                  presetLayers.map((layer) => presetLayerCard(layer, vc)),
                ),
              ),
        )
      }

      /**
       * 一个插件来源分组：分组本身可折叠，默认展开；标题仍可跳到插件详情。
       *
       * 折叠头整行都是 `<summary>`，点它开关分组；插件名是一个独立的按钮，
       * 必须 `stopPropagation`，否则「跳到详情」会顺带把分组收起。
       */
      function ownerGroup(owner, list, byRow, vc, focusName, activityData, activityStatus, activityError, modeMounts) {
        const entry = byRow.get(owner)
        const label = entry ? shortName(entry) : owner
        const mounts = entry === undefined ? [] : (modeMounts?.get(entry.moduleName) ?? [])
        const disabled = entry !== undefined && entry.enabled === false
        const title = (entry?.packageName ?? entry?.moduleName ?? owner) + ' · 点击查看插件'
        return h(
          'details',
          { key: owner, className: 'ptOwnerGroup', open: true },
          h(
            'summary',
            { className: 'ptOwnerHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            h('button', {
              type: 'button',
              className: 'ptOwnerName',
              title,
              onClick: (event) => {
                event.stopPropagation()
                vc.gotoPlugin(owner)
              },
            }, label),
            h('span', { className: 'ptMeta' }, entry?.moduleName ?? owner),
            disabled
              ? h('span', { className: 'ptTag', 'data-tone': 'warn', title: '这一行在全局层面没有启动' }, '全局层面禁用')
              : null,
            disabled && mounts.length > 0
              ? h('span', {
                  className: 'ptTag',
                  title: `同一个包在 ${mounts.length} 个模式的预设里另有挂载，会话里的工具来自那一份`,
                }, '模式内挂载 ' + mounts.length)
              : null,
            h('span', { className: 'ptCount' }, `${list.length} 个工具`),
            // 选择模式：容器头一次圈定整个插件；没有包目录的合成行不给入口。
            entry === undefined
              ? null
              : vc.insightSelection?.button?.('选择本插件', [vc.insightSelection.pluginTarget(entry.moduleName)]),
          ),
          h(
            'div',
            { className: 'ptOwnerBody' },
            h(
              'ul',
              { className: 'ptDepList' },
              list.map((tool) => toolRow(tool, vc, focusName, activityData, activityStatus, activityError)),
            ),
          ),
        )
      }

      /**
       * 一个工具：默认收起，展开是描述与参数 schema。
       * @param {object} tool - 工具记录。
       * @param {object} vc - 视图上下文（schema 原文开关按工具记在这里）。
       * @param {string | null} focusName - 被跳转定位的工具名。
       * @returns {object} React 节点。
       */
      function toolRow(tool, vc, focusName, activityData, activityStatus, activityError, options = {}) {
        const usage = activity?.toolUsage?.(activityData, tool.name)
        const ownerNodes = (options.owners ?? []).map((rowId) => {
          const entry = options.byRow?.get(rowId)
          const label = entry === undefined ? rowId : shortName(entry)
          return entry === undefined || typeof vc.gotoPlugin !== 'function'
            ? h('span', { key: rowId, className: 'ptTag', title: rowId }, label)
            : h('button', {
                key: rowId,
                type: 'button',
                className: 'ptTag ptLink',
                title: (entry.packageName ?? entry.moduleName ?? rowId) + ' · 点击查看插件',
                onClick: () => vc.gotoPlugin(rowId),
              }, label)
        })
        return h(
          'li',
          { key: tool.name },
          h(
            'details',
            {
              className: 'ptToolBlock ptFold ptFoldable',
              // open 只在被跳转定位时给值：给了就是受控，用户点不动；
              // 其余情况留 undefined 让它自己管自己。
              ...(focusName === tool.name ? { open: true, 'data-surface-focus': 'true' } : {}),
            },
            h(
              'summary',
              null,
              h(
                'span',
                {
                  className: 'ptDepKey',
                  // 「仅会话」不再单独占一个标签：它只是一个 scope 说明，挂在名字的悬停里。
                  title: options.unowned === true
                    ? '运行时存在、找不到来源'
                    : options.sourceStatic === true
                      ? '源码扫描存在、运行时找不到'
                      : (tool.scopes ?? []).includes('global') ? undefined : '仅会话：只在会话 scope 里可见，全局视图没有它',
                },
                search.markQuery(tool.name, vc.query),
              ),
              tool.deferLoading ? h('span', { className: 'ptTag', title: '延迟加载：模型真正需要时才载入这份 schema' }, 'lazy') : null,
              options.sourceStatic === true
                ? h('span', { className: 'ptTag', 'data-tone': 'warn', title: '源码扫描存在、运行时找不到' }, '运行时未注册')
                : options.unowned === true
                  ? h('span', { className: 'ptTag', 'data-tone': 'warn', title: '运行时存在、找不到来源' }, '未归属')
                  : null,
              rowEnd(usage !== undefined
                ? h('span', {
                    className: 'ptCount',
                    title: `最近 7 天：${usage.calls} 次调用，${usage.errors} 次错误`,
                  }, `${usage.calls} 次${usage.errors > 0 ? ` · ${usage.errors} 错` : ''}`)
                : null),
            ),
            h(
              'div',
              { className: 'ptFoldBody' },
              options.sourceStatic === true
                ? h('p', { className: 'ptSub', style: { margin: '0 0 6px' } },
                    '来源：',
                    h('span', { className: 'ptChipGroup', style: { gap: '3px' } }, ownerNodes),
                    tool.source?.file === undefined
                      ? null
                      : h('span', { className: 'ptDepValue', title: tool.source.file },
                          `${tool.source.file}${tool.source.line === undefined ? '' : ':' + tool.source.line}`))
                : null,
              activityStatus === 'ready' && usage !== undefined
                ? h('p', { className: 'ptHint', style: { margin: '0 0 8px' } },
                    `最近 7 天：${usage.calls} 次调用 · ${usage.errors} 次错误 · p95 ${activity.formatDuration(usage.p95Ms)} · 最后 ${activity.formatLastUsed(usage.lastUsed)}`)
                : activityStatus === 'error'
                  ? h('p', { className: 'ptError', style: { margin: '0 0 8px' } }, '活动读取失败：' + (activityError ?? '未知错误'))
                  : null,
              tool.description
                ? h('p', { className: 'ptToolDesc', style: { margin: 0 } }, search.markQuery(tool.description, vc.query))
                : h('p', { className: 'ptSub', style: { margin: 0 } },
                    options.sourceStatic === true ? '（源码里没有可静态还原的描述）' : '（无描述）'),
              options.sourceStatic === true
                ? h('p', { className: 'ptHint', style: { margin: '6px 0 0' } },
                    `以下内容来自包源码静态提取，不是运行时 schema${tool.parametersPartial === true ? '；部分字段无法静态还原' : ''}。`)
                : null,
              tool.parameters !== undefined
                ? schema.renderParameters(tool, { vc, source: options.sourceStatic === true ? 'source-tools' : 'tools' })
                : h('p', { className: 'ptSub', style: { margin: '6px 0 0' } },
                    options.sourceStatic === true ? '（源码里没有可静态还原的参数 schema）' : '（无参数 schema）'),
            ),
          ),
        )
      }

      /**
       * 一个模式的工具卡片。
       *
       * 声明值与实测值的出入不再单独占行，收进模式标题的悬停里：
       * 它只在两种读数不一致时出现，常态下把版面留给工具名单。
       */
      function presetLayerCard(layer, vc) {
        const { snapshot, gotoTool } = vc
        const mode = (snapshot.modes ?? []).find((candidate) => candidate.id === layer.presetId)
        return h(
          'div',
          { key: layer.presetId, style: { marginBottom: '14px' } },
          h(
            'div',
            { className: 'ptCardHead', style: { marginBottom: '4px' } },
            h('span', { className: 'ptCardTitle', title: presetNotes(layer) }, mode ? modeTitle(mode) : layer.presetId),
            h('span', { className: 'ptCount' }, `${layer.tools.length} 个工具`),
            h(
              'span',
              { className: 'ptTag', title: layer.measured ? '来源：有活会话，数值来自运行时' : '来源：没有活会话，数值来自声明行的源码扫描' },
              layer.measured ? `实测 · ${layer.sessions.length} 个会话` : '声明值',
            ),
          ),
          h(
            'div',
            { className: 'ptChipGroup', style: { gap: '3px' } },
            layer.tools.map((name) =>
              h(
                'button',
                { key: name, type: 'button', className: 'ptTag ptLink', onClick: () => gotoTool(name), title: '在「按插件来源分类工具集」里查看 schema' },
                search.markQuery(name, vc.query),
              ),
            ),
          ),
        )
      }

      /**
       * 模式卡片的悬停说明：声明行与实测值之间的两处出入。
       * @param {object} layer - 模式预设层的快照。
       * @returns {string | undefined} 多行说明；两边一致时不带 title。
       */
      function presetNotes(layer) {
        const notes = []
        if (layer.absent.length) {
          notes.push(`声明行注册了、实测没出现（${layer.absent.length}）：${layer.absent.join('、')} —— 被平台条件跳过或被本 scope 的 restrict 挡掉`)
        }
        if (layer.unlisted.length) {
          notes.push(`实测出现、声明行的注册记录里没有（${layer.unlisted.length}）：${layer.unlisted.join('、')} —— 运行时动态注册或名字不是源码字面量`)
        }
        return notes.length ? notes.join('\n') : undefined
      }

      /** 工具段附加条件：只有结果数；插件条件由页面壳统一提供。 */
      function renderToolsSegmentFilters(vc) {
        const { snapshot, query } = vc
        const surface = vc.surface ?? {}
        const toolOwner = typeof surface.focusOwner === 'string' && surface.focusOwner.length > 0
          ? surface.focusOwner
          : null
        const attributed = snapshot.tools?.attributed ?? []
        const sourceOnly = Array.isArray(snapshot.tools?.sourceOnly) ? snapshot.tools.sourceOnly : []
        const byRow = new Map((snapshot.entries ?? []).map((entry) => [entry.rowId, entry]))
        const visible = visibleToolsOf(attributed, query, toolOwner, byRow)
        const visibleSourceOnly = visibleToolsOf(sourceOnly, query, toolOwner, byRow)
        // 与视图同一套收窄：读数要把下方「模式预设工具集」也算进去，否则搜到预设层
        // 的工具时这里仍然写着 0。三个集合按名字去重，同一工具挂在多个模式下只算一次。
        const presetLayers = snapshot.tools?.presetLayer ?? []
        const shownNames = toolNameSet(
          visible.map((tool) => tool.name),
          visibleSourceOnly.map((tool) => tool.name),
          visiblePresetLayersOf(presetLayers, query).flatMap((layer) => layer.tools),
        )
        const totalNames = toolNameSet(
          attributed.map((tool) => tool.name),
          sourceOnly.map((tool) => tool.name),
          presetLayers.flatMap((layer) => layer.tools),
        )
        return resultText(shownNames.size, totalNames.size, ' 个工具')
      }

      return { renderToolsSegment, renderToolsSegmentFilters }
    }
  },
})
