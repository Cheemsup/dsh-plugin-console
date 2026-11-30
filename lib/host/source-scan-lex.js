/**
 * 源码扫描的词法层：平衡括号、字符串求值、常量表。
 *
 * 这里只回答「这段文本里的这个位置是什么」，不知道任何注册 API。之所以单独一层，
 * 是因为它被两处共用：注册形状（`source-scan-patterns.js`）与网络调用点
 * （`network-scan.js` 自带一份规则表，但常量求值走这里）。
 *
 * 全部是手写扫描，不引 AST：这些都是压缩过的单行文件，AST 解析大包会慢一个数量级，
 * 而我们只需要「顶层 `{` 到配对的 `}`」「顶层逗号前的值」这类局部事实。
 * 代价是不追求完整语法（正则字面量、标签模板等极端写法会退化成截断），
 * 每一处退化都在注释里写明。
 * @module dsh-plugin-console/host/source-scan-lex
 */

/** 引号/斜杠/花括号的字符码：避免在源码里写裸引号，静态体检会把它们当成字符串边界。 */
const QUOTE_DOUBLE = 34
const QUOTE_SINGLE = 39
const QUOTE_TEMPLATE = 96
const BACKSLASH = 92
const SLASH = 47
const STAR = 42
const NEWLINE = 10
const OPEN_BRACE = 123
const CLOSE_BRACE = 125
const OPEN_PAREN = 40
const CLOSE_PAREN = 41
const OPEN_BRACKET = 91
const CLOSE_BRACKET = 93
const COMMA = 44
const PLUS = 43
const SEMICOLON = 59
const PIPE = 124

/** 三个引号字符；拼正则时用它们，不要直接写进字符串。 */
export const QUOTE_CHARS = String.fromCharCode(QUOTE_DOUBLE, QUOTE_SINGLE, QUOTE_TEMPLATE)

/** 与 `QUOTE_TEMPLATE` 对应的字符；反引号字面量里的 `${}` 才需要常量展开。 */
const TEMPLATE_QUOTE = String.fromCharCode(QUOTE_TEMPLATE)

/** 模板插值的开头两个字符；用字符拼，避免本文件出现会被静态体检误判的裸写法。 */
const INTERPOLATION = String.fromCharCode(36) + '{'

/**
 * 一个对象字面量的扫描上限：`source-scan-patterns.js` 的 `SPAN_LIMIT`（8KB）+ 1。
 *
 * 多给一个字符是为了让超长字面量带着「超过上限」的长度返回，由调用方原样拒绝，
 * 而不是被截成一段看似完整的前缀。
 */
const OBJECT_SCAN_WINDOW = 8 * 1024 + 1

/**
 * 一条 `const` 声明表达式的扫描上限。
 *
 * 压缩产物里大量出现 `/'/`、`/"/` 这类正则字面量，手写词法层不认它们，引号状态
 * 一旦错位，「顶层的 `;`」就可能一路找到文件尾：实测一个 7MB 的 pdf 包把 451 条
 * 声明各扫成 6.2MB，单包解析 90 秒（宿主事件循环全程阻塞）。16KB 足以覆盖真实的
 * 文本常量（提示词模板），超出的按「解析不了」处理——名字降级成模板 / 运行时，
 * 比让整台宿主卡住好。
 */
const DECLARATION_WINDOW = 16 * 1024

/** 这个字符码是不是字符串引号。 */
function isQuoteCode(code) {
  return code === QUOTE_DOUBLE || code === QUOTE_SINGLE || code === QUOTE_TEMPLATE
}

/**
 * 从 `start` 开始截取到配对的闭合符号；字符串/注释里的括号不参与配对。
 *
 * `limit` 是**扫描上限**，不只是截断窗口：手写词法层不认正则字面量，压缩产物里的
 * `/'/`、`/"/` 会让引号状态错位，于是「配对的括号」可能一路找到文件末尾。调用方
 * 拿到的永远是 `limit` 以内的前缀，超出的内容按「解析不了」处理。
 * @param {string} text - 源码。
 * @param {number} start - 开头字符的下标（必须是开括号）。
 * @param {number} [limit] - 扫描上限。
 * @returns {string} 片段文本。
 */
