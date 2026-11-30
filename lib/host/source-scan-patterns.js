/**
 * 注册形状：源码里哪些调用在「登记能力」，以及名字怎么写。
 *
 * 这一层只认 API 形状，不认识文件与缓存。三类输入都是压缩产物带来的现实：
 *   - **接收者别名**：`const n = ctx.systemPrompt; n.section({ name })`；
 *   - **对象别名**：`const def = { name }; tools.register(def)`；
 *   - **工厂**：`const readImage = (name) => ({ name, … }); tools.register(readImage(preferred))`
 *     其中 `preferred = config.toolName || 'modlens_read_image'` 只有默认值可读。
 *
 * 每条找到的名字都带证据等级：
 *   - `literal`：调用处直接写了字符串；
 *   - `constant`：来自同包常量或工厂参数的实参（`conditional: true` 表示取值来自
 *     `||` / `??` 的默认分支，运行时可能被配置改掉）；
 *   - 解析不出来的一律不猜：进 `dynamic`，界面写「名字在运行时生成」。
 *
 * 三元表达式这类「两个分支都可能是真名」的写法不猜，同样落到 `dynamic`
 * ——延续「扫不到就标未归属，不硬凑」的口径。
 * @module dsh-plugin-console/host/source-scan-patterns
 */

import {
  QUOTE_CHARS,
  balancedSpan,
  createLineIndex,
  declarationEnd,
  defaultBranchOf,
  evaluateExpression,
  fieldDetail,
  maskComments,
  objectSpan,
  parseStringLiteral,
  splitTopLevel,
  unescapeText,
} from './source-scan-lex.js'
import { toolDefinitionOf } from './source-scan-tool.js'

/** 引号类与「引号里的正文」；拼正则用，避免本文件出现裸引号模式。 */
const QUOTED = '([' + QUOTE_CHARS + '])'
const STRING_BODY = '([^' + QUOTE_CHARS + ']*)'

/** 模板插值开头；含它的字符串不算字面量。 */
const INTERPOLATION = String.fromCharCode(36) + '{'

/** 模板字面量（反引号）的字符码。 */
const TEMPLATE_QUOTE = 96

/** 证据里的表达式展示上限。 */
const EXPRESSION_LIMIT = 120

/** 注入文本的展示上限；超过只保留前缀，界面标「已截断」。 */
const TEXT_LIMIT = 2000

/** 单个对象/函数体的采集上限：再大就不是「一个定义」了。 */
const SPAN_LIMIT = 8 * 1024

/** 别名/对象/数组表的上限：压缩包里的声明可能上万，只留前若干条。 */
const TABLE_LIMIT = 5000

/** 工厂表更小：每条都要截一段函数体，压缩包里箭头函数以千计。 */
const FACTORY_LIMIT = 1500

/** 逗号字符码，切工厂实参用。 */
const COMMA = 44

/**
 * 调用头：只拒绝「粘在标识符上」，不要求成员链的形状。
 *
 * 早期版本写成 `(?:ident\s*\.\s*)*` 前缀，本意是覆盖 `ctx.tools.register`，
 * 但那个开放量词在十 MB 级压缩文本上会带来大量回溯（实测一个包 1.5s）。
 * 这里只断言前一个字符不是标识符字符：`scoped.tools.register` 里 `tools`
 * 前面是 `.`，照样通过；`mytools.register` 被挡掉。接收者链本身只在 prompt
 * 站点里需要，那里按需往左读。
 */
const CALL_HEAD = '(?<![\\w$])'

/**
 * 路由注册的调用名。
 *
 * 只认三种：`register`（`webServer.register` / `fetch.register` / `server.register`）、
 * `registerUpgrade`（WebSocket 升级路由）与任何以 `route` 结尾的 helper
 * （`registerRoute` / `route` / `adoptRoute`）。不能写成 `register[A-Za-z]*`：
 * `registerSearchAlgorithm`、`registry.register` 这类普通注册会被误当成路由。
 */
const ROUTE_CALLEE = '(?:register|registerUpgrade|[A-Za-z_$]*[Rr]oute)'

/** 路由意味的线索：用在「变量实参」这种过宽的形状上，避免把普通 register 当路由。 */
const ROUTE_HINT = /route|webServer|server|fetch|connection/i

/**
 * 取 `{` 之前不超过这个距离的对象字面量；再远就不是这次调用的实参。
 * 压缩代码里 `(` 与 `{` 之间通常只隔几个字符。
 */
const ARG_WINDOW = 160

/** 把正则源里的名字转义成可拼接的片段。 */
function escapeName(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 从对象字面量里取名字，并给出证据等级。
 *
 * 只看**顶层** `name` 字段：嵌套的 `properties.*.name` 是参数 schema，
 * 方法体里的 `obj.name : "x"` 是三元表达式，两者都不是注册名。
 * @param {string} span - 对象字面量。
 * @param {object} context - 扫描上下文。
 * @returns {{name: string, confidence: string, conditional?: boolean, offset: number, resolvedName?: string} | undefined} 名字。
 */
export function nameDetail(span, context) {
  const field = fieldDetail(span, 'name')
  if (field === undefined) return undefined
  const expression = field.value
  if (expression.length === 0) return undefined
  const quote = expression.charCodeAt(0)
  if (quote === TEMPLATE_QUOTE) {
    // 模板名保留原文（界面要显示「这里写的是模板」），能全部解析时再给 resolvedName。
    const close = String.fromCharCode(TEMPLATE_QUOTE)
    if (!expression.endsWith(close) || expression.length < 2) return undefined
    const raw = expression.slice(1, -1)
    if (raw.length === 0) return undefined
    if (!raw.includes(INTERPOLATION)) return { name: unescapeText(raw), confidence: 'literal', offset: field.offset }
    const resolved = raw.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (whole, identifier) => context.constants.get(identifier) ?? whole)
    return resolved.includes(INTERPOLATION)
      ? { name: raw, confidence: 'literal', offset: field.offset }
      : { name: raw, resolvedName: resolved, confidence: 'literal', offset: field.offset }
  }
  if (quote === 39 || quote === 34) {
    const value = parseStringLiteral(expression, context.constants)
    if (value === undefined) return undefined
    return { name: value, confidence: 'literal', offset: field.offset }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(expression)) {
    const resolved = context.constants.get(expression)
    if (resolved !== undefined) return { name: resolved, confidence: 'constant', offset: field.offset }
    const fallback = context.defaults.get(expression)
    if (fallback !== undefined) return { name: fallback, confidence: 'constant', conditional: true, offset: field.offset }
    // 剩下的（含从别的包 import 的常量）解析不了：**不编名字**。
    // 早期版本在这里给一个 `⟨CONST⟩` 占位符当名字，结果是能力面多出一条
    // 「源码里注册了、注册表里没有」的假记录，而真实名字仍留在「未归属」——
    // 假阳性掩盖真缺口。调用方会把这条记进 `dynamic`。
  }
  return undefined
}

