# CLAUDE.md

本文件为 Claude Code 在本仓库中工作时提供指引。

## 项目概览

`@cheemsup/dsh-plugin-console` 是 DeepSeek Harness（DSH）的侧边栏「插件控制台」，定位是插件运行控制台：
展示当前 profile 组合出的 Cordis 插件树、会话的插件来源、工具归属与上下文预演（在指定工作区、
模式、权限预设下，新会话的第一条消息发出前模型真正会收到的内容），并支持把改写后的提示词/工具集
作为模板应用到一个会话。树只是插件页的组织方式；控制台还包含会话 / 上下文预演 /
插件禁用预演 / 插件能力面四页与可撤销的
会话级调节。插件能力面汇总一个部署与每个插件提供的五类事实：工具、上下文注入、
技能目录、斜杠命令、网络能力与连接。代码分两半，加载方式完全不同：

- **host 半**（`lib/index.js`，Node ESM）：被 DSH 直接 `import`，在 Cordis 里注册 20 条
  鉴权 Fetch 路由（`/api/plugin-console/*`）。
- **client 半**（`lib/client.js`，浏览器 lazy-CJS）：由宿主模块系统
  `@deepseek-ai/dsh-client-modules` 加载，注册侧边栏 slot 与主面板。

绝大多数数据是**只读运行时事实**（`ctx.loader.entries()`、`pluginManager.listBundles()`、
`agentPresets`、`tools.view()`、`systemPrompt.assemble()`、session log）。写路径有两条：
模板 / 掩码 / 控制审计落在 `plugin_console_templates`；AI 分析的运行登记与结论落在
`plugin_console_insights`（两个域必须分开，`cleanup` 会删模板域）。AI 结论属于**第五级证据**
（模型推断），与运行时事实 / 声明值 / 文件事实 / 源码扫描分开标注。本插件不改 profile 的
`cordis.patch.yml`，也不直接启停插件（委托 `pluginManager`）。

## 常用命令

```powershell
npm run verify                 # 全部 31 项自检（提交前应全绿）
npm run verify:views           # 单跑一项；等价于 node scripts/verify-views.mjs
node scripts/verify-views.mjs  # 任一脚本都可直接跑
```

没有构建、lint、依赖安装步骤：仓库零依赖，自检脚本是普通 Node ESM，不依赖测试框架。
唯一的 peer dependency 是宿主提供的 `@deepseek-ai/cordis`（`~4.1.0`）。

> `scripts/`（31 项自检与夹具）只在本地保留，已由 `.gitignore` 排除，不随仓库发布。

安装/卸载到某个 profile（真机调试）：

```powershell
dsh plugin --profile <profile> add file:<本目录绝对路径>
dsh plugin --profile <profile> remove @cheemsup/dsh-plugin-console
```

`cordis.patch.yml` 声明了 bundle 插入行（`id: plugin-console`、`name: '@cheemsup/dsh-plugin-console'`），
行 id 必须固定，浏览器半才会挂到这一行上。

## 架构

### host 半

```
lib/index.js → host/routes/* → host/templates/* + host/*
```

`lib/index.js` 只做三件事：`inject: ['loader']`；在 connection 到来**之前**安装模板继承与
掩码继承监听（顺序不能反，掩码要合在模板物化的 base 之上）；然后 `ctx.inject(['connection'])`
挂载全部路由。任何 collector 失败都降级，不能让快照整体失败。

- `host/snapshot.js` 是采集编排：把 entries、bundle 层、patch 扫描、模式、会话、工具、提示词、
  归属拼成一份 JSON。快照是**按需投影**（进入面板取一次，之后手动或 30 秒静默刷新）：
  宿主侧按「指纹 + 20 秒新鲜期」缓存聚合结果（`host/cache.js`），Loader 事件只让指纹
  失效、不主动重新采集；命中时保留原始 `generatedAt` 并带 `cached: true`。
- 聚合缓存（`host/cache.js`）：键 = 上下文身份 + 版本计数 + Loader 行签名 + 活会话数；
  `readSnapshot` / `readDisablePreview` / 能力面三段（skills / commands / network）共用
  这套缓存。同键并发单飞、失败不入缓存；禁用预演不再自己重建快照，与页面级快照同一份
  基础层（时点一致）。`?fresh=1` 绕过缓存；`POST /api/plugin-console/cache` 清包扫描
  缓存与聚合缓存并把版本计数 +1（页头「刷新」用它）。快照的 `bindings` / `templates`
  是每请求现读的 extras，不冻结进缓存。指纹不逐文件 stat（那等于把代价又付一遍）：
  包内文件内容的改动、新增文件由 20 秒新鲜期兜底，要立即生效走 `?fresh=1` 或清缓存路由。
- 数据可信度分四级，界面与文档都要求区分：运行时事实（Loader / 注册表 / session log）、
  声明值（preset 组合清单）、文件事实（`host/patch-config.js` 读到的 patch config）、源码扫描
  （`host/source-scan.js`）；推导与推断必须单独标注。注册表不记 owner，所以工具
  与提示词段的「谁注册的」只能扫包源码；扫不到就标「未归属」并写原因，不硬凑近似结果。
  反向缺口同样要分开：源码里有注册调用、运行时注册表没有的，标「运行时未注册」，绝不
  并进「未归属」。工具与提示词 / 运行时上下文都按这条走；工具段为此额外从源码静态提取
  `description` / `parameters`（可能 `partial`），提示词 / 上下文则用注册点里的 `text` 与
  file / line / receiver 作为源码证据。运行时没有 schema 时仍能展示可读证据。
  能力面把「注册标签」也列为独立证据：入站路由可能来自 effect label，也可能是源码里的
  path 字面量，两者分开标注。
- 提示词注册点：源码扫描除了名字，还记录 `sites`（file / line / receiver / receiverKind）。
  `receiverKind` 是启发式推断，只用来判断「这个名字是否在本作用域注册」；插件页据此决定
  是否提供「预演」动作——预演只装配 global + preset scope，子代理 / 会话 /
  条件作用域（例如 `dsh-subagent` 的 `subagent:delegation`）没有首请求落点，只展开本地
  注册点。按需源码片段走 `POST /api/plugin-console/registration-site`：只接受模块名，
  宿主解析包目录，只读包内源码文件（扩展名白名单 `SOURCE_EXTENSIONS` 与扫描器同一份），
  有大小 / 行数上限，失败返回 `found:false`。
- 源码行窗口走 `POST /api/plugin-console/source-site`（`host/source-site.js` +
  `host/routes/source-site.js`）：接受 `{ moduleName, file, line }`，按「中心行前 2 行、
  后 5 行」返回带行号的窗口，网络段的调用点据此展开附近代码。包目录解析复用
  注册点片段的 `resolvePackageDir`，路径边界、扩展名白名单与文件大小上限同一份；
  `file` 是客户端输入，必须做包目录包含检查，不能当任意路径读。客户端实现
  `client.source-site.js` 只在行展开时发请求，结果按「模块 + 文件 + 行」在内存里留 30 秒
  （页头「刷新」一并清空）；行本体（`networkSiteLine`）也在这里，避免能力面网络段越过
  单文件行数上限。
