// Regression tests for the conductor_dispatch output buffer + host integration.
//
// Bug (issue #3): the stdout handler stopped appending at 2 × MAX_OUTPUT_CHARS,
// so a long CLI transcript was truncated to its first ~40k characters before
// clipping. Since agent CLIs print their final answer last, the "tail" of the
// clipped result was the middle of the real output — the answer was lost.
//
// The fix keeps the first MAX_OUTPUT_CHARS characters, a rolling window of the
// true last characters, and the real total length. These tests stream a long
// transcript through both the bundle handler (index.js) and the dynamic-plugin
// handler (conductor-dynamic.js) with a fake subprocess service.

import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const testHome = mkdtempSync(join(tmpdir(), 'conductor-output-'))
process.env.DSH_HOME = testHome
after(() => rmSync(testHome, { recursive: true, force: true }))
const MAX_OUTPUT_CHARS = 20_000
const HEAD_CHARS = Math.floor(MAX_OUTPUT_CHARS * 0.7)
const TAIL_CHARS = Math.floor(MAX_OUTPUT_CHARS * 0.25)
const LOADERS = [
  ['bundle', () => loadIndexTool()],
  ['dynamic plugin', () => loadDynamicTool()],
]

const indexModule = await import(pathToFileURL(join(ROOT, 'index.js')).href)

function chunkify(text, size = 4096) {
  const chunks = []
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
  return chunks
}

/** Minimal stand-in for the host `subprocess` service. */
function fakeSubprocess(chunks, { exitCode = 0, signal = null, stderr = '', resolveExecutable } = {}) {
  const service = {
    spawn(spec) {
      service.spec = spec
      const stdout = new EventEmitter()
      const stderrStream = new EventEmitter()
      let resolveDone
      const done = new Promise((resolve) => { resolveDone = resolve })
      const child = {
        stdout,
        stderr: stderrStream,
        stdin: { end() {} },
        terminate() {},
        done,
      }
      setImmediate(() => {
        for (const chunk of chunks) stdout.emit('data', Buffer.from(chunk))
        if (stderr !== '') stderrStream.emit('data', Buffer.from(stderr))
        resolveDone({ exitCode, signal })
      })
      return child
    },
  }
  if (resolveExecutable !== undefined) {
    service.resolveExecutable = async () => {
      if (resolveExecutable instanceof Error) throw resolveExecutable
      return resolveExecutable
    }
  }
  return service
}

function makeContext() {
  const state = { subprocess: undefined, tool: undefined }
  const ctx = {
    get: (name) => (name === 'subprocess' ? state.subprocess : undefined),
    tools: { register(tool) { state.tool = tool } },
  }
  return { state, ctx }
}

function loadIndexTool() {
  const { state, ctx } = makeContext()
  indexModule.apply(ctx)
  assert.ok(state.tool, 'index.js should register conductor_dispatch')
  return { state, tool: state.tool }
}

function loadDynamicTool() {
  const source = readFileSync(join(ROOT, 'conductor-dynamic.js'), 'utf8')
  const harness = {
    defineTool: (tool) => tool,
    registerTool: (_ctx, tool) => { harness.tool = tool },
  }
  // The dynamic plugin ships as a function body that returns the plugin.
  const plugin = new Function('harness', source)(harness)
  const { state, ctx } = makeContext()
  plugin.apply(ctx)
  assert.ok(harness.tool, 'conductor-dynamic.js should register conductor_dispatch')
  return { state, tool: harness.tool }
}

async function dispatch({ state, tool }, payload, opts = {}) {
  state.subprocess = fakeSubprocess(chunkify(payload), opts)
  return tool.execute(
    { agent: 'codex', task: 'review the patch' },
    { agent: {}, signal: undefined },
  )
}

const EXEC = { agent: {}, signal: undefined }

function runTool(loader, payload, opts = {}, args = { agent: 'codex', task: 'review the patch' }) {
  const { state, tool } = loader()
  state.subprocess = fakeSubprocess(chunkify(payload), opts)
  return tool.execute(args, EXEC)
}

const LONG_MARKER = '\nFINAL ANSWER: implementation complete. Tests: 42 passed.'

