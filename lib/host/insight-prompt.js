/**
 * 分析会话的任务说明（system prompt 段落）。
 *
 * 这段文字只注册在目标会话的 agent scope 上：聊天里只有一句用户消息，清单、输出
 * 契约、DSH 语义 primer 与包目录都藏在这里。`PROMPT_VERSION` 印在段落标题里，
 * 改文字时递增，用来认出「这次分析用的是哪一版说明」；它不落库，旧结论的失效判定
 * 靠 `sourceStamp` 与锚点的 shifted / stale / orphan，与它无关。
 *
 * 装配按清单里**真的出现了的层级**来：问题只问一次（不逐条重复），primer 只在
 * 选了提示词 / 插件条目时给。网络条目一轮常常十几条，逐条重复的问题与无关的注入
 * 语义会让说明翻倍，也会把回复带成逐条复述。
 *
 * 用户在确认层写的**逐条批注**落在对应条目下（`run.notes`），并单独加一句「批注
 * 优先」的口径：批注是用户自己的追问，不是扫描事实，两者在说明里分属不同行。
 * @module dsh-plugin-console/host/insight-prompt
 */

/** 任务说明的格式版本：primer 或输出契约改字时递增。 */
export const PROMPT_VERSION = 19

/** 段落名与位置：排在部署自带的最后一段之后，不与模板段重名。 */
export const SECTION_NAME = 'plugin-console:analysis'
export const SECTION_ORDER = 21000

/** 输出契约允许的结构化结论种类；未知种类由工具拒绝。 */
export const FINDING_KINDS = ['network-endpoint', 'prompt-condition']

const SCOPE_LABEL = {
  site: '源码来源',
  patch: '全局改写',
  route: '入站路由',
  origin: '端点组',
  prompt: '提示词',
  plugin: '插件',
}

const CONDITION_KINDS = 'scope | preset | mode | config | runtime | session | behavior | fact | unknown'

/**
 * 按类别归纳的「用户想了解什么」。
 *
 * 这段是普适性阐述，不是对某一条的追问：选中某类条目时，用户关心的通常是这一类里
 * 最实在的那几件事（网络条目 = 请求打完整地址、带什么数据；提示词条目 = 什么时候
 * 真进模型）。同类层级共用一句，`site` / `origin` 都算网络，`prompt` / `plugin`
 * 都算注入；入站路由与全局改写各自问的不一样，单独成句。
 * 写在清单之外，说明才不会随条目数线性膨胀。
 */
const CATEGORY_LINES = {
  network: '- 网络调用点 / 端点组：完整的请求地址（协议、主机、路径，尽量含 query）、用什么方法、会带上哪些数据（query 参数、body 字段、header，凭证或 token 从哪来），以及这些在什么条件下才成立。',
  route: '- 入站路由：这条路由对外开放什么（路径、方法）、谁能访问（监听地址、鉴权、来源限制）、收到请求后做什么，以及它接受哪些参数。',
  patch: '- 全局改写：源码改写了哪个全局网络入口、替换成了什么、会影响同一进程里哪些出口（包括 DSH 自身的调用），以及改写在什么条件下才生效。',
  prompt: '- 提示词段 / 运行时上下文：这段文字什么时候真正进入模型（哪个 scope、被谁覆盖或追加）、内容从哪来，什么情况下看不到它。',
  plugin: '- 插件：这个插件实际提供了哪些能力，哪些在运行时没有生效，「名字在运行时生成」的注册实际是什么。',
}

/**
 * 把包目录写成 `~/…`（宿主主目录前缀替换）。
 *
 * 包目录是执行期事实，但写进提示词时要去掉用户名：`fs-local` 的 `expandHomePrefix`
 * 同时认 `~/` 与 `~\`，Windows 上原样保留反斜杠。
 * @param {string | undefined} packageDir - 绝对包目录。
 * @param {string | undefined} home - 宿主主目录。
 * @returns {string | undefined} 展示用目录。
 */
