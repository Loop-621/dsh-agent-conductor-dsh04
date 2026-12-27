/**
 * Unofficial compatibility adapters for the DSH 0.4.0-rc.1 Host API.
 * These adapters do not modify authentication, quota, or tool permissions.
 */
import { isAbsolute } from 'node:path'

/** DSH 0.4 Host Workspace no longer owns a path; its environment does. */
export function resolveProjectWorkspace04(registry, id) {
  const workspace = registry?.get(id)
  if (!workspace) return undefined
  const environmentId = workspace.defaultEnvironmentId
  if (!environmentId || typeof registry.environments?.mainDirectory !== 'function') {
    throw new Error('工作区环境服务尚未就绪，请刷新工作区。')
  }
  const path = registry.environments.mainDirectory(environmentId)
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('关联工作区没有可用的本地绝对目录。')
  }
  return { id: workspace.id, path }
}

/**
 * A DSH 0.4 ToolRegistry inclusion. Its unscoped view is a catalog only;
 * the viewing scope is the Agent in normal calls. Never rely on the
 * obsolete second register() argument for access control.
 */
export function createScopedToolRegistry04() {
  const definitions = new Map()
  const permitted = (entry, agent) => {
    if (!agent || typeof agent.id !== 'string') return false
    return entry.when({ agent }) === true
  }
  return {
    register(definition, { when } = {}) {
      if (typeof when !== 'function') throw new TypeError('scoped conductor tool requires a predicate')
      if (definitions.has(definition.name)) throw new Error('duplicate conductor tool: ' + definition.name)
      const entry = { when, definition: undefined }
      entry.definition = {
        ...definition,
        async execute(args, exec) {
          if (!permitted(entry, exec?.agent)) throw new Error('当前会话无权调用此指挥官工具。')
          return definition.execute(args, exec)
        },
      }
      definitions.set(definition.name, entry)
      return () => { if (definitions.get(definition.name) === entry) definitions.delete(definition.name) }
    },
    get(name, scope) {
      const entry = definitions.get(name)
      return entry && (scope === undefined || permitted(entry, scope)) ? entry.definition : undefined
    },
    getAll(scope) {
      return [...definitions.values()].filter(entry => scope === undefined || permitted(entry, scope)).map(entry => entry.definition)
    },
  }
}