- 扫描读哪些文件由 `host/package-entry.js` + `host/source-files.js` 决定，不写死 `lib/`：
  入口取自包清单的 `exports["."]` / `main`（`exports["./client*"]` 是客户端半，不读），
  再按三条规则播种——`<包>/lib` 存在就整目录读、清单入口沿相对导入继续跟、入口目录源码
  总量 ≤ 2MB 时整目录读。vendored 目录（`node_modules` / `vendor` / `third_party`）不读。
  `lib/` 里超过 256KB 的浏览器懒加载 chunk（文件名 `client.<name>.js`，如 `client.pdf.js`）
  按名字跳过，数量记进 `scope.skippedClient`：它们是前端产物，读进来只会误报网络调用点、
  拖慢词法层。体积门槛是为了不误伤宿主也会用的客户端库（`client.node.js`）；`client.js`
  本身不按名字排除（是不是客户端半由清单决定）。
  四类上限（600 文件 / 16MB 字符 / 单文件 8MB / 2.5s 预算）各自记进 `scope.truncated`；
  条目上的 `scanCoverage` 就是这份 `scope`，界面靠它区分「这里确实没有」与「没读完」。
  扫描结果按包缓存（键 = 包目录 + 入口戳 + 每文件 mtime/size），容量按部署包数 × 1.5
  自适应（`noteScanDemand` / `noteEntryDemand`，采集方在遍历 Loader 行之前调用），命中移到
  队尾（真 LRU）：容量小于包数时，一轮采集会把自己开头扫过的包挤掉，下一轮全部冷扫。
  词法层另有一道扫描窗口（声明表达式 16KB、对象字面量 8KB+1）：手写词法层不认正则字面量，
  压缩产物里的 `/'/` 会让引号状态错位、把一条声明扫成几 MB，窗口把这种病态输入压成
  「解析不了」，不让整台宿主卡住。
- 注册形状与名字解析在 `host/source-scan-patterns.js`（词法层在 `host/source-scan-lex.js`），
  认四类写法：对象实参（`tools.register({ name })`）、常量名、对象别名、工厂
  （`tools.register(make(preferred))`，其中 `preferred = config.x || '默认名'` 取默认值）。
  每条名字带证据等级：`literal`（调用处直接写字符串）/ `constant`（同包常量或工厂实参，
  `conditional: true` 表示来自 `||` / `??` 的默认分支）。解析不出来的一律进
  `registrations.dynamic`（「名字在运行时生成」），**不猜也不编名字**——只有能解析出的名字进
  归属与禁用预演。跨包常量（`import { X } from '…'`）以前会给一个 `⟨X⟩` 占位名，那会同时制造
  一条假记录、又掩盖真实归属缺口，现在统一降级成 `dynamic`；对象实参里读不出的
  `name` / `path`、数组里一个字符串都没有的 provider 也各记一条——「看见了但说不出」与
  「这里没有」必须能分开。
  另外六类不在能力面里的注册作为**源码静态证据**收在 `registrations.evidence`：
  服务 / 事件 / 客户端槽位 / 语言包 / 请求级注入 / 全局网络改写；它们不进预演装配、
  不参与「失去」判定，只在插件详情与网络段展示。
- 路由的形状比其它能力多两道判断，都是踩过的坑：
  1. 匹配前先把注释换成等长空白（`maskComments`，匹配用副本、取内容仍用原文）：注释里的
     散文（`// re-route (#696)`）会被纯文本正则读成一次 `route(...)` 调用，压缩包里能凭空
     多出几十条「运行时生成」；
  2. 调用名必须是 web 服务的 `register` / `registerUpgrade`，或**本包内确实调过路由注册**的
     helper——`findRoute` / `handleAdminRoute` 这类查询函数名里也有 `route`，不能算；
     对象实参要求附近出现路由意味的词，避免 `tools.register({ name })` 被当成路由。
  helper 的位置参数按调用处实参解析（`registerRoute(STATE_PATH, handler)` → helper 体里
  `{ path }` 简写 → 实参常量）；形参落点已由调用处解析的，不在 helper 体内重复记 `dynamic`。
- 插件禁用预演（`host/disable-preview.js` + `host/disable-capabilities.js` + `host/config-layers.js` +
  `host/patch-config.js`）：影响面是派生计算——子行按 `entryId` 前缀级联（preset 等 EntryGroup owner
  也有子行）；依赖链按「可用提供者全部不可用」迭代到不动点（已禁用提供者重载后不注册，不计入可用），
  父行受阻时子行一并不可用，条目距离取最后失效的必需服务 + 1，路径沿 `viaEntryId` 回溯，
  环靠距离递减收敛；owner 为空进「未归属」（注册表里有这一项、源码扫描定位不到），名字扫得到
  但运行时注册表没有则单独进「运行时未注册」（会话内 / 条件注册 / 缺少 `tools` 注入 / 别的运行时，
  不计入失去），消费者自己也在不可用集合里时不报 pending。工具与提示词同一口径；工具行据此
  避免把「源码有来源、只是没注册」显示成未归属，也避免跳转到空的能力面。链结论的语义是
  「禁用并重载/重启后」。
  能力面三块（技能 / 斜杠命令 / 网络）由 `disable-capabilities.js` 按同一份闭包另算：技能与命令
  读运行时目录（技能按最近活跃工作区 + 宿主默认模式，模式专属条目按挂载它的模式；命令按预设
  scope，不带会话），网络读 provider / MCP 注册表与路由 label，直连调用点只从源码扫描取；
  归属一律用本次快照的条目重算，不沿用能力面自己的索引。目录或注册表读不到时，源码里的名字
  进「未核实」，不计入失去。工具与上下文注入仍由 `computeCascade` 的快照注册表给出；
  客户端把这两类与上面三块合成一个一级块。
  配置分层把 bundle / profile / home / 启动覆盖的 patch 声明与 Loader 生效值并排展示，bundle
  patch 读不到就标「不可读」并给原因；patch 合并语义未公开，诊断只陈述「生效值里有没有 / 与某层
  是否不同」，原因一律标推断。页面只读，执行禁用仍走控制区。
- 依赖方向由 `scripts/verify-structure.mjs` 强制：`host/routes/*` 只解析参数、调服务、序列化，
  不写业务；`host/templates/*` 不碰 HTTP；`host/*` 顶层不反向 import 上层。
- 模板持久化：`templates/revisions/manifests/activations/masks/operations` 六张表。
  `manifests` 是会话创建时的不可变快照，`activations` 是独立可变开关（**没有记录 = 启用**）。
  存储域不可用时降级为内存表，绝不写 sidecar 文件。
- 物化（`templates/materialize.js`）把 recipe 注册到 agent scope：撤销必须 `await` 后再注册
  同名段落；`restrict({deny})` 只提交 `tools.view(scope).restrictableNames` 认识的名字；
  `complete: true` 的独占提示词段覆盖时要保留 `complete`，追加段落要折进该段。
  runtime-context 用 scoped `systemPrompt.context()` 逐段覆盖（沿用 order/required、
  `interpolate:false`），整条隐藏用 `suppressRuntimeContext()`；pre-step 注入的消息由
  `templates/message-overlay.js` 在 `prepend:true` 的监听器里改写，只改 `content`、保留
  `source/id`（baselineIdentity 与目录 digest 都靠它）。