function displayDir(packageDir, home) {
  if (typeof packageDir !== 'string' || packageDir.length === 0) return undefined
  if (typeof home !== 'string' || home.length === 0) return packageDir
  const prefix = home.endsWith('/') || home.endsWith('\\') ? home.slice(0, -1) : home
  if (packageDir === prefix) return '~'
  if (packageDir.startsWith(prefix + '/') || packageDir.startsWith(prefix + '\\')) {
    return '~' + packageDir.slice(prefix.length)
  }
  return packageDir
}

/**
 * 证据行 → `file:line`；未核实的行要标出来，模型不该把它当成既成事实。
 * @param {object} entry - `{ file, line, verified? }`。
 * @returns {string | undefined} 文本。
 */
function evidenceText(entry) {
  const file = typeof entry?.file === 'string' ? entry.file : ''
  const line = Number(entry?.line)
  if (file.length === 0 || !Number.isInteger(line)) return undefined
  return file + ':' + line + (entry.verified === false ? '（未核实）' : '')
}

/** 一组证据行 → 文本列表。 */
function evidenceTexts(list) {
  return (Array.isArray(list) ? list : [])
    .map(evidenceText)
    .filter((text) => text !== undefined)
}

/**
 * 一条已有结论的注入文本。
 *
 * 选中条目上如果已经有结论，模型要读到的是**内容**而不只是一句总述：要点、请求、
 * 完整内容与证据都是「沿用还是推翻」的依据。只给 summary 会让旧结论的细节在改写时
 * 丢失——模型不知道原来有这些字段，也就不会带回去。
 *
 * 作者按 `editedBy` 分开：人工改写的结论不能写成「AI 生成」，那是另一类证据。
 * @param {object | undefined} finding - 当前结论。
 * @returns {string[]} 注入行；没有结论时为空数组。
 */
function existingLines(finding) {
  if (finding === undefined) return []
  const at = typeof finding.createdAt === 'number' ? new Date(finding.createdAt).toISOString().slice(0, 16).replace('T', ' ') : '时间未知'
  const author = finding.editedBy === 'user'
    ? '人工改写'
    : (typeof finding.model === 'string' && finding.model.length > 0 ? '模型 ' + finding.model : 'AI 生成')
  const lines = [
    `已有结论（${at}，置信度 ${finding.confidence ?? '未知'}，${author}；可能过期，请核对证据后沿用或推翻）：`
    + String(finding.summary ?? ''),
  ]

  const conditions = (Array.isArray(finding.conditions) ? finding.conditions : [])
    .filter((condition) => typeof condition?.text === 'string' && condition.text.length > 0)
  if (conditions.length > 0) {
    lines.push('旧结论要点：')
    for (const condition of conditions) {
      const kind = typeof condition.kind === 'string' ? condition.kind : 'unknown'
      const evidence = evidenceTexts(condition?.evidence)
      lines.push('- ' + kind + '：' + condition.text
        + (evidence.length > 0 ? '（证据 ' + evidence.join('、') + '）' : ''))
    }
  }

  const payload = finding.payload !== null && typeof finding.payload === 'object' ? finding.payload : {}
  const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint : ''
  const method = typeof payload.method === 'string' ? payload.method : ''
  const request = [method, endpoint].filter((part) => part.length > 0).join(' ')
  if (request.length > 0) lines.push('旧结论请求：' + request)
  const data = (Array.isArray(payload.data) ? payload.data : [])
    .filter((text) => typeof text === 'string' && text.trim().length > 0)
  if (data.length > 0) lines.push('旧结论携带数据：' + data.join('；'))

  // 旧结论把完整地址写进 `resolved` 时不再重复：请求行已经给过一次了。
  const resolved = typeof finding.resolved === 'string' ? finding.resolved.trim() : ''
  if (resolved.length > 0 && resolved !== endpoint.trim()) lines.push('旧结论完整内容：' + resolved)

  const evidence = evidenceTexts(finding.evidence)
  if (evidence.length > 0) lines.push('旧结论其它证据：' + evidence.join('、'))
  const caveats = (Array.isArray(finding.caveats) ? finding.caveats : [])
    .filter((text) => typeof text === 'string' && text.trim().length > 0)
  if (caveats.length > 0) lines.push('旧结论没弄清的地方：' + caveats.join('；'))
  return lines
}