function longTranscript() {
  return 'HEAD: first line of the transcript\n' + 'x'.repeat(300_000) + LONG_MARKER
}

function assertLongTranscriptPreserved(output, payload) {
  const omitted = payload.length - HEAD_CHARS - TAIL_CHARS
  assert.ok(output.startsWith(payload.slice(0, HEAD_CHARS)), 'head must be kept')
  assert.ok(output.endsWith(payload.slice(-TAIL_CHARS)), 'true tail must be kept')
  assert.ok(output.includes('FINAL ANSWER'), 'the CLI’s final answer must survive')
  assert.ok(output.includes('output truncated'), 'elision marker must be present')
  assert.ok(output.includes(`已省略中间 ${omitted} 字符`), 'omitted count must use the true total')
  assert.ok(output.length <= MAX_OUTPUT_CHARS + 120, `clipped result too long: ${output.length}`)
}

for (const [label, loader] of LOADERS) {
  test(`${label}: dispatch honors the default and both long-task deadlines, returning partial output on timeout`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const [option, minutes] of [[{}, 30], [{ timeoutMinutes: 60 }, 60], [{ timeoutMinutes: 120 }, 120]]) {
      const { state, tool } = loader()
      const stdout = new EventEmitter()
      const stderr = new EventEmitter()
      let terminated = false
      state.subprocess = {
        spawn: () => ({
          stdout, stderr, done: new Promise(() => {}),
          terminate() { terminated = true },
        }),
      }
      assert.ok(tool.timeoutMs > 120 * 60_000)
      const run = tool.execute({ agent: 'codex', task: 't', ...option }, EXEC)
      const rejection = assert.rejects(run, (error) => {
        assert.match(error.message, new RegExp(`超时（${minutes} 分钟）`))
        assert.match(error.message, /partial stdout/)
        assert.match(error.message, /partial stderr/)
        return true
      })
      await new Promise((resolve) => setImmediate(resolve))
      stdout.emit('data', 'partial stdout')
      stderr.emit('data', 'partial stderr')
      t.mock.timers.tick(minutes * 60_000 - 1)
      assert.equal(terminated, false)
      t.mock.timers.tick(1)
      await rejection
      assert.equal(terminated, true)
    }
  })

  test(`${label}: invalid timeout is rejected before dispatch`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess([])
    await assert.rejects(tool.execute({ agent: 'codex', task: 't', timeoutMinutes: 45 }, EXEC), /timeoutMinutes/)
    assert.equal(state.subprocess.spec, undefined)
  })

  test(`${label}: Oh My Pi dry-run and dispatch use print mode with a single prompt argument`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess(['answer'], { resolveExecutable: '/fake/bin/omp' })
    const args = { agent: 'omp', task: 'Review this patch\nand report findings', timeoutMinutes: 60 }
    const plan = await tool.execute({ ...args, dryRun: true }, EXEC)
    assert.match(plan, /Oh My Pi/)
    assert.match(plan, /60 分钟/)
    assert.equal(state.subprocess.spec, undefined)
    assert.equal(await tool.execute(args, EXEC), 'answer')
    assert.deepEqual(state.subprocess.spec.argv, ['/fake/bin/omp', '-p', args.task])
  })

  test(`${label}: cancellation during executable resolution does not start a process`, async () => {
    const { state, tool } = loader()
    const controller = new AbortController()
    let resolveExecutable
    let spawned = false
    state.subprocess = {
      resolveExecutable: () => new Promise((resolve) => { resolveExecutable = resolve }),
      spawn() { spawned = true },
    }
    const result = tool.execute({ agent: 'codex', task: 't' }, { signal: controller.signal })
    controller.abort()
    resolveExecutable('/bin/codex')
    await assert.rejects(result, /已取消/)
    assert.equal(spawned, false)
  })

  test(`${label}: successful dispatch removes its abort listener`, async () => {
    const { state, tool } = loader()
    const controller = new AbortController()
    state.subprocess = fakeSubprocess(['done'])
    await tool.execute({ agent: 'codex', task: 't' }, { signal: controller.signal })
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  })

  test(`${label}: cancellation of a running process terminates it and rejects`, async () => {
    const { state, tool } = loader()
    const controller = new AbortController()
    let terminated = false
    state.subprocess = {
      spawn() {
        return {
          stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { end() {} },
          terminate() { terminated = true }, done: new Promise(() => {}),
        }
      },
    }
    const result = tool.execute({ agent: 'codex', task: 't' }, { signal: controller.signal })
    // Allow the asynchronous executable-resolution step to complete.
    await new Promise((resolve) => setImmediate(resolve))
    controller.abort()
    await assert.rejects(result, /已取消/)
    assert.equal(terminated, true)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  })

  test(`${label}: a process killed by a signal is reported as terminated`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess(chunkify('partial output'), { exitCode: null, signal: 'SIGKILL' })
    await assert.rejects(
      tool.execute({ agent: 'codex', task: 't' }, { agent: {}, signal: undefined }),
      /被信号 SIGKILL 终止/,
    )
  })

  test(`${label}: long output keeps the true tail instead of the middle`, async () => {
    const payload = longTranscript()
    assertLongTranscriptPreserved(await dispatch(loader(), payload), payload)
  })

  test(`${label}: output under the cap is returned in full`, async () => {
    const payload = 'line one\nline two\n' + 'y'.repeat(15_000)
    assert.equal(await dispatch(loader(), payload), payload)
  })

  test(`${label}: output exactly at the cap is not clipped`, async () => {
    const payload = 'z'.repeat(MAX_OUTPUT_CHARS)
    const output = await dispatch(loader(), payload)
    assert.equal(output.length, MAX_OUTPUT_CHARS)
    assert.ok(!output.includes('output truncated'))
  })

  test(`${label}: exit-code errors still surface stderr with huge stdout`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess(chunkify('x'.repeat(200_000)), {
      exitCode: 1,
      stderr: 'boom: not logged in',
    })
    await assert.rejects(
      tool.execute({ agent: 'codex', task: 't' }, EXEC),
      /退出码 1：boom: not logged in/,
    )
  })

  test(`${label}: whitespace-only stderr falls back to stdout in the error`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess(chunkify('REAL STDOUT ERROR: quota exhausted'), {
      exitCode: 3,
      stderr: ' \n\t\n',
    })
    await assert.rejects(
      tool.execute({ agent: 'codex', task: 't' }, EXEC),
      /退出码 3：REAL STDOUT ERROR: quota exhausted/,
    )
  })

  test(`${label}: long stderr keeps the real trailing error`, async () => {
    const { state, tool } = loader()
    const warnings = 'warning: deprecated flag\n'.repeat(1_000)
    state.subprocess = fakeSubprocess(chunkify('x'), {
      exitCode: 2,
      stderr: warnings + 'REAL ERROR: auth expired\n',
    })
    await assert.rejects(tool.execute({ agent: 'codex', task: 't' }, EXEC), (error) => {
      assert.match(error.message, /退出码 2/)
      assert.match(error.message, /REAL ERROR: auth expired/, 'the trailing error must survive')
      assert.match(error.message, /…/, 'long diagnostics are elided in the middle')
      return true
    })
  })

  test(`${label}: host-resolved executable is used for spawn`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess(chunkify('done'), {
      resolveExecutable: '/opt/shims/claude-code',
    })
    const output = await tool.execute({ agent: 'claude-code', task: 'hello' }, EXEC)
    assert.equal(output, 'done')
    assert.equal(state.subprocess.spec.argv[0], '/opt/shims/claude-code')
    assert.equal(state.subprocess.spec.argv[1], '-p')
  })

  test(`${label}: dry-run previews the host-resolved executable`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess([], { resolveExecutable: '/opt/shims/claude-code' })
    const preview = await tool.execute(
      { agent: 'claude-code', task: 'hello', dryRun: true },
      EXEC,
    )
    assert.ok(preview.includes('/opt/shims/claude-code'), preview)
  })

  test(`${label}: unresolved executable reports the install hint`, async () => {
    const { state, tool } = loader()
    state.subprocess = fakeSubprocess([], { resolveExecutable: new Error('not found on PATH') })
    await assert.rejects(
      tool.execute({ agent: 'codex', task: 't' }, EXEC),
      /Codex 未安装（或不在 PATH）/,
    )
  })

  test(`${label}: CONDUCTOR_CODEX_MODEL is inserted before the task`, async () => {
    const previous = process.env.CONDUCTOR_CODEX_MODEL
    process.env.CONDUCTOR_CODEX_MODEL = 'gpt-5-codex'
    try {
      const { state, tool } = loader()
      state.subprocess = fakeSubprocess(chunkify('done'))
      await tool.execute({ agent: 'codex', task: 'do the thing' }, EXEC)
      assert.deepEqual(
        state.subprocess.spec.argv.slice(0, 5),
        ['codex', 'exec', '-m', 'gpt-5-codex', 'do the thing'],
      )
    } finally {
      if (previous === undefined) delete process.env.CONDUCTOR_CODEX_MODEL
      else process.env.CONDUCTOR_CODEX_MODEL = previous
    }
  })

  test(`${label}: clipping never splits a surrogate pair`, async () => {
    const emoji = '😀'
    const payload = 'a'.repeat(HEAD_CHARS - 1) + emoji
      + 'b'.repeat(200_000)
      + emoji + 'c'.repeat(TAIL_CHARS - 1)
    const output = await dispatch(loader(), payload)
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(output), 'no lone high surrogate')
    assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(output), 'no lone low surrogate')
    assert.ok(output.endsWith(payload.slice(-(TAIL_CHARS - 1))), 'tail after the dropped half is kept')
  })
}

