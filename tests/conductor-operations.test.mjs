import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildArgv } from '../index.js'
import { parseOpenCodeModels, modelBilling, resolveModelBilling, operationSettings, assertDispatchAllowed, memberStats, listRoomFiles, normalizeWritePaths, assertNoWriteConflicts } from '../conductor-operations.js'
test('OpenCode catalog is provider-qualified, deduplicated and fee labels are conservative', () => {
  const list = parseOpenCodeModels('opencode/mimo-v2.6-flash-free\nopenai/gpt-5\nother/foo-free\nopencode/mimo-v2.6-flash-free\nError: login required\n')
  assert.equal(list.length, 3)
  assert.deepEqual(list.map(x => x.billing), ['free','unknown','unknown'])
  assert.equal(modelBilling('opencode', ''), 'unknown')
  assert.equal(modelBilling('antigravity','x',{billingModel:'x',billing:'subscription'}), 'subscription')
  assert.equal(modelBilling('antigravity','y',{billingModel:'x',billing:'free'}), 'unknown')
  assert.equal(modelBilling('opencode','opencode/mimo-v2.6-flash-free',{billingModel:'opencode/mimo-v2.6-flash-free',billing:'metered'}), 'metered')
  assert.equal(modelBilling('opencode','opencode/mimo-v2.6-flash-free',{billingByModel:{'opencode/mimo-v2.6-flash-free':'subscription'}}), 'subscription')
  assert.equal(modelBilling('opencode','opencode/mimo-v2.6-flash-free'), 'free')
  assert.equal(modelBilling('opencode','opencode/unknown-model'), 'unknown')
})
test('dispatch policy blocks paused/stopped and rejects unknown or metered members in free mode', () => {
  assert.equal(operationSettings({}).dispatchControl, 'running')
  for (const control of ['paused','stopped']) assert.throws(() => assertDispatchAllowed({dispatchControl:control}), /暂停或停止/)
  for (const fee of ['unknown','subscription','metered']) assert.throws(() => assertDispatchAllowed({costPolicy:'free-only'},{billing:fee}), /仅免费/)
  assert.doesNotThrow(() => assertDispatchAllowed({costPolicy:'free-only'},{billing:'free'}))
  assert.doesNotThrow(() => assertDispatchAllowed({}, {billing:'unknown'}))
})
test('stats distinguish approval, submission, blocked and retry', () => {
  const rounds = [{targets:[{tasks:[
    {memberId:'a',name:'A',status:'done',outcome:'submitted',startedAt:1,endedAt:3},
    {memberId:'a',name:'A',status:'failed',outcome:'blocked',startedAt:3,endedAt:5},
    {memberId:'a',name:'A',status:'done',outcome:'approved',parentTaskId:'x',startedAt:5,endedAt:9},
  ]}]}]
  assert.deepEqual(memberStats(rounds), [{memberId:'a',name:'A',total:3,approved:1,failed:0,blocked:1,partial:0,retries:1,elapsedMs:8}])
})
test('file list bounded, skips symlinks and hidden dependency dirs, never writes', t => {
  const dir=mkdtempSync(join(tmpdir(),'conductor-ops-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'a.txt'),'abc')
  mkdirSync(join(dir,'node_modules'));writeFileSync(join(dir,'node_modules','x'),'x')
  try { symlinkSync(join(dir,'a.txt'),join(dir,'link')) } catch (error) {
    if (process.platform !== 'win32' || !['EPERM','EACCES'].includes(error.code)) throw error
    t.diagnostic('Windows symlink permission unavailable: symlink exclusion not verified; regular listing still tested')
  }
  const result=listRoomFiles(dir)
  assert.deepEqual(result.entries.map(x=>[x.path,x.bytes]),[['a.txt',3]])
  writeFileSync(join(dir,'b.txt'),'b')
  assert.equal(listRoomFiles(dir,1).truncated,true)
})

test('OpenCode explicit model is passed as a separate argument; no model means CLI default', () => {
  const agent={id:'opencode',argv:['opencode','run','{task}']}
  assert.deepEqual(buildArgv(agent,'hello',{CONDUCTOR_OPENCODE_MODEL:'opencode/mimo-v2.6-flash-free'}),['opencode','run','--model','opencode/mimo-v2.6-flash-free','hello'])
  assert.deepEqual(buildArgv(agent,'hello',{}),['opencode','run','hello'])
  assert.throws(()=>buildArgv(agent,'hello',{CONDUCTOR_OPENCODE_MODEL:'--bad'}),/无效/)
})

test('declared write conflicts include case, nested paths and alternate separators',()=>{
  assert.deepEqual(normalizeWritePaths(['src/a.py','src/a.py']),['src/a.py'])
  assert.throws(()=>normalizeWritePaths(['../escape']),/相对路径/)
  assert.throws(()=>normalizeWritePaths(['C:/escape']),/相对路径/)
  assert.throws(()=>assertNoWriteConflicts([['src/a.py'],normalizeWritePaths(['SRC\\a.py'])]),/冲突/)
  assert.throws(()=>assertNoWriteConflicts([['src'],['src/a.py']]),/冲突/)
  assert.doesNotThrow(()=>assertNoWriteConflicts([['src/a.py'],['src/b.py']]))
})


test('legacy unknown is automatic; explicit unknown and paid choices override the OpenCode hint', () => {
  const m = 'opencode/mimo-v2.6-flash-free'
  const legacy = { billingModel:m, billing:'unknown', billingByModel:{[m]:'unknown'} }
  assert.deepEqual(resolveModelBilling('opencode',m,legacy), {pricingType:'free',pricingSource:'opencode-id-hint'})
  const explicit = {...legacy,billingExplicitByModel:{[m]:true}}
  assert.equal(modelBilling('opencode',m,explicit),'unknown')
  assert.throws(()=>assertDispatchAllowed({costPolicy:'free-only'},{billing:modelBilling('opencode',m,explicit)}),/仅免费/)
  assert.equal(modelBilling('opencode',m,{...legacy,billingByModel:{[m]:'metered'}}),'metered')
  assert.equal(modelBilling('opencode','',legacy),'unknown')
})