- 能力面的技能 / 命令 / 网络（`host/surface-*.js` + `host/routes/surface-*.js`）按需懒取，
  不进快照；工具与上下文注入只读快照。只有源码扫描的名字随 `registrations` 进快照。
  插件禁用预演复用同一套读者：技能 / 命令走 `readSurfaceSkills` / `readSurfaceCommands`
  （后者用 `includeSkills:false` 跳过 `/` 目录里的技能入口），网络注册表与入站路由由
  `surface-network.js` 导出的 `readNetworkRegistries` / `inboundRoutesOf` 提供；归属一律用
  本次禁用快照的条目重算，不用能力面自己的索引。
  技能走 `ctx.skills.snapshot()/get()`（工作区 + 预设 scope，3 秒上限）；
  命令以活会话 `commands.list(agent)` 为主；会话已结束（或没指定会话）时用
  `acquireScope()` 的 scope key 只读回退（标 `offContract`），冷会话另标 `sessionState:
  'inactive'`——会话 scope 读不到，结果只是「它记录的模式 + 工作区」的近似；再退源码扫描；
  会话候选只列选中工作区内的全部会话（含未运行的；未归属工作区的会话兜底进默认工作区，
  标「未归属」），模式在选中会话时锁到该会话的预设；
  网络只读 `llm/web.listProviders()`、
  `mcpManager.list()`、effect label 与源码里的 path 字面量；另用 `host/network-scan.js`
  的规则表补直接请求（导入绑定 + 调用形状：fetch / axios / node:http / WebSocket / 配置键），
  该结果是静态证据，单独标注「不证明请求发生过」。`globalThis.fetch` / `WebSocket` 改写与
  代理子进程按 Loader 行归到「全局改写（静态证据）」组；`mcpManager` 里没有、但 Loader 行
  声明了 `serverName` 的桥接单列「未运行」。
  端点只取「源码里能被静态求值」的部分：字符串字面量、同包常量、模板里的
  `${同包常量}`、顶层 `+` 拼接与 `new URL(首参)`；node 的选项对象按
  `hostname/host` + 数字 `port` + `path` 组装，axios 一类的 `{ url }` 单独读。
  命名导入按规则白名单校验：`net.isIP`、`ws.WebSocketServer` 这类辅助 / 入站名字
  不进「直连出口」。`url` / `uri` 不作为配置键扫描（太泛，数据表里的普通链接会成片
  误报），调用实参里的 `{ url }` 仍读。掩码层同时屏蔽正则字面量，压缩产物里的
  `/['"]/` 不会让引号状态错位、把大段字符串当代码。
  取不到端点的调用点带 `targetHint`（变量 / 成员 / 调用 / 选项对象），界面归在
  「运行时端点」下并逐行写原因，不写成「未识别」——那是运行时值，不是数据缺失。
  不拦截 fetch、不返回 endpoint / headers / env / args。归属索引（`host/surface-owners.js`）除了 Loader 行，还会把只出现在
  模式声明里的模块补成 `rowId = 模块名` 的合成行，与插件页的合成条目同一个 id、同一份
  贡献判定（`source-scan.js` 的 `hasContributions`）；否则同一个插件会在能力面显示
  「未归属」、在插件页却有条目。索引的复用条件是「同一次缓存版本 + 30 秒内」：Loader
  变化或清缓存路由会让它立即作废，避免聚合结果新、归属还停在上一版；构建失败不进缓存。
