/**
 * 禁用预演 · 明细区块：名字状态分组与「会失去的能力」。
 *
 * 页面本体（`client.disable-preview.js`）已经接近单文件上限，这里承接两类
 * 可独立渲染的东西：
 *   1. 名字分组：工具 / 提示词 / 技能 / 命令 / 网络共用同一套「失去 / 共享 /
 *      未归属 / 运行时未注册（不在当前目录）/ 未核实」的分段语法；
 *   2. 一个统一的能力块：工具 / 上下文注入 / 技能 / 斜杠命令 / 网络五段，段序与
 *      插件能力面一致，段头沿用插件页「能力贡献」的形状（标题 + 计数 +
 *      在插件能力面查看），只列真的与目标有关的条目。网络段内部再按能力面的
 *      「受控出口 → 直连出口 → 入站入口」组织。
 *
 * 视图是纯函数：状态都从传入的 data 读，不在这里发请求。
 * @module dsh-plugin-console/client-disable-capabilities
 */

window.__ModuleLoader__.load({
  id: '@cheemsup/dsh-plugin-console',
  chunk: 'client.disable-capabilities.js',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, Fragment } = React

    return function create(deps) {
      const { modeTitle, rowEnd, search, textButton, NETWORK_SITE_GROUPS, shortTarget } = deps

      /** 名字分组的状态段；「未核实」只在运行时目录读不到时出现。 */
      const STATUS_SECTIONS = [
        { key: 'lost', label: '失去' },
        { key: 'shared', label: '共享' },
        { key: 'unknown', label: '未归属' },
        { key: 'registryMissing', label: '不在当前目录', optional: true },
        { key: 'unverified', label: '未核实', optional: true },
      ]

      /** 一个状态标签；`tone` 走 `.ptTag` 的四档。 */
      function tag(text, tone, title) {
        return h('span', { className: 'ptTag', 'data-tone': tone, title }, text)
      }

      /** 顶层区块下的子块：左侧竖线 + 降一级标题。 */
      function subBlock(title, children, hint) {
        return h(
          'div',
          { className: 'ptSubBlocks' },
          h('p', { className: 'ptSubTitle' }, hint === undefined ? title : h('span', { title: hint }, title)),
          children,
        )
      }

      /**
       * 一级标题 + 降一级内容；区块内部还带两层结构时用。
       *
       * `hint` 只挂在标题文字上（不影响缩进）：同级区块的说明都走悬停，不能因为
       * 要加一句 tooltip 就退回二级标题的样式。
       * @param {string} title - 标题。
       * @param {object} children - 内容。
       * @param {string} [hint] - 标题悬停说明。
       * @returns {object} React 节点。
       */
      function firstLevelBlock(title, children, hint) {
        return h(
          'div',
          { className: 'ptSection' },
          h('p', { className: 'ptSectionTitle' }, hint === undefined ? title : h('span', { title: hint }, title)),
          h('div', { className: 'ptSubBlocks' }, children),
        )
      }

      /** 状态段的计数文本：没有的段不出「0」，避免每行都拖一串零。 */
      function countsText(bucket, missingLabel) {
        const parts = []
        for (const section of STATUS_SECTIONS) {
          const count = (bucket.rows ?? []).filter((row) => row[section.key] === true).length
          if (section.optional === true && count === 0) continue
          parts.push(`${section.key === 'registryMissing' ? (missingLabel ?? section.label) : section.label} ${count}`)
        }
        return parts.join(' · ')
      }

      /**
       * 一组名字：按状态分段，命中行可按名字跳走。
       *
       * 「不在当前目录」与「未归属」不是一回事：前者是名字在源码里扫得到、
       * 当前目录却没有；后者是目录里有这一项、但扫描不到 owner。两者都不并入
       * 「失去」，但原因必须分开写。提示词块没有「未核实」行，所以那一段
       * 只在真的存在时出现。
       * @param {string} title - 分组标题。
       * @param {{rows?: Array<object>}} bucket - 行与状态标记。
       * @param {object} options - `{query, onOpen, openTitle, extra, end, missingLabel}`。
       * @returns {object | null} React 节点。
       */
      function renderNameGroup(title, bucket, options) {
        const rows = bucket.rows ?? []
        const query = options.query ?? ''
        // 搜索时没有命中的分组整块省略：留一行「没有注册项」只会把命中项推远。
        if (rows.length === 0 && search.normalizeQuery(query) !== '') return null
        const sections = STATUS_SECTIONS.filter((section) => (
          section.optional !== true || rows.some((row) => row[section.key] === true)
        ))
        const counts = sections.map((section) => rows.filter((row) => row[section.key] === true).length)
        const nodes = []
        for (const [index, section] of sections.entries()) {
          if (counts[index] === 0) continue
          const list = rows.filter((row) => row[section.key] === true)
          const label = section.key === 'registryMissing' ? (options.missingLabel ?? section.label) : section.label
          nodes.push(
            h('p', { key: section.key, className: 'ptSub', style: { margin: 0 } }, `${label}（${list.length}）`),
            h(
              'ul',
              { key: section.key + ':list', className: 'ptDepList' },
              list.map((row) => h(
                'li',
                { key: section.key + ':' + row.name },
                options.onOpen === undefined
                  ? h('span', { className: 'ptDepKey' }, search.markQuery(row.name, query))
                  : h(
                      'button',
                      {
                        type: 'button',
                        className: 'ptTag ptLink',
                        title: options.openTitle,
                        onClick: () => options.onOpen(row.name),
                      },
                      search.markQuery(row.name, query),
                    ),
                options.extra === undefined ? null : options.extra(row),
                rowEnd(options.end === undefined ? null : options.end(row)),
              )),
            ),
          )
        }
        const summary = sections
          .map((section, index) => {
            const label = section.key === 'registryMissing' ? (options.missingLabel ?? section.label) : section.label
            return `${label} ${counts[index]}`
          })
          .join(' · ')
        // 能力面的子块头已经给了标题与计数，这里再来一行「技能（失去 1 · …）」
        // 就是同一份数字出现两次；`summary:false` 只留状态分段。
        if (options.summary === false) {
          if (nodes.length === 0) return null
          return h('div', null, nodes)
        }
        return h(
          'div',
          null,
          h('p', { className: 'ptSub', style: { margin: 0 } }, `${title}（${summary}）`),
          nodes.length === 0
            ? h('p', { className: 'ptSub', style: { margin: 0 } }, '没有注册项')
            : nodes,
        )
      }

      /** 行内参与页头搜索的字段：名字、说明与归属提示，不搜内部 id。 */
      function searchFieldsOf(row) {
        return [
          row.name,
          // 命令在页面上写作 `/name`；搜带斜杠的写法也应当命中这一行。
          row.kind === 'command' && typeof row.name === 'string' ? '/' + row.name : undefined,
          row.description,
          row.provider,
          row.source,
          row.definitionId,
          row.builtin,
          row.group,
          row.extra,
          row.label,
          row.file,
          row.moduleName,
          row.target,
        ]
      }

      /** 一条行是否命中页头搜索。 */
      function keepsRow(row, query) {
        if (search.normalizeQuery(query) === '') return true
        return search.matchesQuery(query, searchFieldsOf(row))
      }

      /** 过滤后重算状态桶：计数跟着命中集合走，标题里的数字与列表一致。 */
      function rebucket(block, rows) {
        const pick = (key) => rows.filter((row) => row[key] === true).map((row) => row.name)
        return {
          ...block,
          rows,
          lost: pick('lost'),
          shared: pick('shared'),
          unknown: pick('unknown'),
          registryMissing: pick('registryMissing'),
          unverified: pick('unverified'),
          chainOnly: pick('chainOnly'),
        }
      }

      /**
       * 页头搜索对能力面的收窄：只筛行，不隐藏目录条件与说明。
       *
       * 与页面里其它区块同一口径（`client.search.js`），每个词可以落在不同字段；
       * 直连调用点也参与，否则搜一个调用名会得到「页面里没有」的错觉。
       * @param {object | null} capabilities - 路由返回的能力面影响。
       * @param {unknown} query - 页头搜索词。
       * @returns {object | null} 过滤后的同一形状。
       */
      function filterCapabilities(capabilities, query) {
        if (capabilities === null || capabilities === undefined) return null
        if (search.normalizeQuery(query) === '') return capabilities
        const skills = capabilities.skills === undefined
          ? capabilities.skills
          : rebucket(capabilities.skills, (capabilities.skills.rows ?? []).filter((row) => keepsRow(row, query)))
        const commands = capabilities.commands === undefined
          ? capabilities.commands
          : rebucket(capabilities.commands, (capabilities.commands.rows ?? []).filter((row) => keepsRow(row, query)))
        const network = capabilities.network === undefined
          ? capabilities.network
          : {
              ...capabilities.network,
              groups: (capabilities.network.groups ?? []).map((group) => (
                rebucket(group, (group.rows ?? []).filter((row) => keepsRow(row, query)))
              )),
              direct: {
                ...capabilities.network.direct,
                sites: (capabilities.network.direct?.sites ?? []).filter((site) => keepsRow(site, query)),
              },
            }
        return { ...capabilities, skills, commands, network }
      }

      /** 过滤后仍留在页面上的条目数；父视图用它决定「没有匹配」空态。 */
      function capabilityRowCount(capabilities) {
        if (capabilities === null || capabilities === undefined) return 0
        return (capabilities.skills?.rows ?? []).length
          + (capabilities.commands?.rows ?? []).length
          + (capabilities.network?.groups ?? []).reduce((sum, group) => sum + (group.rows ?? []).length, 0)
          + (capabilities.network?.direct?.sites ?? []).length
      }

      /** 模式 id → 展示名；找不到时退回 id，不把空字符串念给用户。 */
      function presetLabel(vc, presetId) {
        if (typeof presetId !== 'string' || presetId.length === 0) return null
        const mode = (vc.snapshot?.modes ?? []).find((row) => row.id === presetId)
        return mode === undefined ? presetId : modeTitle(mode)
      }

      /** 一个能力子块的头行：标题 / 状态计数 / 在插件能力面查看。 */
      function domainBlock({ label, bucket, missingLabel, body, onJump }) {
        const count = countsText(bucket, missingLabel)
        return h(
          'div',
          { className: 'ptSubSection' },
          h(
            'div',
            { className: 'ptSectionHead' },
            h('span', { className: 'ptSubTitle' }, label),
            rowEnd(
              h('span', { className: 'ptCount' }, count),
              onJump === undefined
                ? null
                : textButton('在插件能力面查看', onJump, { title: '在插件能力面只看被禁用的插件' }),
            ),
          ),
          body,
        )
      }

      /**
       * 陈列条件：这一块的技能 / 命令是按哪个工作区、哪个模式读的。
       *
       * 不是能力的前置条件，而是这份清单的证据边界；`不含会话级 scope` 只在
       * 命令目录确实退到预设 scope 时出现，避免把「没列出来」读成「不存在」。
       * @param {object} vc - 视图上下文。
       * @param {object} capabilities - 能力面影响。
       * @returns {object} React 节点。
       */
      function renderConditions(vc, capabilities) {
        const conditions = capabilities.conditions ?? {}
        const workspace = typeof conditions.workspacePath === 'string' && conditions.workspacePath.length > 0
          ? conditions.workspacePath
          : '无工作区'
        const preset = presetLabel(vc, conditions.presetId)
        const parts = [workspace]
        if (preset !== null) parts.push(preset)
        // 发现不完整意味着这一块可能少列技能：宁可少报，也不能让读者以为清单是全的。
        if (capabilities.skills?.complete === false) parts.push('技能发现不完整')
        // 命令目录没带会话：会话内注册的命令读不到，这也是「失去」可能少报的来源。
        if (capabilities.commands?.offContract === true) parts.push('不含会话级scope')
        return h(
          'p',
          {
            className: 'ptHint',
            style: { margin: 0 },
            title: '技能与命令目录按这组条件读取；其它工作区与会话级 scope 里的条目不在这次陈列范围内',
          },
          '如下条目陈列的条件：' + parts.join(' · '),
        )
      }

      /** 目录读不到时的一句说明：没有它，「未核实」看起来像一种新的状态而不是降级。 */
      function unavailableHint(label, block) {
        if (block?.available !== false) return null
        return h(
          'p',
          { className: 'ptHint', style: { margin: 0 }, title: block.reason },
          `${label}目录不可读：${block.reason ?? '原因未知'}；下面只列源码里登记的名字，标「未核实」`,
        )
      }

      /**
       * 直连出口：源码里的静态证据，不属于任何注册表。
       *
       * 与受控出口 / 入站入口同一套段名（插件能力面的网络段也这样分）；它们没有
       * 「共享」这一说，禁用后只是不再发生。按约定不截断条数（与插件详情一致）。
       * 条目本身可点：跳到网络段并按「端点 + 文件:行号」预填页头搜索框。
       * @param {object} vc - 视图上下文。
       * @param {Array<object>} sites - `network.direct.sites`。
       * @param {string} [note] - 静态证据的边界说明。
       * @returns {object | null} React 节点。
       */
      function renderDirectSites(vc, sites, note) {
        const list = Array.isArray(sites) ? sites : []
        if (list.length === 0) return null
        const jumpTo = typeof vc.gotoSurface === 'function'
          ? (site) => {
              const target = vc.disablePreview?.rowId
              const owners = Array.isArray(site.owners) ? site.owners : []
              const owner = typeof target === 'string' && owners.includes(target) ? target : owners[0]
              vc.gotoSurface('network', {
                ...(typeof owner === 'string' ? { owner } : {}),
                query: networkSiteQuery(site),
              })
            }
          : undefined
        return h(
          'div',
          null,
          h(
            'p',
            { className: 'ptSub', style: { margin: 0 }, title: note },
            `直连出口（${list.length} 处 · 源码静态证据）`,
          ),
          h(
            'ul',
            { className: 'ptDepList' },
            list.map((site) => h(
              'li',
              { key: [site.moduleName, site.file, site.line, site.label, site.target ?? ''].join('|') },
              jumpTo === undefined
                ? h('code', { className: 'ptDepKey' }, search.markQuery(site.label, vc.query))
                : h('button', {
                    type: 'button',
                    className: 'ptDepKey ptLink',
                    title: '在插件能力面 · 网络段只看这一条（顶部搜索框会填入端点与文件:行号）',
                    onClick: () => jumpTo(site),
                  }, search.markQuery(site.label, vc.query)),
              site.target === undefined
                ? (typeof site.targetHint === 'string' && site.targetHint.length > 0
                  ? h('span', { className: 'ptDepValue', title: '静态扫描无法求值：' + site.targetHint }, '端点值：' + site.targetHint)
                  : null)
                // 正文按展示宽度省略；悬停用完整端点。
                : h('span', { className: 'ptDepValue', title: site.target }, shortTarget(site.target)),
              h('span', { className: 'ptDepValue' }, `${site.file}:${site.line}`),
              site.group === undefined
                ? null
                : tag(
                  NETWORK_SITE_GROUPS[site.group]?.label ?? site.group,
                  undefined,
                  NETWORK_SITE_GROUPS[site.group]?.tip,
                ),
              site.chainOnly === true ? tag('链路', 'warn', '由依赖链连带失去') : null,
              rowEnd(site.moduleName ?? ''),
            )),
          ),
        )
      }

      /**
       * 消息注入：整条消息被替换，属于推断，没有得失状态。
       * @param {Array<object>} rows - 当前条件下命中的注入行。
       * @param {unknown} query - 页头搜索词。
       * @param {string} [note] - 没有命中时写「本插件覆盖哪些 kind」。
       * @returns {object} React 节点。
       */
      function renderInjectionGroup(rows, query, note) {
        return h(
          'div',
          null,
          h('p', { className: 'ptSub', style: { margin: 0 } }, `消息注入（整条消息 · 推断 ${rows.length}）`),
          rows.length === 0
            ? h('p', { className: 'ptSub', style: { margin: 0 } }, note ?? '未匹配到已知的消息注入来源')
            : h(
                'ul',
                { className: 'ptDepList' },
                rows.map((row) => h(
                  'li',
                  { key: row.sourceKind },
                  h('span', { className: 'ptDepKey' }, search.markQuery(row.label, query)),
                  h('span', { className: 'ptDepValue' }, row.sourceKind),
                  tag('推断', undefined, '归属按包名映射，不是运行时实测'),
                )),
              ),
        )
      }

      /** 名字行的共享 / 链路标签：工具、提示词、技能、命令共用。 */
      function sharedTags(row) {
        if (row.shared === true) return tag('共享', undefined, (row.owners ?? []).join('、'))
        return row.chainOnly === true ? tag('链路', 'warn', '由依赖链连带失去') : null
      }

      /** 提示词行的右簇说明：运行时未注册 / 未归属。 */
      function promptEnd(row) {
        if (row.registryMissing === true) {
          return h('span', { className: 'ptDepValue', title: '源码扫描存在、运行时找不到' }, '运行时未注册')
        }
        if (row.unknown === true) {
          return h('span', { className: 'ptDepValue', title: '运行时存在、找不到来源' }, '未归属')
        }
        return null
      }

      /**
       * 工具行的右簇说明。
       *
       * 「运行时未注册」与「未归属」是两种反向缺口：
       *   源码有、注册表没有 → 运行时未注册（来源明确，缺的是运行时那一项）；
       *   注册表有、源码没有 → 未归属（运行时存在，缺的是来源）。
       * 文案与悬停都必须分开，否则用户会看到「有来源却写着未归属」。
       */
      function toolEnd(row) {
        if (row.registryMissing === true) {
          return h('span', { className: 'ptDepValue', title: '源码扫描存在、运行时找不到' }, '运行时未注册')
        }
        if (row.unknown === true) {
          return h('span', { className: 'ptDepValue', title: '运行时存在、找不到来源' }, '未归属')
        }
        return (row.scopes ?? []).includes('global') ? '全局' : `${(row.scopes ?? []).length} 个范围`
      }

      /** 网络行的类别标签与补充说明。 */
      function networkExtra(row) {
        return h(
          Fragment,
          null,
          row.group === undefined ? null : tag(row.group),
          row.extra === undefined ? null : h('span', { className: 'ptDepValue' }, row.extra),
          row.chainOnly === true ? tag('链路', 'warn', '由依赖链连带失去') : null,
        )
      }

      /** 入站入口组内不再重复「入站路由」标签：组标题已经说明了。 */
      function inboundExtra(row) {
        return h(
          Fragment,
          null,
          row.extra === undefined ? null : h('span', { className: 'ptDepValue' }, row.extra),
          row.chainOnly === true ? tag('链路', 'warn', '由依赖链连带失去') : null,
        )
      }

      /**
       * 网络行的跳转：优先落到正在预演的插件，多归属时不要跳到同包的另一行。
       * 名字同时写进页头搜索框——只按 owner 收窄在几十上百条里等于没定位。
       */
      function openNetworkRow(vc, list) {
        return (name) => {
          const row = list.find((candidate) => candidate.name === name)
          const target = vc.disablePreview?.rowId
          const owners = Array.isArray(row?.owners) ? row.owners : []
          const owner = typeof target === 'string' && owners.includes(target) ? target : owners[0]
          vc.gotoSurface('network', {
            ...(typeof owner === 'string' ? { owner } : {}),
            ...(typeof name === 'string' && name.length > 0 ? { query: name } : {}),
          })
        }
      }

      /**
       * 直连调用点的跳转：端点 + 文件:行号。
       *
       * 端点可能被多个调用点共用，文件:行号才唯一；两个词是 AND 关系。
       * @param {object} site - 源码调用点。
       * @returns {string} 页头搜索词。
       */
      function networkSiteQuery(site) {
        const address = `${site.file}:${site.line}`
        return typeof site.target === 'string' && site.target.length > 0
          ? `${site.target} ${address}`
          : address
      }

      /**
       * 过滤后的五段行。
       *
       * 工具与上下文注入读快照注册表，技能 / 命令 / 网络读路由返回的能力面影响；
       * 页头搜索对两边同一口径：只筛行，不隐藏条件与状态分段。
       * @param {object} vc - 视图上下文。
       * @param {object} data - 禁用预演响应。
       * @returns {object} 五段行与可见条目总数。
       */
      function lostRowsOf(vc, data) {
        const query = vc.query ?? ''
        const capabilities = filterCapabilities(data?.capabilities ?? null, query)
        const tools = (data?.tools?.rows ?? []).filter((row) => search.matchesQuery(query, [row.name]))
        const sections = (data?.prompt?.sections?.rows ?? []).filter((row) => search.matchesQuery(query, [row.name]))
        const contexts = (data?.prompt?.contexts?.rows ?? []).filter((row) => search.matchesQuery(query, [row.name]))
        const injections = (data?.injections?.rows ?? []).filter((row) => search.matchesQuery(query, [row.label, row.sourceKind]))
        return {
          capabilities,
          tools,
          sections,
          contexts,
          injections,
          count: tools.length + sections.length + contexts.length + injections.length + capabilityRowCount(capabilities),
        }
      }

      /** 统一的一级块标题：五段与插件能力面的段顺序一致。 */
      const LOST_CAPABILITY_TITLE = '会失去的能力（工具 / 上下文注入 / 技能 / 斜杠命令 / 网络）'

      /**
       * 「本插件的源码扫描不完整」提示。
       *
       * 只陈述扫描范围，不改变任何失去判定：截断与运行时生成的名字都拿不到归属，
       * 所以没列出来不代表不会失去。
       * @param {object | undefined} target - 预演目标（`scanCoverage` / `scanDynamic`）。
       * @returns {object | null} 提示节点。
       */
      function scanNoticeOf(target) {
        if (target === undefined || target === null) return null
        const coverage = target.scanCoverage
        const truncated = coverage?.truncated ?? {}
        const reasons = [
          truncated.files ? '文件数上限' : null,
          truncated.bytes ? '总字符上限' : null,
          truncated.file ? '单文件上限' : null,
          truncated.time ? '时间预算' : null,
        ].filter(Boolean)
        const dynamic = target.scanDynamic ?? 0
        if (reasons.length === 0 && dynamic === 0) return null
        const parts = []
        if (reasons.length > 0) parts.push(`源码被${reasons.join('、')}截断（已读 ${coverage?.filesRead ?? 0} 个文件）`)
        if (dynamic > 0) parts.push(`另有 ${dynamic} 处注册的名字在运行时生成`)
        return h(
          'p',
          { className: 'ptHint', style: { margin: '0 0 8px' } },
          `本插件的源码扫描不完整：${parts.join('；')}。下面没列出来的能力可能只是没扫到。`,
        )
      }

      /**
       * 「禁用后失去了什么」的唯一入口：工具 / 上下文注入 / 技能 / 斜杠命令 / 网络。
       *
       * 段顺序照抄插件能力面（工具 → 上下文注入 → 技能 → 斜杠命令 → 网络），
       * 每段头带状态计数与「在插件能力面查看」。只列与目标有关的条目：某一段
       * 没有内容时连标题都不出（与插件页的能力贡献一致）；五段全空只留一句说明。
       * @param {object} vc - 视图上下文。
       * @param {object} data - 禁用预演响应。
       * @returns {{node: object, count: number}} 一级块与可见条目数。
       */
      function renderLostCapabilities(vc, data) {
        const rows = lostRowsOf(vc, data)
        const capabilities = rows.capabilities
        const query = vc.query ?? ''
        const searching = search.normalizeQuery(query) !== ''
        const targetRowId = data?.target?.rowId
        const jump = typeof vc.gotoSurface === 'function' && typeof targetRowId === 'string'
          ? (segment) => vc.gotoSurface(segment, { owner: targetRowId })
          : undefined
        const onJump = (segment) => (jump === undefined ? undefined : () => jump(segment))
        // 扫描不完整时，先说清「没列出来 ≠ 不会失去」：源码被上限截断、或名字在运行时
        // 生成时，下面五段只能给出能归属的部分。
        const scanNotice = scanNoticeOf(data?.target)
        const blocks = []
        let hasDirectoryRows = false

        // 1 工具：与能力面工具段同一份快照注册表；名字点击定位到具体工具。
        if (rows.tools.length > 0) {
          blocks.push(domainBlock({
            label: '工具',
            bucket: { rows: rows.tools },
            missingLabel: '运行时未注册',
            body: renderNameGroup('工具', { rows: rows.tools }, {
              query,
              summary: false,
              onOpen: typeof vc.gotoTool === 'function' ? vc.gotoTool : undefined,
              openTitle: '在插件能力面 · 工具段查看',
              extra: sharedTags,
              end: toolEnd,
            }),
            onJump: onJump('tools'),
          }))
        }

        // 2 上下文注入：提示词段 / 运行时上下文段 / 消息注入（推断）。
        const contextRows = [...rows.sections, ...rows.contexts]
        if (contextRows.length + rows.injections.length > 0) {
          blocks.push(domainBlock({
            label: '上下文注入',
            bucket: { rows: contextRows },
            missingLabel: '运行时未注册',
            body: h(
              Fragment,
              null,
              rows.sections.length === 0
                ? null
                : renderNameGroup('提示词段', { rows: rows.sections }, {
                    query,
                    missingLabel: '运行时未注册',
                    onOpen: typeof vc.gotoSurface === 'function'
                      ? (name) => vc.gotoSurface('prompts', { name })
                      : undefined,
                    openTitle: '在插件能力面 · 上下文注入段查看',
                    extra: sharedTags,
                    end: promptEnd,
                  }),
              rows.contexts.length === 0
                ? null
                : renderNameGroup('运行时上下文段', { rows: rows.contexts }, {
                    query,
                    missingLabel: '运行时未注册',
                    onOpen: typeof vc.gotoSurface === 'function'
                      ? (name) => vc.gotoSurface('prompts', { name })
                      : undefined,
                    openTitle: '在插件能力面 · 上下文注入段查看',
                    extra: sharedTags,
                    end: promptEnd,
                  }),
              // 没有注入行时保留一句「覆盖哪些 kind」：搜索中不必占位。
              rows.injections.length > 0 || !searching
                ? renderInjectionGroup(rows.injections, query, data?.injections?.note)
                : null,
            ),
            onJump: onJump('prompts'),
          }))
        }

        // 3 技能
        if (capabilities?.skills !== undefined && (capabilities.skills.rows ?? []).length > 0) {
          hasDirectoryRows = true
          blocks.push(domainBlock({
            label: '技能',
            bucket: capabilities.skills,
            missingLabel: '不在当前技能目录',
            body: h(
              Fragment,
              null,
              unavailableHint('技能', capabilities.skills),
              renderNameGroup('技能', capabilities.skills, {
                query,
                summary: false,
                missingLabel: '不在当前技能目录',
                onOpen: typeof vc.gotoSurface === 'function' ? (name) => vc.gotoSurface('skills', { name }) : undefined,
                openTitle: '在插件能力面 · 技能段查看',
                extra: sharedTags,
                end: (row) => (row.evidence === 'runtime' ? (row.provider || row.source || '运行时') : '源码'),
              }),
            ),
            onJump: onJump('skills'),
          }))
        }

        // 4 斜杠命令
        if (capabilities?.commands !== undefined && (capabilities.commands.rows ?? []).length > 0) {
          hasDirectoryRows = true
          blocks.push(domainBlock({
            label: '斜杠命令',
            bucket: capabilities.commands,
            missingLabel: '不在当前命令目录',
            body: h(
              Fragment,
              null,
              unavailableHint('命令', capabilities.commands),
              renderNameGroup('斜杠命令', {
                ...capabilities.commands,
                rows: (capabilities.commands.rows ?? []).map((row) => ({ ...row, name: '/' + row.name })),
              }, {
                query,
                summary: false,
                missingLabel: '不在当前命令目录',
                onOpen: typeof vc.gotoSurface === 'function'
                  ? (name) => vc.gotoSurface('commands', { name: name.replace(/^\//, '') })
                  : undefined,
                openTitle: '在插件能力面 · 命令段查看',
                extra: sharedTags,
                end: (row) => (typeof row.definitionId === 'string' && row.definitionId.length > 0 ? row.definitionId : '运行时'),
              }),
            ),
            onJump: onJump('commands'),
          }))
        }

        // 5 网络：受控出口 → 直连出口 → 入站入口（与能力面网络段同一套段名）。
        const network = capabilities?.network
        const groups = network?.groups ?? []
        const controlledGroups = groups.filter((group) => group.id !== 'inbound')
        const inboundGroup = groups.find((group) => group.id === 'inbound')
        const controlledRows = controlledGroups.flatMap((group) => group.rows ?? [])
        const inboundRows = inboundGroup?.rows ?? []
        const directSites = network?.direct?.sites ?? []
        if (network !== undefined && controlledRows.length + inboundRows.length + directSites.length > 0) {
          const unavailableGroups = controlledGroups.filter((group) => group.available === false && (group.rows ?? []).length > 0)
          const bucket = {
            rows: [...controlledRows, ...inboundRows],
            lost: [...controlledGroups.flatMap((group) => group.lost), ...(inboundGroup?.lost ?? [])],
            shared: [...controlledGroups.flatMap((group) => group.shared), ...(inboundGroup?.shared ?? [])],
            unknown: [...controlledGroups.flatMap((group) => group.unknown), ...(inboundGroup?.unknown ?? [])],
            registryMissing: controlledGroups.flatMap((group) => group.registryMissing),
            unverified: [...controlledGroups.flatMap((group) => group.unverified), ...(inboundGroup?.unverified ?? [])],
            chainOnly: [],
          }
          blocks.push(domainBlock({
            label: '网络',
            bucket,
            missingLabel: '不在运行时注册表',
            body: h(
              Fragment,
              null,
              unavailableGroups.length === 0
                ? null
                : h(
                    'p',
                    {
                      className: 'ptHint',
                      style: { margin: 0 },
                      title: unavailableGroups.map((group) => `${group.label}：${group.reason ?? '原因未知'}`).join('；'),
                    },
                    `运行时注册表不可读：${unavailableGroups.map((group) => group.label).join('、')}；对应条目只按源码证据标「未核实」`,
                  ),
              controlledRows.length === 0
                ? null
                : renderNameGroup('受控出口', { rows: controlledRows }, {
                    query,
                    onOpen: typeof vc.gotoSurface === 'function' ? openNetworkRow(vc, controlledRows) : undefined,
                    openTitle: '在插件能力面 · 网络段查看',
                    extra: networkExtra,
                    end: (row) => (row.evidence === 'runtime' ? '运行时' : '源码'),
                  }),
              renderDirectSites(vc, directSites, network.direct?.note),
              inboundRows.length === 0
                ? null
                : renderNameGroup('入站入口', { rows: inboundRows }, {
                    query,
                    onOpen: typeof vc.gotoSurface === 'function' ? openNetworkRow(vc, inboundRows) : undefined,
                    openTitle: '在插件能力面 · 网络段查看',
                    extra: inboundExtra,
                    end: (row) => (row.evidence === 'label' ? '路由 label' : '源码'),
                  }),
            ),
            onJump: onJump('network'),
          }))
        }

        // 整个能力面读取失败时保留原因：没有它，页面看起来像「这个插件什么能力都没有」。
        const directoryFailed = capabilities?.available === false
          ? h(
              'p',
              { className: 'ptHint', style: { margin: 0 }, title: capabilities.reason },
              `技能 / 命令 / 网络影响未读取：${capabilities.reason ?? '原因未知'}`,
            )
          : null

        if (blocks.length === 0) {
          return {
            node: firstLevelBlock(
              LOST_CAPABILITY_TITLE,
              h(
                Fragment,
                null,
                directoryFailed,
                h(
                  'p',
                  { className: 'ptSub', style: { margin: 0 } },
                  searching
                    ? '没有匹配的工具、注入、技能、命令或网络能力'
                    : '没有从注册表或源码里找到这个插件贡献的工具、注入、技能、命令或网络能力。',
                ),
              ),
            ),
            count: rows.count,
          }
        }

        return {
          node: firstLevelBlock(
            LOST_CAPABILITY_TITLE,
            h(
              Fragment,
              null,
              directoryFailed,
              scanNotice,
              hasDirectoryRows ? renderConditions(vc, capabilities) : null,
              blocks,
            ),
          ),
          count: rows.count,
        }
      }

      return {
        tag,
        subBlock,
        firstLevelBlock,
        renderNameGroup,
        renderLostCapabilities,
      }
    }
  },
})
