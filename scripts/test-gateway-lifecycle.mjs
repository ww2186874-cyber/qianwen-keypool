import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { isAbsolute, resolve as resolvePath } from 'node:path'
import {
  GATEWAY_STATES,
  apply,
  createGatewayLifecycle,
  inject,
  isKeypoolStatus,
  probeGatewayStatus,
  resolveNodeExecutable,
} from './dsh-gateway-lifecycle.mjs'

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

async function flush(rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function createScheduler() {
  let nextId = 1
  const timers = new Map()
  return {
    setTimeout(callback, delayMs) {
      const id = nextId
      nextId += 1
      timers.set(id, { callback, delayMs })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    count() {
      return timers.size
    },
    pending() {
      return [...timers.values()]
    },
    async runOne() {
      const entry = timers.entries().next()
      if (entry.done) return false
      const [id, item] = entry.value
      timers.delete(id)
      await item.callback()
      await flush()
      return true
    },
    async runAll() {
      let guard = 0
      while (timers.size > 0 && guard < 100) {
        guard += 1
        await this.runOne()
      }
    },
  }
}

function createHandle() {
  let resolveDone
  let rejectDone
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })
  const handle = {
    done,
    terminateCount: 0,
    waitForExitCount: 0,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    collected: {},
    terminate() {
      handle.terminateCount += 1
    },
    async waitForExit() {
      handle.waitForExitCount += 1
      return true
    },
    resolve(outcome) {
      resolveDone(outcome)
    },
    reject(error) {
      rejectDone(error)
    },
  }
  return handle
}