/**
 * 取对象字面量里某个字符串属性（path / id），带常量解析。
 * @param {string} span - 对象字面量。
 * @param {'path' | 'id'} property - 属性名。
 * @param {object} context - 扫描上下文。
 * @returns {{value: string, confidence: string, conditional?: boolean} | undefined} 值。
 */
function propertyDetail(span, property, context) {
  const field = fieldDetail(span, property)
  if (field === undefined) return undefined
  const expression = field.value
  const value = evaluateExpression(expression, context.constants)
  if (typeof value === 'string' && value.length > 0 && !value.includes(INTERPOLATION)) {
    const quote = expression.charCodeAt(0)
    const direct = quote === 39 || quote === 34 || quote === TEMPLATE_QUOTE
    return { value, confidence: direct ? 'literal' : 'constant' }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(expression)) {
    const fallback = context.defaults.get(expression)
    if (fallback !== undefined) return { value: fallback, confidence: 'constant', conditional: true }
  }
  return undefined
}

/**
 * 从 `{` 开始的对象字面量；没找到 `{` 或离调用太远时返回 undefined。
 * @param {string} text - 文件内容（取内容）。
 * @param {number} index - 匹配起点。
 * @param {string} [masked] - 去注释副本（定位用；与 `text` 等长）。
 * @returns {string | undefined} 对象字面量。
 */
function objectAfter(text, index, masked = text) {
  const open = masked.indexOf('{', index)
  if (open < 0 || open > index + ARG_WINDOW) return undefined
  return objectSpan(text, open)
}

/**
 * 解析一个实参表达式：字面量 / 常量 / 默认分支。
 * @param {string} expression - 实参原文。
 * @param {object} context - 扫描上下文。
 * @returns {{name: string, confidence: string, conditional?: boolean} | undefined} 名字。
 */
function argumentName(expression, context) {
  if (expression === undefined) return undefined
  const text = expression.trim()
  if (text.length === 0) return undefined
  const literal = evaluateExpression(text, context.constants)
  if (typeof literal === 'string' && literal.length > 0) {
    const direct = text.charCodeAt(0) === 39 || text.charCodeAt(0) === 34 || text.charCodeAt(0) === 96
    return { name: literal, confidence: direct ? 'literal' : 'constant' }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(text)) {
    // 常量名本身写在调用处，值来自 `||` / `??` 的默认分支：默认值可读，但可能被配置改掉。
    const fallback = context.defaults.get(text)
    if (fallback !== undefined) return { name: fallback, confidence: 'constant', conditional: true }
  }
  const branch = defaultBranchOf(text, context.constants)
  if (branch !== undefined && branch.length > 0) return { name: branch, confidence: 'constant', conditional: true }
  return undefined
}

/**
 * 工厂函数体里「被当成名字的那个字段」。
 *
 * 只看第一个 `name:`：工具/命令定义把 `name` 写在最外层，嵌套对象里的 `name`
 * 属于参数 schema，取第一个就能命中；取不到就是解析失败。
 * @param {{params: string[], body: string}} factory - 工厂声明。
 * @param {string[]} args - 调用实参原文。
 * @param {object} context - 扫描上下文。
 * @returns {{name: string, confidence: string, conditional?: boolean} | undefined} 名字。
 */
function factoryName(factory, args, context) {
  const field = factory.body.match(/\bname\s*:\s*([^,}\n)]+)/)
  if (field === null) return undefined
  const expression = field[1].trim()
  const index = factory.params.indexOf(expression)
  if (index >= 0) return argumentName(args[index], context)
  return argumentName(expression, context)
}

/**
 * 解析「标识符实参」：`tools.register(def)` / `tools.register(make('x'))`。
 * @param {string} identifier - 实参标识符。
 * @param {string | undefined} argsText - 若实参是调用，这里是括号里的原文。
 * @param {object} context - 扫描上下文。
 * @returns {{name: string, confidence: string, conditional?: boolean} | undefined} 名字。
 */
function resolveIdentifier(identifier, argsText, context) {
  if (argsText === undefined) {
    const span = context.objects.get(identifier)
    if (span !== undefined) {
      const detail = nameDetail(span, context)
      // 对象别名把字面量带回去：调用处没有自己的 { … }，定义只有这一份。
      return detail === undefined ? undefined : { ...detail, span }
    }
  }
  const factory = context.factories.get(identifier)
  if (factory === undefined) return undefined
  const args = argsText === undefined ? [] : splitTopLevel(argsText, COMMA)
  return factoryName(factory, args, context)
}