- AI 分析（`host/insights/*`、`host/insight-prompt.js`、`host/insight-tools.js`、
  `host/insight-session.js`、`host/routes/insights.js`）：能力面圈选条目 → `plan` 只解析清单
  （短时 `selectionId`，10 分钟 TTL，内存）→ 客户端在放大的定稿层里逐条写批注、选首句 →
  `sessions.create`（`plan` 带回宿主默认工作区 `host/default-workspace.js`，分析会话建在里面）→
  `run` 把清单与**批注**写进 `runs`（`notes`：锚点 → 批注正文；
  客户端只带 `{moduleName, kind, key}`，宿主用 `anchorOfKey`/`anchorKeyOf` 换算，认不出或
  超 `MAX_NOTE_LENGTH` 按条拒绝、整份不发起）并在该 agent scope 注册会话级 section 与两个会话级工具
  （`plugin_console_save_findings` 只追加、`plugin_console_delete_findings` 清空历史，
  两件事不合并），并在这时用 `titleInsightSession` 把会话标题显式落成
  「AI 分析 · 模块名 [等 N 个插件]」：宿主的标题模型只读首条人类消息，固定请求句读不出
  分析对象；`sessionTitle.rename` 记成用户来源，后续自动修订不会覆盖它（标题失败不影响发起）→
  客户端发首句（默认固定句，或用户在定稿层自己写的那一条）→
  Agent 用 DSH 自带 `read` / `glob` / `grep` 读包（沙箱只限制变更，不限制读）→
  工具追加 `findings`（per-record，只追加；当前值取该条目的最新一条；每条结论带上写它的
  模型 `provider / model`——`run` 建登记时从宿主默认模型取值，结论块据此写出「谁说的」）。`delete-target` 硬删该条目
  的全部版本；模型侧的 `plugin_console_delete_findings` 走同一条路径。`delete-run` 硬删该 run 的 findings、把运行标成
  `retracted` 并卸载该会话的 section 与写工具；`agent/created` 只重放未撤回的 run，
  工具执行前也再查一次运行登记，防止撤回 / 清空后旧会话写回结论。句柄用独立 `Symbol.for`，
  监听器不抛错。工具逐条校验、逐条落库；一次分析允许分多次提交（长结论不该挤在一个
  JSON 里），run 上累计 `submissions`、结论上记 `submission` + `revision`，多批写回仍
  属于同一个 run、可追溯到「哪次调用写的哪一版」。**`runId` 不进工具 schema**：两个工具
  都是按这一次运行注册在会话 scope 上的，执行体只认闭包里的 `run.id`，模型传来的多余
  `runId` 一律忽略——让模型抄运行 id 只会多一个抄错就整批落库失败的点；
  被选中的条目如果已经有当前结论，任务说明在条目下把它**整段**注入（总述、要点与每条
  要点的证据、请求、携带数据、完整内容、其它证据、caveats；作者按 `editedBy` 标成
  「模型 …」或「人工改写」）——只给一句总述，模型改写时会以为原来没有这些字段，
  一次提交就把细节清空。目录里的跨会话结论仍只给锚点 + 摘要：它只用来定位可改 / 可删
  的目标，正文不整段搬（清单可能很多）；
  跨会话修改 / 删除靠**已有结论目录**（`catalogOf`，建 run 时取本次涉及模块的当前结论，
  排除已选条目，上限 `MAX_CATALOG`）：目录只存 `targetKey` 与锚点，正文现读。条目身份统一为
  **规范锚点** `scope:module:层级内的键`（宿主 `items.js` 的 `anchorKeyOf`；客户端
  `client.anchor.js` 是同一份镜像，两边用同一组样例锁住）：页面挂结论、清单解析、
  模型工具里的 `target` 都用它。写回工具的 `findings[].target` 可以是本清单条目，也可以是
  目录里的已有结论（目标必须仍有当前结论，否则 `unknown-target`）；删除工具的 `targets`
  同理。不再有 `itemId` / `findingRef` 两套参数；
  锚点写入沿用原结论的锚点（行号漂移也照写，状态由解析四档如实标出），不要求本轮清单里有它；
  证据只做「包内 + 行存在」核对，包外路径丢弃、包内对不上的标 `verified:false`。
  本插件自己的这两个工具是会话级注册，`collectSourceOnlyTools` 按 `SESSION_SCOPED_TOOLS`
  跳过它们，不计入「运行时未注册」。
  任务说明（`host/insight-prompt.js`）按清单里**真的出现了的类别**装配：「用户在问什么」是
  类别级的普适阐述（网络 = 完整请求地址、方法、会带哪些数据；提示词 = 何时真进模型、被谁覆盖；
  插件 = 实际提供与未生效的能力），不逐条重复；DSH 注入语义 primer 只在选了提示词 / 插件条目时给
  （纯网络清单不带）。**用户批注**（`run.notes`）落在对应条目的标题与「控制台已有事实」之间，
  与扫描事实分属不同行；只要有批注，「用户在问什么」就追加一句「先正面回答批注里问的那件事，
  通用关注点只是补充，冲突时以批注为准」。批注随 run 落库，所以 resume 重放时任务说明与首次一致；
  它不进首句消息——首句是用户在定稿层选的默认句或自写句，原样发送。
  网络条目的答案落在 `network-endpoint` 的 `payload`（`endpoint` / `method` /
  `data`，入库时归一化），行内覆盖用 `endpoint`，结论块单列「请求 / 携带数据」。
  结论正文不设硬性字数上限（`summary` 与可选的 `resolved` 都原样保存），但默认要求短而可读：
  面向没有读过源码的用户，只写用户最该知道的 1～3 点，工具字段除 `target` / `summary` 外都可省略，
  不必逐项填满；源码里只有求值表达式时，完整求值 / 拼接结果仍通过 `resolved` 带回，不因简写丢掉。
  正文按字段分工：`summary` 只写一句话总述（契约明确禁止在 summary 里用换行 / `#` / 列表分节），
  分节交给 `conditions`——它是按 `kind` 归类的结论要点（`scope / preset / mode / config / runtime /
  session / behavior / fact / unknown`），每条要点自带 `evidence`，同一维度优先合并、拆开时由界面收成一组；
  结论级 `evidence` 只放没挂到任何要点上的行，渲染时与要点证据去重。
  选中那几行拼不出完整内容时（完整端点、完整提示词正文）要先写出它实际会得到什么，不许拿
  「由变量决定」顶替；完整内容走 `resolved`（与要点同级、直接展开、标明是推断），不挤进 summary。
  网络条目的完整地址 **只写 `payload.endpoint`**，不在 `resolved` 里重复；渲染时只有 `resolved`
  整段就是端点本人（忽略空白）才跳过，旧结论把请求体 / 说明连同地址一起写进来的，那部分照常展示。
  只保留结构上限（条件 8 条、caveats 3 条、每条要点证据 8 条），以及「提交后聊天里只回一行摘要、
  不逐条复述」——后者约束的是聊天回复，不是结论正文。工具 schema 的 description 只说「何时用、
  用来干嘛」，字段细节留在任务说明里，两边不重复。渲染按字段分区块（`client.ai-finding.js`）：
  每个字段都是一个 `.ptAiSection`——标题走 `.ptSectionHead` + `.ptSectionTitle`、下面一条
  分界线，与改写弹窗里的同名区块（概述 / 请求信息 / 要点 / 完整内容 / 注意）一一对上；
  方法与完整地址各占一行（字段名 11.5 / 600，值等宽），携带数据逐条、要点按维度分组
  （组标题复用 `.ptTierTitle`，标题旁给条数），完整内容的标题悬停说明它可能是源码原文 /
  字面量替换 / 求值拼接结果，结论级证据单列「其它证据」，caveats 逐条；
  **不解析 Markdown**——模型按字段写，界面按字段排。
  分析清单有插件 / 网络调用点 / 全局改写 / 入站路由 / 端点组 / 提示词六层：网络段的三类
  条目（直连调用点、`globalPatches` 全局改写、入站路由）都可勾选，前者锚定文件行号、
  全局改写锚定「文件 + 行号 + 改写目标」、入站路由锚定路径（`inboundRoutesOf` 与能力面
  同一份解析，路由行因此自带 `moduleName`）。`ITEM_KINDS` 没有 `tool`，工具行
  不渲染勾选框：工具的使用方式与 schema 在能力面已经完整可见，而「工具」又常没有可读的
  源码锚点——MCP 工具由外部 server 定义、同模块多行共用 `moduleName`，未归属工具连注册包
  都找不到。把工具塞进清单只会让确认层报「条目不存在」或在错误的包上写结论。
- 人工改写（`host/insights/manual-edit.js`、`host/insights/finding-shape.js`、`client.ai-edit.js`）：
  结论条幅上的「改写分析」走 `POST /api/plugin-console/insights` 的 `edit-target`（不需要快照，
  挂不上的条目同样允许改）。它**不是覆盖**：按「同一目标再写一条」追加一条修订，
  当前值换成人工内容，原结论留在历史里（AI 分析页的「旧版本」）。写入方只能改文字：
  `scope` / `anchor` / `runId` / `sourceStamp` / 置信度 / 证据行全部从原结论复制，
  要点的证据按提交的 `source` 下标回原要点去取——客户端传的 `file` / `line` 一律丢掉，
  手填行号等于凭空造一条「源码证据」。结构上限、维度枚举与 `payload` 归一化放在
  `finding-shape.js`，模型工具与人工改写共用一份，不各写一套。人工修订记 `editedBy: 'user'`
  且不写 `model`：作者标签据此在「AI 推断 / 人工改写」之间切换，条幅底部也改口，
  不能让一条人写的结论被读成模型推断。失败（`unknown-target` / `missing-summary` /
  `bad-payload`）是业务结果，200 + `ok:false`，编辑器停住并写明原因。
  注意：人工修订与原结论共享 `runId`，所以「撤回这次分析」会把它们一起删掉。
- 分析结论的读取是**每请求现读**的 extras（`list` / `plan` / `run` / `edit-target` 都走 `/api/plugin-console/insights`），
  不拼进 20 秒聚合缓存；快照只提供当前扫描事实。解析四档 `attached / shifted / stale / orphan`
  由宿主统一算，所有页面共用。
- `stale` 同时看包版本与扫描内容指纹：`sourceStampOf` 的戳是
  `module@version#sha1`，指纹由 `source-scan.js` 对「相对路径 + 文件正文」计算
  （`registrations.contentStamp`）。本机开发的包版本常年不变，只有指纹认得出代码改过；
  旧结论没有指纹、或当前包读不到指纹时退回只比 `module@version`，不因存储格式升级
  把整批历史结论标成过期。指纹只覆盖扫描读到的文件，所以它是「可能已过期」的信号，
  不是精确的「某一行变过」。
