/**
 * 插件能力面 · 上下文注入段：每个插件在源码里注册了哪些提示词段与运行时上下文。
 *
 * 与「上下文预演」页的分工：预演回答「首请求真正装配出什么」，这一段只回答
 * 「哪个插件写了哪些注入」，正文来自源码字面量或全局注册表的装配结果，注册点、
 * 接收者作用域与「是否可预演」都按现有提示词贡献模型渲染。
 *
 * 数据全部来自快照，不需要路由；三个一级容器与工具段的溯源口径一致：
 * 按插件来源分组的注入 / 未归属 / 运行时未注册。前两者按插件折叠（`ptOwnerGroup`，
 * 默认展开，区块头提供折叠 / 展开全部），运行时未注册段显示源码正文与注册点，
 * 不提供「预演」。
 *
 * 本文件是一个包内 chunk：入口用 `require.async('./client.surface-prompts.js')` 取它。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.surface-prompts.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h } = React

    return function create(deps) {
      const { resultText, ownerFilterLabel, search, textButton, setDetailsOpen, foldNodes } = deps
      const { promptGroupsOf, missingPromptGroupsOf, PromptFold } = deps.promptContribution

      /** 一段的全部可见行数与种类计数：页头与筛选条共用同一份口径。 */
      function countsOf(groups) {
        let sections = 0
        let contexts = 0
        for (const group of groups) {
          sections += group.sections.length
          contexts += group.contexts.length
        }
        return { sections, contexts, total: sections + contexts }
      }

      /**
       * 一行是否通过名字聚焦与页头搜索。
       *
       * 模板名与展开后的名字都要能匹配：从插件详情点一个 `tool:${name}` 进来时，
       * 传的是源码原名，而清单里显示的是解析后的名字。
       * @param {object} row - 行模型。
       * @param {object} group - 所属分组。
       * @param {string | null} focusName - 名字条件。
       * @param {string} query - 页头搜索词。
       * @param {object} snapshot - 快照。
       * @returns {boolean} 是否保留。
       */
      function matchesRow(row, group, focusName, query, snapshot) {
        if (focusName !== null && row.display !== focusName && row.rawName !== focusName) return false
        if (search.normalizeQuery(query) === '') return true
        return search.matchesQuery(query, [
          row.display,
          row.rawName,
          row.text?.value,
          row.text?.expression,
          group.unowned ? '未归属' : ownerFilterLabel(snapshot, group.owner),
          group.missing === true ? '运行时未注册 源码扫描' : null,
          ...row.sites.map((site) => site.file),
          ...row.sites.map((site) => String(site.line)),
        ])
      }

      /**
       * 只命中注入正文、没命中名字时展开正文。
       *
       * 正文藏在折叠里：筛到一行却什么都看不到，会让人以为搜索没有生效。
       * 与预演页「命中自动展开」同一个约定；名字命中时不必展开，名字本身就是证据。
       * @param {object} row - 行模型。
       * @param {string} query - 页头搜索词。
       * @returns {boolean} 是否强制展开。
       */
      function revealBody(row, query) {
        if (search.normalizeQuery(query) === '') return false
        if (!search.matchesQuery(query, [row.text?.value, row.text?.expression])) return false
        return !search.matchesQuery(query, [row.display, row.rawName])
      }

      /**
       * 一个插件分组：可折叠的 owner 容器，里面是该插件的提示词段与上下文。
       *
       * 容器形态与工具段 / 网络段一致（`details.ptOwnerGroup` + `summary.ptOwnerHead`），
       * 默认展开；插件名是独立按钮，点击跳插件页，必须截断冒泡，否则会顺带收起分组。
       * @param {object} group - 分组。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function ownerFold(group, vc) {
        const modules = group.entry === undefined ? null : group.entry.moduleName
        return h(
          'details',
          { key: group.owner, className: 'ptOwnerGroup', open: true },
          h(
            'summary',
            { className: 'ptOwnerHead' },
            h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
            h(
              'button',
              {
                type: 'button',
                className: 'ptOwnerName',
                title: '来源插件 · 点击在插件页查看',
                onClick: (event) => {
                  event.stopPropagation()
                  vc.gotoPlugin(group.owner)
                },
              },
              ownerFilterLabel(vc.snapshot, group.owner),
            ),
            modules
              ? h('span', { className: 'ptMeta', title: '这个条目加载的模块名' }, modules)
              : null,
            h('span', { className: 'ptCount', title: '这个插件名下的提示词段与运行时上下文总数' }, `注入 ${group.count}`),
            group.entry === undefined
              ? null
              : vc.insightSelection?.button?.('选择本插件', [vc.insightSelection.pluginTarget(group.entry.moduleName)]),
            group.entry === undefined
              ? null
              : vc.insightSelection?.button?.(
                  '只选模糊条目',
                  [...group.sections, ...group.contexts]
                    .filter((row) => row.evidence?.runtimeMissing === true)
                    .map((row) => vc.insightSelection.promptTarget(group.entry.moduleName, row)),
                ),
          ),
          h(
            'div',
            { className: 'ptOwnerBody' },
            groupRows('提示词段', group.sections, group, vc),
            groupRows('运行时上下文', group.contexts, group, vc),
          ),
        )
      }

      /**
       * 一段的行清单；`label` 只说种类，不重复组头的插件名。
       * @param {string} label - 种类标题。
       * @param {object[]} rows - 行模型。
       * @param {object} group - 分组。
       * @param {object} vc - 视图上下文。
       * @returns {object | null} React 节点。
       */
      function groupRows(label, rows, group, vc) {
        if (rows.length === 0) return null
        const hasSiteData = group.unowned ? true : Array.isArray(group.entry?.registrationSites)
        const focusName = typeof vc.surface?.focusName === 'string' && vc.surface.focusName.length > 0
          ? vc.surface.focusName
          : null
        return h(
          React.Fragment,
          null,
          h('p', { className: 'ptSubTitle' }, `${label}（${rows.length}）`),
          h(
            'ul',
            { className: 'ptList' },
            rows.map((row) => h(PromptFold, {
              key: row.rawName,
              row,
              moduleName: group.entry?.moduleName,
              hasSiteData,
              // AI 结论按「模块 + 种类 + 名字」挂行；没有结论时折叠块照旧。
              insightRow: typeof vc.insight?.promptRow === 'function'
                ? vc.insight.promptRow(group.entry?.moduleName, row.kind, row.rawName)
                : undefined,
              insightView: vc.insight,
              // 选择模式：行首勾选框 + 容器头的插件级与模糊条目动作。
              selectionView: vc.insightSelection,
              pickTarget: typeof vc.insightSelection?.promptTarget === 'function'
                ? vc.insightSelection.promptTarget(group.entry?.moduleName, row)
                : undefined,
              focused: focusName !== null && (row.display === focusName || row.rawName === focusName),
              onPreview: (target, kind) => vc.gotoSection(target, kind, ownerFilterLabel(vc.snapshot, group.owner)),
              // 页头搜索会命中名字与注入正文：命中处标出来，用户才知道这一行为什么还在。
              highlight: (value) => search.markQuery(value, vc.query),
              reveal: revealBody(row, vc.query),
            })),
          ),
        )
      }

      /**
       * 上下文注入段正文。
       *
       * 三个一级容器，与工具段的溯源口径一致：
       *   按插件来源分组的注入 —— 运行时注册表里有、源码归属得到；
       *   未归属               —— 运行时注册表里有、源码扫不到 owner；
       *   源码里注册、运行时未注册 —— 源码有注册调用、运行时没有。
       * 三者互斥，计数不重复。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderPromptsSegment(vc) {
        const surface = vc.surface ?? {}
        const query = vc.query ?? ''
        const focusOwner = typeof surface.focusOwner === 'string' && surface.focusOwner.length > 0
          ? surface.focusOwner
          : null
        const focusName = typeof surface.focusName === 'string' && surface.focusName.length > 0
          ? surface.focusName
          : null
        const allGroups = promptGroupsOf(vc.snapshot, vc.preview ?? null)
        const missingGroups = typeof missingPromptGroupsOf === 'function'
          ? missingPromptGroupsOf(vc.snapshot, vc.preview ?? null)
          : []
        const ownedGroups = allGroups.filter((group) => group.unowned !== true)
        const unownedGroups = allGroups.filter((group) => group.unowned === true)

        /** 同一套名字 / 搜索 / 插件条件收窄三组；条件不在这里各写一份。 */
        const narrowGroup = (group) => {
          const sections = group.sections.filter((row) => matchesRow(row, group, focusName, query, vc.snapshot))
          const contexts = group.contexts.filter((row) => matchesRow(row, group, focusName, query, vc.snapshot))
          return { ...group, sections, contexts, count: sections.length + contexts.length }
        }
        const pickGroups = (groups) => groups
          .filter((group) => focusOwner === null || group.owner === focusOwner)
          .map(narrowGroup)
          .filter((group) => group.count > 0)

        const visibleOwned = pickGroups(ownedGroups)
        const visibleUnowned = pickGroups(unownedGroups)
        const visibleMissing = pickGroups(missingGroups)
        const shown = countsOf([...visibleOwned, ...visibleUnowned, ...visibleMissing])
        const unownedShown = countsOf(visibleUnowned)
        const missingShown = countsOf(visibleMissing)
        const sourceCount = new Set([
          ...visibleOwned.map((group) => group.owner),
          ...visibleMissing.map((group) => group.owner),
        ]).size + (visibleUnowned.length > 0 ? 1 : 0)
        // 旧快照没有 registrationSites：仍能列出注册名与装配正文，但作用域判断不可用。
        const siteDataMissing = [...allGroups, ...missingGroups].some((group) => group.entry !== undefined
          && !Array.isArray(group.entry.registrationSites)
          && group.count > 0)

        const emptyNode = focusName !== null
          ? h('p', { className: 'ptHint' }, `这个条件下没有名为「${focusName}」的提示词注入。`)
          : focusOwner !== null
            ? h('p', { className: 'ptHint' }, focusOwner === '__none'
                ? '当前快照里没有未归属的提示词注入'
                : `当前快照里没有归属插件「${ownerFilterLabel(vc.snapshot, focusOwner)}」的提示词注入`)
            : search.normalizeQuery(query) !== ''
              ? search.renderQueryEmpty({ noun: '提示词注入', onClear: () => vc.setQuery?.('') })
              : h('p', { className: 'ptHint' }, '这个条件下没有提示词注入。')

        // 三个容器都不存在时保留空态；只有一部分存在时不喊「没有匹配」。
        const showOwnedSection = visibleOwned.length > 0
          || (visibleUnowned.length === 0 && visibleMissing.length === 0)

        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'ptChipGroup', style: { marginBottom: '8px' } },
            // 计数跟着当前插件 / 搜索条件走，和下方列表、筛选条的「显示 N / 总数」同口径。
            h('span', { className: 'ptCount', title: '当前条件下的注入总数' }, `共 ${shown.total} 处`),
            h('span', { className: 'ptCount', title: 'systemPrompt.section 注册的段落' }, `提示词段 ${shown.sections}`),
            h('span', { className: 'ptCount', title: 'systemPrompt.context 注册的运行时上下文' }, `运行时上下文 ${shown.contexts}`),
            h('span', { className: 'ptCount', title: '当前条件下有注入的插件数，未归属单独一组' }, `来源 ${sourceCount}`),
            unownedShown.total > 0
              ? h('span', { className: 'ptCount', title: '运行时存在、找不到来源' }, `未归属 ${unownedShown.total}`)
              : null,
            missingShown.total > 0
              ? h('span', { className: 'ptCount', title: '源码扫描存在、运行时找不到' }, `运行时未注册 ${missingShown.total}`)
              : null,
          ),
          siteDataMissing
            ? h('p', { className: 'ptHint', style: { color: 'var(--pt-warn)' } }, '这次快照没有带注册点数据：只能列出注册名与已装配的文本。')
            : null,
          shown.total === 0
            ? emptyNode
            : h(
                React.Fragment,
                null,
                showOwnedSection
                  ? h(
                      'details',
                      { key: 'prompts-by-owner', className: 'ptSectionFold', open: true },
                      h(
                        'summary',
                        { className: 'ptSectionHead' },
                        h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                        h(
                          'span',
                          {
                            className: 'ptSectionTitle',
                            title: '运行时注册表里有、源码归属得到的注入，按 owners 归到插件；未归属与运行时未注册在下方单独成段',
                          },
                          '按插件来源分组的注入',
                        ),
                        h('span', { className: 'ptCount' }, `${countsOf(visibleOwned).total} 处 · ${visibleOwned.length} 个来源`),
                        // 动作放在 summary 里会连带开关这一节，所以整组截断冒泡。
                        h(
                          'span',
                          { className: 'ptActions', onClick: (event) => event.stopPropagation() },
                          textButton('折叠全部', () => setDetailsOpen(foldNodes('.ptBody details.ptOwnerGroup'), false), { title: '收起所有插件分组' }),
                          textButton('展开全部', () => setDetailsOpen(foldNodes('.ptBody details.ptOwnerGroup'), true), { title: '展开所有插件分组' }),
                        ),
                      ),
                      h('div', { className: 'ptSectionBody' }, visibleOwned.map((group) => ownerFold(group, vc))),
                    )
                  : null,
                visibleUnowned.length === 0
                  ? null
                  : h(
                      'details',
                      { key: 'prompts-unowned', className: 'ptSectionFold', open: true },
                      h(
                        'summary',
                        { className: 'ptSectionHead' },
                        h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                        h('span', {
                          className: 'ptSectionTitle',
                          title: '运行时注册表里有这些注入，但源码扫描没有定位到注册它们的插件；正文与顺序来自运行时注册表',
                        }, '未归属'),
                        h('span', { className: 'ptCount' }, `${unownedShown.total} 处`),
                        h('span', { className: 'ptMeta' }, '运行时存在 · 找不到来源'),
                      ),
                      h(
                        'div',
                        { className: 'ptSectionBody' },
                        h('p', { className: 'ptSub', style: { margin: '0 0 6px' } },
                          '这些注入在当前运行时注册表里，但源码扫描没有定位到注册它们的插件；正文与顺序来自运行时注册表。'),
                        visibleUnowned.map((group) => h(
                          React.Fragment,
                          { key: 'unowned' },
                          groupRows('提示词段', group.sections, group, vc),
                          groupRows('运行时上下文', group.contexts, group, vc),
                        )),
                      ),
                    ),
                visibleMissing.length === 0
                  ? null
                  : h(
                      'details',
                      { key: 'prompts-missing', className: 'ptSectionFold', open: true },
                      h(
                        'summary',
                        { className: 'ptSectionHead' },
                        h('span', { className: 'ptChevron', 'aria-hidden': 'true' }, '▶'),
                        h('span', {
                          className: 'ptSectionTitle',
                          title: '源码扫描有注册调用，但当前运行时提示词注册表与首请求预演都没有这些名字；正文来自源码静态扫描',
                        }, '运行时未注册'),
                        h('span', { className: 'ptCount' }, `${missingShown.total} 处`),
                        h('span', { className: 'ptMeta' }, '源码扫描 · 运行时缺失'),
                      ),
                      h(
                        'div',
                        { className: 'ptSectionBody' },
                        h('p', { className: 'ptSub', style: { margin: '0 0 6px' } },
                          '这些名字只出现在源码扫描里，当前全局提示词注册表与首请求预演都没有它们；可能只在会话 / 子代理作用域、条件注册，或本次没有注册成功。'),
                        visibleMissing.map((group) => ownerFold(group, vc)),
                      ),
                    ),
              ),
        )
      }

      /**
       * 上下文注入段筛选：只有结果数；插件条件由页面壳统一提供。
       * @param {object} vc - 视图上下文。
       * @returns {object} React 节点。
       */
      function renderPromptsSegmentFilters(vc) {
        const surface = vc.surface ?? {}
        const query = vc.query ?? ''
        const focusOwner = typeof surface.focusOwner === 'string' && surface.focusOwner.length > 0
          ? surface.focusOwner
          : null
        const focusName = typeof surface.focusName === 'string' && surface.focusName.length > 0
          ? surface.focusName
          : null
        const groups = typeof missingPromptGroupsOf === 'function'
          ? [...promptGroupsOf(vc.snapshot, vc.preview ?? null), ...missingPromptGroupsOf(vc.snapshot, vc.preview ?? null)]
          : promptGroupsOf(vc.snapshot, vc.preview ?? null)
        const total = countsOf(groups)
        let shown = 0
        for (const group of groups) {
          if (focusOwner !== null && group.owner !== focusOwner) continue
          shown += group.sections.filter((row) => matchesRow(row, group, focusName, query, vc.snapshot)).length
            + group.contexts.filter((row) => matchesRow(row, group, focusName, query, vc.snapshot)).length
        }
        return resultText(shown, total.total, ' 处注入')
      }

      return { renderPromptsSegment, renderPromptsSegmentFilters }
    }
  },
})