/**
 * 收集同一形状的注册调用。
 *
 * `kind` 决定怎么取名字：`name`（对象里的 name 字段）、`path`、`id`、`firstString`
 * （第一个实参就是字符串）、`stringArray`（数组里的字符串）。
 *
 * 解析失败一律记进 `out.dynamic`：**看见了但读不出**与**这里没有**是两件事，
 * 前者必须能在插件页上被指出来（「名字在运行时生成」），否则界面会把
 * `webServer.register({ path: someParam })` 这种写法说成「没注册路由」。
 * @param {string} text - 文件内容。
 * @param {object} pattern - `{ field, kind, regex }`。
 * @param {object} context - 扫描上下文。
 * @param {object} out - `{ found, dynamic }`（就地追加）。
 * @param {{at: (index: number) => number}} lines - 行号索引。
 * @param {string} file - 包内相对路径；工具定义随名字一起记下来源。
 * @returns {void}
 */
/**
 * 这个值是不是某个同包 helper 的形参。
 *
 * helper 体里写 `{ path }` / `{ name: toolName }` 时，值本来就是形参——真正的名字
 * 在调用处，已经由 `routeHelperPath` / 工厂解析拿到。这里再记一条「运行时生成」
 * 就是同一件事记两遍（插件页会因此多出「扫描不完整」）。
 * @param {string} value - 字段值表达式。
 * @param {object} context - 扫描上下文。
 * @returns {boolean} 是否是 helper 形参。
 */
function isHelperParam(value, context) {
  const text = value.trim()
  return /^[A-Za-z_$][\w$]*$/.test(text) && context.paramNames.has(text)
}

function collectShape(text, masked, pattern, context, out, lines, file) {
  /** 记一条「看见了、但解析不出名字」的调用点。 */
  const unresolved = (match, length = 80) => {
    out.dynamic.push({
      field: pattern.field,
      expression: text.slice(match.index, match.index + length).replace(/\s+/g, ' ').trim().slice(0, EXPRESSION_LIMIT),
      line: lines.at(match.index),
    })
  }

  for (const match of masked.matchAll(pattern.regex)) {
    // 路由的对象形状靠调用名猜出来（`register(` 太常见），要求附近出现路由意味的词，
    // 否则 `tools.register({ name })` 会被当成「一条读不出 path 的路由」。
    if (pattern.requireRouteHint === true) {
      const head = masked.slice(Math.max(0, match.index - 40), match.index + match[0].length)
      if (!ROUTE_HINT.test(head)) continue
    }
    if (pattern.kind === 'name') {
      const span = objectAfter(text, match.index, masked)
      if (span === undefined) continue
      const detail = nameDetail(span, context)
      if (detail !== undefined) {
        const item = {
          field: pattern.field,
          name: detail.name,
          confidence: detail.confidence,
          ...(detail.conditional === true ? { conditional: true } : {}),
          ...(detail.resolvedName === undefined ? {} : { resolvedName: detail.resolvedName }),
        }
        // 工具定义额外带一份「源码里的 description / parameters」：运行时未注册的工具
        // 在注册表里没有 schema，能力面只能靠这份静态证据显示它。
        if (pattern.field === 'tools') {
          const definition = toolDefinitionOf(span, context)
          if (definition !== undefined) {
            const open = masked.indexOf('{', match.index)
            item.definition = { ...definition, file, ...(open < 0 ? {} : { line: lines.at(open) }) }
          }
        }
        out.found.push(item)
        continue
      }
      // 字段根本没写（这个对象不是这种注册）→ 静默跳过；写了但解析不出 → 记账。
      const field = fieldDetail(span, 'name')
      if (field !== undefined && !isHelperParam(field.value, context)) {
        unresolved(match, masked.indexOf('{', match.index) - match.index + 80)
      }
      continue
    }
    if (pattern.kind === 'path' || pattern.kind === 'id') {
      const span = objectAfter(text, match.index, masked)
      if (span === undefined) continue
      const detail = propertyDetail(span, pattern.kind, context)
      if (detail !== undefined) {
        out.found.push({
          field: pattern.field,
          name: detail.value,
          confidence: detail.confidence,
          ...(detail.conditional === true ? { conditional: true } : {}),
        })
        continue
      }
      const field = fieldDetail(span, pattern.kind)
      if (field !== undefined && !isHelperParam(field.value, context)) {
        unresolved(match, masked.indexOf('{', match.index) - match.index + 80)
      }
      continue
    }
    if (pattern.kind === 'firstString') {
      const open = masked.indexOf('(', match.index)
      if (open < 0) {
        unresolved(match)
        continue
      }
      const head = text.slice(open + 1, open + 200)
      const quote = head.charCodeAt(head.search(/\S/))
      if (quote !== 39 && quote !== 34) {
        unresolved(match)
        continue
      }
      const close = head.indexOf(String.fromCharCode(quote), 1)
      if (close < 0) {
        unresolved(match)
        continue
      }
      const value = head.slice(1, close)
      if (value.length === 0 || value.includes(INTERPOLATION)) {
        unresolved(match)
        continue
      }
      out.found.push({ field: pattern.field, name: unescapeText(value), confidence: 'literal' })
      continue
    }
    if (pattern.kind === 'stringArray') {
      const open = masked.indexOf('[', match.index)
      if (open < 0 || open > match.index + ARG_WINDOW) {
        unresolved(match)
        continue
      }
      const body = balancedSpan(text, open, SPAN_LIMIT + 1).slice(1, -1)
      const before = out.found.length
      for (const literal of body.matchAll(new RegExp(QUOTED + STRING_BODY + '\\1', 'g'))) {
        if (literal[2].includes(INTERPOLATION)) continue
        out.found.push({ field: pattern.field, name: unescapeText(literal[2]), confidence: 'literal' })
      }
      // 数组里一个字符串都没有（`registerAdapter([providerId])`）：id 是运行时算的，
      // 记下来比报「这个插件没有 provider」诚实。
      if (out.found.length === before) unresolved(match, masked.indexOf(']', open) - match.index + 1)
    }
  }
}