- 同名模块的分组行不能顶掉真实行：`indexEntriesByModule` 是清单解析、历史版本与
  `resolveAll` 共用的唯一选择规则。分组行没有扫描事实，用它解析会让一条仍然挂得上的
  结论被误标成 `orphan`。
- 失效结论的管理在「AI 分析」页页首：`attached` 之外的三档当前值汇总成「失效的结论」
  块（只汇总，不从会话容器里隐藏、不搬移），条目条幅上有单条删除，整批「删除全部失效」
  先经过确认层，再走 `delete-targets` 按目标硬删（去重、上限 `MAX_BULK_TARGETS`）。
  条目已不存在的结论无法在能力面 / 插件页定位，只能在这里读取与删除。
- 不反射私有符号（`ctx.intercept()` / `ctx.isolate()` 不展示）。

### client 半

client 半**没有打包器**，只能用一个包内 chunk 机制：每个文件是
`window.__ModuleLoader__.load({ id: '@cheemsup/dsh-plugin-console', chunk: 'client.<name>.js', factory })`，
入口用 `require.async('./client.<name>.js')` 取。`client.js` 先并发加载全部 chunk，最后加载
`client.page.js`（它的工厂依赖前面所有实例）；`styles.ensureStyles()` 在挂面板前执行。

- `client.page.js` 只组装页面级 state 与派生值；状态本身按失败语义拆在
  `client.store.js`（快照 + 模板 CRUD/应用/开关）、`client.editor-store.js`（草稿、基线与
  工作区/权限条件）、`client.preview-store.js`（预演条件）、`client.surface-store.js`
  （能力面条件与按段懒取）等 store hook 里；活动 / 控制 / 会话影响 / 禁用预演也各有一份。
  客户端结果按条件缓存在内存里（stale-while-revalidate，只存展示态，不写浏览器存储）：
  能力面每段按条件 key 留 30 秒新鲜期，切段 / 切回标签先渲染上一次结果、过期才在后台重取，
  重取期间正文不清空；禁用预演同样按目标 id 留 30 秒新鲜期，来回切两个插件不各算一遍，
  换目标时先挂该目标自己的缓存（绝不沿用上一个插件的数字）；关系图的布局缓存保留最近
  6 份（同一目标 + 口径 + 几何），切回来不重排；快照在模块作用域留一份，面板卸载后重新
  挂载先画上一份（5 秒内不重取）。
  每条缓存结果带 `updatedAt`，界面用 `freshnessText` 写出「多久以前取的 / 刷新中 / 刷新失败」。
  显式动作绕过新鲜期：页头「刷新」先 `POST /api/plugin-console/cache` 清宿主缓存，再清客户端
  结果——能力面当前段重取、禁用预演缓存作废、预演结果与已读的会话摘要一并作废、已展开过的
  技能正文重读；段内「重新读取」与禁用预演「重新加载」传 `force: true`（同时带 `?fresh=1`
  穿过宿主缓存）；刷新失败保留旧结果并说明原因，失败本身不进缓存。
  定制页的工作区/权限条件 **与预演页互相独立**，不共用状态；预演页的「首请求」与定制页的
  「定制结果」是两份请求。两处「没选过」时的默认工作区都取宿主首次使用登记的默认身份
  （快照 `defaultWorkspaceId`，宿主侧 `host/default-workspace.js` 用 `initializeDefault`
  读出、绝不因此建工作区），不是「最近活跃」的那个——「最近活跃」只决定候选项排序与能力面读数；
  应用链与 AI 分析发起的新会话因此都落在默认工作区，而不是用户最近在用的项目里。
  定制编辑器的草稿在停止变化 3 秒后自动写一份新 revision（只针对已落库的模板；新模板的
  模板头仍是显式动作，否则随便点一下编辑框就会在列表里留下空模板）。自动保存与手动保存
  共用同一条写入路径，门槛是纯函数 `autoSaveDue`：换基线的确认条挂着、保存中、看定制结果、
  基线未就绪、应用链进行中时都不写；同一次失败的草稿不会被计时器反复重试，下一次改动或
  手动保存才会再写。应用链成功走完后草稿标成已保存（它的第一步存的就是同一份 recipe），
  避免自动保存紧跟一份重复 revision。
  保存状态显示在模板卡片的标题旁，自动保存不刷通知行。
  视图是纯函数（`renderSessionsView(vc)`），`page.js` 把「状态 + setter + 动作 + memo 派生值」
  装进 `vc` 传给视图，视图可脱离页面单独渲染——`verify-views.mjs` 依赖这点。插件详情本体在
  `client.plugin-detail.js`（从 `client.plugins.js` 拆出，避免撞 1000 行上限）。运行时归属不在
  详情里重复读取，由「能力贡献」各子块头的「在插件能力面查看」按 owner 收窄。
  插件页与会话页同一时间只展开一行（`selected` / `openSession`）；切回这一页时把带
  `data-selected` 的行滚回视野——依赖只挂 `view`，页内点开一行不跟着滚动。
- 共享实例（`draft`、`cleanup`、`editor` 等）在 `client.js` 里组装一次再注入，避免不同
  chunk 各自造一份状态。
