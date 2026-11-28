/**
 * DSH host-only lifecycle plugin for the local keypool gateway.
 *
 * The desktop profile mounts this file as an ordinary plugin row. The host half
 * runs inside the DSH Desktop Host process, independently of any browser panel:
 *
 *   - probe 127.0.0.1:<port>/admin/status with a short timeout and no Origin;
 *   - only a response shaped like keypool's status counts as an existing
 *     gateway (foreign): it is never spawned, owned, or killed;
 *   - otherwise spawn `node server.mjs` through ctx.subprocess, which owns the
 *     process range (Windows Job Object) and terminates it when DSH exits;
 *   - restart an abnormally exited child with bounded exponential backoff while
 *     DSH is still running;
 *   - never scan process names or PIDs and never read keys.json / usage.jsonl /
 *     keypool.log.
 *
 * The module deliberately imports only Node builtins so it survives DSH
 * upgrades without depending on internal package subpaths.
 *
 * Testable seams (`createGatewayLifecycle`, `probeGatewayStatus`,
 * `resolveNodeExecutable`, `isKeypoolStatus`) are exported; the DSH loader
 * consumes the named `inject` + `apply` pair below.
 */

import { statSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Services the host half requires before apply() runs. */
export const inject = ['subprocess']

/** Lifecycle states exposed for tests and diagnostics. */
export const GATEWAY_STATES = Object.freeze({
  idle: 'idle',
  probing: 'probing',
  starting: 'starting',
  owned: 'owned',
  foreign: 'foreign',
  blocked: 'blocked',
  stopped: 'stopped',
})

const DEFAULTS = Object.freeze({
  port: 8788,
  probeTimeoutMs: 700,
  readyTimeoutMs: 20_000,
  readyIntervalMs: 250,
  foreignIntervalMs: 5_000,
  retryBaseMs: 1_000,
  retryMaxMs: 30_000,
  statusMaxBytes: 128 * 1024,
  graceMs: 3_000,
  stdoutMaxBytes: 8 * 1024,
  stderrMaxBytes: 8 * 1024,
  statusPath: '/admin/status',
})

/** Project root derived from this module's location (scripts/ -> project root). */
export function defaultProjectRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)))
}

/** True only for the object shape documented for GET /admin/status. */
export function isKeypoolStatus(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false
  if (!Array.isArray(body.keys)) return false
  return typeof body.version === 'string' || Number.isFinite(body.uptimeSec)
}

/**
 * Classify the local gateway port without logging or returning response data.
 *
 * @param {object} [options]
 * @param {number} [options.port]
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal} [options.signal]
 * @param {typeof httpRequest} [options.request]
 * @returns {Promise<'keypool'|'occupied'|'free'>}
 *   `keypool`   - HTTP 200 with the documented status shape;
 *   `occupied`  - port answered but is not a recognizable keypool gateway, or
 *                 the probe timed out/was reset (do not spawn a second server);
 *   `free`      - connection refused (nothing listening).
 */
export function probeGatewayStatus(options = {}) {
  const port = Number.isInteger(options.port) ? options.port : DEFAULTS.port
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULTS.probeTimeoutMs
  const request = options.request ?? httpRequest
  const signal = options.signal
  const maxBytes = DEFAULTS.statusMaxBytes
  if (signal && signal.aborted) return Promise.resolve('occupied')

  return new Promise((resolve) => {
    let settled = false
    let req
    let onAbort
    const finish = (result) => {
      if (settled) return
      settled = true
      if (signal && onAbort) {
        try { signal.removeEventListener('abort', onAbort) } catch { /* ignore */ }
      }
      resolve(result)
    }

    try {
      req = request({
        host: '127.0.0.1',
        port,
        path: DEFAULTS.statusPath,
        method: 'GET',
        headers: { accept: 'application/json' },
        agent: false,
        timeout: timeoutMs,
      }, (res) => {
        try {
          if (res.statusCode !== 200) {
            try { res.resume() } catch { /* ignore */ }
            finish('occupied')
            return
          }
          const chunks = []
          let size = 0
          res.on('data', (chunk) => {
            try {
              size += chunk.length
              if (size > maxBytes) {
                finish('occupied')
                try { res.destroy() } catch { /* ignore */ }
                return
              }
              chunks.push(chunk)
            } catch {
              finish('occupied')
            }
          })
          res.on('end', () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              finish(isKeypoolStatus(body) ? 'keypool' : 'occupied')
            } catch {
              finish('occupied')
            }
          })
          res.on('error', () => finish('occupied'))
        } catch {
          finish('occupied')
        }
      })
    } catch {
      finish('occupied')
      return
    }

    try {
      req.on('timeout', () => {
        try { req.destroy(new Error('probe timeout')) } catch { /* ignore */ }
        finish('occupied')
      })
      if (signal) {
        onAbort = () => {
          try { req.destroy(new Error('probe aborted')) } catch { /* ignore */ }
          finish('occupied')
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      req.on('error', (error) => {
        finish(error && error.code === 'ECONNREFUSED' ? 'free' : 'occupied')
      })
      req.end()
    } catch {
      finish('occupied')
    }
  })
}