test('bundle: only the native managed room opt-in adds the Codex repository flag, preserving model and executable', async () => {
  const { state, tool } = loadIndexTool()
  state.subprocess = fakeSubprocess(['done'])
  const connection = { executable: '/test/codex', model: 'test-model' }
  const args = { agent: 'codex', task: 'hello' }
  await tool.execute(args, EXEC, { connection, cwd: '/test/room', managedRoom: true })
  assert.deepEqual(state.subprocess.spec.argv, ['/test/codex', 'exec', '--skip-git-repo-check', '-m', 'test-model', 'hello'])
  assert.equal(state.subprocess.spec.cwd, '/test/room')
  await tool.execute(args, EXEC, { connection, cwd: '/test/project' })
  assert.deepEqual(state.subprocess.spec.argv, ['/test/codex', 'exec', '-m', 'test-model', 'hello'])
  await tool.execute({ agent: 'claude-code', task: 'hello' }, EXEC, { connection, managedRoom: true })
  assert.equal(state.subprocess.spec.argv.includes('--skip-git-repo-check'), false)
  await tool.execute(args, EXEC)
  assert.equal(state.subprocess.spec.argv.includes('--skip-git-repo-check'), false)
})

test('bundle: WorkBuddy model and editing grant are independent and scoped to a managed native room', async () => {
  const { state, tool } = loadIndexTool()
  state.subprocess = fakeSubprocess(['done'])
  const connection = { agentId: 'workbuddy', executable: '/test/codebuddy', model: 'hy4' }
  const args = { agent: 'workbuddy', task: 'hello' }
  const result = await tool.execute(args, EXEC, { connection, cwd: '/test/room', managedRoom: true, workbuddyEdit: true })
  assert.deepEqual(state.subprocess.spec.argv, ['/test/codebuddy', '--model', 'hy4', '-p', '--permission-mode', 'acceptEdits', 'hello'])
  assert.match(result, /模型参数：hy4/)
  assert.match(result, /启动报告模型：未取得/)
  assert.match(result, /编辑授权：acceptEdits/)
  for (const flags of [{ managedRoom: true }, { workbuddyEdit: true }, {}]) {
    await tool.execute(args, EXEC, { connection, cwd: '/test/room', ...flags })
    assert.deepEqual(state.subprocess.spec.argv, ['/test/codebuddy', '--model', 'hy4', '-p', 'hello'])
  }
  await tool.execute({ agent: 'claude-code', task: 'hello' }, EXEC, { connection, managedRoom: true, workbuddyEdit: true })
  assert.equal(state.subprocess.spec.argv.includes('acceptEdits'), false)
  await assert.rejects(tool.execute(args, EXEC, { connection: { ...connection, model: '--dangerously-skip-permissions' } }), /模型 ID/)
})