- 视图只有六个标签 + 定制编辑器：插件 / 会话 / 上下文预演 / 插件禁用预演 / 插件能力面 / AI 分析。
  插件能力面内部五段：工具 / 上下文注入 / 技能 / 斜杠命令 / 网络，默认工具段。
  工具段读快照的工具表，并读活动路由补调用读数；另把 `tools.sourceOnly`（源码扫描有注册
  调用、运行时注册表没有的工具）收在独立一段，带源码 `description` / `parameters`（静态
  还原，标 `partial` 时说明可能不完整），不与运行时来源分组混算；运行时存在但源码扫不到
  owner 的工具收在独立的「未归属」一级区块（与按来源分类、源码-only、模式预设同级），
  schema 来自运行时注册表；两条筛选条件照旧：`__none` 只看未归属、`focusName` 按名字定位；
  上下文注入只读快照；技能 / 命令 / 网络
  按需懒取。五段共用一份
  `focusOwner`（Loader 行 id，`__none` = 未归属）与 `focusName`：owner 跨段保留、
  name 切段清空；统一插件选择器在页面壳，各段只提供自己的附加条件。
  上下文注入段同样分三个一级容器：按插件来源分组的注入、未归属（运行时存在、源码找不到来源）、
  运行时未注册（源码有注册调用、运行时没有）；前两者按插件折叠，运行时未注册按插件列出
  并显示源码正文 / 注册点 / 接收者，不给「预演」。`prompt-contribution.js` 的 `runtimeMissing`
  是唯一判定，插件详情、禁用预演与能力面共用，不在各处再算一遍。提示词这里的「运行时」
  指快照读取的全局注册表 + 当前首请求预演：`receiverKind=other` 的注册仍归「其它作用域」，
  模板有运行时候选、或名字来自 `conditional` 默认分支时也不判「运行时未注册」。
  条件与按段懒取在 `client.surface-store.js`，段视图分别在
  `client.surface-tools.js` / `client.surface-prompts.js` / `client.surface-skills.js` /
  `client.surface-commands.js` / `client.surface-network.js`。
  提示词贡献的模型与折叠视图在 `client.prompt-contribution.js`，插件详情与上下文注入段
  共用同一份（`promptRowsOf` / `promptGroupsOf` / `missingPromptGroupsOf`），标签、落点判断
  与文案不得各写一套；`runtimeMissing` 同时决定「运行时未注册」标签与是否提供「预演」。
  网络段按插件来源分组（与工具段同一套 `ptOwnerGroup`）：每个插件一个一级容器，
  容器内按「受控出口 → 直连出口 → 入站入口」排成三段，段标题与悬停说明保持不变；
  段是容器内的段落，不再嵌套折叠，页首只放部署级降级原因与截断提示。
  容器头按受控 / 直连 / 入站给计数；插件名跳插件页。
  从插件详情 / 禁用预演跳进来时按 owner 收窄，落到这个插件的容器；网络页本身
  不提供禁用预演入口，禁用动作仍从插件详情 / 控制区进入。
  条目级跳转把这一条的搜索词带进页头搜索框（provider / MCP 名、路由路径、
  「端点 + 文件:行号」），一个插件有上百条网络条目时靠它精确落点，而不是再摊一次全表；
  搜索框同时是「为什么只剩这一条」的可见解释，用户可以直接清掉。
  调用点的类别标签与悬停说明只在 `client.shared.js` 的 `NETWORK_SITE_GROUPS` 定义一份，
  插件详情 / 能力面 / 禁用预演共用。条件栏的统一插件选择器只收窄视图，不重读路由；
  筛选时所有行都落到选中插件名下，多归属记录不会跑到第一个 owner 的容器里。
  取不到端点的调用点归「运行时端点」，每行用 `targetHint` 写出它由变量 / 成员 / 调用 /
  选项对象中的哪一种决定；插件详情与禁用预演复用同一份原因，不另判一套。
  页面组织原则是「一页一个问题」，界面约束见 `docs/design-ui.md`，改 UI 前先读。
- AI 分析的结论读取与行内展示在 `client.ai-note.js`（30 秒新鲜期、与能力面同口径），
  正文的字段版式在 `client.ai-finding.js`（按 summary / payload / conditions / resolved /
  evidence / caveats 各用各的排版，不解析 Markdown）；
  「AI 分析」页在 `client.insight-page.js`，与其他视图并列：分析会话登记（状态、结论数、
  打开会话、撤回这次分析）与页底的「开始进行 AI 分析」入口在这一页；区块头放「刷新」与
  「清空全部数据」。所有分析会话收在一个一级折叠容器（`details.ptSectionFold`）里，
  区块头提供「折叠全部 / 展开全部」，与工具页 / 上下文注入页同一套动作，只作用于会话容器、
  不动条目自身的折叠；每个分析会话是一个可折叠容器（标题优先用会话名，取不到时用运行标题），
  容器内按模块列出这次运行当前的结论；条目条幅带层级与名字，并提供「查看位置」（插件 /
  网络 / 提示词落到对应页面并按 owner、名字或文件:行号收窄）与「删除此条分析」。同一
  `targetKey` 被新修订覆盖后不再隐藏：旧修订落在写它的那次运行下，条幅标「旧版本」，
  悬停写明「此结论版本号：N 已被覆盖」，只可展开读正文、不给跳转与删除。没有任何条目
  （当前值与旧版本都为空）的会话不生成折叠容器，只留一行会话标题与「打开会话」。
  挂不回当前扫描的条目在条幅上标失效三档，会话头把「无法正确挂载 N 条」（`shifted` /
  `orphan`，找不到落点）与「可能已过期 N 条」（`stale`，仍挂在条目上）分开计数；快照里已经没有的
  模块也以 `orphan` 输出，不能因为挂不上就从管理页消失。失效的当前结论另在页首汇总成
  一个「失效的结论」一级折叠容器（按「条目不存在 → 可能过期 → 行号已变」排序，
  头部给各档计数与「删除全部失效」）：它只汇总、不从会话容器里隐藏或搬移条目，
  单条删除仍在条幅上；批量删除先弹确认层，再按目标键一次删除全部版本。已选清单与发起前定稿层由页面壳渲染成右下角固定入口
  （`client.ai-launch.js` 的 `selectionDock`，`client.ai-note.js` 只再导出它；收起只报数量，
  展开可移除、查看清单并开始分析；
  批注只在定稿层里编辑，清单只显示「有批注」与已写数量；
  「退出分析」先清空清单再退出选择模式，不留「已选但已退出」的半截状态），
  切到能力面后仍然在。条目上的结论块是**二级折叠**：先展开承载它的行，再点结论条幅
  （标签 / 状态 / 置信度）展开正文；条幅本身就是开关，不用行尾小按钮。网络段三类条目
  （调用点 / 全局改写 / 入站路由）共用同一套行开关（`client.source-site.js` 的
  `SourceSiteEntry` + `entryRow`）：结论只随行展开区挂载，收起行时不占地方；调用点与
  全局改写还有源码窗口，路由没有行号，只有在带结论时才给折叠箭头（没有内容就不给
  点了没反应的开关）。`attached` 状态不写在条幅上（逐条重复是噪音，
  只有失效三档才标）；「删除此条分析」放在条幅上（按 targetKey，删除后不回退），
  点击要拦下 summary 的默认开合；「改写分析」也放在条幅上、紧挨作者标签，同样拦下
  默认激活，点开的是页面壳渲染的宽弹窗（`client.ai-edit.js`）而不是行内表单——
  结论块可能嵌在折叠层里，行内编辑器会被行高挤扁。改写入口只给**挂载条目**（能力面 /
  插件页 / 网络行）；「AI 分析」页的管理条目是「看与清」，只给删除与查看位置，不传
  `editTarget`。旧版本不给改写入口：改写以当前值为基础再写一版，「旧版本」本身已经不是当前值。
  整批撤回只有按 run 的一个入口，且必须先经过确认弹窗，避免在一行上看不出它会波及
  其他行。条目仍在插件能力面勾选（那里才有源码事实与归属），选择模式从 AI 页进入；
  能力面只保留一行「正在选择」提示，不再有选择开关、底部清单或确认层；清单与确认入口
  固定在右下角。发起链复用 `client.apply.js` 的 create → retain → prompt → openSession。
  能力面三段只在行尾与折叠体留结论挂载点；网络行的覆盖文本在
  `client.surface-network-direct.js`（主文件已贴行数上限）；AI 结论只改行内文本，
  不参与网络段分组（直连出口永远按静态 origin 分组）。会话页保留 `runs` 的「AI 分析」
  标签与「只看 AI 分析」筛选，会话记录管理在 AI 分析页。首句默认是一句固定请求
  （`client.ai-launch.js` 的 `ANALYSIS_PROMPT`），用户在定稿层可以改成自己写的一条；
  清单、批注与规则都在会话级 section 里，不随首句重复。
  发起前的定稿层在 `client.ai-launch.js`（`client.ai-note.js` 已贴行数上限）：宽弹窗
  `ptModalWide` 分头 / 正文 / 脚三段，正文自己滚动；批注默认收起，条目右侧先给「添加批注」
  （已写过则是「编辑批注」+「有批注」标签），点开才出现输入框（上限 `MAX_NOTE`，
  与宿主 `MAX_NOTE_LENGTH` 同一数字）；首句是「默认 / 自己写一条」两档单选，选自己写才出现
  输入框，为空时开始按钮停住（只在悬停说明，不占正文）；失效条目在行上标出原因、可就地移除，
  移除后按剩余清单自动重解析。批注按清单键留在页面状态里：条目临时移除再选回来仍在，
  但只发送当前仍在清单里的那几条；发起成功后批注与自定义首句一起清空。
  改写编辑器同样是一个宽弹窗（`client.ai-edit.js` 的 `layer`，状态在 `useInsightEditor`）：
  概述 / 请求信息（仅网络条目）/ 要点 / 完整内容 / 注意，动作固定在脚部；五块都用
  `.ptSectionHead` + `.ptSectionTitle`，每块下同一条分界线——只给「要点 / 注意」分界、
  把概述与完整内容留成普通字段，会被读成两种层级；维度选择器的
  标签与顺序取自 `client.ai-finding.js` 的 `CONDITION_LABEL` / `CONDITION_ORDER`，
  不另抄一份；每条要点下写出「证据沿用原结论」的那几行，新增要点写明没有证据——
  证据不可编辑，界面不该给一个填了也会被宿主丢掉的输入框。
  方法 / 完整地址各带「清除」（可选字段必须能抹掉），携带数据的每一行是「输入框 + 移除」
  同一行；要点 / 注意的「添加一条」在满额时保留并禁用，按钮凭空消失会被读成
  「这个区块没有添加入口」。结论正文的「要点：」标签（`client.ai-finding.js`）与这里
  同名同层，两边才对得上。
