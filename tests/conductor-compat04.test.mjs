import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveProjectWorkspace04, createScopedToolRegistry04 } from '../conductor-compat04.js'

test('0.4 workspace resolves path through its default environment, not removed Workspace.path', () => {
  let seen
  const registry = {
    get: id => id === 'project' ? { id, defaultEnvironmentId: 'env' } : undefined,
    environments: { mainDirectory: id => (seen = id, '/tmp/actual-project') },
  }
  assert.deepEqual(resolveProjectWorkspace04(registry, 'project'), { id: 'project', path: '/tmp/actual-project' })
  assert.equal(seen, 'env')
  assert.equal(resolveProjectWorkspace04(registry, 'missing'), undefined)
  assert.throws(() => resolveProjectWorkspace04({ get: () => ({ id: 'x' }) }, 'x'), /环境服务/)
})

test('0.4 dynamic registry exposes group tools only to eligible Agents; stale calls fail closed', async () => {
  const registry = createScopedToolRegistry04()
  const lead = { id: 'lead' }, other = { id: 'other' }
  let active = true, runs = 0
  const remove = registry.register({ name: 'delegate', execute() { runs++; return 'ok' } }, {
    when: ({ agent }) => active && agent.id === lead.id,
  })
  assert.equal(registry.getAll().length, 1)
  assert.equal(registry.getAll(other).length, 0)
  assert.equal(registry.get('delegate', other), undefined)
  const allowed = registry.get('delegate', lead)
  assert.equal(await allowed.execute({}, { agent: lead }), 'ok')
  await assert.rejects(allowed.execute({}, { agent: other }), /无权/)
  await assert.rejects(allowed.execute({}, {}), /无权/)
  active = false
  assert.equal(registry.get('delegate', lead), undefined)
  await assert.rejects(allowed.execute({}, { agent: lead }), /无权/)
  assert.equal(runs, 1)
  remove()
  assert.deepEqual(registry.getAll(), [])
})
