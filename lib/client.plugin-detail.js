/**
 * 插件详情：选中行的若干段事实与控制区。
 *
 * 从 `client.plugins.js` 拆出，原因是后者已接近单文件 1000 行上限；行为与
 * 渲染顺序完全不变。工厂返回 `{ Detail }`，由 `client.plugins.js` 通过 deps 取用。
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.plugin-detail.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useEffect } = React

    return function create(deps) {
      const {
        shortId, textButton, rowEnd, depList, fact, layerLabel, modeMountsOf,
        effects, activity, promptContribution, NETWORK_SITE_GROUPS, shortTarget,
      } = deps
      // 提示词贡献的模型与折叠视图独立一个 chunk：能力面的「上下文注入」段要复用
      // 同一份，两处各写一份迟早会让标签、落点判断与文案漂移。
      const { promptRowsOf, PromptFold } = promptContribution ?? {}

      /** 「其它注册」的分组名：能力面五段之外、但源码里确实发生了的注册。 */
      const EVIDENCE_LABELS = {
        services: '服务',
        events: '事件监听',
        slots: '客户端槽位',
        locales: '语言包',
        requestHooks: '请求级注入',
        globalPatches: '全局改写',
      }

      /**
       * 「其它注册」各桶的悬停说明。
       *
       * 桶标题只给类别名（服务 / 事件监听 / …），单看名字猜不出「这类行为做什么、
       * 什么时候该看它」，所以每桶配一句作用说明，跟着标题走而不是堆在块尾。
       */
      const EVIDENCE_TIPS = {
        services: '向 Cordis 容器注册一个可供其它插件 inject 的服务',
        events: '订阅 Cordis 生命周期或宿主事件，是插件的「被动行为」入口',
        slots: '在宿主界面注册 UI 插槽（侧边栏 slot、主面板、按钮等），只存在于浏览器端',
        locales: '注册语言表，供插件自己的界面文案与显示名做本地化',
        requestHooks: '每次模型请求装配时改写系统提示词、追加文本或工具——绕过 systemPrompt 注册表的注入路径',
        globalPatches: '拦截所有网络出口的全局层行为（代理、加 header、监控），或者启动子进程（标记 child-process）',
      }

      /** 「名字在运行时生成」按注册字段分组时的字段名。 */
      const FIELD_LABELS = {
        tools: '工具',
        commands: '命令',
        runtimeSkills: '技能',
        llmProviders: '模型 provider',
        mcpServers: 'MCP',
        routePaths: '路由',
        sections: '提示词段',
        contexts: '运行时上下文',
        variables: '提示词变量',
      }

      /**
       * 源码扫描范围的一句话。
       *
       * 这句话的存在理由是「扫不到」与「这里没有」必须能分开：入口不在 `lib/`、
       * 文件被上限截断、名字在运行时生成，三种情况在界面上长得一样，但结论完全不同。
       * @param {object | undefined} coverage - 条目上的 `scanCoverage`。
       * @returns {string | undefined} 展示文本。
       */
      function scanCoverageText(coverage) {
        if (coverage === undefined || coverage === null) return undefined
        if (coverage.mode === 'none' || (coverage.filesRead ?? 0) === 0) {
          return '没有读到源码：包目录或清单入口不可用'
        }
        const truncated = coverage.truncated ?? {}
        const reasons = [
          truncated.files ? '文件数上限' : null,
          truncated.bytes ? '总字符上限' : null,
          truncated.file ? '单文件上限' : null,
          truncated.time ? '时间预算' : null,
        ].filter(Boolean)
        const entry = coverage.entry === undefined ? '目录遍历' : coverage.entry
        return [
          `入口 ${entry}`,
          `读取 ${coverage.filesRead} 个文件`,
          // 浏览器懒加载 chunk 不是宿主证据，跳过它们不算「没读完」：分开写一句。
          (coverage.skippedClient ?? 0) > 0 ? `跳过客户端 chunk ${coverage.skippedClient} 个` : null,
          reasons.length > 0 ? `已截断（${reasons.join('、')}）` : null,
        ].filter(Boolean).join(' · ')
      }

      /**
       * 详情字段的一句话解释。
       *
       * 绑定在字段名的 `title` 上，悬停即见；这样同一份解读不再以
       * `ptSectionNote` 的形式长期占版面。
       */
      const FACT_TIPS = {
        rowId: '插件声明使用的id；同一个包被挂载成多行时，列表与选择器靠它区分',
        entryId: 'Loader树里的运行时实例id',
        loadIndex: '加载顺序就是组合文件的声明顺序',
        module: '这个条目加载的模块名',
        packageName: '从模块名解析出的包名',
        version: '包声明的版本',
        packageDir: '包在磁盘上的目录',
        face: 'host = 宿主/管理侧（Node/Cordis）：工具、服务、存储与权限等；client = 浏览器侧（dsh.client）：负责面板与交互',
        description: '包提供的本地化描述',
        metaError: '读取包元信息时发生的错误',
        enabled: '当自身未被禁用且祖先 group 也没有被禁用时为启用',
        modeMounts: '这一行在全局层面没有启动，但同一个包由这些模式的预设在会话里挂载，调用与工具可见性来自那一份',
        inheritedDisabled: '插件自身没有禁用，但祖先 group 被禁用',
        disabledExpr: '组合文件里的条件禁用表达式',
        disabledValue: 'true 表示禁用，false 表示启用',
        phase: 'active = 已激活；pending = 等待依赖；loading / unloading = 正在切换；failed = 启动失败；无存活 fiber = 未挂载',
        diagnostic: 'fiber 启动失败时的错误信息',
        config: '插件收到的生效配置，可能包含凭据',
        source: '来源： profile patch（插件市场等 ） / base / web-app / profile / 运行时挂载 / 模式挂载等',
        layerVersion: '插件所属的组合包（bundle）以及版本',
        override: 'patch 层按行id覆盖 config、disabled 等的键内容',
        requires: '插件生效前需要等待的服务，没有提供者时会停在 pending；由宿主上下文提供的服务不算缺失',
        provides: '插件注册和对外提供的服务，停掉后消费者会失去依赖',
        clientDeps: '页面浏览方面（dsh.client）声明需要的的模块依赖',
        behavior: 'Cordis fiber 登记的副作用，与能力贡献重叠的类别只保留计数',
      }

      /** 选中行的若干段事实。 */
      function Detail({ entry, snapshot, modeMounts, preview, byId, onOpenTool, onOpenSection, onOpenPlugin, onOpenSurface, onPreviewDisable, anchorId, onClose, usage, activityStatus, activityError, control, sessions, reload, insight }) {
        // 被跳转定位时把详情滚进视野。
        //
        // 展开发生在虚拟的高度里，浏览器不会自己滚动；而滚动容器不是 window，
        // 是外层 .ptBody（overflow:auto）。所以用 scrollIntoView 并让它自己找容器。
        useEffect(() => {
          if (anchorId === undefined) return
          const node = document.getElementById(anchorId)
          if (node === null || typeof node.scrollIntoView !== 'function') return
          node.scrollIntoView({ block: 'center', behavior: 'auto' })
        }, [anchorId])

        // 全局行禁用但模式里另有挂载时，「禁用」与「有调用」说的是两份东西。
        const mounts = (modeMounts ?? modeMountsOf(snapshot)).get(entry.moduleName) ?? []
        const mountLabels = mounts.map((mount) => (mount.conditional ? `${mount.label}（条件）` : mount.label))
        const presetActivity = !entry.enabled && mounts.length > 0

        /** 服务里的运行时条目 id 渲染成可跳转的名字；对方不是插件时退回纯文本。 */
        const linksOf = (ids) => ids.map((id, index) => {
          const target = byId.get(id)
          if (target === undefined) return h(React.Fragment, { key: id + index }, index === 0 ? null : '、', shortId(id, byId))
          return h(
            React.Fragment,
            { key: id + index },
            index === 0 ? null : '、',
            h('button', {
              type: 'button',
              className: 'ptTag ptLink',
              title: '在插件页展开 ' + (target.rowId ?? target.entryId ?? target.moduleName),
              onClick: () => onOpenPlugin?.(target.rowId),
            }, shortId(id, byId)),
          )
        })

        /**
         * 跳到插件能力面并按本行收窄。
         *
         * 组级跳转只传 owner：源码扫描的名字不一定出现在运行时清单里（可能只在
         * 别的条件、或根本没注册），落到「这个插件在那一段里的全部条目」比落到
         * 一个查不到的名字更像诊断结果。条目级跳转（提示词名）才补 name。
         * @param {'tools' | 'prompts' | 'skills' | 'commands' | 'network'} segment - 目标段。
         * @param {string} [name] - 可选的条目名。
         */
        const openSurfaceOfEntry = (segment, name) => {
          if (typeof onOpenSurface !== 'function') return
          onOpenSurface(segment, typeof name === 'string' && name.length > 0
            ? { owner: entry.rowId, name }
            : { owner: entry.rowId })
        }

        /**
         * 直连调用点的可搜文本：端点 + 文件:行号。
         *
         * 端点可能被多个调用点共用，文件:行号才是唯一的；两个词是 AND 关系，
         * 落点因此只剩这一条。端点缺席时只留地址。
         * @param {object} site - 源码调用点。
         * @returns {string} 页头搜索词。
         */
        const networkSiteQuery = (site) => {
          const address = `${site.file}:${site.line}`
          return typeof site.target === 'string' && site.target.length > 0
            ? `${site.target} ${address}`
            : address
        }

        /**
         * 跳到网络段，并把这一条的搜索词写进页头输入框。
         *
         * 只按 owner 收窄对上百条的网络表没有定位作用；搜索词落在页头，
         * 用户一眼能看到「为什么只剩这一条」，也能一键清掉。
         * @param {string} text - 条目在能力面网络段里的可搜文本。
         */
        const openNetworkOf = (text) => {
          if (typeof onOpenSurface !== 'function') return
          const query = typeof text === 'string' && text.length > 0 ? text : undefined
          onOpenSurface('network', query === undefined
            ? { owner: entry.rowId }
            : { owner: entry.rowId, query })
        }

        const hostRequires = new Set(entry.hostRequires ?? [])
        const requires = entry.requires.map((name) => {
          const providers = snapshot.services[name]?.providers ?? []
          const hostProvided = hostRequires.has(name)
          return {
            key: name,
            node: h(
              React.Fragment,
              null,
              h('span', { className: 'ptDepKey' }, name),
              providers.length
                ? h('span', { className: 'ptDepValue' }, '← ', linksOf(providers))
                // Loader 自己的服务与宿主在挂树之前 provide() 的服务没有 Loader 行；
                // 能解析出来就说明不缺失，不能因为索引里没有就写成 pending。
                : hostProvided
                  ? h(
                      'span',
                      {
                        className: 'ptDepValue',
                        title: '由宿主上下文提供，没有对应的 Loader 行',
                      },
                      '← 宿主上下文（不在 Loader 树里）',
                    )
                  : h('span', { className: 'ptDepValue ptMissing' }, '← 无提供者（停在 pending）'),
            ),
          }
        })
        const provides = entry.provides.map((name) => {
          const consumers = snapshot.services[name]?.consumers ?? []
          return {
            key: name,
            node: h(
              React.Fragment,
              null,
              h('span', { className: 'ptDepKey' }, name),
              h(
                'span',
                { className: 'ptDepValue' },
                consumers.length ? h(React.Fragment, null, '→ ', linksOf(consumers)) : '→ 无消费者',
              ),
            ),
          }
        })
        const clientDeps = [...entry.clientInject, ...entry.clientExternal].map((name) => ({
          key: name,
          node: h(
            React.Fragment,
            null,
            h('span', { className: 'ptDepKey' }, name),
            h('span', { className: 'ptDepValue' }, '客户端模块依赖'),
          ),
        }))
        const hasServices = requires.length + provides.length + clientDeps.length > 0
        // 客户端模块不是 host 服务，不能并进「需要」；但在标题里单独计数，
        // 读者才不会以为这一板块只有服务供需两类。
        const serviceCounts = `需要 ${requires.length} · 提供 ${provides.length}${clientDeps.length > 0 ? ` · 客户端 ${clientDeps.length}` : ''}`
        const regs = entry.registrations ?? {}
        const regTools = regs.tools ?? []
        const regSectionNames = regs.sections ?? []
        const regContextNames = regs.contexts ?? []
        const regSkills = regs.runtimeSkills ?? []
        const regCommands = regs.commands ?? []
        // 网络与能力面同一套三段口径：受控出口 / 入站入口 / 直连出口。
        // 前两段是源码里读到的注册名，第三段是源码里直接写出的调用点——
        // 证据等级不同，所以不并成一张清单，避免把「写了调用」读成「注册了能力」。
        const regControlled = [
          ['模型 provider', regs.llmProviders ?? []],
          ['Web 搜索', regs.webSearch ?? []],
          ['Web 抓取', regs.webFetch ?? []],
          ['MCP server', regs.mcpServers ?? []],
        ].filter(([, names]) => names.length > 0)
        const regInbound = regs.routePaths ?? []
        const regControlledCount = regControlled.reduce((sum, [, names]) => sum + names.length, 0)
        // 直接发请求的插件不会登记到任何注册表，只能靠源码规则表补。
        const regNetworkSites = regs.networkSites ?? []
        // 「其它注册」：能力面五段之外的静态证据（服务 / 事件 / 槽位 / 语言包 /
        // 请求级注入 / 全局改写）。它们不进预演装配，也不参与「失去判定」。
        const regEvidence = [
          ['services', regs.evidence?.services ?? []],
          ['events', regs.evidence?.events ?? []],
          ['slots', regs.evidence?.slots ?? []],
          ['locales', regs.evidence?.locales ?? []],
          ['requestHooks', regs.evidence?.requestHooks ?? []],
          ['globalPatches', regs.evidence?.globalPatches ?? []],
        ].filter(([, list]) => list.length > 0)
        // 名字在运行时生成：能定位到调用点，但拿不到名字。与「没写」是两件事。
        const regDynamic = Object.entries(regs.dynamic ?? {}).filter(([, list]) => Array.isArray(list) && list.length > 0)
        const coverageText = scanCoverageText(entry.scanCoverage)
        // 旧快照没有 registrationSites；那种情况下退回「按全局注册表判断」的旧行为，
        // 不能因为缺数据把整块注册项都变成死链。
        const hasSiteData = Array.isArray(entry.registrationSites)
        // 配置值直接来自快照（options.config）；旧快照只有字段名时退回名字列表。
        const configRows = Array.isArray(entry.configEntries) ? entry.configEntries : []
        const configNode = configRows.length
          ? h(
              'ul',
              { className: 'ptConfigList' },
              configRows.map((row) => h(
                'li',
                { key: row.key },
                h('code', { className: 'ptConfigKey' }, row.key),
                h('span', { className: 'ptConfigEquals' }, '='),
                h('code', { className: 'ptConfigValue' }, row.value),
              )),
            )
          : (entry.configKeys?.length ? h('code', null, entry.configKeys.join(', ')) : null)

        // 控制是唯一会写宿主状态的一段：先算好节点，再和分隔线一起放到最后。
        const controlNode = control?.renderControlSection?.(entry, { control, sessions, reload, onPreviewDisable }) ?? null

        // 插件级 AI 结论：只读展示，与上面的源码事实分栏；没有结论时不占标题。
        const insightRow = typeof insight?.pluginRow === 'function' ? insight.pluginRow(entry.moduleName) : undefined

        /**
         * 渲染一组提示词贡献。
         *
         * 模型与折叠视图都在 `client.prompt-contribution.js`：能力面的「上下文注入」
         * 段用的是同一份，两处才能对同一个名字给出一致的落点判断与标签。
         * @param {'section' | 'context'} kind - 贡献种类。
         * @param {string[]} names - 源码扫描出的名字。
         * @param {string} label - 组标题。
         * @param {string} note - 组标题的悬停说明。
         * @returns {object | null} React 节点。
         */
        const renderContributionGroup = (kind, names, label, note) => {
          if (names.length === 0 || typeof promptRowsOf !== 'function' || typeof PromptFold !== 'function') return null
          const rows = promptRowsOf(entry, snapshot, preview)[kind === 'context' ? 'contexts' : 'sections']
          return h(
            React.Fragment,
            null,
            h(
              'div',
              { className: 'ptChipGroup', style: { marginTop: '6px' } },
              h('span', { className: 'ptSub', title: note }, `${label} ${names.length}`),
            ),
            h(
              'ul',
              { className: 'ptList', style: { marginTop: '4px' } },
              rows.map((row) => h(PromptFold, {
                key: row.rawName,
                row,
                moduleName: entry.moduleName,
                hasSiteData,
                // 名字点击落到「上下文注入」段并按这个插件 + 名字收窄；预演是次级动作。
                onNameClick: typeof onOpenSurface === 'function'
                  ? () => openSurfaceOfEntry('prompts', row.rawName)
                  : undefined,
                onPreview: row.linkable
                  ? (name, rowKind) => onOpenSection(name, rowKind, entry.moduleName)
                  : undefined,
                onSearch: () => onOpenSection(row.target ?? row.display, kind, entry.moduleName),
              })),
            ),
          )
        }

        /**
         * 能力贡献的一个子块：统一的头行（标题 / 计数 / 跳转）+ 内容。
         *
         * 有内容的子块才用同一种形状，用户扫一眼就知道「哪里有计数、哪里能跳」；
         * 计数是读数不是状态，走右簇，不用胶囊。`link: false` 用于能力面没有对应
         * 段落的分类（例如「其它注册」），这时只给计数，不给一个点了没反应的入口。
         * @param {{label: string, count: string, segment?: string, body: object, link?: boolean, title?: string}} props - 子块。
         * @returns {object} React 节点。
         */
        const subBlock = ({ label, count, segment, body, link = true, title }) => h(
          'div',
          { className: 'ptSubSection' },
          h(
            'div',
            { className: 'ptSectionHead' },
            // `title` 只用来说明「这一块回答什么问题」；没有对应段落可跳的分类靠它自解释。
            h('span', { className: 'ptSubTitle', title }, label),
            rowEnd(
              h('span', { className: 'ptCount' }, count),
              link && typeof onOpenSurface === 'function'
                ? textButton('在插件能力面查看', () => openSurfaceOfEntry(segment), { title: `在插件能力面只看归属这个插件的${label}` })
                : null,
            ),
          ),
          body,
        )

        /**
         * 能力贡献的子块。
         *
         * 只列这个插件真的有的能力；某类一条注册点都没有时，连标题都不出——
         * 空标题加一句「没有找到」只会把详情撑长。运行时归属不在这里重复，
         * 统一以底部一个跳转指向插件能力面。
         */
        const contributionBlocks = [
          regTools.length > 0
            ? subBlock({
                label: '工具',
                count: `${regTools.length} 个`,
                segment: 'tools',
                body: h(
                  'div',
                  { className: 'ptChipGroup' },
                  regTools.map((name) => h(
                    'button',
                    { key: name, type: 'button', className: 'ptTag ptLink', title: '在插件能力面 · 工具段查看该工具', onClick: () => onOpenTool(name) },
                    name,
                  )),
                ),
              })
            : null,
          regSectionNames.length + regContextNames.length > 0
            ? subBlock({
                label: '上下文注入',
                count: `${regSectionNames.length + regContextNames.length} 处`,
                segment: 'prompts',
                body: h(
                  React.Fragment,
                  null,
                  renderContributionGroup('section', regSectionNames, '提示词段', '系统提示词段；可定位 = 全局注册表或当前预演里有这个落点'),
                  renderContributionGroup('context', regContextNames, '运行时上下文', '以 runtime-context 消息注入，不属于系统提示词；可定位 = 当前预演的消息分段里有这个名字'),
                ),
              })
            : null,
          regSkills.length + regCommands.length > 0
            ? subBlock({
                label: '技能与命令',
                count: `技能 ${regSkills.length} · 命令 ${regCommands.length}`,
                segment: regSkills.length > 0 ? 'skills' : 'commands',
                body: h(
                  React.Fragment,
                  null,
                  regSkills.length
                    ? h(
                        'div',
                        { className: 'ptChipGroup' },
                        h('span', { className: 'ptSub' }, `技能 ${regSkills.length}`),
                        regSkills.map((name) => (typeof onOpenSurface === 'function'
                          ? h('button', {
                              key: 'skill:' + name,
                              type: 'button',
                              className: 'ptTag ptLink',
                              title: '在插件能力面 · 技能段只看归属这个插件的条目',
                              onClick: () => openSurfaceOfEntry('skills'),
                            }, name)
                          : h('span', { key: 'skill:' + name, className: 'ptTag', title: '源码里的注册名；运行时是否可见以能力面为准' }, name))),
                      )
                    : null,
                  regCommands.length
                    ? h(
                        'div',
                        { className: 'ptChipGroup', style: { marginTop: '6px' } },
                        h('span', { className: 'ptSub' }, `命令 ${regCommands.length}`),
                        regCommands.map((name) => (typeof onOpenSurface === 'function'
                          ? h('button', {
                              key: 'command:' + name,
                              type: 'button',
                              className: 'ptTag ptLink',
                              title: '在插件能力面 · 命令段只看归属这个插件的条目',
                              onClick: () => openSurfaceOfEntry('commands'),
                            }, '/' + name)
                          : h('span', { key: 'command:' + name, className: 'ptTag', title: '源码里的注册名；运行时是否可见以能力面为准' }, '/' + name))),
                      )
                    : null,
                ),
              })
            : null,
          regControlled.length + regInbound.length + regNetworkSites.length > 0
            ? subBlock({
                label: '网络',
                // 与能力面网络段同序同词：先受控、再入站、最后直连。
                count: [
                  regControlledCount > 0 ? `受控出口 ${regControlledCount}` : null,
                  regInbound.length > 0 ? `入站入口 ${regInbound.length}` : null,
                  regNetworkSites.length > 0 ? `直连出口 ${regNetworkSites.length}` : null,
                ].filter(Boolean).join(' · '),
                segment: 'network',
                body: h(
                  'div',
                  { className: 'ptTierGroup' },
                  regControlled.length > 0
                    ? h(
                        React.Fragment,
                        null,
                        h('p', {
                          className: 'ptTierTitle',
                          title: '经 Cordis 内核注册或配置的受控通道；这里列的是源码里读到的注册名，运行时是否存在以能力面为准',
                        }, '受控出口'),
                        regControlled.map(([label, names]) => h(
                          'div',
                          { key: label, className: 'ptChipGroup' },
                          h('span', { className: 'ptMeta' }, label + ' ' + names.length),
                          names.map((name) => (typeof onOpenSurface === 'function'
                            ? h('button', {
                                key: label + ':' + name,
                                type: 'button',
                                className: 'ptTag ptLink',
                                title: '在插件能力面 · 网络段只看这一条（顶部搜索框会填入它的名字）',
                                onClick: () => openNetworkOf(name),
                              }, name)
                            : h('span', { key: label + ':' + name, className: 'ptTag', title: '源码里的注册名；运行时以能力面为准' }, name))),
                        )),
                      )
                    : null,
                  regInbound.length > 0
                    ? h(
                        React.Fragment,
                        null,
                        h('p', {
                          className: 'ptTierTitle',
                          title: '本机对外开放的路由，完整清单（含运行时注册标签）以能力面为准',
                        }, '入站入口'),
                        // 组名已经说明这是路由，chip 上不再重复「路由」。
                        h(
                          'div',
                          { className: 'ptChipGroup' },
                          regInbound.map((name) => (typeof onOpenSurface === 'function'
                            ? h('button', {
                                key: 'route:' + name,
                                type: 'button',
                                className: 'ptTag ptLink',
                                title: '在插件能力面 · 网络段只看这一条（顶部搜索框会填入它的路径）',
                                onClick: () => openNetworkOf(name),
                              }, name)
                            : h('span', { key: 'route:' + name, className: 'ptTag', title: '源码里的路由路径；运行时是否存在以能力面为准' }, name))),
                        ),
                      )
                    : null,
                  regNetworkSites.length > 0
                    ? h(
                        React.Fragment,
                        null,
                        h('p', {
                          className: 'ptTierTitle',
                          title: '源码里直接构建的调用点，可能绕过 DSH 受控出口；相对路径归为本地路径，运行时变量的端点无法静态识别',
                        }, '直连出口（源码静态证据）'),
                        h(
                          'ul',
                          { className: 'ptList' },
                          regNetworkSites.map((site) => h(
                            'li',
                            { key: [site.file, site.line, site.label, site.kind, site.target ?? ''].join('|'), className: 'ptSurfaceRow' },
                            h(
                              'span',
                              { className: 'ptName' },
                              typeof onOpenSurface === 'function'
                                ? h('button', {
                                    type: 'button',
                                    className: 'ptLink',
                                    title: '在插件能力面 · 网络段只看这一条（顶部搜索框会填入端点与文件:行号）',
                                    onClick: () => openNetworkOf(networkSiteQuery(site)),
                                  }, h('code', null, site.label))
                                : h('code', null, site.label),
                              h('span', { className: 'ptModule', style: { display: 'block' } }, site.file + ':' + site.line),
                            ),
                            site.target !== undefined
                              // 正文按展示宽度省略；悬停用完整端点。
                              ? h('span', { className: 'ptSub', title: site.target }, shortTarget(site.target))
                              : typeof site.targetHint === 'string' && site.targetHint.length > 0
                                ? h('span', { className: 'ptSub', title: '静态扫描无法求值：' + site.targetHint }, '端点值：' + site.targetHint)
                                : null,
                            // 一个条目只挂一个类别标签：分组本身已经区分「调用形状」与
                            // 「配置键」，再叠一个「调用 / 配置」标签会在 config 行出现两个「配置」。
                            h('span', {
                              className: 'ptTag',
                              title: NETWORK_SITE_GROUPS[site.group]?.tip ?? '源码里匹配到的网络调用点',
                            }, NETWORK_SITE_GROUPS[site.group]?.label ?? site.group),
                          )),
                        ),
                      )
                    : null,
                ),
              })
            : null,
          // 其它注册：五类能力之外、源码里确实发生了的注册。没有对应能力面段落，
          // 所以只给计数，不给跳转。
          regEvidence.length > 0
            ? subBlock({
                label: '其它注册',
                count: regEvidence.reduce((sum, [, list]) => sum + list.length, 0) + ' 处',
                link: false,
                // 这一块没有对应的能力面段落，标题必须自己说清「它记录的是什么」，
                // 否则六个桶读起来像是能力面五段的遗漏项。
                title: '记录插件能力面的内容之外发生了的其它类别的注册行为',
                body: h(
                  React.Fragment,
                  null,
                  h('p', { className: 'ptHint', style: { margin: '0 0 6px' } },
                    '源码静态证据：这些注册不进上下文预演，也不参与禁用预演的「会失去」判定'),
                  regEvidence.map(([bucket, list]) => h(
                    'div',
                    { key: bucket, className: 'ptSubSection' },
                    h('span', { className: 'ptSub', title: EVIDENCE_TIPS[bucket] }, `${EVIDENCE_LABELS[bucket]} ${list.length}`),
                    h(
                      'ul',
                      { className: 'ptList' },
                      list.map((item) => h(
                        'li',
                        { key: [item.file, item.line, item.name ?? '', item.expression].join('|'), className: 'ptSurfaceRow' },
                        h(
                          'span',
                          { className: 'ptName' },
                          item.name !== undefined ? h('code', null, item.name) : h('code', null, item.expression),
                          h('span', { className: 'ptModule', style: { display: 'block' } }, `${item.file}:${item.line}`),
                        ),
                        h('span', { className: 'ptSub', title: item.expression }, item.expression),
                      )),
                    ),
                  )),
                ),
              })
            : null,
          // 运行时生成的名字：能定位调用点，但拿不到名字。与「源码里没写」是两件事。
          regDynamic.length > 0
            ? subBlock({
                label: '名字在运行时生成',
                count: regDynamic.reduce((sum, [, list]) => sum + list.length, 0) + ' 处',
                link: false,
                body: h(
                  React.Fragment,
                  null,
                  h('p', { className: 'ptHint', style: { margin: '0 0 6px' } },
                    '源码里有注册调用，但名字来自运行时的变量或清单，静态扫描拿不到，这些能力无法归属'),
                  regDynamic.map(([field, list]) => h(
                    'div',
                    { key: field, className: 'ptSubSection' },
                    h('span', { className: 'ptSub' }, `${FIELD_LABELS[field] ?? field} ${list.length}`),
                    h(
                      'ul',
                      { className: 'ptList' },
                      list.map((item) => h(
                        'li',
                        { key: [item.file, item.line, item.expression].join('|'), className: 'ptSurfaceRow' },
                        h(
                          'span',
                          { className: 'ptName' },
                          h('code', null, item.expression),
                          h('span', { className: 'ptModule', style: { display: 'block' } }, `${item.file}:${item.line}`),
                        ),
                      )),
                    ),
                  )),
                ),
              })
            : null,
        ].filter((node) => node !== null)

        return h(
          'div',
          { className: 'ptDetail', id: anchorId ?? undefined },
          h('div', { className: 'ptDetailClose' }, textButton('收起', onClose)),
          h(
            'div',
            { className: 'ptDetailGrid' },
            h(
              'div',
              { className: 'ptSection' },
              h('p', { className: 'ptSectionTitle' }, '基本信息'),
              entry.modeOnly
                ? h('p', { className: 'ptSub' }, `只由模式挂载（${(entry.modeIds ?? []).join('、')}），没有自己的 Loader 行；工具与提示词来自源码扫描。`)
                : null,
              h(
                'dl',
                { className: 'ptFacts' },
                fact('组合行 id', h('code', null, entry.rowId), FACT_TIPS.rowId),
                entry.entryId !== entry.rowId ? fact('运行时 id', h('code', null, entry.entryId), FACT_TIPS.entryId) : null,
                fact('加载序', typeof entry.loadIndex === 'number' ? '#' + (entry.loadIndex + 1) + '（Loader 声明顺序）' : null, FACT_TIPS.loadIndex),
                fact('模块', h('code', null, entry.moduleName), FACT_TIPS.module),
                fact('包名', entry.packageName ? h('code', null, entry.packageName) : null, FACT_TIPS.packageName),
                fact('版本', entry.version, FACT_TIPS.version),
                fact('包目录', entry.packageDir ? h('code', null, entry.packageDir) : null, FACT_TIPS.packageDir),
                // 扫描范围与「能力贡献」的空白是同一件事的两面：先让人知道扫到哪儿，
                // 再去判断「没有」是不是真的没有。
                fact('源码扫描', coverageText, '从包清单的 exports / main 推导入口；文件数、字符数、时间都有上限，触发时写明'),
                fact('面', entry.face === 'both' ? 'host + client（双面）' : 'host', FACT_TIPS.face),
                fact('描述', entry.description, FACT_TIPS.description),
                entry.metaError ? fact('元信息诊断', h('span', { className: 'ptError' }, entry.metaError), FACT_TIPS.metaError) : null,
              ),
            ),
            h(
              'div',
              { className: 'ptSection' },
              h('p', { className: 'ptSectionTitle' }, '状态'),
              h(
                'dl',
                { className: 'ptFacts' },
                fact('有效启用', entry.enabled ? '是' : '否', FACT_TIPS.enabled),
                entry.inheritedDisabled ? fact('禁用来源', '祖先 group 被禁用', FACT_TIPS.inheritedDisabled) : null,
                entry.disabledExpr ? fact('禁用表达式', h('code', null, entry.disabledExpr), FACT_TIPS.disabledExpr) : null,
                entry.disabledExpr ? fact('表达式求值', entry.disabledValue ? 'true（禁用）' : 'false（启用）', FACT_TIPS.disabledValue) : null,
                fact('fiber 阶段', entry.phase ?? '无存活 fiber', FACT_TIPS.phase),
                presetActivity
                  ? fact('模式内挂载', mountLabels.join('、'), FACT_TIPS.modeMounts)
                  : null,
                entry.diagnostic ? fact('失败诊断', h('span', { className: 'ptError' }, entry.diagnostic), FACT_TIPS.diagnostic) : null,
                configNode ? fact('配置字段', configNode, FACT_TIPS.config) : null,
              ),
            ),
            h(
              'div',
              { className: 'ptSection' },
              h('p', { className: 'ptSectionTitle' }, '组合链（加载与覆盖）'),
              h(
                'div',
                { className: 'ptFlow' },
                h('div', { className: 'ptFlowStep', title: FACT_TIPS.source }, h('span', { className: 'ptFlowKey' }, '来源'), h('span', { className: 'ptFlowValue' }, entry.userInserted ? 'profile patch 插入' : layerLabel(entry.layer))),
                h('div', { className: 'ptFlowStep', title: FACT_TIPS.layerVersion }, h('span', { className: 'ptFlowKey' }, '层版本'), h('span', { className: 'ptFlowValue' }, entry.layerVersion ? `${layerLabel(entry.layer)}@${entry.layerVersion}` : layerLabel(entry.layer))),
                h('div', { className: 'ptFlowStep', title: FACT_TIPS.rowId }, h('span', { className: 'ptFlowKey' }, '组合行 id'), h('span', { className: 'ptFlowValue' }, entry.rowId)),
                h('div', { className: 'ptFlowStep', title: FACT_TIPS.entryId }, h('span', { className: 'ptFlowKey' }, '运行时 id'), h('span', { className: 'ptFlowValue' }, entry.entryId, typeof entry.loadIndex === 'number' ? h('span', { title: FACT_TIPS.loadIndex }, `（加载序 #${entry.loadIndex + 1}）`) : null)),
                entry.overriddenBy.length
                  ? h('div', { className: 'ptFlowStep', 'data-tone': 'muted', title: FACT_TIPS.override }, h('span', { className: 'ptFlowKey' }, '覆盖'), h('span', { className: 'ptFlowValue' }, entry.overriddenBy.join(' → ')))
                  : null,
              ),
            ),
            h(
              'div',
              { className: 'ptSection' },
              h('p', { className: 'ptSectionTitle' }, `依赖与提供（${serviceCounts}）`),
              hasServices
                ? h(
                    React.Fragment,
                    null,
                    requires.length ? h('p', { className: 'ptSub', style: { margin: 0 }, title: FACT_TIPS.requires }, '需要（inject）') : null,
                    requires.length ? depList(requires) : null,
                    provides.length ? h('p', { className: 'ptSub', style: { margin: 0 }, title: FACT_TIPS.provides }, '提供（provisions）') : null,
                    provides.length ? depList(provides) : null,
                    clientDeps.length ? h('p', { className: 'ptSub', style: { margin: 0 }, title: FACT_TIPS.clientDeps }, '客户端模块') : null,
                    clientDeps.length ? depList(clientDeps) : null,
                  )
                : h('p', { className: 'ptSub', style: { margin: 0 } }, '没有任何依赖、客户端模块或提供项'),
            ),
            // 能力贡献：只列这个插件真的有的能力；空的能力不占标题。
            // 运行时归属不在这里重复清单，统一由底部跳转指向插件能力面。
            h(
              'div',
              { className: 'ptSection' },
              h('p', { className: 'ptSectionTitle', title: '来自包源码的静态扫描；没有贡献的能力不出标题' }, '能力贡献'),
              contributionBlocks.length > 0
                ? h('div', { className: 'ptSubBlocks' }, ...contributionBlocks)
                : h('p', { className: 'ptHint', style: { margin: 0 } },
                    coverageText === undefined
                      ? '源码扫描没有找到工具、提示词、技能、命令或网络注册点'
                      : `源码扫描没有找到可归属的注册（${coverageText}）`),
            ),
            insightRow === undefined
              ? null
              : h(
                  'div',
                  { className: 'ptSection' },
                  h('p', { className: 'ptSectionTitle', title: '由模型阅读源码后回写，不是运行时事实；请对照证据核实' }, 'AI 分析'),
                  insight.block(insightRow, insight),
                ),
            (entry.effects?.length ?? 0) > 0
              ? h(
                  'div',
                  { className: 'ptSection' },
                  h('p', { className: 'ptSectionTitle', title: FACT_TIPS.behavior }, `运行时登记（${entry.effects.length}）`),
                  effects.runtimeList(entry.effects),
                )
              : null,
            // 观测在读事实之后：先知道它注册了什么，再看最近 7 天实际被调用了多少。
            activity?.renderPluginActivity?.(
              entry,
              usage,
              activityStatus,
              activityError,
              presetActivity ? '调用按工具名统计，可能来自模式预设里的同名挂载' : undefined,
            ) ?? null,
            controlNode === null
              ? null
              : h(React.Fragment, null, h('hr', { className: 'ptDivider' }), controlNode),
          ),
        )
      }

      return { Detail }
    }
  },
})