test('bundle: Codex model metadata distinguishes explicit request and launch header from model self-report', async () => {
  const { state, tool } = loadIndexTool()
  state.subprocess = fakeSubprocess(['I am another model'], { stderr: 'Reading additional input from stdin.\nOpenAI Codex v0.180.0\n--------\nworkdir: C:\\test\nmodel: example-runtime-model\nprovider: openai\n--------\nuser\nhello\n' })
  const args = { agent: 'codex', task: 'hello' }
  const records = []
  const result = await tool.execute(args, EXEC, { connection: { model: 'example-request', configuredModel: 'configured-alias', configuredModelSource: 'bot-override', billingByModel: {'example-request':'metered'} }, onExecution: r=>records.push(r) })
  assert.equal(records.at(-1).configuredModel,'configured-alias')
  assert.equal(records.at(-1).requestedModel,'example-request')
  assert.equal(records.at(-1).startupModel,'example-runtime-model')
  assert.equal(records.at(-1).actualModel,null)
  assert.equal(records.at(-1).modelVerificationStatus,'startup_mismatch')
  assert.equal(records.at(-1).pricingType,'metered')
  assert.match(result, /模型参数：example-request/)
  assert.match(result, /启动报告模型：example-runtime-model/)
  state.subprocess = fakeSubprocess(['model: fake-model'])
  const unknown = await tool.execute(args, EXEC, { connection: { model: '' }, onExecution: r=>records.push(r) })
  assert.equal(records.at(-1).requestedModel,null)
  assert.equal(records.at(-1).startupModel,null)
  assert.equal(records.at(-1).actualModel,null)
  assert.match(unknown, /CLI 默认（未传入模型参数）/)
  assert.match(unknown, /启动报告模型：未取得/)
})