/**
 * 用户在确认层给这一条写的批注。
 *
 * 批注和条目在同一段里：模型读到标题就知道问的是哪一条，不必再对照一份清单。
 * 空串与非法值不写——任务说明里不该出现一个空的「用户批注：」。
 * @param {object | undefined} run - 运行记录。
 * @param {string} targetKey - 条目锚点。
 * @returns {string | undefined} 批注正文。
 */
function noteOf(run, targetKey) {
  const notes = run?.notes
  if (notes === null || typeof notes !== 'object') return undefined
  const note = notes[targetKey]
  if (typeof note !== 'string') return undefined
  const text = note.trim()
  return text.length > 0 ? text : undefined
}

/** 一个条目的静态事实行。 */
function factsLine(item) {
  const facts = item.facts ?? {}
  if (item.scope === 'site') {
    const parts = [
      `文件 ${item.anchor.file}:${item.anchor.line}`,
      `调用名 ${item.anchor.label}`,
      typeof facts.target === 'string' ? `端点 ${facts.target}` : null,
      typeof facts.targetHint === 'string' ? `端点值由${facts.targetHint}决定` : null,
      typeof facts.group === 'string' ? `分组 ${facts.group}` : null,
    ].filter((part) => part !== null)
    return '控制台已有事实：' + parts.join('；')
  }
  if (item.scope === 'origin') {
    return `控制台已有事实：端点组 ${item.anchor.origin}，包含 ${facts.memberCount ?? 0} 处调用`
  }
  if (item.scope === 'patch') {
    const parts = [
      `文件 ${item.anchor.file}:${item.anchor.line}`,
      `改写入口 ${item.anchor.name}`,
      typeof facts.expression === 'string' ? `源码表达式 ${facts.expression}` : null,
    ].filter((part) => part !== null)
    return '控制台已有事实：' + parts.join('；')
  }
  if (item.scope === 'route') {
    const label = typeof facts.label === 'string' ? `，注册标签 ${facts.label}` : ''
    const from = facts.evidence === 'label' ? '运行时 effect label' : '源码 path 字面量'
    return `控制台已有事实：入站路由 ${item.anchor.path}（证据：${from}${label}）`
  }
  if (item.scope === 'prompt') {
    const sites = Array.isArray(facts.sites) ? facts.sites : []
    const where = sites.map((site) => `${site.file}:${site.line}（${site.receiverKind ?? '作用域未知'}）`).join('、')
    return `控制台已有事实：${item.anchor.kind === 'context' ? '运行时上下文' : '提示词段'}「${item.anchor.name}」`
      + (where.length > 0 ? '；注册点 ' + where : '；源码里没有定位到注册点')
  }
  return '控制台已有事实：插件 ' + item.moduleName
}

/**
 * 输出契约：只说「写到哪、写什么」，字段含义交给工具 schema。
 *
 * 每个字段承载正文的不同部分，界面也按字段分版式：`summary` 是一句话总述，
 * `conditions` 是按维度组织的要点，`payload` 是结构化请求，`resolved` 是完整原文，
 * `caveats` 是没弄清的地方。所以分节不靠换行或 Markdown——模型按字段写，界面按
 * 字段排，两边都不猜字符的含义。
 *
 * 不给字数：源码里只有求值表达式时，把求值后的完整原始内容带回来正是 AI 分析
 * 最有价值的场景，长度由模型按内容判断。仍然要求不写读码过程、不复述已有事实，
 * 因为那是「分析过程」而不是用户要的结论。
 * 网络条目那一句只在清单里真有网络条目时给：契约同样按类别装配，只选提示词的
 * 一轮不该读到 `network-endpoint` 这种用不上的要求。
 * @param {Set<string>} scopes - 清单里出现的条目层级。
 * @returns {string[]} 行。
 */
