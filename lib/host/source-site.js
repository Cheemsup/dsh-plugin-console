/**
 * 读一个源码定位点附近的一小段行。
 *
 * 能力面网络段的一行只带 `moduleName / file / line`（快照口径），正文按需读取：
 * 调用点可能有上百条，把源码塞进每次刷新的响应会把它推到 MB 级。窗口固定为
 * 「中心行前 2 行、后 5 行」，与注册点片段的 ±16 行不是一回事——这里回答的是
 * 「这一行前后在做什么」，不是「整段注册条件是什么」。
 *
 * 安全边界与注册点片段一致：客户端只能传模块名与包内相对路径，服务端解析包目录
 * 并校验文件落在包内；扩展名走扫描器同一份白名单，文件大小与单行宽度各有上限。
 * 任何失败都返回 `found: false` + 原因，不抛到页面。
 * @module dsh-plugin-console/host/source-site
 */

import path from 'node:path'
import { readTextFile, statFile } from './fs.js'
import { SOURCE_EXTENSIONS } from './package-entry.js'
import { resolvePackageDir } from './registration-site.js'

/** 窗口以中心行为准：前 2 行、后 5 行（中心是第 2 行时给出第 1–7 行）。 */
const WINDOW_BEFORE = 2
const WINDOW_AFTER = 5

/**
 * 单行字符上限。
 *
 * 压缩产物的一行可能有几百 KB；在整段窗口上截断会把后面的行连同行号一起丢掉，
 * 所以按行截断，并在响应里标 `truncated`，让界面说明「这一行被截过」。
 */
const LINE_LIMIT = 600

/** 单文件读取上限；与扫描器对单个文件的上限一致。 */
const MAX_FILE_BYTES = 8 * 1024 * 1024

/**
 * 读一个源码行附近的窗口。
 * @param {object} ctx - host 插件上下文。
 * @param {{ moduleName: string, file: string, line: number }} options - 目标。
 * @returns {Promise<object>} `{ found, centerLine?, startLine?, endLine?, lines?, truncated?, reason? }`。
 */
export async function readSourceWindow(ctx, options) {
  const packageDir = await resolvePackageDir(ctx, options.moduleName)
  if (packageDir === undefined) return { found: false, reason: '找不到这个模块的包目录' }

  const root = path.resolve(packageDir)
  const absolute = path.resolve(root, options.file)
  // `file` 来自客户端，是不可信输入：只能读包目录里的源码，不能当任意路径用。
  if (absolute !== root && !absolute.startsWith(root + path.sep)) {
    return { found: false, reason: '文件不在包目录内' }
  }
  if (!SOURCE_EXTENSIONS.some((ext) => absolute.endsWith(ext))) {
    return { found: false, reason: '不是可读的源码文件' }
  }
  const info = await statFile(absolute)
  if (info === null) return { found: false, reason: '源码文件读不到' }
  if (info.size > MAX_FILE_BYTES) return { found: false, reason: '源码文件超过读取上限' }
  const text = await readTextFile(absolute)
  if (text === null) return { found: false, reason: '源码文件读不到' }

  const content = text.split('\n')
  // 扫描结果可能来自上一版文件：行号越界时钳到文件内，仍然给出可读的窗口。
  const centerLine = Math.min(Math.max(1, options.line), content.length)
  const startLine = Math.max(1, centerLine - WINDOW_BEFORE)
  const endLine = Math.min(content.length, centerLine + WINDOW_AFTER)

  const lines = []
  let truncated = false
  for (let line = startLine; line <= endLine; line += 1) {
    // 行号是证据的一部分：按原文切行，只去掉 CRLF 的回车，不改动缩进。
    const raw = (content[line - 1] ?? '').replace(/\r$/, '')
    if (raw.length > LINE_LIMIT) {
      truncated = true
      lines.push({ line, text: raw.slice(0, LINE_LIMIT) + '…' })
    } else {
      lines.push({ line, text: raw })
    }
  }

  return {
    found: true,
    centerLine,
    startLine,
    endLine,
    lines,
    ...(truncated ? { truncated: true } : {}),
  }
}