/**
 * Resolve a Node executable for the local gateway.
 *
 * Order: explicit KEYPOOL_NODE_EXE override, standard Program Files locations,
 * PATH, then the current executable (Electron gets ELECTRON_RUN_AS_NODE=1).
 * The returned env is merged into the spawn request; it contains no secrets.
 *
 * @param {object} [options]
 * @returns {{exe: string, env?: Record<string,string>}}
 */
export function resolveNodeExecutable(options = {}) {
  const env = options.env ?? process.env
  const fileCheck = options.fileCheck ?? isRegularFile
  const execPath = options.execPath ?? process.execPath
  const candidates = []

  const override = env.KEYPOOL_NODE_EXE
  if (typeof override === 'string' && override.trim() !== '') {
    candidates.push(resolvePath(override.trim().replace(/^"(.*)"$/, '$1')))
  }

  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432']) {
    const root = env[key]
    if (typeof root === 'string' && root.trim() !== '') {
      candidates.push(resolvePath(root.trim().replace(/^"(.*)"$/, '$1'), 'nodejs', 'node.exe'))
    }
  }

  const pathValue = env.PATH ?? env.Path ?? ''
  for (const raw of String(pathValue).split(';')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1')
    if (dir !== '') candidates.push(resolvePath(dir, 'node.exe'))
  }

  for (const candidate of candidates) {
    if (fileCheck(candidate)) return { exe: candidate }
  }

  const base = basename(execPath).toLowerCase()
  if (base === 'node.exe' || base === 'node') return { exe: execPath }
  return { exe: execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
}

/**
 * Create the gateway lifecycle controller.
 *
 * The host plugin calls `start()` once and `dispose()` from its fiber cleanup;
 * tests inject fake subprocess/probe/scheduler/resolver seams.
 *
 * @param {object} [ctx] - DSH context (uses ctx.subprocess, ctx.logger, ctx.effect in apply()).
 * @param {object} [options] - injected seams; see the defaults below.
 * @returns {{start: () => Promise<void>, dispose: () => Promise<void>, getState: () => string}}
 */