test('04.4 Codex scoped edit opt-in uses workspace-write without disabling approval, with process receipt', async () => {
  const { state, tool } = loadIndexTool()
  state.subprocess = fakeSubprocess(['done'])
  const connection = { agentId: 'codex', executable: '/test/codex', model: 'test-model' }
  const args = { agent: 'codex', task: 'hello' }
  const records = []
  await tool.execute(args, EXEC, { connection, cwd: '/test/room', managedRoom: true, codexEdit: true, onExecution: r => records.push(r) })
  assert.deepEqual(state.subprocess.spec.argv, ['/test/codex', 'exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-m', 'test-model', 'hello'])
  assert.equal(records.at(-1).exitCode, 0)
  assert.equal(records.at(-1).tokenUsage, null)
  assert.equal(records.at(-1).processStatus, 'done')
  await tool.execute(args, EXEC, { connection, cwd: '/test/project', codexEdit: true })
  assert.equal(state.subprocess.spec.argv.includes('--sandbox'), false)
})


test('Codex startup parser requires a complete versioned, closed header with a unique model field', () => {
  const parse = text => indexModule.parseStartupModel('codex', text)
  const header = 'OpenAI Codex v0.180.0\n--------\nworkdir: /tmp\nmodel: complete-model-name\nprovider: openai\n--------\n'
  assert.equal(parse(header), 'complete-model-name')
  assert.equal(parse(header.replace(/\n/g, '\r\n')), 'complete-model-name')
  assert.equal(parse(header.replace('v0.180.0', 'v0.180.0-beta.1 (research preview)')), 'complete-model-name')
  assert.equal(parse(header + 'Error:\nmodel: fake-model\n'), 'complete-model-name')
  for (const bad of [
    'OpenAI Codex warning: deprecated\nmodel: fake-model\n',
    'OpenAI Codex v0.180.0\n--------\nmodel: complete-m',
    'OpenAI Codex v0.180.0\n--------\nmodel: complete-model-name\n',
    header.trimEnd(),
    'OpenAI Codex v0.180.0\n--------\nworkdir: /tmp\n--------\nError:\nmodel: leaked-model\n',
    'OpenAI Codex v0.180.0\nnot a separator\nmodel: fake-model\n--------\n',
    header.replace('provider: openai', 'model: competing'),
    header.replace('provider: openai', 'model: bad value'),
    header.replace('provider: openai', 'user'),
    'prefix\n'.repeat(20) + header,
  ]) assert.equal(parse(bad), null, bad)
  assert.equal(indexModule.parseStartupModel('workbuddy',header),null)
})