/**
 * 解析「标识符形式的实参」注册：`tools.register(def)`、`registerAdapter(IDS)`。
 *
 * 解析不出来时记进 `dynamic`——这不是失败，是**事实**：名字在运行时生成。
 * @param {string} text - 文件内容。
 * @param {object} pattern - `{ field, regex }`。
 * @param {object} context - 扫描上下文。
 * @param {object} out - `{ found, dynamic }`。
 * @param {{at: (index: number) => number}} lines - 行号索引。
 * @returns {void}
 */
function collectIdentifierShape(text, masked, pattern, context, out, lines) {
  for (const match of masked.matchAll(pattern.regex)) {
    const identifier = match[1]
    const argsText = match[2] === undefined ? undefined : match[2].slice(1, -1)
    const detail = resolveIdentifier(identifier, argsText, context)
    if (detail !== undefined) {
      const item = {
        field: pattern.field,
        name: detail.name,
        confidence: detail.confidence,
        ...(detail.conditional === true ? { conditional: true } : {}),
      }
      // 对象别名（`const def = { name, description, parameters }`）也能带出定义；
      // 位置不在这里，所以只给内容，不冒充 file / line。
      if (pattern.field === 'tools' && detail.span !== undefined) {
        const definition = toolDefinitionOf(detail.span, context)
        if (definition !== undefined) item.definition = definition
      }
      out.found.push(item)
      continue
    }
    out.dynamic.push({
      field: pattern.field,
      expression: match[0].replace(/\s+/g, ' ').slice(0, EXPRESSION_LIMIT),
      line: lines.at(match.index),
    })
  }
}

/**
 * 注册形状表：对象实参（`{ name }` / `{ path }` / `{ id }`）与标识符实参。
 *
 * 每条带 `hint`：先做一次 `String.includes` 再跑正则。压缩产物动辄十几次
 * 全文件正则，`includes` 是它的百分之一——一个包里没有 `skills` 这个词时，
 * 那条带嵌套量词的正则根本不用跑。加新能力只加一行。
 */