export function balancedSpan(text, start, limit = 2000) {
  const open = text.charCodeAt(start)
  const close = open === OPEN_PAREN ? CLOSE_PAREN : open === OPEN_BRACKET ? CLOSE_BRACKET : CLOSE_BRACE
  let depth = 0
  let quote = 0
  let lineComment = false
  let blockComment = false
  for (let index = start; index < text.length; index++) {
    if (index - start >= limit) return text.slice(start, index)
    const code = text.charCodeAt(index)
    const next = text.charCodeAt(index + 1)
    if (lineComment) {
      if (code === NEWLINE) lineComment = false
      continue
    }
    if (blockComment) {
      if (code === STAR && next === SLASH) {
        blockComment = false
        index++
      }
      continue
    }
    if (quote !== 0) {
      if (code === BACKSLASH) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (code === SLASH && next === SLASH) {
      lineComment = true
      index++
      continue
    }
    if (code === SLASH && next === STAR) {
      blockComment = true
      index++
      continue
    }
    if (isQuoteCode(code)) {
      quote = code
      continue
    }
    if (code === OPEN_BRACE || code === OPEN_PAREN || code === OPEN_BRACKET) depth++
    else if (code === CLOSE_BRACE || code === CLOSE_PAREN || code === CLOSE_BRACKET) {
      depth--
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return text.slice(start, Math.min(text.length, start + limit))
}

/**
 * 从 `{` 开始截取完整的对象字面量；字符串/注释里的括号不参与配对。
 *
 * 扫描上限比 {@link balancedSpan} 的默认值宽：`source-scan-patterns.js` 只收
 * 不超过 8KB 的字面量，这里多给一个字符，超长的对象会带着 8KB+1 的长度返回，
 * 由调用方的长度检查原样拒绝——语义与「扫完再判长度」一致。
 * @param {string} text - 源码。
 * @param {number} start - `{` 的下标。
 * @returns {string} 对象字面量文本。
 */
export function objectSpan(text, start) {
  return balancedSpan(text, start, OBJECT_SCAN_WINDOW)
}

/** 把 JS 字符串字面量里的常见转义还原成正文。 */
export function unescapeText(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (whole, code) => {
    if (code[0] === 'u') return String.fromCharCode(parseInt(code.slice(1), 16))
    if (code[0] === 'x') return String.fromCharCode(parseInt(code.slice(1), 16))
    if (code === 'n') return '\n'
    if (code === 'r') return '\r'
    if (code === 't') return '\t'
    if (code === 'b') return '\b'
    if (code === 'f') return '\f'
    if (code === 'v') return '\v'
    if (code === '0') return '\0'
    return code
  })
}

/**
 * 解析一个完整的字符串字面量（单引号 / 双引号 / 反引号）。
 *
 * 反引号里的 `${IDENT}` 只解析「同包字符串常量」这一种形式；其它插值保持原样，
 * 由调用方标成「运行时求值」。这不是通用 JS 求值器，只服务源码里的文本常量。
 * @param {string} term - 字面量表达式。
 * @param {Map<string, string>} constants - 字符串常量表。
 * @returns {string | undefined} 解析后的文本。
 */
export function parseStringLiteral(term, constants) {
  const quote = term.charCodeAt(0)
  if (!isQuoteCode(quote)) return undefined
  let body = ''
  for (let index = 1; index < term.length; index++) {
    const code = term.charCodeAt(index)
    if (code === BACKSLASH) {
      body += term[index] + (term[index + 1] ?? '')
      index++
      continue
    }
    if (code === quote) {
      if (index !== term.length - 1) return undefined
      if (quote === QUOTE_TEMPLATE && body.includes(INTERPOLATION)) {
        const resolved = body.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (whole, identifier) => constants.get(identifier) ?? whole)
        if (resolved.includes(INTERPOLATION)) return undefined
        return unescapeText(resolved)
      }
      return unescapeText(body)
    }
    body += term[index]
  }
  return undefined
}

/**
 * 按顶层分隔符切分表达式；括号、字符串与注释里的分隔符不切。
 * @param {string} text - 表达式。
 * @param {number} separator - 分隔符字符码。
 * @returns {string[]} 片段。
 */
export function splitTopLevel(text, separator) {
  const parts = []
  let start = 0
  let depth = 0
  let quote = 0
  let lineComment = false
  let blockComment = false
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    const next = text.charCodeAt(index + 1)
    if (lineComment) {
      if (code === NEWLINE) lineComment = false
      continue
    }
    if (blockComment) {
      if (code === STAR && next === SLASH) {
        blockComment = false
        index++
      }
      continue
    }
    if (quote !== 0) {
      if (code === BACKSLASH) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (code === SLASH && next === SLASH) {
      lineComment = true
      index++
      continue
    }
    if (code === SLASH && next === STAR) {
      blockComment = true
      index++
      continue
    }
    if (isQuoteCode(code)) {
      quote = code
      continue
    }
    if (code === OPEN_PAREN || code === OPEN_BRACKET || code === OPEN_BRACE) {
      depth++
      continue
    }
    if (code === CLOSE_PAREN || code === CLOSE_BRACKET || code === CLOSE_BRACE) {
      depth--
      continue
    }
    if (depth === 0 && code === separator) {
      parts.push(text.slice(start, index))
      start = index + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** 解析一个 `+` 拼接项：字符串字面量或字符串常量。 */
function evaluateTerm(term, constants) {
  const text = term.trim()
  if (text.length === 0) return undefined
  if (isQuoteCode(text.charCodeAt(0))) return parseStringLiteral(text, constants)
  if (/^[A-Za-z_$][\w$]*$/.test(text)) return constants.get(text)
  return undefined
}

/**
 * 解析「字面量 / 常量 / 多个字符串相加」的表达式。
 * 解析不了时返回 undefined，由调用方保留表达式原文并标成运行时。
 * @param {string} expression - 表达式。
 * @param {Map<string, string>} constants - 字符串常量表。
 * @returns {string | undefined} 文本。
 */
export function evaluateExpression(expression, constants) {
  const text = expression.trim()
  if (text.length === 0) return undefined
  const terms = splitTopLevel(text, PLUS)
  if (terms.length > 1) {
    const values = terms.map((term) => evaluateTerm(term, constants))
    return values.every((value) => typeof value === 'string') ? values.join('') : undefined
  }
  return evaluateTerm(text, constants)
}

/**
 * 表达式里的「默认值分支」字面量：`config.toolName || 'modlens_read_image'`。
 *
 * 取不到默认值就返回 undefined。这类名字运行时可能被配置改掉，所以调用方会额外
 * 标 `conditional: true`——它仍然是**真实的默认值**，可以进归属，但不能断言一定如此。
 * @param {string} expression - 表达式。
 * @param {Map<string, string>} constants - 字符串常量表。
 * @returns {string | undefined} 默认值字面量。
 */
export function defaultBranchOf(expression, constants) {
  const text = expression.trim()
  // `a || 'x'` / `a ?? 'x'`：或运算链的最后一段才是默认值。
  const pieces = splitTopLevel(text, PIPE)
  if (pieces.length > 1) {
    const tail = pieces[pieces.length - 1].replace(/^\|\s*/, '').trim()
    const value = evaluateTerm(tail, constants)
    if (typeof value === 'string') return value
  }
  const nullish = text.match(/\?\?\s*([\s\S]*)$/)
  if (nullish !== null) {
    const value = evaluateTerm(nullish[1], constants)
    if (typeof value === 'string') return value
  }
  return undefined
}

/**
 * 一条 const 声明的结束位置。
 *
 * 以顶层 `;` 结束；没有分号时以「外层换行」结束，但跨行拼接（上一行以 `+`
 * 结尾，或下一行以 `+` 开头）不算结束。只服务文本常量，不追求完整语法树。
 * 扫描到 {@link DECLARATION_WINDOW} 仍未结束就按截断返回：引号状态被正则字面量
 * 带偏时，继续找下去只会扫到文件尾。
 * @param {string} text - 源码。
 * @param {number} start - 声明值的起点。
 * @returns {number} 结束下标。
 */
export function declarationEnd(text, start) {
  let depth = 0
  let quote = 0
  let lineComment = false
  let blockComment = false
  const stop = start + DECLARATION_WINDOW
  for (let index = start; index < text.length; index++) {
    if (index >= stop) return Math.min(text.length, stop)
    const code = text.charCodeAt(index)
    const next = text.charCodeAt(index + 1)
    if (lineComment) {
      if (code === NEWLINE) lineComment = false
      continue
    }
    if (blockComment) {
      if (code === STAR && next === SLASH) {
        blockComment = false
        index++
      }
      continue
    }
    if (quote !== 0) {
      if (code === BACKSLASH) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (code === SLASH && next === SLASH) {
      lineComment = true
      index++
      continue
    }
    if (code === SLASH && next === STAR) {
      blockComment = true
      index++
      continue
    }
    if (isQuoteCode(code)) {
      quote = code
      continue
    }
    if (code === OPEN_PAREN || code === OPEN_BRACKET || code === OPEN_BRACE) {
      depth++
      continue
    }
    if (code === CLOSE_PAREN || code === CLOSE_BRACKET || code === CLOSE_BRACE) {
      depth--
      continue
    }
    if (depth !== 0) continue
    if (code === SEMICOLON) return index
    if (code === NEWLINE) {
      const before = text.slice(start, index).trimEnd()
      let look = index + 1
      while (look < text.length && /\s/.test(text[look])) look++
      if (!before.endsWith('+') && text[look] !== '+') return index
    }
  }
  return Math.min(text.length, start + 4000)
}

/** 常量表最多记多少条声明；压缩包里的 `const` 数量可能上万。 */
const DECLARATION_LIMIT = 20000

/**
 * 收集同包里的字符串常量。
 *
 * 先解析简单字面量，再解析依赖其它常量的拼接；三轮足够覆盖
 * `STRUCTURED_OUTPUT_INSTRUCTION = '...' + \`${TOOL}\` + '...'` 这种写法。
 * 解析不了的常量不放进表里，调用方会把它当成运行时表达式。
 *
 * 声明表达式里带 `||` / `??` 的，额外产出「默认值」表：名字运行时可能被配置改掉，
 * 但源码里写明的默认值仍然可读，调用方据此标 `conditional`。
 * @param {string} text - 包内合并源码。
 * @returns {{constants: Map<string, string>, defaults: Map<string, string>}} 常量表与默认值表。
 */
export function extractConstants(text) {
  const constants = new Map()
  const defaults = new Map()
  const declarations = []
  for (const match of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    if (declarations.length >= DECLARATION_LIMIT) break
    const start = match.index + match[0].length
    const end = declarationEnd(text, start)
    declarations.push({ name: match[1], expression: text.slice(start, end).trim() })
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const declaration of declarations) {
      if (constants.has(declaration.name)) continue
      const value = evaluateExpression(declaration.expression, constants)
      if (typeof value === 'string') constants.set(declaration.name, value)
    }
  }
  for (const declaration of declarations) {
    if (constants.has(declaration.name) || defaults.has(declaration.name)) continue
    const value = defaultBranchOf(declaration.expression, constants)
    if (typeof value === 'string' && value.length > 0) defaults.set(declaration.name, value)
  }
  return { constants, defaults }
}

/**
 * 一个字段值的结束位置：顶层逗号，或外层对象的闭合 `}`。
 * 括号、字符串与注释里的分隔符不参与。
 * @param {string} span - 对象字面量。
 * @param {number} start - 值起点。
 * @returns {number} 结束下标。
 */
function valueEnd(span, start) {
  let depth = 0
  let quote = 0
  let lineComment = false
  let blockComment = false
  for (let index = start; index < span.length; index++) {
    const code = span.charCodeAt(index)
    const next = span.charCodeAt(index + 1)
    if (lineComment) {
      if (code === NEWLINE) lineComment = false
      continue
    }
    if (blockComment) {
      if (code === STAR && next === SLASH) {
        blockComment = false
        index++
      }
      continue
    }
    if (quote !== 0) {
      if (code === BACKSLASH) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (code === SLASH && next === SLASH) {
      lineComment = true
      index++
      continue
    }
    if (code === SLASH && next === STAR) {
      blockComment = true
      index++
      continue
    }
    if (isQuoteCode(code)) {
      quote = code
      continue
    }
    if (code === OPEN_PAREN || code === OPEN_BRACKET || code === OPEN_BRACE) {
      depth++
      continue
    }
    if (code === CLOSE_PAREN || code === CLOSE_BRACKET || code === CLOSE_BRACE) {
      if (depth === 0 && code === CLOSE_BRACE) return index
      depth--
      continue
    }
    if (depth === 0 && code === COMMA) return index
  }
  return span.length
}

/**
 * 取对象字面量顶层某个字段的值表达式与它在 `span` 里的偏移。
 *
 * 严格要求「深度 1」：嵌套对象/方法体里的同名字段不算。这是名字解析不误报的
 * 关键——`{ name: REVEAL, output: { render() { tool.name : "unknown" } } }` 里
 * 那个三元表达式的 `name :` 属于方法体，不能被当成注册名。
 * @param {string} span - 对象字面量。
 * @param {string} field - 字段名。
 * @returns {{value: string, offset: number} | undefined} 值表达式与偏移。
 */
export function fieldDetail(span, field) {
  let depth = 0
  let quote = 0
  let lineComment = false
  let blockComment = false
  for (let index = 0; index < span.length; index++) {
    const code = span.charCodeAt(index)
    const next = span.charCodeAt(index + 1)
    if (lineComment) {
      if (code === NEWLINE) lineComment = false
      continue
    }
    if (blockComment) {
      if (code === STAR && next === SLASH) {
        blockComment = false
        index++
      }
      continue
    }
    if (quote !== 0) {
      if (code === BACKSLASH) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (code === SLASH && next === SLASH) {
      lineComment = true
      index++
      continue
    }
    if (code === SLASH && next === STAR) {
      blockComment = true
      index++
      continue
    }
    if (isQuoteCode(code)) {
      quote = code
      continue
    }
    if (code === OPEN_PAREN || code === OPEN_BRACKET || code === OPEN_BRACE) {
      depth++
      continue
    }
    if (code === CLOSE_PAREN || code === CLOSE_BRACKET || code === CLOSE_BRACE) {
      depth--
      continue
    }
    if (depth !== 1 || code !== field.charCodeAt(0) || !span.startsWith(field, index)) continue
    const previous = index === 0 ? '' : span[index - 1]
    if (/[A-Za-z0-9_$]/.test(previous)) continue
    const after = span.slice(index + field.length)
    const match = after.match(/^\s*:\s*/)
    if (match !== null) {
      const start = index + field.length + match[0].length
      return { value: span.slice(start, valueEnd(span, start)).trim(), offset: start }
    }
    // 简写属性 `{ kind: 'exact', path, handler }`：值就是这个变量本身。
    // 不认它的话，`webServer.register({ path })` 这种写法会被当成「没有 path 字段」，
    // 于是路由注册既不进名字也不进「运行时生成」——同包 helper 正是这么写的。
    if (/^\s*[,}]/.test(after)) return { value: field, offset: index }
  }
  return undefined
}

/**
 * 取对象字面量顶层某个字段的值表达式。
 * @param {string} span - 对象字面量。
 * @param {string} field - 字段名。
 * @returns {string | undefined} 值表达式；没有这个字段时 undefined。
 */
export function fieldValueSpan(span, field) {
  return fieldDetail(span, field)?.value
}

/**
 * 把注释换成等长空白，得到一份「只含代码」的副本。
 *
 * 为什么需要：形状匹配是纯文本正则，注释里的散文会被当成代码——
 * `// re-route (#696)` 会被读成一次 `route(...)` 调用，于是压缩包里凭空多出
 * 几十条「名字在运行时生成」的路由。注释与源码等长，所以匹配用副本、取内容
 * 仍用原文，索引通用。
 *
 * 字符串与模板字面量原样保留（`//` 出现在字符串里不是注释）；注释里的换行
 * 也换成空格，行号另由 `createLineIndex(原文)` 提供。
 * @param {string} text - 文件内容。
 * @returns {string} 等长的去注释副本；没有注释时原样返回。
 */
export function maskComments(text) {
  const ranges = []
  let quote = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    const next = text.charCodeAt(index + 1)
    if (quote !== 0) {
      if (code === BACKSLASH) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (isQuoteCode(code)) {
      quote = code
      continue
    }
    if (code === SLASH && next === SLASH) {
      let end = index + 2
      while (end < text.length && text.charCodeAt(end) !== NEWLINE) end++
      ranges.push([index, end])
      index = end - 1
      continue
    }
    if (code === SLASH && next === STAR) {
      let end = index + 2
      while (end < text.length && !(text.charCodeAt(end) === STAR && text.charCodeAt(end + 1) === SLASH)) end++
      end = Math.min(text.length, end + 2)
      ranges.push([index, end])
      index = end - 1
    }
  }
  if (ranges.length === 0) return text
  let out = ''
  let cursor = 0
  for (const [start, end] of ranges) {
    out += text.slice(cursor, start) + ' '.repeat(end - start)
    cursor = end
  }
  return out + text.slice(cursor)
}

/**
 * 行号索引：一份文本建一次，之后每次查行号是二分。
 *
 * 压缩产物的单行文件有上万个注册匹配，每次从头数换行会让扫描慢一个数量级，
 * 所以行号必须按文件预建索引。
 * @param {string} text - 文件内容。
 * @returns {{at: (index: number) => number}} 行号查询器（1 起）。
 */
export function createLineIndex(text) {
  let starts = null
  return {
    at(index) {
      if (starts === null) {
        starts = [0]
        for (let cursor = 0; cursor < text.length; cursor++) {
          if (text.charCodeAt(cursor) === NEWLINE) starts.push(cursor + 1)
        }
      }
      let low = 0
      let high = starts.length - 1
      while (low < high) {
        const mid = (low + high + 1) >> 1
        if (starts[mid] <= index) low = mid
        else high = mid - 1
      }
      return low + 1
    },
  }
}
