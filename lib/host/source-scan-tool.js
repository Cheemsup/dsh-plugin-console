/**
 * 工具定义对象的静态提取：description 与 parameters 的「尽量还原」。
 *
 * 为什么要单独一层：源码扫描能可靠给出**名字**，但「运行时未注册」的工具在
 * 注册表里没有 schema 可读。能力面要显示这些工具时，唯一的证据就是源码里
 * `defineTool({ … })` / `tools.register({ … })` 的那个对象字面量。
 *
 * 这里不是 JS 解析器，只认工具定义里的常见写法：字符串（含 `+` 拼接与同包
 * 常量）、数字、布尔、null、数组、对象。遇到 spread、函数、模板插值这类运行时
 * 才求值的东西就跳过那一个字段并把结果标成 `partial`——**部分还原好过编造**。
 * 参数 schema 按 DSH 的 `ParameterSchemaSpec` 语义转成 JSON Schema：属性上的
 * `required: true` 收进父级的 `required` 数组，`json` 节点只保留注解。
 *
 * 结果会随 `registrations.toolDefinitions` 进快照，因此同步设置体积上限：
 * 描述与参数文本都是「展示用」，截断只标 `truncated`，不改变「有没有」。
 * @module dsh-plugin-console/host/source-scan-tool
 */

import {
  evaluateExpression,
  fieldDetail,
  maskComments,
  parseStringLiteral,
  splitTopLevel,
} from './source-scan-lex.js'

/** 描述文本的展示上限；超出只留前缀并标 truncated。 */
const DESCRIPTION_LIMIT = 4000

/** 参数对象的扫描上限；再大就不是「一份工具定义」了。 */
const PARAMETERS_LIMIT = 8 * 1024

/** 字符码：切顶层键值对与数组元素用。 */
const COMMA = 44
const COLON = 58

/** DSL 里支持的值类型；`json` 只产出注解，没有 type。 */
const VALUE_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'])

/** 注解字段；与 dsh-tools 的 ANNOTATION_KEYS 同义。 */
const ANNOTATION_KEYS = ['description', 'title', 'default', 'examples']

/**
 * 是不是一个普通对象（schema 节点）；数组与 null 都不算。
 * @param {unknown} value - 待判断的值。
 * @returns {boolean} 是否是普通对象。
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 标量：JSON Schema 的 enum / const 只接受这些。 */
function isScalar(value) {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

/**
 * 在顶层找分隔符的位置；字符串与括号里的分隔符不算。
 *
 * 注释已经由 {@link maskComments} 换成空白，所以这里只处理括号与引号。
 * @param {string} text - 表达式。
 * @param {number} separator - 分隔符字符码。
 * @returns {number} 下标；没有时 -1。
 */
function firstTopLevel(text, separator) {
  let depth = 0
  let quote = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (quote !== 0) {
      if (code === 92) {
        index++
        continue
      }
      if (code === quote) quote = 0
      continue
    }
    if (code === 34 || code === 39 || code === 96) {
      quote = code
      continue
    }
    if (code === 40 || code === 91 || code === 123) {
      depth++
      continue
    }
    if (code === 41 || code === 93 || code === 125) {
      depth--
      continue
    }
    if (depth === 0 && code === separator) return index
  }
  return -1
}

/**
 * 解析对象字面量的键：标识符或字符串。
 * @param {string} text - 冒号前的原文。
 * @param {Map<string, string>} constants - 同包字符串常量。
 * @returns {string | undefined} 键；不是简单键时 undefined。
 */
function parseKey(text, constants) {
  const source = text.trim()
  if (source.length === 0) return undefined
  if (source.charCodeAt(0) === 34 || source.charCodeAt(0) === 39) return parseStringLiteral(source, constants)
  return /^[A-Za-z_$][\w$]*$/.test(source) ? source : undefined
}