test('bundle: truncated or fake startup output never produces a persisted model mismatch', async () => {
  const {state,tool}=loadIndexTool()
  const header='OpenAI Codex v0.180.0\n--------\nworkdir: /tmp\nmodel: complete-model-name\nprovider: openai\n--------\n'
  const cases = [
    'x'.repeat(3935)+'\n'+header,
    'OpenAI Codex v0.180.0\n--------\nmodel: complete-m',
    'OpenAI Codex warning: deprecated\nmodel: fake-model\n',
    'OpenAI Codex v0.180.0\n--------\nworkdir: /tmp\n--------\nError:\nmodel: leaked-model\n',
  ]
  for (const stderr of cases) {
    state.subprocess=fakeSubprocess(['answer'],{stderr})
    const records=[]
    const result=await tool.execute({agent:'codex',task:'hello'},EXEC,{connection:{model:'complete-model-name'},onExecution:r=>records.push(r)})
    assert.equal(records.at(-1).startupModel,null)
    assert.equal(records.at(-1).modelVerificationStatus,'requested_unverified')
    assert.equal(records.at(-1).actualModel,null)
    assert.match(result,/启动报告模型：未取得/)
  }
  state.subprocess=fakeSubprocess(['answer'],{stderr:header+'x'.repeat(5000)})
  const records=[]
  await tool.execute({agent:'codex',task:'hello'},EXEC,{connection:{model:'complete-model-name'},onExecution:r=>records.push(r)})
  assert.equal(records.at(-1).startupModel,'complete-model-name')
  assert.equal(records.at(-1).modelVerificationStatus,'startup_reported')
})

test('bundle: model option supplied by direct dispatch environment has an honest configuration source', async t => {
  const old=process.env.CONDUCTOR_CODEX_MODEL
  t.after(()=>{if(old===undefined)delete process.env.CONDUCTOR_CODEX_MODEL;else process.env.CONDUCTOR_CODEX_MODEL=old})
  process.env.CONDUCTOR_CODEX_MODEL='env-model'
  const {state,tool}=loadIndexTool()
  state.subprocess=fakeSubprocess(['done'])
  const records=[]
  await tool.execute({agent:'codex',task:'hello'},EXEC,{onExecution:r=>records.push(r)})
  assert.equal(records.at(-1).configuredModel,'env-model')
  assert.equal(records.at(-1).configuredModelSource,'environment')
  assert.equal(records.at(-1).requestedModel,'env-model')
  assert.equal(records.at(-1).startupModel,null)
})


test('Codex startup evidence accepts only an unquoted initial header or the exact known stdin notice', () => {
  const parse = text => indexModule.parseStartupModel('codex', text)
  const header = 'OpenAI Codex v0.180.0\n--------\nworkdir: /tmp\nmodel: complete-model-name\nprovider: openai\napproval: on-request\nsandbox: workspace-write\nreasoning effort: high\nreasoning summaries: auto\nsession id: abc-123\n--------\n'
  const notice = 'Reading additional input from stdin.\n'
  assert.equal(parse(header), 'complete-model-name')
  assert.equal(parse(notice + header), 'complete-model-name')
  assert.equal(parse((notice + header).replace(/\n/g, '\r\n')), 'complete-model-name')
  assert.equal(parse(header.replace('v0.180.0', 'v0.180.0-beta.1+build.2 (research preview)')), 'complete-model-name')
  const prefixes = ['Warning: replay of previous startup follows\n', 'Error: replay of previous startup follows\n',
    'Other CLI v1.2.3\n', 'WARN\n--------\n', 'diagnostic\n', '\n', '\t', ' ',
    notice + 'warning\n', 'error\n' + notice, notice + notice, '\ufeff', '\u001b[33m', 'user\n']
  for (const prefix of prefixes) {
    assert.equal(parse(prefix + header),null,JSON.stringify(prefix))
    assert.equal(parse((prefix + header).replace(/\n/g,'\r\n')),null,JSON.stringify(prefix))
  }
  const quoted = header.split('\n').map(line => '  '+line).join('\n')
  assert.equal(parse('Error: quoted\n'+quoted),null)
  assert.equal(parse(quoted),null)
  for (const field of ['model : bogus','MODEL : bogus','model\t: bogus','MODEL: bogus','model: complete-model-name',
    'model name: bogus','model id: bogus','Warning: stale','provider: duplicate',' model: bogus','model\u00a0: bogus']) {
    assert.equal(parse(header.replace('approval: on-request',field)),null,field)
  }
  // Closing the header inside the bounded prefix is sufficient, even if log
  // data follows. A fully shaped quoted later header cannot replace it.
  assert.equal(parse(header+'Error:\n'+header.replace('complete-model-name','stale-model')), 'complete-model-name')
})