function contractLines(scopes) {
  const network = scopes.has('site') || scopes.has('origin') || scopes.has('route')
  return [
    '# 怎么写',
    '结论是写给没有读过源码的人看的：先让人一眼看懂这条结论是什么、什么时候生效、会做什么，细节只保留理解它必需的部分。',
    '只写用户最该知道的 1～3 点。工具里的字段除 `target` 与 `summary` 外都可以省略，不必为了「写全」逐项填满；能一句话说清的，就不要拆成多条要点或抄一段原文。',
    '不写读码过程、不逐行解释源码、不复述「控制台已有事实」；术语能换成日常说法就换。',
    '',
    '# 输出',
    '把结论用 `plugin_console_save_findings` 写回。可以分多次提交：每分析完一批就交一次，已交过的条目不用重复提交；它们的归属由工具自己处理，你只要给条目锚点与内容。每条结论用 `target` 指定条目——就是每条标题 / 目录行开头的那一串锚点：',
    '- `summary`：一句话总述这条结论，直接回答上面那一类关注点，让不读源码的人也能看懂。不要在 summary 里用换行、`#`、`- ` 或加粗分节——界面只按普通文本显示，分节的职责在 `conditions`。',
    '- `conditions[]`：结论要点，一条一个维度，通常 1～3 条就够。`kind` 取 ' + CONDITION_KINDS + '：scope 作用域、preset 预设、mode 模式、config 配置、runtime 运行时、session 会话、behavior 实际行为、fact 静态事实，看不出写 unknown。`text` 写这一维度下的具体内容，`evidence` 挂支持这条要点的源码行；同一维度优先合并成一条，只有确实不同的事才拆开。',
    '- 一条要点只讲一件事：哪个维度、发生了什么、依据哪几行。不要把多个维度挤进同一条，也不要把 `file:line` 写进 `text`——那是 `evidence` 的职责。',
    '- `evidence`（结论级）只放不属于任何单一要点的证据；能挂到要点上的都挂到要点上，界面会把重复的行去掉。证据只挂最能支撑结论的那一行，不必每句都挂。',
    '- `caveats`：没弄清的地方，一条一项；不影响结论的不写。',
    // 选中的那一行常常只是求值表达式（`config.baseUrl + '/v1'`、`readFile(这里的路径)`），
    // 用户要的不是「由变量决定」这句废话，而是它实际会得到什么。
    ...(network
      ? ['- 选中的代码是求值表达式、或拼不出完整内容时（完整请求端点、完整提示词正文等），先写出它实际会得到什么：网络端点写进 `payload.endpoint`，其余写成一条 `kind: "behavior"` 的要点。只能推出可能值就写可能的取值与来源，不要只写「由变量决定」。']
      : ['- 选中的代码是求值表达式、或拼不出完整内容时（完整提示词正文等），先写出它实际会得到什么，写成一条 `kind: "behavior"` 的要点。只能推出可能值就写可能的取值与来源，不要只写「由变量决定」。']),
    // `resolved` 是结论块的普通一段（与要点同级、直接展开），不是摘要的展开。
    // 网络条目的完整地址已经有结构化字段，重复写一遍只会在界面上出现两次同一串 URL。
    ...(network
      ? ['- 完整请求地址只写一次：`payload.endpoint`。`resolved` 只放结构字段装不下的完整内容（整段提示词正文、大段常量、请求体全文等），不要在 `resolved` 里重复完整 URL——它在界面上与要点同级、直接展开。']
      : ['- `resolved` 放结构字段装不下的完整内容（整段提示词正文、大段常量等）；能用一句话概括的就不要原样抄进来，它在界面上与要点同级、直接展开，不要在这里写摘要或复述要点。']),
    ...(network
      ? ['- 网络条目的请求本身不写进 `summary` 或 `conditions`：能定位请求时用 `kind: "network-endpoint"`，`payload` 给 `endpoint`（完整地址）、`method`、`data`（携带的数据，query 参数 / body 字段 / header 一条一项）。']
      : []),
    // 入站路由是同一种结构，但端点是「它对外开放的路径」而不是「它请求的地址」。
    ...(scopes.has('route')
      ? ['- 入站路由用 `network-endpoint` 写请求信息时：`endpoint` 给路由路径，`method` 给它接受的 HTTP 方法，`data` 给它接受的 query / body 字段。']
      : []),
    '- 证据只用包内真实存在的文件与行号；对不上的会被标成未核实，`confidence` 也应当相应降低。',
    '- 推翻旧结论时不用删除：直接用那个锚点再交一条新结论，在 summary 里写「原结论不成立，因为……」，当前值取最新一条。确实要清空某条目的全部结论（含历史版本）时，调用 `plugin_console_delete_findings` 的 `targets`。',
    '- 全部提交完后，聊天里只回一行：写了几条、哪几条没弄清。不要逐条复述结论——正文已经在工具里了。',
  ]
}