/**
 * 解析一个字面量值；不支持的写法返回 undefined。
 *
 * 字符串拼接与同包常量交给词法层的 `evaluateExpression`，其余只认语法树里的
 * 标量、数组与对象。`partial` 表示「对象/数组里跳过了读不懂的成员」。
 * @param {string} expression - 值表达式原文。
 * @param {Map<string, string>} constants - 同包字符串常量。
 * @returns {{value: unknown, partial?: boolean} | undefined} 解析结果。
 */
function parseLiteral(expression, constants) {
  const source = maskComments(expression).trim()
  if (source.length === 0) return undefined
  const text = evaluateExpression(source, constants)
  if (typeof text === 'string') return { value: text }
  if (source === 'true') return { value: true }
  if (source === 'false') return { value: false }
  if (source === 'null') return { value: null }
  if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(source)) return { value: Number(source) }
  if (source.charCodeAt(0) === 91) {
    if (!source.endsWith(']')) return undefined
    const value = []
    let partial = false
    for (const item of splitTopLevel(source.slice(1, -1), COMMA)) {
      if (item.trim().length === 0) continue
      const parsed = parseLiteral(item, constants)
      if (parsed === undefined) {
        partial = true
        continue
      }
      if (parsed.partial === true) partial = true
      value.push(parsed.value)
    }
    return { value, ...(partial ? { partial: true } : {}) }
  }
  if (source.charCodeAt(0) === 123) {
    if (!source.endsWith('}')) return undefined
    const value = {}
    let partial = false
    for (const entry of splitTopLevel(source.slice(1, -1), COMMA)) {
      const piece = entry.trim()
      if (piece.length === 0) continue
      // spread / 计算键 / 方法：值在运行时才组装，跳过并标 partial。
      if (piece.startsWith('...')) {
        partial = true
        continue
      }
      const colon = firstTopLevel(piece, COLON)
      if (colon < 0) {
        partial = true
        continue
      }
      const key = parseKey(piece.slice(0, colon), constants)
      if (key === undefined) {
        partial = true
        continue
      }
      const parsed = parseLiteral(piece.slice(colon + 1), constants)
      if (parsed === undefined) {
        partial = true
        continue
      }
      if (parsed.partial === true) partial = true
      Object.defineProperty(value, key, { value: parsed.value, enumerable: true, configurable: true, writable: true })
    }
    return { value, ...(partial ? { partial: true } : {}) }
  }
  return undefined
}

/** 复制注解字段；类型不对的忽略。 */
function copyAnnotations(source, target) {
  if (typeof source.description === 'string') target.description = source.description
  if (typeof source.title === 'string') target.title = source.title
  if (source.default !== undefined && isScalar(source.default)) target.default = source.default
  if (Array.isArray(source.examples)) target.examples = source.examples.filter(isScalar)
}

/**
 * 一个 DSL 值节点 → JSON Schema 节点。
 *
 * 只认 dsh-tools 作者面 DSL 的字段；`required` 是属性级的必填标记，由调用方
 * 收进父级，节点本身不带。类型不支持时返回 undefined，由调用方标 partial。
 * @param {object} spec - 作者面值节点。
 * @returns {{node: object, partial?: boolean} | undefined} 编译结果。
 */