export function createGatewayLifecycle(ctx, options = {}) {
  const port = Number.isInteger(options.port) ? options.port : DEFAULTS.port
  const projectRoot = options.projectRoot ?? defaultProjectRoot()
  const serverScript = options.serverScript ?? join(projectRoot, 'server.mjs')
  const subprocess = options.subprocess ?? ctx?.subprocess
  const scheduler = options.scheduler ?? realScheduler
  const logger = createLogger(ctx, options.logger)
  const fileCheck = options.fileCheck ?? isRegularFile
  const abort = new AbortController()
  const probe = options.probe ?? ((probeOptions = {}) => probeGatewayStatus({
    port,
    timeoutMs: options.probeTimeoutMs ?? DEFAULTS.probeTimeoutMs,
    signal: probeOptions.signal,
  }))
  const resolveNode = options.resolveNode ?? (() => resolveNodeExecutable({
    env: options.env,
    fileCheck,
    execPath: options.execPath,
  }))
  const resolveExecutable = options.resolveExecutable ?? (async (exe) => {
    const provider = subprocess ?? ctx?.subprocess
    if (provider && typeof provider.resolveExecutable === 'function') {
      return provider.resolveExecutable(exe)
    }
    return exe
  })

  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULTS.readyTimeoutMs
  const readyIntervalMs = options.readyIntervalMs ?? DEFAULTS.readyIntervalMs
  const foreignIntervalMs = options.foreignIntervalMs ?? DEFAULTS.foreignIntervalMs
  const retryBaseMs = options.retryBaseMs ?? DEFAULTS.retryBaseMs
  const retryMaxMs = options.retryMaxMs ?? DEFAULTS.retryMaxMs
  const graceMs = options.graceMs ?? DEFAULTS.graceMs
  const stdoutMaxBytes = options.stdoutMaxBytes ?? DEFAULTS.stdoutMaxBytes
  const stderrMaxBytes = options.stderrMaxBytes ?? DEFAULTS.stderrMaxBytes

  const timers = { retry: null, foreign: null, ready: null }
  let disposed = false
  let disposePromise = null
  let state = GATEWAY_STATES.idle
  let child = null
  let startPromise = null
  let retryDelay = retryBaseMs
  let readyStartedAt = 0
  let occupiedNotified = false
  let probeErrorNotified = false

  function log(level, message) {
    try { logger(level, message) } catch { /* logging never fails the lifecycle */ }
  }

  function clearTimer(name) {
    const id = timers[name]
    if (id === null || id === undefined) return
    timers[name] = null
    try { scheduler.clearTimeout(id) } catch { /* ignore */ }
  }

  function clearAllTimers() {
    clearTimer('retry')
    clearTimer('foreign')
    clearTimer('ready')
  }

  function armTimer(name, callback, delayMs) {
    if (disposed || timers[name] !== null) return
    try {
      const id = scheduler.setTimeout(() => {
        timers[name] = null
        if (disposed) return
        try {
          const result = callback()
          if (result && typeof result.then === 'function') result.catch((error) => log('warn', `timer failed: ${safeError(error)}`))
        } catch (error) {
          log('warn', `timer failed: ${safeError(error)}`)
        }
      }, delayMs)
      timers[name] = id
      if (id && typeof id.unref === 'function') id.unref()
    } catch (error) {
      log('warn', `cannot schedule timer: ${safeError(error)}`)
    }
  }

  async function safeProbe() {
    try {
      const result = await probe({ signal: abort.signal })
      probeErrorNotified = false
      if (result === 'keypool' || result === 'occupied' || result === 'free') return result
      if (!probeErrorNotified) {
        probeErrorNotified = true
        log('warn', `gateway probe returned an unknown result (${String(result)})`)
      }
      return 'occupied'
    } catch (error) {
      if (!probeErrorNotified) {
        probeErrorNotified = true
        log('warn', `gateway probe failed: ${safeError(error)}`)
      }
      return 'occupied'
    }
  }

  function scheduleRetry() {
    if (disposed || child !== null || timers.retry !== null) return
    const delay = Math.min(Math.max(retryDelay, retryBaseMs), retryMaxMs)
    retryDelay = Math.min(delay * 2, retryMaxMs)
    log('info', `gateway restart scheduled (${delay}ms)`)
    armTimer('retry', () => start(), delay)
  }

  function notifyOccupied() {
    if (occupiedNotified) return
    occupiedNotified = true
    log('warn', `gateway port ${port} is occupied by an unrecognized service; leaving it alone`)
  }

  function scheduleForeignProbe() {
    if (disposed || child !== null) return
    armTimer('foreign', () => probeForeign(), foreignIntervalMs)
  }

  async function probeForeign() {
    if (disposed || child !== null) return
    const result = await safeProbe()
    if (disposed || child !== null) return
    if (result === 'free') {
      retryDelay = retryBaseMs
      occupiedNotified = false
      void start()
      return
    }
    if (result === 'occupied') notifyOccupied()
    scheduleForeignProbe()
  }

  function scheduleReadyProbe() {
    if (disposed || child === null) return
    readyStartedAt = Date.now()
    armTimer('ready', () => readyTick(), readyIntervalMs)
  }

  async function readyTick() {
    if (disposed || child === null) return
    if (Date.now() - readyStartedAt >= readyTimeoutMs) {
      log('warn', 'gateway did not become ready before the readiness deadline; keeping the owned process')
      return
    }
    const result = await safeProbe()
    if (disposed || child === null) return
    if (result === 'keypool') {
      retryDelay = retryBaseMs
      log('info', 'gateway is ready')
      return
    }
    if (result === 'occupied') notifyOccupied()
    armTimer('ready', () => readyTick(), readyIntervalMs)
  }

  async function startOnce() {
    if (disposed || child !== null) return
    state = GATEWAY_STATES.probing
    const result = await safeProbe()
    if (disposed || child !== null) return
    if (result === 'keypool') {
      state = GATEWAY_STATES.foreign
      log('info', 'an existing keypool gateway is running; it is left unowned and unmanaged')
      scheduleForeignProbe()
      return
    }
    if (result === 'occupied') {
      state = GATEWAY_STATES.blocked
      notifyOccupied()
      scheduleForeignProbe()
      return
    }
    occupiedNotified = false
    await spawnOwned()
  }

  async function spawnOwned() {
    if (disposed || child !== null) return
    const provider = subprocess ?? ctx?.subprocess
    if (!provider || typeof provider.spawn !== 'function') {
      state = GATEWAY_STATES.idle
      log('error', 'ctx.subprocess is unavailable; the gateway lifecycle cannot start')
      scheduleRetry()
      return
    }
    if (!fileCheck(serverScript)) {
      state = GATEWAY_STATES.idle
      log('error', `gateway script not found: ${serverScript}`)
      scheduleRetry()
      return
    }

    state = GATEWAY_STATES.starting
    let node
    try {
      node = await resolveNode()
    } catch (error) {
      state = GATEWAY_STATES.idle
      log('warn', `cannot resolve the Node executable: ${safeError(error)}`)
      scheduleRetry()
      return
    }
    if (disposed) return
    if (!node || typeof node.exe !== 'string' || node.exe === '') {
      state = GATEWAY_STATES.idle
      log('warn', 'cannot resolve a usable Node executable')
      scheduleRetry()
      return
    }

    let executable = node.exe
    try {
      executable = await resolveExecutable(executable)
    } catch (error) {
      state = GATEWAY_STATES.idle
      log('warn', `the subprocess provider rejected the Node executable: ${safeError(error)}`)
      scheduleRetry()
      return
    }
    if (disposed) return
    if (typeof executable !== 'string' || executable === '') {
      state = GATEWAY_STATES.idle
      log('warn', 'the subprocess provider resolved no Node executable')
      scheduleRetry()
      return
    }

    const spawnEnv = { ...(node.env ?? {}) }
    if (typeof process.env.KEYPOOL_CONFIG === 'string' && process.env.KEYPOOL_CONFIG.trim() !== '') {
      spawnEnv.KEYPOOL_CONFIG = process.env.KEYPOOL_CONFIG
    }

    const spec = {
      argv: [executable, serverScript],
      cwd: projectRoot,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: stdoutMaxBytes },
        stderr: { maxBytes: stderrMaxBytes },
      },
      graceMs,
      ...(Object.keys(spawnEnv).length === 0 ? {} : { env: spawnEnv }),
    }

    let handle
    try {
      handle = await Promise.resolve(provider.spawn(spec))
    } catch (error) {
      state = GATEWAY_STATES.idle
      log('warn', `cannot start the gateway process: ${safeError(error)}`)
      scheduleRetry()
      return
    }

    // Covers a dispose that happened while an async resolver/spawn was pending.
    if (disposed) {
      safeTerminate(handle)
      return
    }

    if (!handle || typeof handle.terminate !== 'function' || !handle.done || typeof handle.done.then !== 'function') {
      state = GATEWAY_STATES.idle
      log('warn', 'the subprocess provider returned an invalid handle')
      safeTerminate(handle)
      scheduleRetry()
      return
    }

    child = handle
    state = GATEWAY_STATES.owned
    log('info', 'gateway process started')
    watchChild(handle)
    scheduleReadyProbe()
  }

  function watchChild(handle) {
    Promise.resolve(handle.done).then(
      (outcome) => onChildExit(handle, outcome, null),
      (error) => onChildExit(handle, null, error),
    ).catch((error) => log('warn', `gateway exit observation failed: ${safeError(error)}`))
  }

  function onChildExit(handle, outcome, error) {
    if (child !== handle) return
    child = null
    clearTimer('ready')
    if (disposed) return

    const code = outcome && typeof outcome.exitCode === 'number' ? outcome.exitCode : null
    const signal = outcome && typeof outcome.signal === 'string' ? outcome.signal : null
    if (error) {
      log('warn', `gateway process failed: ${safeError(error)}`)
    } else {
      log('warn', `gateway process exited (code=${String(code)}, signal=${String(signal)}); see keypool.log or run node server.mjs manually for diagnostics`)
    }
    state = GATEWAY_STATES.idle

    if (error === null && code === 0 && signal === null) {
      log('info', 'gateway exited normally; not restarting it')
      return
    }
    scheduleRetry()
  }

  function start() {
    if (disposed) return Promise.resolve()
    if (startPromise !== null) return startPromise
    if (child !== null) return Promise.resolve()
    clearTimer('retry')
    clearTimer('foreign')
    clearTimer('ready')
    startPromise = startOnce()
      .catch((error) => {
        log('warn', `gateway lifecycle start failed: ${safeError(error)}`)
        scheduleRetry()
      })
      .finally(() => { startPromise = null })
    return startPromise
  }

  function dispose() {
    if (disposePromise !== null) return disposePromise
    disposed = true
    state = GATEWAY_STATES.stopped
    clearAllTimers()
    try { abort.abort() } catch { /* ignore */ }
    const pending = startPromise
    disposePromise = (async () => {
      if (pending !== null) {
        try { await pending } catch { /* start() already catches */ }
      }
      const owned = child
      child = null
      safeTerminate(owned)
      log('info', 'gateway lifecycle disposed')
    })()
    return disposePromise
  }

  function getState() {
    return state
  }

  return { start, dispose, getState }
}