/** DSH 注入语义 primer：只给确实问「注入 / 生效」的清单用。 */
function primerLines() {
  return [
    '# DSH 注入语义（primer v' + PROMPT_VERSION + '）',
    '- `ctx.systemPrompt.section({ name, order, text, complete? })` 在**当前 scope** 注册命名段落，`text` 可为函数；`assemble()` 按 global → preset → agent → session 合并，同名内层覆盖外层，`complete: true` 独占。',
    '- `order` 只决定位置；注册了但没有对应 scope 的会话，首请求里看不到它。',
    '- `ctx.systemPrompt.context()` 注册运行时上下文段，跟着每个 step 的请求走，不等同于系统提示词段落。',
    '- 子代理 / 委派 / 条件作用域（例如 `subagent:delegation`）在子上下文里注册，主会话的首请求没有它们的落点。',
    '- 注册调用写在注册函数、工厂或条件分支里时，真正生效还取决于外层条件（preset、配置、模式、运行时分支）——「源码里有注册调用」不等于「会进入模型」。',
  ]
}

/**
 * 一条已有结论在目录里的展示。
 *
 * 开头就是模型要写进 `target` 的锚点——与页面挂结论、清单解析用的是同一串，
 * 所以模型不需要做任何标识映射。
 */
function catalogLine(entry) {
  const anchor = entry.anchor ?? {}
  let where
  if (entry.scope === 'site') where = `文件 ${anchor.file}:${anchor.line} · ${anchor.label}`
  else if (entry.scope === 'patch') where = `文件 ${anchor.file}:${anchor.line} · 改写 ${anchor.name}`
  else if (entry.scope === 'route') where = `入站路由 ${anchor.path}`
  else if (entry.scope === 'origin') where = `端点组 ${anchor.origin}`
  else if (entry.scope === 'prompt') where = `${anchor.kind === 'context' ? '运行时上下文' : '提示词段'}「${anchor.name}」`
  else where = '整个插件'
  const summary = String(entry.summary ?? '').replace(/\s+/g, ' ').slice(0, 400)
  return `- ${entry.targetKey} · ${SCOPE_LABEL[entry.scope] ?? entry.scope} · ${where}：${summary}`
}

/**
 * 构造会话级任务说明。
 * @param {object} run - 运行记录（含 selection / packages / home / stamps）。
 * @param {Map<string, object>} current - `targetKey` → 当前结论。
 * @param {object[]} [catalog] - 可修改 / 删除的已有结论（含 `targetKey`、锚点与当前摘要）。
 * @returns {string} system prompt 段落正文。
 */
