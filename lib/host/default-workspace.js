/**
 * 读取 DSH 的默认工作区。
 *
 * 「默认工作区」指首次使用时由宿主登记、身份持久保存的那个工作区（注册表里的
 * `defaultWorkspaceId`），不是显示顺序里的第一个。新会话默认就该落在它里面：
 * 显示顺序是「最近新建在前 + 用户手动拖拽」的结果，`createCanonical` 每加一个
 * 工作区都会前插，拿第一项等于把会话建进用户最近加的那个项目。
 *
 * 注册表没有公开默认身份的读方法，`initializeDefault` 是唯一入口：已有默认身份时
 * 它原样返回（不再解析目录），注册表非空却没有默认身份时返回 `undefined`。真正
 * 符合初始化条件（注册表与会话都为空）时它才会调用目录解析器——首次使用时建目录
 * 是宿主的职责，控制台不该顺手替用户建一个工作区，所以解析器直接抛错，按「没有
 * 默认身份」处理，绝不产生磁盘副作用。
 * @module dsh-plugin-console/host/default-workspace
 */

/**
 * @param {object} ctx - host 插件上下文。
 * @returns {Promise<{id: string, path: string | null, title: string} | null>}
 *   默认工作区；读不到默认身份时退回显示顺序的第一项；一个工作区都没有时为 null。
 */
export async function readDefaultWorkspace(ctx) {
  let registry
  try {
    registry = ctx.get('workspaceRegistry')
  } catch {
    registry = undefined
  }

  if (typeof registry?.initializeDefault === 'function') {
    try {
      const preferred = await registry.initializeDefault(async () => {
        throw new Error('plugin-console 不创建默认工作区')
      })
      const row = workspaceRow(preferred)
      if (row !== null) return row
    } catch {
      // 旧宿主没有默认身份、或解析被拒：下面按显示顺序兜底，不影响调用方。
    }
  }

  let list = []
  try {
    list = registry?.list?.() ?? []
  } catch {
    list = []
  }
  return workspaceRow(list[0])
}

/**
 * 把注册表实体收成客户端要的身份 + 路径 + 展示名。
 * @param {object} workspace - 注册表实体（或快照里的工作区）。
 * @returns {{id: string, path: string | null, title: string} | null} 规范化结果。
 */
function workspaceRow(workspace) {
  if (workspace === undefined || workspace === null) return null
  if (typeof workspace.id !== 'string' || workspace.id.length === 0) return null
  const path = typeof workspace.path === 'string' && workspace.path.length > 0
    ? workspace.path
    : null
  const title = typeof workspace.title === 'string' && workspace.title.length > 0
    ? workspace.title
    : (path ?? workspace.id)
  return { id: workspace.id, path, title }
}