function createSubprocess(options = {}) {
  const calls = []
  const handles = []
  return {
    calls,
    handles,
    async resolveExecutable(exe) {
      return exe
    },
    spawn(spec) {
      calls.push(spec)
      if (typeof options.spawn === 'function') return options.spawn(spec, handles)
      const handle = createHandle()
      handles.push(handle)
      return handle
    },
  }
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createHarness(overrides = {}) {
  const scheduler = overrides.scheduler ?? createScheduler()
  const subprocess = overrides.subprocess ?? createSubprocess()
  const logs = []
  const probeResults = overrides.probeResults ?? ['free']
  let probeIndex = 0
  const probe = overrides.probe ?? (() => {
    const value = probeResults[Math.min(probeIndex, probeResults.length - 1)]
    probeIndex += 1
    return Promise.resolve(value)
  })

  const controller = createGatewayLifecycle(undefined, {
    port: 18_788,
    projectRoot: 'D:/keypool-test',
    serverScript: 'D:/keypool-test/server.mjs',
    fileCheck: () => true,
    subprocess,
    scheduler,
    probe,
    resolveNode: overrides.resolveNode ?? (async () => ({ exe: 'node.exe' })),
    logger: (level, message) => { logs.push({ level, message }) },
    ...overrides.options,
  })

  return { controller, scheduler, subprocess, logs }
}

// ---------------------------------------------------------------------------
// Startup / ownership
// ---------------------------------------------------------------------------

test('host plugin declares subprocess injection and registers a lifecycle effect', () => {
  assert.deepEqual(inject, ['subprocess'])

  let setup
  const ctx = {
    subprocess: {},
    effect(callback) {
      setup = callback
      return () => {}
    },
    logger: () => ({ info() {}, warn() {}, error() {} }),
  }

  apply(ctx)
  assert.equal(typeof setup, 'function')
})

test('spawns one gateway when nothing listens, then reports readiness', async () => {
  const harness = createHarness({ probeResults: ['free', 'keypool'] })
  await harness.controller.start()
  await flush()

  assert.equal(harness.subprocess.calls.length, 1)
  assert.equal(harness.controller.getState(), GATEWAY_STATES.owned)
  const spec = harness.subprocess.calls[0]
  assert.equal(spec.argv[1], 'D:/keypool-test/server.mjs')
  assert.equal(spec.cwd, 'D:/keypool-test')
  assert.deepEqual(spec.stdio, {
    stdin: 'ignore',
    stdout: { maxBytes: 8192 },
    stderr: { maxBytes: 8192 },
  })
  assert.equal(spec.graceMs, 3000)

  await harness.scheduler.runOne()
  assert.ok(harness.logs.some((entry) => entry.message.includes('ready')))

  await harness.controller.dispose()
  assert.equal(harness.subprocess.handles[0].terminateCount, 1)
})

test('leaves a foreign gateway unowned and never terminates it', async () => {
  const harness = createHarness({ probeResults: ['keypool'] })
  await harness.controller.start()
  await flush()

  assert.equal(harness.subprocess.calls.length, 0)
  assert.equal(harness.subprocess.handles.length, 0)
  assert.equal(harness.controller.getState(), GATEWAY_STATES.foreign)
  assert.equal(harness.scheduler.count(), 1, 'a foreign probe timer is armed')

  await harness.controller.dispose()
  assert.equal(harness.subprocess.calls.length, 0)
  assert.equal(harness.scheduler.count(), 0)
})

test('takes over after a foreign gateway disappears', async () => {
  const harness = createHarness({
    probeResults: ['keypool', 'free', 'free', 'keypool'],
  })
  await harness.controller.start()
  await flush()
  assert.equal(harness.subprocess.calls.length, 0)

  await harness.scheduler.runOne()
  await flush()
  assert.equal(harness.subprocess.calls.length, 1)
  assert.equal(harness.controller.getState(), GATEWAY_STATES.owned)

  await harness.controller.dispose()
})

test('does not spawn when the port is occupied by an unrecognized service', async () => {
  const harness = createHarness({ probeResults: ['occupied'] })
  await harness.controller.start()
  await flush()

  assert.equal(harness.subprocess.calls.length, 0)
  assert.equal(harness.controller.getState(), GATEWAY_STATES.blocked)
  assert.ok(harness.logs.some((entry) => entry.message.includes('unrecognized service')))

  await harness.controller.dispose()
})

test('repeated start calls share one in-flight probe and spawn only once', async () => {
  const deferred = createDeferred()
  const harness = createHarness({ probe: () => deferred.promise })

  const first = harness.controller.start()
  const second = harness.controller.start()
  assert.equal(first, second)

  deferred.resolve('free')
  await first
  await flush()
  assert.equal(harness.subprocess.calls.length, 1)

  await harness.controller.dispose()
})

// ---------------------------------------------------------------------------
// Dispose / spawn races
// ---------------------------------------------------------------------------

test('dispose during a pending probe never spawns', async () => {
  const deferred = createDeferred()
  const harness = createHarness({ probe: () => deferred.promise })

  const started = harness.controller.start()
  await flush()
  const disposing = harness.controller.dispose()
  deferred.resolve('free')
  await disposing
  await started
  await flush()

  assert.equal(harness.subprocess.calls.length, 0)
  assert.equal(harness.scheduler.count(), 0)
})

test('dispose aborts an in-flight probe and never spawns', async () => {
  let observedSignal
  const harness = createHarness({
    probe: (options) => {
      observedSignal = options.signal
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    },
  })

  const started = harness.controller.start()
  await flush()
  await harness.controller.dispose()
  await started
  await flush()

  assert.ok(observedSignal)
  assert.equal(observedSignal.aborted, true)
  assert.equal(harness.subprocess.calls.length, 0)
})

test('dispose during pending Node resolution never spawns', async () => {
  const nodeDeferred = createDeferred()
  const harness = createHarness({
    probeResults: ['free'],
    resolveNode: () => nodeDeferred.promise,
  })

  const started = harness.controller.start()
  await flush()
  const disposing = harness.controller.dispose()
  nodeDeferred.resolve({ exe: 'node.exe' })
  await disposing
  await started
  await flush()

  assert.equal(harness.subprocess.calls.length, 0)
})

test('dispose during a pending spawn terminates the handle returned later', async () => {
  const spawnDeferred = createDeferred()
  const handle = createHandle()
  const harness = createHarness({
    probeResults: ['free'],
    subprocess: createSubprocess({ spawn: () => spawnDeferred.promise }),
  })

  const started = harness.controller.start()
  await flush()
  const disposing = harness.controller.dispose()
  spawnDeferred.resolve(handle)
  await disposing
  await started
  await flush()

  assert.equal(handle.terminateCount, 1)
  assert.equal(harness.controller.getState(), GATEWAY_STATES.stopped)
})

test('dispose terminates only the owned handle and stops all timers', async () => {
  const harness = createHarness({ probeResults: ['free'] })
  await harness.controller.start()
  await flush()
  const owned = harness.subprocess.handles[0]
  assert.equal(owned.terminateCount, 0)

  await harness.controller.dispose()
  assert.equal(owned.terminateCount, 1)
  assert.equal(harness.scheduler.count(), 0)

  await harness.controller.dispose()
  assert.equal(owned.terminateCount, 1, 'dispose is idempotent')
})

// ---------------------------------------------------------------------------
// Child exit / restart
// ---------------------------------------------------------------------------

test('restarts an abnormally exited child with backoff', async () => {
  const harness = createHarness({ probeResults: ['free'] })
  await harness.controller.start()
  await flush()
  const first = harness.subprocess.handles[0]

  first.resolve({ exitCode: 1, signal: null })
  await flush()
  assert.equal(harness.scheduler.count(), 1, 'one retry timer is armed')

  await harness.scheduler.runOne()
  await flush()
  assert.equal(harness.subprocess.calls.length, 2)

  await harness.controller.dispose()
})

test('restart backoff grows after consecutive abnormal exits', async () => {
  const harness = createHarness({ probeResults: ['free'] })
  await harness.controller.start()
  await flush()

  harness.subprocess.handles[0].resolve({ exitCode: 2, signal: null })
  await flush()
  assert.equal(harness.scheduler.pending()[0].delayMs, 1000)

  await harness.scheduler.runOne()
  await flush()
  harness.subprocess.handles[1].resolve({ exitCode: 2, signal: null })
  await flush()
  assert.equal(harness.scheduler.pending()[0].delayMs, 2000)

  await harness.controller.dispose()
})

test('does not restart a normally exited child', async () => {
  const harness = createHarness({ probeResults: ['free'] })
  await harness.controller.start()
  await flush()
  const first = harness.subprocess.handles[0]

  first.resolve({ exitCode: 0, signal: null })
  await flush()
  assert.equal(harness.scheduler.count(), 0)
  assert.ok(harness.logs.some((entry) => entry.message.includes('exited normally')))

  await harness.controller.dispose()
})

test('dispose after a child exit prevents the pending restart', async () => {
  const harness = createHarness({ probeResults: ['free'] })
  await harness.controller.start()
  await flush()
  harness.subprocess.handles[0].resolve({ exitCode: 1, signal: null })
  await flush()
  assert.equal(harness.scheduler.count(), 1)

  await harness.controller.dispose()
  assert.equal(harness.scheduler.count(), 0)
  await harness.scheduler.runAll()
  assert.equal(harness.subprocess.calls.length, 1)
})

// ---------------------------------------------------------------------------
// Errors never escape
// ---------------------------------------------------------------------------

test('probe, spawn and child-exit failures are caught without restart storms', async () => {
  const unhandled = []
  const onUnhandled = (reason) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  try {
    const probeHarness = createHarness({ probe: () => Promise.reject(new Error('probe boom')) })
    await probeHarness.controller.start()
    await flush()
    assert.equal(probeHarness.subprocess.calls.length, 0)
    assert.equal(probeHarness.controller.getState(), GATEWAY_STATES.blocked)
    await probeHarness.controller.dispose()

    const spawnHarness = createHarness({
      probeResults: ['free'],
      subprocess: createSubprocess({ spawn: () => { throw new Error('spawn boom') } }),
    })
    await spawnHarness.controller.start()
    await flush()
    assert.equal(spawnHarness.scheduler.count(), 1)
    await spawnHarness.controller.dispose()

    const exitHarness = createHarness({ probeResults: ['free'] })
    await exitHarness.controller.start()
    await flush()
    exitHarness.subprocess.handles[0].reject(new Error('exit boom'))
    await flush()
    assert.equal(exitHarness.scheduler.count(), 1)
    await exitHarness.controller.dispose()

    await flush(8)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

// ---------------------------------------------------------------------------
// Probe classification / Node resolution
// ---------------------------------------------------------------------------

test('isKeypoolStatus accepts only the documented status shape', () => {
  assert.equal(isKeypoolStatus({ version: '1', keys: [] }), true)
  assert.equal(isKeypoolStatus({ uptimeSec: 1, keys: [{ id: 'a' }] }), true)
  assert.equal(isKeypoolStatus(null), false)
  assert.equal(isKeypoolStatus({}), false)
  assert.equal(isKeypoolStatus({ version: '1' }), false)
  assert.equal(isKeypoolStatus({ version: '1', keys: {} }), false)
  assert.equal(isKeypoolStatus([]), false)
})

test('probeGatewayStatus classifies a temporary status server and sends no Origin', async () => {
  let seenOrigin = 'unset'
  const server = createServer((request, response) => {
    seenOrigin = request.headers.origin
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ version: '1', uptimeSec: 1, keys: [] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port

  try {
    assert.equal(await probeGatewayStatus({ port, timeoutMs: 1000 }), 'keypool')
    assert.equal(seenOrigin, undefined)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('probeGatewayStatus treats an unrecognized body as occupied', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ ok: true }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port

  try {
    assert.equal(await probeGatewayStatus({ port, timeoutMs: 1000 }), 'occupied')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('probeGatewayStatus reports free on a closed port', async () => {
  const server = createServer(() => {})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))

  assert.equal(await probeGatewayStatus({ port, timeoutMs: 1000 }), 'free')
})

test('probeGatewayStatus aborts on its signal', async () => {
  const server = createServer(() => {})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const controller = new AbortController()

  try {
    const pending = probeGatewayStatus({ port, timeoutMs: 5000, signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    assert.equal(await pending, 'occupied')
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('resolveNodeExecutable prefers the explicit override, Program Files and PATH', () => {
  const overridePath = resolvePath('D:/node/node.exe')
  const override = resolveNodeExecutable({
    env: { KEYPOOL_NODE_EXE: 'D:/node/node.exe', PATH: '' },
    fileCheck: (candidate) => candidate === overridePath,
    execPath: 'D:/app/DeepSeek Harness.exe',
  })
  assert.equal(override.exe, overridePath)

  const programFilesPath = resolvePath('C:/Program Files', 'nodejs', 'node.exe')
  const programFiles = resolveNodeExecutable({
    env: { ProgramFiles: 'C:/Program Files', PATH: '' },
    fileCheck: (candidate) => candidate === programFilesPath,
    execPath: 'D:/app/DeepSeek Harness.exe',
  })
  assert.equal(programFiles.exe, programFilesPath)

  const pathCandidate = resolvePath('D:/second', 'node.exe')
  const fromPath = resolveNodeExecutable({
    env: { PATH: 'C:/first;D:/second' },
    fileCheck: (candidate) => candidate === pathCandidate,
    execPath: 'D:/app/DeepSeek Harness.exe',
  })
  assert.equal(fromPath.exe, pathCandidate)
})

test('resolveNodeExecutable turns a relative PATH entry into an absolute candidate', () => {
  const relativeCandidate = resolvePath('relative-node-dir', 'node.exe')
  const result = resolveNodeExecutable({
    env: { PATH: 'relative-node-dir' },
    fileCheck: (candidate) => candidate === relativeCandidate,
    execPath: 'D:/app/DeepSeek Harness.exe',
  })

  assert.equal(result.exe, relativeCandidate)
  assert.equal(isAbsolute(result.exe), true)
})

test('resolveNodeExecutable falls back to the current executable', () => {
  const electronFallback = resolveNodeExecutable({
    env: {},
    fileCheck: () => false,
    execPath: 'D:/app/DeepSeek Harness.exe',
  })
  assert.deepEqual(electronFallback, {
    exe: 'D:/app/DeepSeek Harness.exe',
    env: { ELECTRON_RUN_AS_NODE: '1' },
  })

  const nodeFallback = resolveNodeExecutable({
    env: {},
    fileCheck: () => false,
    execPath: 'C:/nodejs/node.exe',
  })
  assert.deepEqual(nodeFallback, { exe: 'C:/nodejs/node.exe' })
})