/** Host half mounted by the DSH profile row. */
export function apply(ctx, config) {
  if (!ctx || typeof ctx.effect !== 'function') {
    logToContext(ctx, 'error', 'keypool gateway lifecycle: ctx.effect is unavailable')
    return
  }

  const configuredPort = config && Number.isInteger(config.port) && config.port > 0 && config.port <= 65535
    ? config.port
    : undefined

  let controller
  try {
    controller = createGatewayLifecycle(ctx, {
      subprocess: ctx.subprocess,
      ...(configuredPort === undefined ? {} : { port: configuredPort }),
    })
  } catch (error) {
    logToContext(ctx, 'error', `keypool gateway lifecycle setup failed: ${safeError(error)}`)
    return
  }

  try {
    ctx.effect(() => {
      const started = controller.start()
      if (started && typeof started.catch === 'function') {
        started.catch((error) => logToContext(ctx, 'warn', `keypool gateway lifecycle start failed: ${safeError(error)}`))
      }
      return () => controller.dispose()
    })
  } catch (error) {
    logToContext(ctx, 'error', `keypool gateway lifecycle effect failed: ${safeError(error)}`)
    try {
      const disposed = controller.dispose()
      if (disposed && typeof disposed.catch === 'function') disposed.catch(() => {})
    } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const realScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (id) => clearTimeout(id),
}

function isRegularFile(candidate) {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function safeTerminate(handle) {
  if (!handle || typeof handle.terminate !== 'function') return
  try {
    const result = handle.terminate()
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch { /* provider termination is best effort here */ }
}

function safeError(error) {
  try {
    if (error === null || error === undefined) return 'unknown error'
    if (typeof error !== 'object') return String(error)
    const code = typeof error.code === 'string' ? error.code : ''
    const name = typeof error.name === 'string' ? error.name : 'Error'
    return code === '' ? name : `${name} (${code})`
  } catch {
    return 'unknown error'
  }
}

function createLogger(ctx, override) {
  if (typeof override === 'function') return override
  if (override && typeof override === 'object') {
    return (level, message) => {
      try { override[level]?.(message) } catch { /* ignore */ }
    }
  }
  let logger
  try {
    logger = typeof ctx?.logger === 'function' ? ctx.logger('keypool-gateway') : undefined
  } catch {
    logger = undefined
  }
  return (level, message) => {
    try { logger?.[level]?.(message) } catch { /* ignore */ }
  }
}

function logToContext(ctx, level, message) {
  try {
    const logger = typeof ctx?.logger === 'function' ? ctx.logger('keypool-gateway') : undefined
    logger?.[level]?.(message)
  } catch { /* ignore */ }
}