test('Codex startup header at exact stderr cap is accepted only if closing line is complete', async () => {
  const {state,tool}=loadIndexTool()
  const head='OpenAI Codex v0.180.0\n--------\nworkdir: '
  const end='\nmodel: complete-model-name\nprovider: openai\n--------\n'
  const input=head+'x'.repeat(4000-head.length-end.length)+end
  assert.equal(input.length,4000)
  for (const [stderr, expected] of [[input+'later diagnostic', 'complete-model-name'],
    [input.replace('workdir: ', 'workdir: x'),null],
    [input.slice(0,-1),null]]) {
    state.subprocess=fakeSubprocess(['answer'],{stderr})
    const records=[]
    await tool.execute({agent:'codex',task:'hello'},EXEC,{connection:{model:'complete-model-name'},onExecution:r=>records.push(r)})
    assert.equal(records.at(-1).startupModel,expected)
    assert.equal(records.at(-1).modelVerificationStatus,expected ? 'startup_reported' : 'requested_unverified')
  }
})

test('replayed startup headers in failed and successful CLI logs never become saved model evidence', async () => {
  const {state,tool}=loadIndexTool()
  const header='OpenAI Codex v0.180.0\n--------\nworkdir: /tmp\nmodel: stale-model\nprovider: openai\n--------\n'
  const cases = [
    'Error: replay of previous startup follows\n'+header,
    'Warning: replay of previous startup follows\n'+header,
    'Other CLI v1.2.3\n'+header,
    'Error: replay follows\n'+header.split('\n').map(line=>'  '+line).join('\n'),
    'Warning:\n--------\n'+header,
    header.replace('provider: openai','model : bogus'),
  ]
  for (const stderr of cases) for(const exitCode of [0,1]) {
    state.subprocess=fakeSubprocess(['answer'],{stderr,exitCode})
    const records=[]
    const execute=tool.execute({agent:'codex',task:'hello'},EXEC,{connection:{model:'complete-model-name'},onExecution:r=>records.push(r)})
    if (exitCode===0) assert.match(await execute,/启动报告模型：未取得/)
    else await assert.rejects(execute,/退出码 1/)
    const receipt=records.at(-1)
    assert.equal(receipt.exitCode,exitCode)
    assert.equal(receipt.startupModel,null)
    assert.equal(receipt.actualModel,null)
    assert.equal(receipt.modelVerificationStatus,'requested_unverified')
    const persisted=JSON.parse(readFileSync(join(testHome,'conductor-crew.json'),'utf8')).history.find(r=>r.id===receipt.runId)
    assert.equal(persisted.modelMetadata.startupModel,null)
    assert.equal(persisted.modelMetadata.actualModel,null)
    assert.equal(persisted.modelMetadata.modelVerificationStatus,'requested_unverified')
  }
})