- 插件禁用预演的「会失去的能力」由 `client.disable-capabilities.js` 渲染（`client.disable-preview.js`
  已接近单文件上限）：五段（工具 / 上下文注入 / 技能 / 斜杠命令 / 网络）收在**一个**一级块里，
  段序与插件能力面一致；每段头沿用插件页「能力贡献」的形状（标题 + 状态计数 +
  在插件能力面查看），只列与目标（含链路）有关的条目，空段不出标题，五段全空只留一句说明。
  工具段与上下文注入段按「失去 / 共享 / 运行时未注册 / 未归属」分段：「未归属」悬停写
  「运行时存在、找不到来源」，「运行时未注册」写「源码扫描存在、运行时找不到」，后者不计入
  失去；点名字跳能力面时，工具与提示词的运行时未注册行分别落到对应段的源码-only / 运行时未注册容器。
  上下文注入段内按「提示词段 / 运行时上下文段 / 消息注入（推断）」分组；网络段按能力面的
  「受控出口 → 直连出口 → 入站入口」组织，直连出口标「源码静态证据」且不截断。
  名字点按名字跳到能力面对应段（提示词段与上下文段点名字落到「插件能力面 · 上下文注入」段，
  不再回到上下文预演页），段头按被禁用的插件收窄；页头搜索由同一份行集合过滤五段，并决定
  「没有匹配」空态。
- 页头搜索是**筛选**（只筛列表，不隐藏正文），口径只在 `client.search.js` 定义：空白分隔的
  多个词都要命中（可落在不同字段）、`"引号"` 保留空格、`-词` 排除、按字面忽略大小写。能力面
  五段都把行内可见文字与插件展示名交给 `matchesQuery`，网络段也参与（端点、调用名、路径、
  文件:行号、路由标签、证据词），三段一起收窄并给「显示 X / 总数」；禁用预演的能力面三块也参与。命中处
  用单色 `markQuery` 标出，只命中提示词正文时该行自动展开（否则筛到一行却看不到命中）。
  页内「文本检索」是另一层：彩色编号徽标、不隐藏任何内容。
- 插件行右簇在「工具 / 上下文注入 / 技能 / 命令 / 网络行为」读数里回答「源码里写了多少」：
  技能与命令优先用能力面 owner 摘要（按当前工作区 / 模式 / 会话，进入插件页时取一次；
  provider 发现的技能没有源码注册名），摘要不可用或该 owner 为 0 时退回源码扫描的
  `runtimeSkills` / `commands`；网络行为 = `networkSites` 数量，悬停只写
  「源码扫描发现 N 处网络行为」。数量回答「源码里写了多少 / 当前条件下归属多少」，
  悬停要说清来源；零值不显示，避免每行都拖一串 0。
- 「网络（源码扫描）」这类能力条目在插件详情里要能看全：源码扫描不再按条数截断
  prompt 注册站点与网络调用点，客户端也不再只渲染前 30 条；注册点源码片段同样不按站点数
  截断。单包文件数 / 字节数、单段文本 / 片段的字符数仍是扫描耗时与响应体积的工程上限，
  不在这条「条目数量」约束里。
- 插件详情的贡献合并在一个「能力贡献」区块：只列这个插件真的有的能力，空能力连
  子块标题都不出；工具 / 上下文注入 / 技能与命令 / 网络四个子块，每个子块头带计数与
  「在插件能力面查看」跳转（落到对应段并只显示本插件）；上下文注入里的名字点击落到
  上下文注入段并按名字收窄，「预演」仍是次级动作。工具与技能 / 命令用 chip，提示词用
  `details`，网络与能力面同一套三段口径：受控出口（模型 / 搜索 / 抓取 provider 与 MCP）
  → 入站入口（路由路径）→ 直连出口（`host/network-scan.js` 的源码调用点，标「源码静态证据」）。
  另有三个只陈述源码事实的子块：**其他注册**（服务 / 事件 / 槽位 / 语言包 / 请求级注入 /
  全局改写，没有能力面段落所以不给跳转）、**名字在运行时生成**（`registrations.dynamic`，
  能定位调用点但拿不到名字）、以及「基本信息」里的**源码扫描**一栏（入口、读取文件数、
  哪类上限触发了）。行上还有「扫描不完整」标签——截断或动态注册时亮，悬停说明原因。
  四个子块各自的「在插件能力面查看」落到对应段并按 owner 收窄——那里同时展示源码扫描
  与运行时归属；详情只讲快照 / 源码扫描的事实，运行时归属不在详情里重复读取或另设入口。
  能力面的 owner chip 反向跳插件页；
  目标在收起的类别里会展开，目标不在快照里时插件页显示缺失说明，不静默失手。