function schemaNode(spec) {
  if (!isRecord(spec)) return undefined
  let partial = false
  const node = {}

  if (Array.isArray(spec.oneOf)) {
    const branches = []
    for (const branch of spec.oneOf) {
      const compiled = schemaNode(branch)
      if (compiled === undefined) {
        partial = true
        continue
      }
      if (compiled.partial === true) partial = true
      branches.push(compiled.node)
    }
    if (branches.length === 0) return undefined
    node.oneOf = branches
    copyAnnotations(spec, node)
    return { node, ...(partial ? { partial: true } : {}) }
  }

  const type = typeof spec.type === 'string' ? spec.type : undefined
  // `json` 在运行时是注解-only 节点；能力面读不出 type 时不需要编造。
  if (type === 'json') {
    copyAnnotations(spec, node)
    return { node, ...(partial ? { partial: true } : {}) }
  }
  if (type !== undefined && !VALUE_TYPES.has(type)) return undefined
  if (type === undefined && !isRecord(spec.properties)) return undefined

  if (type === 'object' || isRecord(spec.properties)) {
    node.type = 'object'
    copyAnnotations(spec, node)
    if (typeof spec.additionalProperties === 'boolean') node.additionalProperties = spec.additionalProperties
    if (isRecord(spec.properties)) {
      const compiled = propertyMap(spec.properties)
      if (compiled === undefined) return undefined
      node.properties = compiled.properties
      if (compiled.required !== undefined) node.required = compiled.required
      if (compiled.partial === true) partial = true
    }
    return { node, ...(partial ? { partial: true } : {}) }
  }

  node.type = type
  copyAnnotations(spec, node)
  if (type === 'array' && spec.items !== undefined) {
    const compiled = schemaNode(spec.items)
    if (compiled === undefined) partial = true
    else {
      node.items = compiled.node
      if (compiled.partial === true) partial = true
    }
  }
  if (Array.isArray(spec.enum)) node.enum = spec.enum.filter(isScalar)
  if (spec.const !== undefined && isScalar(spec.const)) node.const = spec.const
  return { node, ...(partial ? { partial: true } : {}) }
}

/**
 * 作者面的属性表 → JSON Schema 的 `properties` + `required`。
 * @param {object} properties - 属性名 → 值节点。
 * @returns {{properties: object, required?: string[], partial?: boolean} | undefined} 编译结果。
 */
function propertyMap(properties) {
  const result = {}
  const required = []
  let partial = false
  for (const [key, spec] of Object.entries(properties)) {
    if (!isRecord(spec)) {
      partial = true
      continue
    }
    if (spec.required === true) required.push(key)
    const compiled = schemaNode(spec)
    if (compiled === undefined) {
      partial = true
      continue
    }
    if (compiled.partial === true) partial = true
    Object.defineProperty(result, key, { value: compiled.node, enumerable: true, configurable: true, writable: true })
  }
  return {
    properties: result,
    ...(required.length > 0 ? { required } : {}),
    ...(partial ? { partial: true } : {}),
  }
}

/**
 * 从工具定义的对象字面量里取 description 与 parameters。
 *
 * 输入是 `{ … }` 本体（`defineTool({ … })` / `tools.register({ … })` 的实参）。
 * 没有可展示字段时返回 undefined——不给每个 `register({ name })` 都留一条空定义。
 * @param {string} span - 对象字面量原文。
 * @param {{constants: Map<string, string>}} context - 扫描上下文。
 * @returns {{description?: string, descriptionTruncated?: boolean, parameters?: object, parametersPartial?: boolean, partial?: boolean} | undefined} 定义。
 */
export function toolDefinitionOf(span, context) {
  let partial = false
  const definition = {}

  const descriptionField = fieldDetail(span, 'description')
  if (descriptionField !== undefined) {
    const value = evaluateExpression(descriptionField.value, context.constants)
    if (typeof value === 'string') {
      if (value.length > DESCRIPTION_LIMIT) {
        definition.description = value.slice(0, DESCRIPTION_LIMIT)
        definition.descriptionTruncated = true
      } else {
        definition.description = value
      }
    } else {
      partial = true
    }
  }

  const parametersField = fieldDetail(span, 'parameters')
  if (parametersField !== undefined) {
    const expression = parametersField.value
    if (expression.length > PARAMETERS_LIMIT) {
      definition.parametersPartial = true
    } else {
      const parsed = parseLiteral(expression, context.constants)
      if (parsed === undefined || !isRecord(parsed.value)) {
        definition.parametersPartial = true
      } else {
        const compiled = propertyMap(parsed.value)
        if (compiled === undefined) {
          definition.parametersPartial = true
        } else {
          definition.parameters = {
            type: 'object',
            properties: compiled.properties,
            ...(compiled.required === undefined ? {} : { required: compiled.required }),
          }
          if (compiled.partial === true || parsed.partial === true) definition.parametersPartial = true
        }
      }
    }
  }

  if (definition.description === undefined && definition.parameters === undefined
    && definition.parametersPartial !== true && partial !== true) return undefined
  if (partial) definition.partial = true
  return definition
}
