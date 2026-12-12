/**
 * host 半的常量镜像。
 *
 * 这里只有「读代码的人需要知道、但运行时不一定拿得到」的东西：Cordis 的状态
 * 枚举是跨包 const enum（没有运行时对象可 import），路由路径必须是字面量。
 * @module dsh-plugin-console/host/constants
 */

/** Fiber 状态常量镜像：cordis 的 FiberState 是跨包 const enum。 */
export const FIBER_STATE = {
  PENDING: 0,
  LOADING: 1,
  ACTIVE: 2,
  FAILED: 3,
  DISPOSED: 4,
  UNLOADING: 5,
}

/** Fiber 状态到公共阶段词汇的映射；已销毁折叠为 null。 */
export const FIBER_PHASE = {
  [FIBER_STATE.PENDING]: 'pending',
  [FIBER_STATE.LOADING]: 'loading',
  [FIBER_STATE.ACTIVE]: 'active',
  [FIBER_STATE.FAILED]: 'failed',
  [FIBER_STATE.UNLOADING]: 'unloading',
  [FIBER_STATE.DISPOSED]: null,
}

/** 预测装配路由路径。 */
export const PREVIEW_PATH = '/api/plugin-console/preview'

/** 快照路由路径。 */
export const SNAPSHOT_PATH = '/api/plugin-console/snapshot'

/** 模板列表路由。 */
export const TEMPLATES_PATH = '/api/plugin-console/templates'

/** 单模板路由（含 revision 列表）。 */
export const TEMPLATE_PATH = '/api/plugin-console/template'

/** 把模板应用到一个会话。 */
export const APPLY_PATH = '/api/plugin-console/apply'

/** 每会话的启用开关：查询与切换。 */
export const ACTIVATION_PATH = '/api/plugin-console/activation'

/** 单会话的实际请求摘要（读 session log，按会话懒取）。 */
export const SESSION_INFLUENCE_PATH = '/api/plugin-console/session-influence'

/** 最近一段时间的工具活动（读 session log，按时间窗与会话数限制）。 */
export const ACTIVITY_PATH = '/api/plugin-console/activity'

/** 控制前的影响预览。 */
export const IMPACT_PATH = '/api/plugin-console/impact'

/** 禁用效果预演：影响面 + config 分层 + 关系（只读）。 */
export const DISABLE_PREVIEW_PATH = '/api/plugin-console/disable-preview'

/** 执行一次控制（全局启停 / 会话掩码）。 */
export const CONTROL_PATH = '/api/plugin-console/control'

/** 最近的控制审计。 */
export const OPERATIONS_PATH = '/api/plugin-console/operations'

/** 能力面：技能清单。 */
export const SKILLS_PATH = '/api/plugin-console/skills'

/** 能力面：一条技能的正文（只读、按需）。 */
export const SKILL_CONTENT_PATH = '/api/plugin-console/skill-content'

/** 能力面：斜杠命令目录。 */
export const COMMANDS_PATH = '/api/plugin-console/commands'

/** 能力面：网络能力与连接（provider / MCP / 入站路由）。 */
export const NETWORK_PATH = '/api/plugin-console/network'

/** 单个 prompt 注册点的源码片段（只读、按需）。 */
export const REGISTRATION_SITE_PATH = '/api/plugin-console/registration-site'

/** 一个源码定位点（模块 + 包内路径 + 行号）附近的几行（只读、按需）。 */
export const SOURCE_SITE_PATH = '/api/plugin-console/source-site'

/** AI 分析的清单、结论读取与撤销（宿主存储域 `plugin_console_insights`）。 */
export const INSIGHTS_PATH = '/api/plugin-console/insights'

/** 清缓存：显式让宿主侧的包扫描与聚合结果失效（`{ scope }`）。 */
export const CACHE_PATH = '/api/plugin-console/cache'

/** 清理模板数据：按工作区清绑定，或清空全部并删除存储文件。 */
export const CLEANUP_PATH = '/api/plugin-console/cleanup'

/** 失败 fiber 的诊断读取上限，避免单个挂起的 fiber 拖住整次快照。 */
export const DIAGNOSTIC_TIMEOUT_MS = 250

/**
 * 「未归属」的统一解释。
 *
 * 运行时注册表不记 owner：条目确实存在、可用，只是这个控制台无法把它接回
 * Cordis Loader 里的任何一行组合配置。客户端 `client.shared.js` 有一份同名常量，
 * 两半不能互相 import，改动要同步。
 */
export const UNOWNED_REASON = '从运行时条目无法溯源和对应到 Cordis Loader 中的任何一个插件。常见原因：源码不在常规入口目录、扫描被文件数/字符数/时间上限截断、注册名在运行时生成等'

/**
 * 本插件自己只在**分析会话的 agent scope** 里注册的工具。
 *
 * 源码扫描会看到这次 `tools.register` 调用，但它不进全局运行时注册表——快照的
 * 「运行时未注册」列表必须跳过它，否则控制台会把自己的实现细节报成一只缺失的工具。
 */
export const SELF_PACKAGE_NAME = '@cheemsup/dsh-plugin-console'
export const SESSION_SCOPED_TOOLS = new Set(['plugin_console_save_findings', 'plugin_console_delete_findings'])