export function buildInsightSection(run, current, catalog) {
  const items = Array.isArray(run?.selection) ? run.selection : []
  const packages = Array.isArray(run?.packages) ? run.packages : []
  const scopes = new Set(items.map((item) => item.scope))
  const lines = []
  lines.push(`DSH 插件控制台 · 能力条目分析（任务说明 v${PROMPT_VERSION}）`)
  lines.push('')
  lines.push('你在分析 DSH 插件的注册与注入行为。只依据下面的条目与包内源码回答，不要修改任何文件，也不要把源码扫描之外的事实当成已知。结论写进工具调用，面向没有读过源码的用户，聊天里只留一行摘要。')
  lines.push('')
  lines.push('# 本次运行')
  lines.push(`目标条目：${items.length}`)
  lines.push('')
  if (packages.length > 0) {
    lines.push('# 包目录')
    lines.push('这些包在本机的真实位置；按 file:line 用 read 读。桌面端内置包可能在 app.asar 内，glob / grep 进不去，read 通常可以。')
    for (const pkg of packages) {
      const dir = displayDir(pkg.packageDir, run.home)
      lines.push(`- ${pkg.moduleName} → ${dir ?? '目录不可用'}`)
    }
    lines.push('')
  }
  lines.push('# 待分析条目')
  for (const item of items) {
    // 标题就是锚点：工具里的 `target` 原样抄这一串，不必再对照编号。
    lines.push(`## ${item.targetKey} · ${SCOPE_LABEL[item.scope] ?? item.scope}`)
    lines.push(factsLine(item))
    const note = noteOf(run, item.targetKey)
    // 批注是用户自己写的关注点，和「控制台已有事实」分开成一行：一个是扫描结果，
    // 一个是用户的问题，模型不该把两者混成同一份事实。
    if (note !== undefined) lines.push('用户批注：' + note)
    const previous = existingLines(current?.get(item.targetKey))
    for (const line of previous) lines.push(line)
    lines.push('')
  }
  lines.push('# 用户在问什么')
  lines.push('下面按选中条目的类别，列出这一类条目里用户最可能想知道的几件事；答不出的部分写进 `caveats`，不要用猜测补满。')
  // 批注是逐条的追问，通用关注点只是补充：两者冲突时用户问的那件事优先。
  if (items.some((item) => noteOf(run, item.targetKey) !== undefined)) {
    lines.push('带「用户批注」的条目，先正面回答批注里问的那件事，再补充这一类条目的通用关注点；两者冲突时以批注为准，并把这一点写进 `summary`。')
  }
  // 网络条目问「打完整地址、带什么数据」：页面的行内覆盖只认带 endpoint 的 claim，
  // 只写条件不会改变任何展示。其它类别仍然以「什么时候生效」为主。
  if (scopes.has('site') || scopes.has('origin')) lines.push(CATEGORY_LINES.network)
  if (scopes.has('route')) lines.push(CATEGORY_LINES.route)
  if (scopes.has('patch')) lines.push(CATEGORY_LINES.patch)
  if (scopes.has('prompt')) lines.push(CATEGORY_LINES.prompt)
  if (scopes.has('plugin')) lines.push(CATEGORY_LINES.plugin)
  lines.push('')
  const entries = Array.isArray(catalog) ? catalog : []
  if (entries.length > 0) {
    lines.push('# 已有结论（可修改 / 删除）')
    lines.push('这些结论可能来自之前任意一次分析，锚点在本次分析里同样可用：改就直接用它的锚点交一条新结论，删就把锚点交给 `plugin_console_delete_findings` 的 `targets`。改写会整条替换旧版本：仍然成立的条件、证据、`payload`、`resolved` 要一起写全，否则这次提交里就是空的。')
    for (const entry of entries) lines.push(catalogLine(entry))
    lines.push('')
  }
  lines.push(...contractLines(scopes))
  lines.push('')
  if (scopes.has('prompt') || scopes.has('plugin')) {
    lines.push(...primerLines())
  }
  return lines.join('\n').trimEnd()
}