export const OBJECT_SHAPES = [
  { field: 'tools', kind: 'name', hint: 'defineTool', regex: /\bdefineTool\s*\(\s*\{/g },
  { field: 'tools', kind: 'name', hint: 'tools', regex: new RegExp(CALL_HEAD + 'tools\\s*\\.\\s*register\\s*\\(\\s*\\{', 'g') },
  { field: 'commands', kind: 'name', hint: 'commands', regex: new RegExp(CALL_HEAD + 'commands\\s*\\.\\s*register\\s*\\(\\s*\\{', 'g') },
  { field: 'runtimeSkills', kind: 'name', hint: 'skills', regex: new RegExp(CALL_HEAD + 'skills\\s*\\.\\s*register\\s*\\(\\s*\\{', 'g') },
  { field: 'llmProviders', kind: 'stringArray', hint: 'registerAdapter', regex: /registerAdapter\s*\(\s*\[/g },
  { field: 'webSearch', kind: 'id', hint: 'registerSearchProvider', regex: /registerSearchProvider\s*\(\s*\{/g },
  { field: 'webFetch', kind: 'id', hint: 'registerFetchProvider', regex: /registerFetchProvider\s*\(\s*\{/g },
  // 路由：`webServer.register({ path })`、`fetch.register({ path })`、`registerRoute({ path })`
  // 以及同包 helper `route('/api/…')`。
  { field: 'routePaths', kind: 'path', hint: ['register', 'route'], requireRouteHint: true, regex: new RegExp(CALL_HEAD + ROUTE_CALLEE + '\\s*\\(\\s*\\{', 'g') },
  { field: 'mcpServers', kind: 'firstString', hint: 'mcpManager', regex: /mcpManager\s*\.\s*register\s*\(/g },
]

/** 标识符实参的注册形状（对象别名 / 工厂调用 / 常量）。 */
export const IDENTIFIER_SHAPES = [
  { field: 'tools', hint: 'tools', regex: new RegExp(CALL_HEAD + 'tools\\s*\\.\\s*register\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*(\\([^()]*\\))?\\s*\\)', 'g') },
  { field: 'commands', hint: 'commands', regex: new RegExp(CALL_HEAD + 'commands\\s*\\.\\s*register\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*(\\([^()]*\\))?\\s*\\)', 'g') },
  { field: 'runtimeSkills', hint: 'skills', regex: new RegExp(CALL_HEAD + 'skills\\s*\\.\\s*register\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*(\\([^()]*\\))?\\s*\\)', 'g') },
  { field: 'llmProviders', hint: 'registerAdapter', regex: /registerAdapter\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g, array: true },
  { field: 'mcpServers', hint: 'mcpManager', regex: /mcpManager\s*\.\s*register\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g },
  { field: 'routePaths', hint: ['register', 'route'], regex: new RegExp(CALL_HEAD + '(' + ROUTE_CALLEE + ')\\s*\\(', 'g'), pathCall: true },
]

/**
 * 同包 helper 的位置参数路由：`registerRoute(STATE_ROUTE, handler)`。
 *
 * `dsh-windows-mcp` 把六条路由都写成这样：helper 体里是
 * `webServer.register({ kind: 'exact', path, handler })`（`path` 是形参），
 * 实参在调用处。只认「path 字段最终就是这个形参」的写法；调用处解析不了时
 * 返回 undefined，由调用方记 `dynamic`。
 * @param {string} callee - 被调用的 helper 名。
 * @param {string[]} args - 调用实参原文。
 * @param {object} context - 扫描上下文。
 * @returns {{name: string, confidence: string, conditional?: boolean} | undefined} 路径。
 */
function routeHelperPath(callee, args, context) {
  const factory = context.factories.get(callee)
  if (factory === undefined) return undefined
  const head = new RegExp(CALL_HEAD + ROUTE_CALLEE + '\\s*\\(\\s*\\{', 'g')
  for (const match of factory.body.matchAll(head)) {
    const open = factory.body.indexOf('{', match.index)
    if (open < 0) continue
    const span = objectSpan(factory.body, open)
    const field = fieldDetail(span, 'path')
    if (field === undefined) continue
    const index = factory.params.indexOf(field.value)
    if (index < 0) continue
    const resolved = argumentName(args[index], context)
    if (resolved !== undefined) return resolved
  }
  return undefined
}

/**
 * 这个调用名是不是「登记路由」的。
 *
 * `webServer.register` / `registerUpgrade` 是 web 服务的方法，直接算；其它名字必须
 * 是本包内的 helper，且函数体里真的调了路由注册。没有这一道，`findRoute(routes)`
 * `handleAdminRoute(req, res)`、`resolveModelEntryOnRoute(...)` 这类查询/处理函数
 * 都会变成「一条读不出路径的路由」。
 * @param {string} callee - 调用名。
 * @param {object} context - 扫描上下文。
 * @returns {boolean} 是否按路由注册处理。
 */
function isRouteRegistrar(callee, context) {
  if (callee === 'register' || callee === 'registerUpgrade') return true
  const factory = context.factories.get(callee)
  if (factory === undefined) return false
  return new RegExp(CALL_HEAD + ROUTE_CALLEE + '\\s*\\(').test(factory.body)
}

/** 第一实参就是路径字面量的 helper：`route('/api/x')`。 */
const ROUTE_STRING_SHAPE = new RegExp(
  CALL_HEAD + ROUTE_CALLEE + '\\s*\\(\\s*' + QUOTED + '(\\/[^' + QUOTE_CHARS + ']*)\\1',
  'g',
)

/**
 * 建立扫描上下文：常量、默认值、接收者别名、对象别名、工厂、字符串数组。
 *
 * 表都从**合并后的全包文本**里建，但只保存片段文本（不持有偏移），所以可以
 * 跨文件解析：常量写在一个文件、用在另一个文件里是常见写法。
 * @param {string} text - 合并后的包内源码。
 * @param {{constants: Map<string, string>, defaults: Map<string, string>}} lex - 词法层的结果。
 * @returns {object} 扫描上下文。
 */
export function buildScanContext(text, lex) {
  const aliases = new Map()
  const objects = new Map()
  const factories = new Map()
  const arrays = new Map()

  // 接收者别名：`const n = ctx.systemPrompt`、`const { systemPrompt: sp } = ctx`
  for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*(?:;|\n)/g)) {
    const chain = match[2].replace(/\s+/g, '')
    if (chain === 'systemPrompt' || chain.endsWith('.systemPrompt')) aliases.set(match[1], chain)
  }
  for (const match of text.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g)) {
    const source = match[2]
    for (const part of match[1].split(',')) {
      const piece = part.trim()
      if (piece.length === 0) continue
      const [from, to] = piece.split(':').map((item) => item.trim())
      if (from !== 'systemPrompt') continue
      aliases.set(to === undefined || to.length === 0 ? 'systemPrompt' : to, source + '.systemPrompt')
    }
  }

  // 对象别名：`const def = { … }`；`const def = defineTool({ … })` 也收进来。
  for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    if (objects.size >= TABLE_LIMIT) break
    const start = match.index + match[0].length
    const rest = text.slice(start, start + ARG_WINDOW)
    if (/^defineTool\s*\(\s*\{/.test(rest)) {
      const span = objectAfter(text, start)
      if (span !== undefined && span.length <= SPAN_LIMIT) objects.set(match[1], span)
      continue
    }
    if (rest.charCodeAt(0) !== 123) continue
    const span = objectSpan(text, start)
    if (span.length <= SPAN_LIMIT) objects.set(match[1], span)
  }

  // 字符串数组：`const IDS = ['a', 'b']`，给 `registerAdapter(IDS)` 用。
  for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\[/g)) {
    if (arrays.size >= TABLE_LIMIT) break
    const open = text.indexOf('[', match.index)
    if (open < 0) continue
    const span = balancedSpan(text, open, SPAN_LIMIT + 1)
    if (span.length > SPAN_LIMIT) continue
    const values = []
    for (const literal of span.matchAll(new RegExp(QUOTED + STRING_BODY + '\\1', 'g'))) {
      if (literal[2].includes(INTERPOLATION)) continue
      values.push(unescapeText(literal[2]))
    }
    if (values.length > 0) arrays.set(match[1], values)
  }

  // 工厂：`const f = (a) => ({…})`、`const f = (a) => {…}`、`function f(a) {…}`
  const arrow = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(?([^()=]*)\)?\s*=>\s*/g
  for (const match of text.matchAll(arrow)) {
    if (factories.size >= FACTORY_LIMIT) break
    const start = match.index + match[0].length
    const end = Math.min(declarationEnd(text, start), start + SPAN_LIMIT)
    factories.set(match[1], { params: paramList(match[2]), body: text.slice(start, end) })
  }
  const declared = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*\{/g
  for (const match of text.matchAll(declared)) {
    if (factories.size >= FACTORY_LIMIT) break
    const span = balancedSpan(text, text.indexOf('{', match.index), SPAN_LIMIT + 1)
    if (span.length > SPAN_LIMIT) continue
    factories.set(match[1], { params: paramList(match[2]), body: span })
  }

  const paramNames = new Set()
  for (const factory of factories.values()) {
    for (const param of factory.params) paramNames.add(param)
  }

  return { constants: lex.constants, defaults: lex.defaults, aliases, objects, factories, arrays, paramNames }
}

/** 形参列表；去掉默认值与解构，只留名字。 */
function paramList(source) {
  return source.split(',')
    .map((item) => item.trim().split('=')[0].trim())
    .filter((item) => /^[A-Za-z_$][\w$]*$/.test(item))
}

/**
 * 从一个注册对象里取 `text` 字段。
 *
 * 返回值只描述**源码里怎么写**：
 *   - `literal` / `constant`：能解析出的文本（可能被截断）；
 *   - `function` / `expression`：运行时才求值，只保留表达式原文；
 *   - 没有 `text` 字段时返回 undefined。
 * 这是源码事实，不是模型实际收到的正文。
 * @param {string} span - 注册对象字面量。
 * @param {object} context - 扫描上下文。
 * @returns {{kind: string, value?: string, expression?: string, truncated?: boolean} | undefined} 文本描述。
 */
function textInObject(span, context) {
  const field = fieldDetail(span, 'text')
  if (field === undefined) return undefined
  const expression = field.value
  const value = evaluateExpression(expression, context.constants)
  const quote = expression.charCodeAt(0)
  const literal = quote === 39 || quote === 34 || quote === 96
  if (typeof value === 'string') {
    const clipped = value.length > TEXT_LIMIT ? value.slice(0, TEXT_LIMIT) : value
    return {
      kind: literal ? 'literal' : 'constant',
      value: clipped,
      ...(value.length > TEXT_LIMIT ? { truncated: true } : {}),
    }
  }
  const kind = /=>|^\s*function\b/.test(expression) ? 'function' : 'expression'
  const clipped = expression.length > EXPRESSION_LIMIT ? expression.slice(0, EXPRESSION_LIMIT) : expression
  return {
    kind,
    expression: clipped,
    ...(expression.length > EXPRESSION_LIMIT ? { truncated: true } : {}),
  }
}

/**
 * 把接收者折叠成「本作用域 / 其它 / 未知」三档；这是启发式，不是运行时事实。
 * @param {string | undefined} receiver - 规范化后的接收者链。
 * @returns {'own' | 'other' | 'unknown'} 作用域档位。
 */
export function receiverKindOf(receiver) {
  if (receiver === undefined) return 'unknown'
  if (receiver === 'ctx' || receiver.startsWith('ctx.') || receiver.startsWith('this')) return 'own'
  return 'other'
}

/**
 * `systemPrompt` 之前哪个表达式是接收者。
 *
 * 从下标往前吃「标识符 + 点」的链：`a.b.systemPrompt` 返回 `a.b`；
 * 紧邻的不是点（裸 `systemPrompt`）时返回 undefined。
 * @param {string} text - 文件内容。
 * @param {number} at - `systemPrompt` 的起始下标。
 * @returns {string | undefined} 接收者链（已去掉空白）。
 */
function receiverBefore(text, at) {
  const isWord = (char) => char !== undefined && /[A-Za-z0-9_$]/.test(char)
  let cursor = at - 1
  while (cursor >= 0 && /\s/.test(text[cursor])) cursor--
  if (cursor < 0 || text[cursor] !== '.') return undefined
  cursor--
  // 可选链 `ctx?.systemPrompt`：问号也属于接收者的一部分，不能因此丢掉接收者。
  if (text[cursor] === '?') cursor--
  while (cursor >= 0 && /\s/.test(text[cursor])) cursor--
  if (!isWord(text[cursor])) return undefined
  const end = cursor + 1
  let start = cursor
  while (start > 0 && isWord(text[start - 1])) start--
  // 继续往前找 `X.` 形态，拼成完整链。
  let probe = start - 1
  while (probe >= 0) {
    while (probe >= 0 && /\s/.test(text[probe])) probe--
    if (probe < 0 || text[probe] !== '.') break
    let word = probe - 1
    while (word >= 0 && /\s/.test(text[word])) word--
    if (!isWord(text[word])) break
    let head = word
    while (head > 0 && isWord(text[head - 1])) head--
    start = head
    probe = head - 1
  }
  return text.slice(start, end)
}

/** `systemPrompt` 之后的写法：`.section({` / `.context({` / `.variable({`。 */
const PROMPT_TAIL = /^\s*\.\s*(section|context|variable)\s*\(\s*\{/

/**
 * 扫一个文件里的 prompt 注册点。
 *
 * 必须逐文件做：`file` 与 `line` 是给界面定位用的。这里用 `indexOf` 找
 * `systemPrompt` 再局部判定，而不是一条全文件正则：压缩产物是单行十 MB，
 * 带嵌套量词的正则在这种文本上比逐点判定慢一个数量级。
 *
 * 三条来源：`childCtx.systemPrompt.section({…})`、裸 `systemPrompt.section({…})`、
 * 以及接收者别名 `n.section({…})`（`const n = ctx.systemPrompt`）。
 * @param {string} file - 包内相对路径。
 * @param {string} text - 文件内容。
 * @param {object} context - 扫描上下文。
 * @param {{sites: Array<object>, dynamic: Array<object>}} out - 收集容器（就地追加）。
 * @returns {void}
 */
export function promptSites(file, text, context, out) {
  if (!text.includes('systemPrompt')) return
  // 注释里的 `systemPrompt.section(…)` 不是注册：匹配走等长的去注释副本。
  const masked = maskComments(text)
  const lines = createLineIndex(text)
  const token = 'systemPrompt'
  let from = 0
  while (from < masked.length) {
    const at = masked.indexOf(token, from)
    if (at < 0) break
    from = at + token.length
    // 前后必须是标识符边界：`mySystemPrompt` / `systemPromptX` 不是它。
    if (/[\w$]/.test(masked[at - 1] ?? '') || /[\w$]/.test(masked[at + token.length] ?? '')) continue
    const tail = PROMPT_TAIL.exec(masked.slice(at + token.length, at + token.length + 48))
    if (tail === null) continue
    const open = at + token.length + tail[0].length - 1
    acceptSite(file, text, at, open, tail[1], receiverBefore(masked, at), context, lines, out)
  }

  // 接收者别名：`const n = ctx.systemPrompt; n.section({…})`。别名通常只有几个，
  // 且有 `includes` 兜底，代价与别名数成正比。
  for (const [alias, canonical] of context.aliases) {
    if (!masked.includes(alias)) continue
    const regex = new RegExp('(?<![.\\w$])(' + escapeName(alias) + ')\\s*\\.\\s*(section|context|variable)\\s*\\(\\s*\\{', 'g')
    for (const match of masked.matchAll(regex)) {
      const open = masked.indexOf('{', match.index)
      acceptSite(file, text, match.index, open, match[2], canonical, context, lines, out)
    }
  }
}

/**
 * 收下一个 prompt 站点或一条「运行时生成」记录。
 * @param {string} file - 包内相对路径。
 * @param {string} text - 文件内容。
 * @param {number} from - 这次调用的起点（拼 `expression` 展示用）。
 * @param {number} open - 对象字面量 `{` 的下标。
 * @param {string} kind - section / context / variable。
 * @param {string | undefined} receiver - 接收者链（别名已展开）。
 * @param {object} context - 扫描上下文。
 * @param {{at: (index: number) => number}} lines - 行号索引。
 * @param {{sites: Array<object>, dynamic: Array<object>}} out - 收集容器。
 * @returns {void}
 */
function acceptSite(file, text, from, open, kind, receiver, context, lines, out) {
  const span = objectSpan(text, open)
  const detail = nameDetail(span, context)
  if (detail === undefined) {
    if (/\bname\s*:/.test(span)) {
      out.dynamic.push({
        field: kind + 's',
        expression: text.slice(from, open + 1).replace(/\s+/g, ' ').slice(0, EXPRESSION_LIMIT),
        file,
        line: lines.at(open),
      })
    }
    return
  }
  const textInfo = textInObject(span, context)
  out.sites.push({
    kind,
    name: detail.name,
    confidence: detail.confidence,
    ...(detail.resolvedName === undefined ? {} : { resolvedName: detail.resolvedName }),
    ...(detail.conditional === true ? { conditional: true } : {}),
    file,
    line: lines.at(open + detail.offset),
    ...(receiver === undefined ? {} : { receiver }),
    receiverKind: receiverKindOf(receiver),
    ...(textInfo === undefined ? {} : { text: textInfo }),
  })
}

/**
 * 扫一个文件里的注册形状、路由与「其它注册」证据。
 *
 * `evidence` 回答的是插件详情里「还有哪些注册不在五类能力里」：服务、事件、
 * 槽位、语言包、请求级注入、全局改写。它们都只是**源码静态证据**，
 * 不进预演装配，也不参与「失去判定」。
 * @param {string} file - 包内相对路径。
 * @param {string} text - 文件内容。
 * @param {object} context - 扫描上下文。
 * @returns {{found: Array<object>, dynamic: Array<object>, evidence: object}} 结果。
 */
export function registrationsInFile(file, text, context) {
  const found = []
  const dynamic = []
  const evidence = { services: [], events: [], slots: [], locales: [], requestHooks: [], globalPatches: [] }
  const lines = createLineIndex(text)
  // 匹配一律走等长的去注释副本：注释里的散文（`// re-route (#696)`）会被纯文本正则
  // 当成调用，压缩包里能凭空多出几十条「运行时生成」的路由。取内容仍用原文。
  const masked = maskComments(text)
  // 形状表里每条都有 `hint`：先 `includes` 再跑正则，压缩产物上省下大半时间。
  // hint 是数组时任一命中即跑（路由既可能写 `route`，也可能写 `webServer.register`）。
  const has = (hint) => {
    if (hint === undefined) return true
    if (Array.isArray(hint)) return hint.some((token) => masked.includes(token))
    return masked.includes(hint)
  }

  for (const shape of OBJECT_SHAPES) {
    if (!has(shape.hint)) continue
    collectShape(text, masked, shape, context, { found, dynamic }, lines, file)
  }
  for (const shape of IDENTIFIER_SHAPES) {
    if (!has(shape.hint)) continue
    if (shape.array === true) {
      for (const match of masked.matchAll(shape.regex)) {
        const values = context.arrays.get(match[1])
        if (values === undefined) {
          dynamic.push({ field: shape.field, expression: match[0].slice(0, EXPRESSION_LIMIT), line: lines.at(match.index) })
          continue
        }
        for (const name of values) found.push({ field: shape.field, name, confidence: 'constant' })
      }
      continue
    }
    if (shape.pathCall === true) {
      // 路由的「变量实参」形状：`webServer.register(routeDef)`、
      // `registerRoute(STATE_ROUTE, handler)`。对象实参与首参字符串各有专门的形状，
      // 这里跳过它们，避免同一处被记两遍。
      for (const match of masked.matchAll(shape.regex)) {
        // `register(…)` 这个形状太宽：`registry.register(x)`、`tools.register(x)` 也会命中。
        // 只有接收者/调用名里带路由意味时才当路由看，否则宁可不记。
        const head = masked.slice(Math.max(0, match.index - 40), match.index + match[0].length)
        if (!ROUTE_HINT.test(head)) continue
        // 名字里带 Route 的函数不一定是「登记路由」：`findRoute` / `handleAdminRoute`
        // 是查询与处理函数。只认 web 服务的 register 方法、或本包内确实调用了路由注册的 helper。
        if (!isRouteRegistrar(match[1], context)) continue
        const open = masked.indexOf('(', match.index)
        if (open < 0) continue
        const span = balancedSpan(text, open, SPAN_LIMIT + 1)
        const argsText = span.endsWith(')') ? span.slice(1, -1) : span.slice(1)
        const args = splitTopLevel(argsText, COMMA).map((item) => item.trim()).filter((item) => item.length > 0)
        const first = args[0]
        if (first === undefined || first.startsWith('{') || /^['"`]/.test(first)) continue
        const detail = /^[A-Za-z_$][\w$]*$/.test(first)
          ? (() => {
              // 1) 变量指向对象字面量：`webServer.register(routeDef)`
              const object = context.objects.get(first)
              const direct = object === undefined ? undefined : propertyDetail(object, 'path', context)
              if (direct !== undefined) return direct
              // 2) 变量是同包 helper：`registerRoute(STATE_ROUTE, handler)` → 形参 → 实参
              const viaHelper = routeHelperPath(match[1], args, context)
              return viaHelper === undefined ? undefined : { value: viaHelper.name, confidence: viaHelper.confidence, conditional: viaHelper.conditional }
            })()
          : undefined
        if (detail === undefined) {
          // 3) 实参里嵌着一个路由描述：`registerRoute(captureLegacy('/x', { path: '/x' }))`。
          //    路径字面量就在这次调用的实参里，取第一个 `/` 开头的 path 值。
          const nested = new RegExp('\\bpath\\s*:\\s*' + QUOTED + '(\\/[^' + QUOTE_CHARS + ']*)\\1').exec(argsText)
          if (nested !== null) {
            found.push({ field: shape.field, name: unescapeText(nested[2]), confidence: 'literal' })
            continue
          }
          dynamic.push({
            field: shape.field,
            expression: text.slice(match.index, open + argsText.length + 1).replace(/\s+/g, ' ').slice(0, EXPRESSION_LIMIT),
            line: lines.at(match.index),
          })
          continue
        }
        found.push({
          field: shape.field,
          name: detail.value,
          confidence: detail.confidence,
          ...(detail.conditional === true ? { conditional: true } : {}),
        })
      }
      continue
    }
    collectIdentifierShape(text, masked, shape, context, { found, dynamic }, lines)
  }

  if (has('route')) {
    for (const match of masked.matchAll(ROUTE_STRING_SHAPE)) {
      found.push({ field: 'routePaths', name: unescapeText(match[2]), confidence: 'literal' })
    }
  }

  collectEvidence(file, text, masked, context, evidence, lines)
  return { found, dynamic: dynamic.map((item) => ({ ...item, file })), evidence }
}

/**
 * 「其它注册」的源码证据。
 *
 * 每条先 `includes` 再跑正则：这些形状在多数包源码里根本不存在，
 * 而全文件正则的代价是 O(文件大小)。
 * @param {string} file - 包内相对路径。
 * @param {string} text - 文件内容。
 * @param {object} context - 扫描上下文。
 * @param {object} evidence - 收集容器（就地追加）。
 * @param {{at: (index: number) => number}} lines - 行号索引。
 * @returns {void}
 */
function collectEvidence(file, text, masked, context, evidence, lines) {
  const has = (token) => masked.includes(token)
  const push = (bucket, name, index, expression) => {
    evidence[bucket].push({
      ...(name === undefined ? {} : { name }),
      file,
      line: lines.at(index),
      expression: expression.replace(/\s+/g, ' ').trim().slice(0, EXPRESSION_LIMIT),
    })
  }

  if (has('provide')) {
    for (const match of masked.matchAll(new RegExp(CALL_HEAD + 'provide\\s*\\(\\s*' + QUOTED + '([^' + QUOTE_CHARS + ']+)\\1', 'g'))) {
      // 匹配头只保证「不粘在标识符上」，`ctx.reflect.provide(` 里的接收者要往左补回来，
      // 否则界面只会看到一句 `provide('apiProxy'`。
      const receiver = receiverBefore(masked, match.index)
      push('services', match[2], match.index, receiver === undefined ? match[0] : receiver + '.' + match[0])
    }
  }
  if (has('.on(') || has('.once(')) {
    for (const match of masked.matchAll(new RegExp('(?<![.\\w$])(?:ctx|scope|this|self)\\s*\\.\\s*(?:on|once)\\s*\\(\\s*' + QUOTED + '([^' + QUOTE_CHARS + ']+)\\1', 'g'))) {
      push('events', match[2], match.index, match[0])
    }
  }
  if (has('slot')) {
    for (const match of masked.matchAll(/(?<![\w$])slots?\s*\.\s*register\s*\(\s*\{/g)) {
      const span = objectAfter(text, match.index, masked)
      const detail = span === undefined ? undefined : nameDetail(span, context)
      push('slots', detail?.name, match.index, match[0])
    }
  }
  if (has('locale')) {
    for (const match of masked.matchAll(/(?<![\w$])locales?\s*\.\s*register\s*\(\s*\{/g)) {
      const span = objectAfter(text, match.index, masked)
      const detail = span === undefined ? undefined : nameDetail(span, context)
      push('locales', detail?.name, match.index, match[0])
    }
  }
  if (has('injectSystem') || has('appendSystemText') || has('injectTool')) {
    for (const match of masked.matchAll(/(?<![.\w$])(injectSystem|appendSystemText|injectTool)\s*\(/g)) {
      push('requestHooks', match[1], match.index, match[0])
    }
  }
  if (has('agent/pre-step')) {
    for (const match of masked.matchAll(new RegExp('(?<![.\\w$])(?:ctx|scope|this)\\s*\\.\\s*on\\s*\\(\\s*' + QUOTED + '(agent\\/pre-step)\\1', 'g'))) {
      push('requestHooks', 'agent/pre-step', match.index, match[0])
    }
  }
  // 全局网络入口改写：这是「直连出口」之外的第二条路，静态可查但不是运行时事实。
  if (has('.fetch') || has('.WebSocket')) {
    for (const match of masked.matchAll(/(?:globalThis|global|window|self)\s*\.\s*(fetch|WebSocket)\s*=(?!=)/g)) {
      push('globalPatches', match[1], match.index, match[0])
    }
    for (const match of masked.matchAll(new RegExp('defineProperty\\s*\\(\\s*(?:globalThis|global|window|self)\\s*,\\s*' + QUOTED + '(fetch|WebSocket)\\1', 'g'))) {
      push('globalPatches', match[2], match.index, match[0])
    }
  }
  if (has('child_process')) {
    for (const match of masked.matchAll(/(?<![\w$])(spawn|execFile|fork)\s*\(/g)) {
      push('globalPatches', 'child-process', match.index, match[0])
    }
  }
}
