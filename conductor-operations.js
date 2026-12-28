import { readdirSync, lstatSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'

export const BILLING_LABELS = Object.freeze({ free: '免费', subscription: '订阅', metered: '按量付费', unknown: '未知' })
export function resolveModelBilling(agentId, model, connection) {
  if (!model) return { pricingType: 'unknown', pricingSource: null }
  const valid = value => ['free', 'subscription', 'metered'].includes(value)
  const map = connection?.billingByModel || {}
  const explicit = connection?.billingExplicitByModel || {}
  if (Object.hasOwn(map, model)) {
    if (valid(map[model]) || (map[model] === 'unknown' && Object.hasOwn(explicit, model) && explicit[model] === true))
      return { pricingType: map[model], pricingSource: 'user-config' }
    // Legacy unknown meant automatic, not an explicit override.
  }
  if (connection?.billingModel === model && valid(connection.billing)) {
    return { pricingType: connection.billing, pricingSource: 'user-config' }
  }
  if (agentId === 'opencode' && /^opencode\/[a-z0-9._-]+-free$/i.test(model))
    return { pricingType: 'free', pricingSource: 'opencode-id-hint' }
  return { pricingType: 'unknown', pricingSource: null }
}
export function modelBilling(agentId, model, connection) {
  return resolveModelBilling(agentId, model, connection).pricingType
}
export function parseOpenCodeModels(stdout) {
  return [...new Set(String(stdout ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/).map(s => s.trim())
    .filter(s => /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/-]*$/i.test(s)))].map(id => ({ id, label: id, efforts: [], billing: modelBilling('opencode', id) }))
}
export const WORKFLOW_MODES = ['auto', 'serial', 'parallel', 'review']
export function operationSettings(room) {
  return { dispatchControl: ['paused','stopped'].includes(room.dispatchControl) ? room.dispatchControl : 'running',
    costPolicy: room.costPolicy === 'free-only' ? 'free-only' : 'balanced',
    workflowMode: WORKFLOW_MODES.includes(room.workflowMode) ? room.workflowMode : 'auto' }
}
export function assertDispatchAllowed(room, member) {
  const settings = operationSettings(room)
  if (settings.dispatchControl !== 'running') throw Error('群派工已暂停或停止，请用户恢复后继续')
  if (member && settings.costPolicy === 'free-only' && member.billing !== 'free') throw Error('仅免费策略：该成员模型费用非免费或未知，未启动执行')
}
export function memberStats(rounds = []) {
  const stats = new Map()
  for (const round of rounds) for (const target of round.targets || []) for (const task of target.tasks || []) {
    const s = stats.get(task.memberId) || { memberId: task.memberId, name: task.name, total: 0, approved: 0, failed: 0, blocked: 0, partial: 0, retries: 0, elapsedMs: 0 }
    s.total++
    if (task.outcome === 'approved' || task.reviewStatus === 'approved') s.approved++
    if (task.outcome === 'blocked') s.blocked++
    else if (task.status === 'failed') s.failed++
    if (task.outcome === 'partial') s.partial++
    if (task.parentTaskId) s.retries++
    if (task.startedAt && task.endedAt >= task.startedAt) s.elapsedMs += task.endedAt - task.startedAt
    stats.set(task.memberId, s)
  }
  return [...stats.values()]
}
export function listRoomFiles(root, max = 200) {
  if (!root) throw Error('未设置工作目录')
  const base = realpathSync(root)
  const entries = []
  let truncated = false
  const walk = (dir, depth) => {
    if (depth > 5) { truncated = true; return }
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (entries.length >= max) { truncated = true; return }
      if (['.git','node_modules','__pycache__'].includes(item.name)) continue
      const path = join(dir, item.name)
      try {
        const info = lstatSync(path)
        if (info.isSymbolicLink()) continue
        const canonical = realpathSync(path)
        if (canonical !== path) continue
        if (!info.isFile() && !info.isDirectory()) continue
        entries.push({ path: relative(base, path), kind: info.isDirectory() ? 'directory' : 'file', bytes: info.isFile() ? info.size : null, modifiedAt: info.mtimeMs })
        if (info.isDirectory()) walk(path, depth + 1)
      } catch { truncated = true }
    }
  }
  walk(base, 0)
  return { entries, truncated }
}

// Advisory claims only: declarations are not an OS sandbox and do not detect
// undeclared writes. Treat case variants conservatively on every host.
export function normalizeWritePaths(paths) {
  if (paths === undefined) return []
  if (!Array.isArray(paths) || paths.length > 32) throw Error('writePaths 最多声明32个相对路径')
  return [...new Set(paths.map(path => {
    if (typeof path !== 'string') throw Error('writePaths 必须为字符串')
    const value = path.trim().replaceAll('\\','/')
    if (!value || value.length > 512 || /[:\x00-\x1f*?]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) throw Error('writePaths 必须为群目录内规范相对路径')
    return value
  }))]
}
export function assertNoWriteConflicts(groups) {
  const seen = []
  for (const paths of groups) {
    const keys = paths.map(path=>path.toLowerCase())
    for (const key of keys) for (const previous of seen) {
      if (key === previous || key.startsWith(previous+'/') || previous.startsWith(key+'/')) throw Error('并行写入冲突：' + key + ' / ' + previous + '；请串行派工')
    }
    seen.push(...keys)
  }
}