- 「运行时登记」段展示 Cordis fiber 的 effect 类别：与「能力贡献」重叠的注册工具 /
  注入提示词 / 注册命令 / 提供服务 / Web / 模型适配只保留一行计数；事件监听、界面槽位、
  Remote 方法等独有类别才作为标签，避免同一份名单出现两次。
  提示词贡献一律渲染成 `details` 容器（一级看注入文本，二级看「何时展示 / 注册点与源码」）；
  只有「本作用域注册且当前装配里
  有落点」的容器在摘要里提供「预演」动作。名字级索引恰好只有本行、站点全在本作用域且名字
  不是模板时标 `唯一来源`。预演页的来源标签统一为「可能的插件来源，点击跳转查看」，
  不在标签上区分同名碰撞。`gotoSection(name, kind, origin)` 用种类选标签页、用来源在顶部
  说明跳转来源；`focusOrigin` 与 `focusSection` 同生命周期，切视图时一起清空。
- 禁用预演的图分两种断言：**影响图**只读 host 闭包（目标 + 随父行失效的子行 + 受阻条目），
  不画上游、不画 config 引用；**完整图**沿 `provides`/`requires` 展开全量上下游，并把生成树
  丢掉的服务边作为 cross edge 补回来，同时附加子行与 config 引用（推断，点线）。节点身份统一为
  `entryId`，`rowId` 只用于展示与点击跳转；所有 cross edge 都画出，不因数量省略，完整图可一键
  隐藏非树边（显式操作，不是默认省略）。
- 图的几何拆成三个 chunk，并且**布局与数据是两条独立的轴**（数据：影响图 / 完整链路图；
  几何：分层 / 网状）。上层 `client.impact-tree.js` 先把树摊成与几何无关的图模型（节点 /
  尺寸 / 去重边），两种几何拿的是同一份模型——这是「换布局不换连边」的前提，自检里有专门
  断言。几何引擎：
  - `client.graph-layout.js`：破环 → 以目标为中心的双向最长路分层 → dummy → median 扫描 +
    transpose 排序 → Brandes-Köpf 坐标 + 端口/通道分配。**方向自上而下**：上游在上、目标居中、
    下游在下。层内顺序决定交叉数、坐标只负责把顺序画直——两者不要再混在一起调。
  - `client.graph-net.js`：无向跳数 → 目标距离（`w = d⁻²`）→ 以分层坐标为初值的局部应力优化
    （SMACOF 局部形式，式 12，单调收敛）→ 矩形去重叠。**无随机数**，同一输入永远同一张图；
    初值复用分层结果，所以省掉抖动、也更稳定。
  - `client.graph-route.js`：分层走正交折线（长边经 dummy 逐层直下，横段只落在层间空隙、
    竖段只落在端点自己的 x 跨度内，所以不穿方块；同一空隙的通道按 x 区间复用）；网状走
    二次贝塞尔（按法向偏移试探、采样否决撞框的候选，避障是启发式不是保证）。偏移按
    **节点尺寸**取倍数而不是绝对像素；弯出画布的候选取样会被裁断，直接否决。所有候选
    都被否决时退回**采样过的直线**——退回成两点折线会让 `d` 为空，稠密图里就是成片
    「没有连边的孤岛」。网状这边边行必须始终可画，`verify-chunks` 有硬断言。
- 关系图的控件（数据分段、布局分段、非树边开关、缩放）**放在画布右上角的 `.ptGraphOverlay`
  浮层里**，不在区块头：它们只作用于这张图，且浮层不随平移缩放移动。空态没有浮层；
  空态里的切换出口只在**另一张图真的画得出来**时出现（影响图空 → 完整图，完整图空 → 影响图），
  两张都空时只说「没有声明依赖关系」，不给点了也没反应的按钮。
  线型图例是左下角的 `.ptGraphLegend`，与浮层同级（同样不随画布变换）、`pointer-events:none`：
  它只列**当前画出来的**线型（隐藏非树边后长虚线退场），少于两种线型就不显示。
- 关系图的路径聚焦：点击节点或边，按「经过它的所有有向路径」高亮——上游可达 + 自身 +
  下游可达，边取两端都落在集合里的那些（纯函数 `focusPathOf`，在 `impact-tree.js`）；
  其余节点与边只降透明度，**不动几何**，高亮不该让图重排。再点同一个元素或点画布空白取消。
  可达性只走当前画出来的边：隐藏非树边时不算它。左键已用于聚焦，**节点跳转插件页改为
  右键菜单**（Shift+F10 / ContextMenu 同样可达），菜单里同时提供同一个聚焦开关。焦点按
  `{ kind, key }` 存进页面状态；换目标/换数据口径时清空，换几何（分层/网状）时保留。
- 关系图的坐标只有一套：**视口像素**（`.ptGraphViewport` 的内边距盒）。stage 自己带
  `translate + scale`，浮层、scrim、右键菜单都是它的**兄弟**而不是子节点，菜单的锚点由
  节点布局坐标经同一组数字正向换算；菜单开着时 Ctrl + 滚轮不缩放，否则菜单会和节点错开。

## 修改时必须遵守的硬约束

这些都由 `npm run verify` 强制，破坏即红：

- 单文件 ≤ 1000 行；host 依赖方向不能反向。
- 无死导入（`verify-imports.mjs`）；client chunk 里不能有「解构了但没用」的名字
  （`verify-destructuring.mjs`，以 `_` 开头除外）。
- 新增 client chunk 必须同时：文件名匹配 `client.<name>.js`、注册 id 为包名且带 `chunk`
  字段、在 `client.js` 里 `require.async`、写进 `package.json` 的 `files`（client 文件是显式
  列表，host 是 `lib/host/**/*.js` 通配）。
- 新增 host 路由：路径常量放 `host/constants.js`，路由文件保持只做 HTTP 适配，在
  `lib/index.js` 的 `mount(...)` 里挂载并给 effect label。
- 内置插件页的显示名与简介来自包内 `locale/<language>.json` 的 `meta.title` /
  `meta.description`（宿主 `readPluginMeta` 读取；缺省时标题退回包名，也就是原始 id）。
  `locale/en.json` 是语言表基线，语言文件必须同时写进 `package.json` 的 `exports`
  （`./locale/*.json`）与 `files`；`verify-bundle.mjs` 强制这三件事。图标同理走 manifest
  的 `icon` 字段，路径留在包内并随包发布。
- 颜色只走 `--pt-*`：组件规则里不许出现 `--dsw-alias-*`、hex 或 `rgb()`；宿主 token 只出现在
  `.ptRoot` 的「跟随 DSH」映射块，明亮/夜间两套色板在 `[data-pt-theme]` 块里（`verify:theme` 强制）。
  `pt` 是历史样式命名空间，产品改名时特意没有跟着改成 `pc`，不要顺手重命名。
  读数用 `shared.rowEnd(...)` 放右簇，数量不用胶囊；区块头用 `.ptGroupHead` / `.ptSectionHead`，
  不新增第三种标题语法。设计规范见 `docs/design-ui.md`。
- 行为变更要同步补/改对应 `scripts/verify-*.mjs`；不能只改实现让旧断言失效。

## 文档与语言

- `README.md` / `README_en.md` 是面向用户的中英文安装与功能说明，两份同步维护；截图编号与清单
  见 `docs/images/README.md`。实现细节、数据口径与设计约束以本文件与 `docs/` 为准。
- 代码注释、UI 文案、文档均使用中文，保持这一风格；注释解释「为什么」和反直觉的约束，
  不要复述代码在做什么。