test('Codex startup evidence rejects Unicode controls, invisible characters and abnormal spacing before parsing every field', () => {
  const parse = text => indexModule.parseStartupModel('codex', text)
  const model = 'requested-model'
  const header = 'OpenAI Codex v0.180.0\n--------\nworkdir: D:\\研发资料\\设计 café 工程\nmodel: '+model+'\nprovider: openai\napproval: on-request\nsandbox: workspace-write\nreasoning effort: high\nreasoning summaries: auto\nsession id: abc-123\n--------\n'
  assert.equal(parse(header),model)
  assert.equal(parse(header.replace(/\n/g,'\r\n')),model)
  assert.equal(parse(header.replace('model: '+model,'model:  '+model+'  ')),model)
  assert.equal(parse(header+'Error: '+String.fromCodePoint(0xfeff)),model)
  // Enumerate all C0/C1 controls, Unicode format characters, non-ASCII
  // whitespace/separators and default-ignorable code points in the runtime's
  // Unicode table, plus representative private/unassigned/surrogate cases.
  const rejected = new Set([0xfffd,0xe000,0xf8ff,0xf0000,0x10fffd,0x378,0xfffe,0x10ffff,0xd800,0xdfff])
  const abnormal = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|[^\S ]/u
  for(let cp=0; cp<=0x10ffff;cp++) if(abnormal.test(String.fromCodePoint(cp))) rejected.add(cp)
  for(const cp of rejected){
    const ch=String.fromCodePoint(cp)
    // CR/LF are legal line delimiters, but injected inside tokens must fail.
    // CR immediately before the existing LF is indistinguishable from CRLF.
    const suffix='U+'+cp.toString(16)
    assert.equal(parse(header.replace('model: '+model,'model: '+ch+model)),null,suffix+' before model')
    assert.equal(parse(header.replace('provider: openai','provider: open'+ch+'ai')),null,suffix+' inside provider')
    if(cp!==13 && cp!==10) assert.equal(parse(header.replace('model: '+model,'model: '+model+ch)),null,suffix+' after model')
    assert.equal(parse(header.replace('OpenAI Codex','OpenAI'+ch+' Codex')),null,suffix+' banner')
  }
  for(const field of ['workdir','approval','sandbox','reasoning effort','reasoning summaries','session id']){
    assert.equal(parse(header.replace(field+': ',field+': \ufeff')),null,field)
  }
  assert.equal(parse(header.replace('v0.180.0\n','v0.180.0\u2028\n')),null)
  assert.equal(parse(header.replace('model: ','model:\t')),null)
})

test('Unicode-tainted CLI startup blocks never produce mismatch in successful or failed execution and persisted receipts', async () => {
  const {state,tool}=loadIndexTool()
  const header='OpenAI Codex v0.180.0\n--------\nworkdir: D:\\设计\nmodel: stale-model\nprovider: openai\n--------\n'
  const cases=[
    header.replace('stale-model','\ufeffstale-model'),
    header.replace('stale-model','stale-model\ufeff'),
    header.replace('openai','open\u0085ai'),
    header.replace('openai','open\u009bai'),
    header.replace('stale-model','stale-model\u2028'),
    header.replace('openai','open\u2028ai'),
    header.replace('stale-model','stale-model\u2029'),
    header.replace('openai','open\u202eai'),
    header.replace('openai','open\u200bai'),
    header.replace('openai','open\u00a0ai'),
    header.replace('openai','open\ufffdai'),
    header.replace('openai','open\u034fai'),
    header.replace('v0.180.0','v0.180.0\u2028'),
  ]
  for(const stderr of cases) for(const exitCode of [0,1]){
    state.subprocess=fakeSubprocess(['answer'],{stderr,exitCode})
    const records=[]
    const execute=tool.execute({agent:'codex',task:'hello'},EXEC,{connection:{model:'requested-model'},onExecution:r=>records.push(r)})
    if(exitCode===0) assert.match(await execute,/启动报告模型：未取得/)
    else await assert.rejects(execute,/退出码 1/)
    const receipt=records.at(-1)
    assert.equal(receipt.exitCode,exitCode)
    assert.equal(receipt.startupModel,null)
    assert.equal(receipt.actualModel,null)
    assert.equal(receipt.modelVerificationStatus,'requested_unverified')
    const persisted=JSON.parse(readFileSync(join(testHome,'conductor-crew.json'),'utf8')).history.find(r=>r.id===receipt.runId)
    assert.equal(persisted.modelMetadata.startupModel,null)
    assert.equal(persisted.modelMetadata.actualModel,null)
    assert.equal(persisted.modelMetadata.modelVerificationStatus,'requested_unverified')
  }
})
