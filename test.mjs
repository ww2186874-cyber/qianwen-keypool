#!/usr/bin/env node
/**
 * keypool 网关自动化测试。
 *
 * 全部使用 node:test + 本地可编程 mock 上游，不访问真实网络。
 * 每个测试使用独立临时目录与临时端口，测试结束清理。
 *
 * 运行: node --test test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import {
  ConfigError,
  DSH_DESKTOP_ORIGIN,
  Gateway,
  Logger,
  READ_ONLY_DASHBOARD_PATH,
  SSEUsageParser,
  USAGE_HEATMAP_TIME_ZONE,
  USAGE_HEATMAP_WEEKS,
  USAGE_SPENDING_DAYS,
  USAGE_SPENDING_FUTURE_DAYS,
  USAGE_SPENDING_MODEL_LIMIT,
  USAGE_SPENDING_TIME_ZONE,
  USAGE_MODEL_DETAIL_DAYS,
  addSpendingModelCost,
  collectUsageHeatmapDays,
  collectUsageSpendingDays,
  collectUsageSpendingHours,
  computeCostCny,
  formatUtcDateKey,
  isDashboardReadableOrigin,
  isDesktopAccountManagementRequest,
  isDesktopReadOnlyDashboardRequest,
  isDesktopViewPreferencesRequest,
  isLoopbackHostHeader,
  isLoopbackOrigin,
  isOffPeakAt,
  logArchiveName,
  nextLogArchiveName,
  normalizeSpendingModelName,
  normalizeUsage,
  parseUtcDateKey,
  planLogRotation,
  priceRatesAt,
  pricingLocalHour,
  readViewPreferencesDocument,
  renameFileWithRetry,
  resolveViewPreferencesPath,
  shanghaiDateKey,
  shiftUtcDateKey,
  tierRatesForPromptTokens,
  usageHeatmapDateRange,
  usageSpendingDateRange,
  validateConfig,
  validateViewPreferencesDocument,
} from './server.mjs';

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.mjs');
const PROBE_PATH = '/compatible-mode/v1/chat/completions';
const MODEL = 'deepseek-v4.1-flash-1017';
// The default test price: flat (no off-peak window), so daily cost expectations
// are independent of the record timestamp while still using computeCostCny.
const MODEL_PRICE = {
  model: MODEL,
  inputCnyPerMillion: 2,
  outputCnyPerMillion: 3,
  cachedInputCnyPerMillion: 0.5,
};
const FIXED_IDS = ['account-a', 'account-b', 'account-c'];

const TEST_KEYS = [
  { id: 'account-a', name: '账号A', key: 'sk-test-account-a-SECRET-0001', enabled: true },
  { id: 'account-b', name: '账号B', key: 'sk-test-account-b-SECRET-0002', enabled: true },
  { id: 'account-c', name: '账号C', key: 'sk-test-account-c-SECRET-0003', enabled: false },
];
const FULL_TEST_KEYS = TEST_KEYS.map((entry) => entry.key);

function cloneKeys(overrides = {}) {
  return TEST_KEYS.map((entry) => ({ ...entry, ...(overrides[entry.id] || {}) }));
}

function makeConfig(upstream, overrides = {}) {
  return {
    upstream,
    port: 0,
    healthCheckIntervalMs: 0,
    maxAttempts: 3,
    requestBodyLimitBytes: 1024 * 1024,
    connectTimeoutMs: 3000,
    responseHeaderTimeoutMs: 3000,
    idleTimeoutMs: 3000,
    cooldownBaseMs: 120,
    cooldownMaxMs: 480,
    modelPrices: [MODEL_PRICE],
    keys: cloneKeys(),
    ...overrides,
  };
}

function usagePayload(promptTokens, completionTokens, cacheTokens = 0) {
  const payload = {
    model: MODEL,
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
  if (cacheTokens > 0) payload.usage.prompt_tokens_details = { cached_tokens: cacheTokens };
  return payload;
}

function jsonResponse(payload, status = 200, headers = {}) {
  return { type: 'json', status, payload, headers };
}

function authKeyFrom(record) {
  const value = record.headers.authorization || '';
  return value.replace(/^Bearer\s+/, '');
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

async function waitFor(predicate, { timeoutMs = 8000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await delay(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keypool-test-'));
  t.after(async () => {
    // Windows may still hold handles briefly after a killed child exits; retry.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* retry below */
      }
      if (!fs.existsSync(dir)) return;
      await delay(50);
    }
  });
  return dir;
}

function readLines(filePath) {
  try {
    return fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
  } catch {
    return [];
  }
}

async function waitForFileLines(filePath, count, label = 'ledger lines') {
  return waitFor(
    () => {
      const lines = readLines(filePath);
      return lines.length >= count ? lines : null;
    },
    { label: `${label} (${filePath})` },
  );
}

async function getFreeClosedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// ---------------------------------------------------------------------------
// HTTP client helpers
// ---------------------------------------------------------------------------

function request(port, { method = 'GET', path: requestPath = '/', headers = {}, body, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const payload = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: payload,
            text: payload.toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('client timeout')));
    req.on('error', reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

/**
 * Request that tolerates truncated / destroyed responses and exposes partial
 * bytes and the terminal error. Also returns the ClientRequest for abort tests.
 */
function openRequest(port, { method = 'POST', path: requestPath = '/', headers = {}, body } = {}) {
  const state = { status: null, headers: null, chunks: [], error: null, req: null };
  const promise = new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(state);
    };
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers, agent: false },
      (res) => {
        state.status = res.statusCode;
        state.headers = res.headers;
        res.on('data', (chunk) => state.chunks.push(chunk));
        res.on('end', () => {
          if (res.complete === false && !state.error) state.error = new Error('response incomplete');
          finish();
        });
        res.on('error', (err) => {
          if (!state.error) state.error = err;
          finish();
        });
        res.on('close', () => {
          if (res.complete === false) {
            if (!state.error) state.error = new Error('response closed before end');
            finish();
          }
        });
      },
    );
    state.req = req;
    req.on('error', (err) => {
      if (!state.error) state.error = err;
      finish();
    });
    if (body !== undefined) req.end(body);
    else req.end();
  });
  return { state, promise };
}

function jsonRequestOptions(payload, extraHeaders = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return {
    method: 'POST',
    path: '/v1/chat/completions',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      ...extraHeaders,
    },
    body,
  };
}

function calibrationParam(id, iso) {
  return `calibration=${encodeURIComponent(`${id},${iso}`)}`;
}

function adminHeaders(extra = {}) {
  return { 'x-keypool-admin': '1', ...extra };
}

// ---------------------------------------------------------------------------
// Persistent account-management helpers
// ---------------------------------------------------------------------------

function managementOptions(method, payload, extraHeaders = {}) {
  const headers = { ...adminHeaders(), accept: 'application/json', ...extraHeaders };
  if (payload === undefined) return { method, headers };
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return {
    method,
    headers: {
      ...headers,
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
    },
    body,
  };
}

function managementCall(gateway, method, requestPath, payload, extraHeaders = {}) {
  return request(gateway.port, { ...managementOptions(method, payload, extraHeaders), path: requestPath });
}

function readGatewayConfig(gateway) {
  return JSON.parse(fs.readFileSync(gateway.configPath, 'utf8'));
}

function readGatewayConfigText(gateway) {
  return fs.readFileSync(gateway.configPath, 'utf8');
}

/** Restart a spawned gateway from its persisted config and return the new one. */
async function restartGateway(t, gateway) {
  const persisted = readGatewayConfig(gateway);
  await gateway.stop();
  return startGateway(t, persisted, { dir: gateway.dir });
}

async function getDashboardAccounts(gateway, search = '') {
  const response = await getDashboard(gateway, search);
  assert.equal(response.status, 200, response.text);
  return JSON.parse(response.text).accounts;
}

function leftoverTempFiles(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
}

/**
 * In-process gateway backed by a temp config file, for tests that must inject
 * failures into the config-write path (spawned gateways cannot be monkeypatched).
 */
async function startInProcessGateway(t, config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keypool-inproc-'));
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    // Let the best-effort icacls child's exit callback finish logging first.
    await delay(300);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { gateway, dir, configPath, port: gateway.server.address().port };
}

/**
 * Replace the next atomic config write with a manually controlled promise, so a
 * test can interleave a 402 auto-archive (or another mutation) while the write
 * is pending and only then decide whether that write fails. Subsequent writes
 * go through the real implementation again. The 8s safety timer keeps a failing
 * test from hanging the suite forever.
 */
function blockNextConfigWrite(t, gateway) {
  const originalWrite = gateway._writeConfigAtomically.bind(gateway);
  const state = { release: null };
  let blockedOnce = false;
  gateway._writeConfigAtomically = () => {
    if (blockedOnce) return originalWrite();
    blockedOnce = true;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.release = null;
        reject(Object.assign(new Error('blocked config write timed out'), { code: 'EPERM' }));
      }, 8000);
      state.release = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  };
  const restore = () => {
    gateway._writeConfigAtomically = originalWrite;
  };
  t.after(() => {
    restore();
    if (state.release) {
      // Unblock the pending write so shutdown cannot wait forever.
      state.release.reject(Object.assign(new Error('test cleanup'), { code: 'EPERM' }));
      state.release = null;
    }
  });
  return {
    async waitForBlock() {
      await waitFor(() => state.release !== null, { label: 'blocked config write' });
    },
    fail(code = 'EPERM') {
      const release = state.release;
      state.release = null;
      restore();
      const error = new Error('injected config write failure');
      error.code = code;
      release.reject(error);
    },
    restore,
  };
}

// ---------------------------------------------------------------------------
// Mock upstream
// ---------------------------------------------------------------------------

class MockUpstream {
  constructor() {
    this.requests = [];
    this.probeRequests = [];
    this.behaviors = [];
    this.probeBehavior = null;
    this.manual = [];
    this.pending = [];
    this.sockets = new Set();
    this.server = http.createServer((req, res) => this._handle(req, res));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.url = null;
  }

  async start() {
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.url = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  queue(...items) {
    this.behaviors.push(...items);
  }

  _handle(req, res) {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const record = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body: Buffer.concat(chunks),
        aborted: false,
        completed: false,
      };
      req.on('close', () => {
        if (!record.completed) record.aborted = true;
      });
      res.on('finish', () => {
        record.completed = true;
      });
      if (req.url === PROBE_PATH) {
        this.probeRequests.push(record);
        this._apply(this.probeBehavior || jsonResponse({ choices: [] }), record, req, res, 0);
        return;
      }
      this.requests.push(record);
      this._apply(this.behaviors.shift(), record, req, res, 0);
    });
  }

  _apply(behavior, record, req, res, depth) {
    if (!behavior) {
      this._json(res, 200, usagePayload(1, 1));
      return;
    }
    const type = behavior.type || 'json';
    switch (type) {
      case 'json':
        this._json(res, behavior.status ?? 200, behavior.payload ?? usagePayload(1, 1), behavior.headers || {});
        break;
      case 'raw':
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(behavior.status ?? 200, { ...(behavior.headers || {}) });
        res.end(behavior.body ?? '');
        break;
      case 'destroy':
        try {
          req.socket.destroy();
        } catch {
          /* ignore */
        }
        break;
      case 'headers-then-destroy':
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(behavior.status ?? 200, {
          'content-type': 'text/event-stream',
          ...(behavior.headers || {}),
        });
        res.flushHeaders();
        setImmediate(() => {
          try {
            req.socket.destroy();
          } catch {
            /* ignore */
          }
        });
        break;
      case 'stall':
        this.pending.push({ req, res, record });
        break;
      case 'manual':
        this.manual.push({ req, res, record });
        break;
      case 'hold-headers':
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(behavior.status ?? 200, {
          'content-type': behavior.contentType || 'text/event-stream',
          ...(behavior.headers || {}),
        });
        res.flushHeaders();
        this.pending.push({ req, res, record });
        break;
      case 'hold-first-chunk':
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(behavior.status ?? 200, {
          'content-type': 'text/event-stream',
          ...(behavior.headers || {}),
        });
        res.flushHeaders();
        res.write(behavior.chunk);
        this.pending.push({ req, res, record });
        break;
      case 'sse': {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(behavior.status ?? 200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          ...(behavior.headers || {}),
        });
        res.flushHeaders();
        this.pending.push({ req, res, record });
        const chunks = behavior.chunks || [];
        let index = 0;
        const writeNext = () => {
          if (res.writableEnded || res.destroyed) return;
          if (index >= chunks.length) {
            if (behavior.holdAfterChunks) {
              this.pending.push({ req, res, record });
              return;
            }
            if (behavior.destroyAtEnd) {
              try {
                req.socket.destroy();
              } catch {
                /* ignore */
              }
            } else {
              res.end();
            }
            return;
          }
          const chunk = chunks[index];
          index += 1;
          res.write(chunk, () => {
            if (behavior.destroyAfterCount === index) {
              try {
                req.socket.destroy();
              } catch {
                /* ignore */
              }
              return;
            }
            if (behavior.delayMs) setTimeout(writeNext, behavior.delayMs);
            else setImmediate(writeNext);
          });
        };
        writeNext();
        break;
      }
      case 'delay-then':
        setTimeout(() => {
          if (depth < 5 && !res.writableEnded && !res.destroyed) {
            this._apply(behavior.next, record, req, res, depth + 1);
          }
        }, behavior.ms || 50);
        break;
      case 'function':
        behavior.handler(record, res, req);
        break;
      default:
        throw new Error(`unknown mock behavior type: ${type}`);
    }
  }

  _json(res, status, payload, headers = {}) {
    if (res.writableEnded || res.destroyed) return;
    const body = Buffer.from(JSON.stringify(payload));
    res.writeHead(status, {
      'content-type': 'application/json',
      ...headers,
      'content-length': String(body.length),
    });
    res.end(body);
  }

  async close() {
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    await new Promise((resolve) => this.server.close(resolve));
  }
}

async function startMock(t) {
  const mock = await new MockUpstream().start();
  t.after(async () => {
    await mock.close();
  });
  return mock;
}

function respondManual(entry, payload = usagePayload(1, 1), status = 200, headers = {}) {
  if (entry.res.writableEnded || entry.res.destroyed) return;
  entry.res.writeHead(status, {
    'content-type': 'application/json',
    ...headers,
  });
  entry.res.end(JSON.stringify(payload));
}

// ---------------------------------------------------------------------------
// Spawned gateway process helper
// ---------------------------------------------------------------------------

async function startGateway(t, config, options = {}) {
  const dir = options.dir || makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  if (options.usageLines) {
    fs.writeFileSync(
      path.join(dir, 'usage.jsonl'),
      `${options.usageLines
        .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
        .join('\n')}\n`,
      'utf8',
    );
  }
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, KEYPOOL_CONFIG: configPath },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const state = { stdout: '', stderr: '', exited: false, exit: null };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    state.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    state.stderr += chunk;
  });
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      state.exited = true;
      state.exit = { code, signal };
      resolve(state.exit);
    });
  });

  const deadline = Date.now() + 15000;
  let match = null;
  while (Date.now() < deadline) {
    match = /listening: http:\/\/127\.0\.0\.1:(\d+)/.exec(state.stdout);
    if (match) break;
    if (state.exited) break;
    await delay(20);
  }
  if (!match) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    throw new Error(`gateway did not start; stdout=${state.stdout} stderr=${state.stderr}`);
  }

  const gateway = {
    dir,
    configPath,
    config,
    child,
    state,
    exitPromise,
    port: Number(match[1]),
    logPath: path.join(dir, 'keypool.log'),
    usagePath: path.join(dir, 'usage.jsonl'),
    async stop() {
      if (state.exited) return state.exit;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      const exit = await Promise.race([exitPromise, delay(5000).then(() => ({ timeout: true }))]);
      if (exit.timeout) throw new Error('gateway child did not exit');
      return exit;
    },
  };
  t.after(async () => {
    try {
      await gateway.stop();
    } catch {
      /* ignore */
    }
  });
  return gateway;
}

async function getStatus(gateway) {
  const response = await request(gateway.port, { path: '/admin/status' });
  assert.equal(response.status, 200, `status endpoint failed: ${response.text}`);
  return JSON.parse(response.text);
}

function statusEntry(status, id) {
  const entry = status.keys.find((key) => key.id === id);
  assert.ok(entry, `status is missing key ${id}`);
  return entry;
}

async function getDashboard(gateway, search = '') {
  const response = await request(gateway.port, {
    path: `/api/admin/dashboard${search}`,
    headers: { accept: 'application/json' },
  });
  return response;
}

// ---------------------------------------------------------------------------
// 1. configuration validation
// ---------------------------------------------------------------------------

test('configuration is validated strictly and startup fails non-zero', async (t) => {
  // Prices deliberately omit cachedInputCnyPerMillion so this block also proves
  // the old config shape still validates.
  const base = {
    upstream: 'http://127.0.0.1:1',
    port: 0,
    healthCheckIntervalMs: 0,
    maxAttempts: 3,
    requestBodyLimitBytes: 1024,
    connectTimeoutMs: 1000,
    responseHeaderTimeoutMs: 1000,
    idleTimeoutMs: 1000,
    cooldownBaseMs: 100,
    cooldownMaxMs: 200,
    modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3 }],
    keys: cloneKeys(),
  };
  const cases = [
    { name: 'missing config file', write: false },
    { name: 'invalid JSON', text: '{ this is not json' },
    { name: 'top level array', text: '[]' },
    { name: 'invalid port type', config: { ...base, port: '8788' } },
    { name: 'port out of range', config: { ...base, port: 70000 } },
    { name: 'non-loopback plain HTTP upstream', config: { ...base, upstream: 'http://api.example.com' } },
    { name: 'upstream with a path', config: { ...base, upstream: 'https://api.example.com/v1' } },
    { name: 'unknown top-level field', config: { ...base, extraSetting: true } },
    // An empty pool is legal (deleting the last account leaves one); only a
    // missing or non-array `keys` is a fatal configuration error.
    { name: 'keys is not an array', config: { ...base, keys: 'nope' } },
    { name: 'duplicate key id', config: { ...base, keys: [...cloneKeys(), { ...cloneKeys()[0], name: '重复' }] } },
    { name: 'duplicate key name', config: { ...base, keys: [...cloneKeys(), { ...cloneKeys()[1], id: 'another-id' }] } },
    { name: 'uppercase key id', config: { ...base, keys: [{ ...cloneKeys()[0], id: 'Account-A' }] } },
    { name: 'missing enabled flag', config: { ...base, keys: [{ id: 'account-a', name: '账号A', key: 'sk-x' }] } },
    { name: 'negative price', config: { ...base, modelPrices: [{ model: MODEL, inputCnyPerMillion: -1, outputCnyPerMillion: 3 }] } },
    {
      name: 'negative cached input price',
      config: {
        ...base,
        modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: -0.01 }],
      },
    },
    {
      name: 'non-numeric cached input price',
      config: {
        ...base,
        modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: '0.5' }],
      },
    },
    {
      name: 'null cached input price',
      config: {
        ...base,
        modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: null }],
      },
    },
    {
      name: 'unknown price field is still rejected',
      config: {
        ...base,
        modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedOutputCnyPerMillion: 1 }],
      },
    },
    {
      name: 'offPeak must be an object',
      config: {
        ...base,
        modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, offPeak: 'night' }],
      },
    },
    {
      name: 'offPeak rejects unknown fields',
      config: {
        ...base,
        modelPrices: [{
          model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
          offPeak: {
            startHour: 22, endHour: 8, inputCnyPerMillion: 1, outputCnyPerMillion: 1,
            cachedInputCnyPerMillion: 0.02, extra: 1,
          },
        }],
      },
    },
    {
      name: 'offPeak requires all three prices',
      config: {
        ...base,
        modelPrices: [{
          model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
          offPeak: { startHour: 22, endHour: 8, inputCnyPerMillion: 1, outputCnyPerMillion: 1 },
        }],
      },
    },
    {
      name: 'offPeak hour out of range',
      config: {
        ...base,
        modelPrices: [{
          model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
          offPeak: { startHour: 24, endHour: 8, inputCnyPerMillion: 1, outputCnyPerMillion: 1, cachedInputCnyPerMillion: 0.02 },
        }],
      },
    },
    {
      name: 'offPeak empty window',
      config: {
        ...base,
        modelPrices: [{
          model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
          offPeak: { startHour: 8, endHour: 8, inputCnyPerMillion: 1, outputCnyPerMillion: 1, cachedInputCnyPerMillion: 0.02 },
        }],
      },
    },
    {
      name: 'offPeak negative price',
      config: {
        ...base,
        modelPrices: [{
          model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
          offPeak: { startHour: 22, endHour: 8, inputCnyPerMillion: -1, outputCnyPerMillion: 1, cachedInputCnyPerMillion: 0.02 },
        }],
      },
    },
    {
      name: 'offPeak invalid time zone',
      config: {
        ...base,
        modelPrices: [{
          model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
          offPeak: {
            startHour: 22, endHour: 8, timeZone: 'Mars/Olympus',
            inputCnyPerMillion: 1, outputCnyPerMillion: 1, cachedInputCnyPerMillion: 0.02,
          },
        }],
      },
    },
    {
      name: 'duplicate price model',
      config: {
        ...base,
        modelPrices: [
          { model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3 },
          { model: MODEL, inputCnyPerMillion: 1, outputCnyPerMillion: 1 },
        ],
      },
    },
    { name: 'invalid maxAttempts', config: { ...base, maxAttempts: 0 } },
    { name: 'invalid cooldown range', config: { ...base, cooldownBaseMs: 500, cooldownMaxMs: 100 } },
    { name: 'UTF-8 BOM config', text: `\uFEFF${JSON.stringify(base)}` },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keypool-config-'));
      try {
        const configPath = path.join(dir, 'keys.json');
        if (testCase.write !== false) {
          const text = testCase.text !== undefined ? testCase.text : JSON.stringify(testCase.config);
          fs.writeFileSync(configPath, text, 'utf8');
        }
        const result = spawnSync(process.execPath, [SERVER_PATH], {
          env: { ...process.env, KEYPOOL_CONFIG: configPath },
          encoding: 'utf8',
          timeout: 15000,
          windowsHide: true,
        });
        assert.notEqual(result.status, 0, `expected failure, got exit ${result.status}`);
        assert.match(result.stderr || '', /\[keypool\] fatal:/);
        assert.doesNotMatch(result.stdout || '', /listening:/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  await t.test('cachedInputCnyPerMillion is optional and falls back to the input price', () => {
    const legacy = validateConfig({
      ...base,
      modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3 }],
    });
    assert.deepEqual(legacy.modelPrices[0], {
      model: MODEL,
      inputCnyPerMillion: 2,
      outputCnyPerMillion: 3,
      cachedInputCnyPerMillion: 2,
    });
    assert.equal(legacy.priceByModel.get(MODEL).cachedInputCnyPerMillion, 2, 'missing cache price falls back to input');

    const explicit = validateConfig({
      ...base,
      modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: 0 }],
    });
    assert.equal(explicit.modelPrices[0].cachedInputCnyPerMillion, 0, 'an explicit zero cache price is kept');
    assert.equal(explicit.priceByModel.get(MODEL).cachedInputCnyPerMillion, 0);

    // Only the cache price field was added; the other price rules stay strict.
    assert.throws(
      () => validateConfig({ ...base, modelPrices: [{ model: '', inputCnyPerMillion: 2, outputCnyPerMillion: 3 }] }),
      /model must be a non-empty string/,
    );
    assert.throws(
      () =>
        validateConfig({
          ...base,
          modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: Infinity }],
        }),
      /cachedInputCnyPerMillion must be a non-negative number/,
    );
  });

  await t.test('offPeak time-of-day prices are optional and default to Asia/Shanghai', () => {
    const flat = validateConfig({ ...base, modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3 }] });
    assert.equal('offPeak' in flat.modelPrices[0], false, 'absent offPeak keeps the flat price shape');
    const timed = validateConfig({
      ...base,
      modelPrices: [{
        model: MODEL,
        inputCnyPerMillion: 2,
        outputCnyPerMillion: 8,
        cachedInputCnyPerMillion: 0.04,
        offPeak: {
          startHour: 22,
          endHour: 8,
          inputCnyPerMillion: 1,
          outputCnyPerMillion: 4,
          cachedInputCnyPerMillion: 0.02,
        },
      }],
    });
    assert.deepEqual(timed.modelPrices[0], {
      model: MODEL,
      inputCnyPerMillion: 2,
      outputCnyPerMillion: 8,
      cachedInputCnyPerMillion: 0.04,
      offPeak: {
        startHour: 22,
        endHour: 8,
        timeZone: 'Asia/Shanghai',
        inputCnyPerMillion: 1,
        outputCnyPerMillion: 4,
        cachedInputCnyPerMillion: 0.02,
      },
    });
    assert.deepEqual(timed.priceByModel.get(MODEL).offPeak, timed.modelPrices[0].offPeak);

    const explicitZone = validateConfig({
      ...base,
      modelPrices: [{
        model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3,
        offPeak: {
          startHour: 1, endHour: 5, timeZone: 'UTC',
          inputCnyPerMillion: 1, outputCnyPerMillion: 1, cachedInputCnyPerMillion: 0.02,
        },
      }],
    });
    assert.equal(explicitZone.priceByModel.get(MODEL).offPeak.timeZone, 'UTC');
  });
});

// ---------------------------------------------------------------------------
// 2. loopback listen + port conflict + banner
// ---------------------------------------------------------------------------

test('gateway listens on loopback, rejects a port conflict and prints a sanitized banner', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config);
  assert.match(gateway.state.stdout, /listening: http:\/\/127\.0\.0\.1:\d+/);
  const statusResponse = await request(gateway.port, { path: '/admin/status' });
  assert.equal(statusResponse.status, 200);

  for (const fullKey of FULL_TEST_KEYS) {
    assert.ok(!gateway.state.stdout.includes(fullKey), 'banner must not contain a full key');
  }
  assert.ok(!gateway.state.stdout.includes('sk-test-'), 'banner must not contain key material');

  const conflictDir = makeTempDir(t);
  const conflictConfig = makeConfig(mock.url, { port: gateway.port });
  const conflictPath = path.join(conflictDir, 'keys.json');
  fs.writeFileSync(conflictPath, JSON.stringify(conflictConfig), 'utf8');
  const conflict = spawnSync(process.execPath, [SERVER_PATH], {
    env: { ...process.env, KEYPOOL_CONFIG: conflictPath },
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.notEqual(conflict.status, 0, 'port conflict must exit non-zero');
  assert.match(conflict.stderr || '', /\[keypool\] fatal: cannot listen/);
  assert.doesNotMatch(conflict.stderr || '', /sk-test-/);
});

// ---------------------------------------------------------------------------
// 3. transparent proxy: method / raw path / query / body / headers
// ---------------------------------------------------------------------------

test('proxy forwards method, raw path, query and body and rewrites hop-by-hop/auth headers', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const body = JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'hello' }] });
  const upstreamPayload = { id: 'cmpl-test', choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } };
  mock.queue({
    type: 'json',
    status: 200,
    payload: upstreamPayload,
    headers: {
      'x-upstream-header': 'kept',
      'x-resp-hop': 'should-be-filtered',
      connection: 'x-resp-hop',
    },
  });

  const response = await request(gateway.port, {
    method: 'PATCH',
    path: '/v1/chat/completions?foo=bar&encoded=a%20b',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      authorization: 'Bearer client-supplied-secret',
      connection: 'x-remove-me, keep-alive',
      'x-remove-me': 'drop-this',
      'keep-alive': 'timeout=5',
      'proxy-authorization': 'Basic Zm9vOmJhcg==',
      te: 'trailers',
      'x-end-to-end': 'kept',
      accept: 'application/json',
      'accept-encoding': 'gzip, deflate, br',
    },
    body,
  });

  assert.equal(response.status, 200);
  assert.equal(response.text, JSON.stringify(upstreamPayload));
  assert.equal(response.headers['x-upstream-header'], 'kept');
  assert.equal(response.headers['x-resp-hop'], undefined, 'connection-named response header must be filtered');
  assert.equal(Number(response.headers['content-length']), Buffer.byteLength(JSON.stringify(upstreamPayload)));
  assert.deepEqual(JSON.parse(response.text), upstreamPayload);

  assert.equal(mock.requests.length, 1, 'non-admin request must reach upstream exactly once');
  const forwarded = mock.requests[0];
  assert.equal(forwarded.method, 'PATCH');
  assert.equal(forwarded.url, '/v1/chat/completions?foo=bar&encoded=a%20b');
  assert.equal(forwarded.headers.host, `127.0.0.1:${mock.server.address().port}`);
  assert.equal(forwarded.headers.authorization, `Bearer ${TEST_KEYS[0].key}`);
  assert.equal(forwarded.headers['accept-encoding'], 'identity');
  assert.equal(forwarded.headers['x-end-to-end'], 'kept');
  assert.equal(forwarded.headers.accept, 'application/json');
  assert.equal(forwarded.headers['x-remove-me'], undefined, 'Connection-named request header must be filtered');
  assert.equal(forwarded.headers['proxy-authorization'], undefined, 'proxy-authorization must be filtered');
  assert.equal(forwarded.headers.te, undefined, 'TE must be filtered');
  assert.equal(forwarded.headers['keep-alive'], undefined, 'keep-alive must be filtered');
  assert.equal(Number(forwarded.headers['content-length']), Buffer.byteLength(body));
  assert.equal(forwarded.body.toString('utf8'), body);
});

// ---------------------------------------------------------------------------
// 4. request body replay on retry
// ---------------------------------------------------------------------------

test('request body is replayed byte-identically on the second attempt', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url, { maxAttempts: 2, requestBodyLimitBytes: 1024 * 1024 });
  const gateway = await startGateway(t, config);
  mock.queue(
    jsonResponse({ error: { message: 'upstream boom' } }, 500),
    jsonResponse(usagePayload(4, 6)),
  );
  const body = JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: '重试也要完整' }], extra: 'x'.repeat(2048) });

  const response = await request(gateway.port, {
    method: 'POST',
    path: '/v1/chat/completions',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
    body,
  });
  assert.equal(response.status, 200);
  assert.equal(mock.requests.length, 2);
  for (const forwarded of mock.requests) {
    assert.equal(forwarded.body.toString('utf8'), body);
    assert.equal(Number(forwarded.headers['content-length']), Buffer.byteLength(body));
  }
  assert.notEqual(authKeyFrom(mock.requests[0]), authKeyFrom(mock.requests[1]), 'retry must use a different key');

  const status = await getStatus(gateway);
  assert.equal(statusEntry(status, TEST_KEYS[0].id).inFlight, 0);
  assert.equal(statusEntry(status, TEST_KEYS[0].id).cooldownUntil, null, '5xx must not cool a key');
  assert.equal(statusEntry(status, TEST_KEYS[1].id).inFlight, 0);
});

// ---------------------------------------------------------------------------
// 5. auth / cooldown / retry state machine
// ---------------------------------------------------------------------------

test('401 cools the key, adds an auth strike and retries another key', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url, { maxAttempts: 3 });
  const gateway = await startGateway(t, config);
  mock.queue(
    jsonResponse({ error: { message: 'invalid api key' } }, 401),
    jsonResponse(usagePayload(10, 5)),
  );

  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 200);
  assert.equal(mock.requests.length, 2);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);

  const status = await getStatus(gateway);
  const first = statusEntry(status, TEST_KEYS[0].id);
  assert.equal(first.state, 'cooldown');
  assert.equal(first.consecutiveAuthFailures, 1);
  assert.equal(first.backoffLevel, 1);
  assert.equal(first.fails, 1);
  assert.equal(first.inFlight, 0);
  assert.ok(Date.parse(first.cooldownUntil) > Date.now());
  assert.equal(statusEntry(status, TEST_KEYS[1].id).state, 'healthy');

  const dashboard = await getDashboard(gateway);
  assert.equal(dashboard.status, 200);
  const accounts = JSON.parse(dashboard.text).accounts;
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).status, 'cooldown');

  const lines = await waitForFileLines(gateway.usagePath, 2);
  const records = lines.map((line) => JSON.parse(line));
  assert.deepEqual(records.map((record) => record.status), [401, 200]);
  assert.equal(records[0].outcome, 'error');
  assert.equal(records[1].outcome, 'success');
  assert.equal(records[1].promptTokens, 10);
  assert.equal(records[1].totalTokens, 15);
  for (const record of records) {
    assert.ok(!FULL_TEST_KEYS.includes(record.key), 'ledger key field must be the account name');
  }
});

test('402 archives the account immediately, persists it and switches to the next account', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  mock.queue(
    jsonResponse(usagePayload(10, 5)),
    jsonResponse({ error: { message: 'payment required' } }, 402),
    jsonResponse(usagePayload(1, 1)),
  );

  // A successful request first, so the archived account also has a ledger row.
  const first = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(first.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);

  const second = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(second.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[0].key, 'priority account is attempted first');
  assert.equal(authKeyFrom(mock.requests[2]), TEST_KEYS[1].key, '402 must switch to the next account');

  const dashboard = await getDashboard(gateway);
  assert.equal(dashboard.status, 200);
  const accounts = JSON.parse(dashboard.text).accounts;
  const archived = accounts.find((account) => account.id === TEST_KEYS[0].id);
  assert.equal(archived.archived, true, 'a single 402 must archive immediately (no 3-strike wait)');
  assert.equal(archived.archiveReason, 'exhausted');
  assert.ok(Number.isFinite(Date.parse(archived.archivedAt)), 'archivedAt must be a valid ISO timestamp');
  assert.equal(archived.enabled, false);
  assert.equal(archived.status, 'disabled');
  assert.equal(archived.active, false);
  assert.equal(archived.preferred, false);
  assert.deepEqual(
    accounts.map((account) => account.id),
    [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id],
    'archived accounts move to the end of the dashboard order',
  );
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).active, true);
  // Only one account is selectable after the archive, so there is no 优先.
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).preferred, false);
  assert.equal(accounts.filter((account) => account.active).length, 1);
  assert.equal(accounts.filter((account) => account.preferred).length, 0);
  const accountAUsage = archived.usage;
  assert.equal(accountAUsage[0].totalInputTokens, 10, 'archived accounts keep their ledger aggregates');
  assert.equal(accountAUsage[0].totalOutputTokens, 5);

  const status = await getStatus(gateway);
  assert.equal(statusEntry(status, TEST_KEYS[0].id).state, 'disabled');

  // Persisted without deleting the account or its key.
  const persisted = await waitFor(
    () => {
      try {
        const config = JSON.parse(fs.readFileSync(gateway.configPath, 'utf8'));
        const entry = config.keys.find((candidate) => candidate.id === TEST_KEYS[0].id);
        return entry && entry.archived === true ? config : null;
      } catch {
        return null;
      }
    },
    { label: 'persisted 402 archive' },
  );
  assert.deepEqual(persisted.keys.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  assert.equal(persisted.keys[2].archiveReason, 'exhausted');
  assert.ok(Number.isFinite(Date.parse(persisted.keys[2].archivedAt)));
  assert.equal(persisted.keys[2].key, TEST_KEYS[0].key, 'the archived account key is retained in the config');
  assert.equal(persisted.keys.length, 3, 'archiving must not delete the account');

  // Next request goes straight to the second account, then a restart keeps it archived.
  mock.queue(jsonResponse(usagePayload(2, 2)));
  const third = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(third.status, 200);
  assert.equal(authKeyFrom(mock.requests[3]), TEST_KEYS[1].key);

  const archiveLog = await waitFor(
    () => {
      try {
        const text = fs.readFileSync(gateway.logPath, 'utf8');
        return text.includes('account archived:') ? text : null;
      } catch {
        return null;
      }
    },
    { label: 'archive log line' },
  );
  for (const fullKey of FULL_TEST_KEYS) {
    assert.ok(!archiveLog.includes(fullKey), 'archive logs must not contain a full key');
  }

  const restarted = await restartGateway(t, gateway);
  const restartedAccounts = await getDashboardAccounts(restarted);
  assert.deepEqual(restartedAccounts.map((account) => account.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  const restartedArchived = restartedAccounts.find((account) => account.id === TEST_KEYS[0].id);
  assert.equal(restartedArchived.archived, true);
  assert.equal(restartedArchived.archiveReason, 'exhausted');
  assert.deepEqual(restartedArchived.usage, accountAUsage, 'ledger replay must still aggregate archived accounts');

  mock.queue(jsonResponse(usagePayload(3, 3)));
  const afterRestart = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(afterRestart.status, 200);
  assert.equal(authKeyFrom(mock.requests[4]), TEST_KEYS[1].key, 'archived accounts must never be selected after restart');
});

test('three consecutive auth failures disable a key and enable clears runtime state', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url, {
    maxAttempts: 1,
    cooldownBaseMs: 80,
    cooldownMaxMs: 160,
    keys: [cloneKeys()[0]],
  });
  const gateway = await startGateway(t, config);
  const authFailurePayloads = [
    { error: { message: 'first' } },
    { error: { message: 'second' } },
    { error: { message: 'third' } },
  ];
  mock.queue(
    jsonResponse(authFailurePayloads[0], 401),
    jsonResponse(authFailurePayloads[1], 401),
    jsonResponse(authFailurePayloads[2], 401),
    jsonResponse(usagePayload(2, 2)),
  );

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 401, `attempt ${attempt} should forward the final HTTP error`);
    assert.equal(response.text, JSON.stringify(authFailurePayloads[attempt - 1]), 'final 401 body must be verbatim');
    if (attempt < 3) {
      await waitFor(
        async () => statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state !== 'cooldown',
        { label: `cooldown expiry before attempt ${attempt + 1}` },
      );
    }
  }

  let status = await getStatus(gateway);
  let entry = statusEntry(status, TEST_KEYS[0].id);
  assert.equal(entry.state, 'disabled');
  assert.equal(entry.enabled, false);
  assert.equal(entry.consecutiveAuthFailures, 3);
  assert.equal(entry.inFlight, 0);

  const encodedName = encodeURIComponent(TEST_KEYS[0].name);
  const enableResponse = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodedName}/enable`,
    headers: adminHeaders(),
  });
  assert.equal(enableResponse.status, 200);
  assert.deepEqual(JSON.parse(enableResponse.text), { ok: true, name: TEST_KEYS[0].name, state: 'healthy' });
  assert.ok(!enableResponse.text.includes(TEST_KEYS[0].key));

  status = await getStatus(gateway);
  entry = statusEntry(status, TEST_KEYS[0].id);
  assert.equal(entry.state, 'healthy');
  assert.equal(entry.enabled, true);
  assert.equal(entry.consecutiveAuthFailures, 0);
  assert.equal(entry.backoffLevel, 0);
  assert.equal(entry.cooldownUntil, null);
  assert.equal(entry.fails, 3, 'fails must not be reset by enable');

  const recovered = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(recovered.status, 200);
});

test('403 and 429 cool keys without auth strikes; 403 cools without permanent disable', async (t) => {
  const mock = await startMock(t);
  const cooldownConfig = (extra = {}) => makeConfig(mock.url, { maxAttempts: 2, cooldownBaseMs: 60, cooldownMaxMs: 120, ...extra });

  await t.test('403 cooldown and retry', async () => {
    const gateway = await startGateway(t, cooldownConfig());
    mock.queue(jsonResponse({ error: { message: 'forbidden' } }, 403), jsonResponse(usagePayload(1, 1)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    const status = await getStatus(gateway);
    const entry = statusEntry(status, TEST_KEYS[0].id);
    assert.equal(entry.state, 'cooldown');
    assert.equal(entry.consecutiveAuthFailures, 0, '403 must not count as an auth strike');
    assert.equal(entry.backoffLevel, 1);
  });

  await t.test('429 cooldown and retry', async () => {
    const gateway = await startGateway(t, cooldownConfig());
    mock.queue(jsonResponse({ error: { message: 'rate limited' } }, 429), jsonResponse(usagePayload(1, 1)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    const status = await getStatus(gateway);
    const entry = statusEntry(status, TEST_KEYS[0].id);
    assert.equal(entry.state, 'cooldown');
    assert.equal(entry.consecutiveAuthFailures, 0);
  });

  await t.test('repeated 403 never disables the key and cooldown doubles with a cap', async () => {
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, {
        maxAttempts: 1,
        cooldownBaseMs: 300,
        cooldownMaxMs: 600,
        keys: [cloneKeys()[0]],
      }),
    );
    const delays = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      mock.queue(jsonResponse({ error: { message: `forbidden-${attempt}` } }, 403));
      const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
      assert.equal(response.status, 403);
      const status = await getStatus(gateway);
      const entry = statusEntry(status, TEST_KEYS[0].id);
      assert.equal(entry.state, 'cooldown');
      assert.equal(entry.consecutiveAuthFailures, 0);
      assert.equal(entry.backoffLevel, attempt);
      delays.push(Date.parse(entry.cooldownUntil) - Date.now());
      if (attempt < 3) {
        await waitFor(async () => statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state !== 'cooldown', {
          label: `cooldown expiry ${attempt}`,
        });
      }
    }
    assert.ok(delays[0] > 100 && delays[0] <= 350, `first cooldown ~300ms, got ${delays[0]}`);
    assert.ok(delays[1] > 400 && delays[1] <= 700, `second cooldown ~600ms, got ${delays[1]}`);
    assert.ok(delays[2] > 300 && delays[2] <= 700, `third cooldown capped ~600ms, got ${delays[2]}`);
    await waitFor(async () => statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state === 'healthy', {
      label: 'cooldown expiry before success',
    });
    mock.queue(jsonResponse(usagePayload(1, 1)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.backoffLevel, 0, 'full success must clear backoff');
    assert.equal(entry.cooldownUntil, null);
  });
});

test('5xx and network errors retry within budget without cooldown', async (t) => {
  const mock = await startMock(t);

  await t.test('5xx retries without cooldown', async () => {
    const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
    mock.queue(jsonResponse({ error: { message: 'server error' } }, 500), jsonResponse(usagePayload(2, 2)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    assert.equal(mock.requests.length, 2);
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.state, 'healthy');
    assert.equal(entry.cooldownUntil, null);
    assert.equal(entry.backoffLevel, 0);
    assert.equal(entry.fails, 1);
  });

  await t.test('network error retries without cooldown', async () => {
    const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
    const baseline = mock.requests.length;
    mock.queue({ type: 'destroy' }, jsonResponse(usagePayload(3, 1)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    assert.equal(mock.requests.length - baseline, 2);
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.state, 'healthy');
    assert.equal(entry.cooldownUntil, null);
    assert.equal(entry.fails, 1);
  });
});

// ---------------------------------------------------------------------------
// 6. non-retryable responses / final error semantics
// ---------------------------------------------------------------------------

test('non-retryable 4xx is returned unchanged without retry or key failure', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 3 }));
  const payload = { error: { message: 'bad request from upstream', type: 'invalid_request_error' } };
  mock.queue(jsonResponse(payload, 400, { 'x-upstream': 'kept' }));
  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 400);
  assert.equal(response.text, JSON.stringify(payload));
  assert.equal(response.headers['x-upstream'], 'kept');
  assert.equal(mock.requests.length, 1, '4xx must not be retried');
  const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(entry.fails, 0);
  assert.equal(entry.state, 'healthy');
});

test('final HTTP error is forwarded unchanged after exhausting the shared retry budget', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  const first = { error: { message: 'first-attempt-body' } };
  const second = { error: { message: 'second-attempt-body' } };
  mock.queue(
    jsonResponse(first, 500, { 'x-attempt': '1' }),
    jsonResponse(second, 500, { 'x-attempt': '2' }),
  );
  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 500);
  assert.equal(response.text, JSON.stringify(second), 'last HTTP error body must be returned verbatim');
  assert.equal(response.headers['x-attempt'], '2');
  assert.equal(mock.requests.length, 2, 'shared budget must cap total attempts');
  assert.deepEqual(
    mock.requests.map((record) => authKeyFrom(record)),
    [TEST_KEYS[0].key, TEST_KEYS[1].key],
    'each attempt must use a distinct key',
  );
});

test('network final failure returns 502 and header timeout returns 504', async (t) => {
  await t.test('connection failure returns 502 after budget', async () => {
    const deadPort = await getFreeClosedPort();
    const gateway = await startGateway(
      t,
      makeConfig(`http://127.0.0.1:${deadPort}`, { maxAttempts: 2, connectTimeoutMs: 500 }),
    );
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 502);
    const body = JSON.parse(response.text);
    assert.equal(body.error.code, 'BAD_GATEWAY');
    assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(Number(response.headers['content-length']), Buffer.byteLength(response.text));
    assert.equal(readLines(gateway.usagePath).length, 0, 'no HTTP response means no ledger row');
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.inFlight, 0);
    assert.equal(entry.cooldownUntil, null);
  });

  await t.test('response header timeout returns 504 after budget', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, { maxAttempts: 2, responseHeaderTimeoutMs: 150, idleTimeoutMs: 2000 }),
    );
    mock.queue({ type: 'stall' }, { type: 'stall' });
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 504);
    assert.equal(JSON.parse(response.text).error.code, 'GATEWAY_TIMEOUT');
    assert.equal(Number(response.headers['content-length']), Buffer.byteLength(response.text));
    assert.equal(mock.requests.length, 2);
    assert.equal(readLines(gateway.usagePath).length, 0);
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.inFlight, 0);
    assert.equal(entry.cooldownUntil, null);
  });
});

test('no available key returns an OpenAI-style 503 JSON', async (t) => {
  const mock = await startMock(t);

  await t.test('all keys disabled by configuration', async () => {
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, { keys: cloneKeys({ 'account-a': { enabled: false }, 'account-b': { enabled: false } }) }),
    );
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 503);
    const body = JSON.parse(response.text);
    assert.equal(body.error.type, 'service_unavailable_error');
    assert.equal(body.error.code, 'NO_AVAILABLE_KEY');
    assert.equal(mock.requests.length, 0);
  });

  await t.test('only key is cooling down', async () => {
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, { maxAttempts: 1, cooldownBaseMs: 5000, cooldownMaxMs: 5000, keys: [cloneKeys()[0]] }),
    );
    mock.queue(jsonResponse({ error: { message: 'invalid api key' } }, 401));
    const rejected = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(rejected.status, 401);
    const noKey = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(noKey.status, 503);
    assert.equal(JSON.parse(noKey.text).error.code, 'NO_AVAILABLE_KEY');
    assert.equal(mock.requests.length, 1, '503 must not call upstream');
    assert.equal(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).inFlight, 0);
  });
});

// ---------------------------------------------------------------------------
// 7. request body limit
// ---------------------------------------------------------------------------

test('oversized request bodies get 413 without touching upstream', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { requestBodyLimitBytes: 128 }));
  const bigBody = JSON.stringify({ model: MODEL, padding: 'x'.repeat(1024) });

  await t.test('declared content-length too large', async () => {
    let response;
    try {
      response = await request(gateway.port, {
        method: 'POST',
        path: '/v1/chat/completions',
        headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(bigBody)) },
        body: bigBody,
      });
    } catch {
      response = null;
    }
    // Some platforms reset the socket after an early 413; accept either a clean
    // 413 response or a reset, but never an upstream call.
    if (response) {
      assert.equal(response.status, 413);
      assert.equal(JSON.parse(response.text).error.code, 'REQUEST_BODY_TOO_LARGE');
    }
    assert.equal(mock.requests.length, 0);
  });

  await t.test('chunked body exceeding the limit', async () => {
    const response = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: gateway.port,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: { 'content-type': 'application/json' },
          agent: false,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        },
      );
      req.on('error', reject);
      req.write(bigBody.slice(0, 64));
      req.write(bigBody.slice(64));
      req.end();
    });
    assert.equal(response.status, 413);
    assert.equal(JSON.parse(response.text).error.code, 'REQUEST_BODY_TOO_LARGE');
    assert.equal(mock.requests.length, 0);
  });

  const status = await getStatus(gateway);
  assert.equal(status.keys.every((entry) => entry.inFlight === 0), true);
});

test('a request that already sent a body can still use the gateway afterwards', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { requestBodyLimitBytes: 256 }));
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const smallBody = JSON.stringify({ model: MODEL, messages: [] });
  assert.ok(Buffer.byteLength(smallBody) < 256);
  const response = await request(gateway.port, {
    method: 'POST',
    path: '/v1/chat/completions',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(smallBody)) },
    body: smallBody,
  });
  assert.equal(response.status, 200);
});

// ---------------------------------------------------------------------------
// 8. concurrency / inFlight accounting
// ---------------------------------------------------------------------------

test('concurrent requests do not skip ahead: they all use the first eligible account', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 3, keys: cloneKeys({ 'account-c': { enabled: true } }) }),
  );
  mock.queue({ type: 'manual' }, { type: 'manual' }, { type: 'manual' });

  const clients = [
    request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] })),
    request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] })),
    request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] })),
  ];
  await waitFor(() => mock.manual.length === 3, { label: 'three upstream attempts' });

  // Config priority replaced least-inFlight/LRU: concurrency never reassigns a
  // request to a later account, so all three attempts share the first account.
  for (const entry of mock.manual) {
    assert.equal(authKeyFrom(entry.record), TEST_KEYS[0].key, 'concurrent attempts stay on the priority account');
  }

  const status = await getStatus(gateway);
  assert.equal(status.keys.reduce((sum, entry) => sum + entry.inFlight, 0), 3);
  assert.equal(statusEntry(status, TEST_KEYS[0].id).inFlight, 3, 'inFlight still counts per account');
  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  assert.equal(dashboard.accounts.reduce((sum, account) => sum + account.concurrency, 0), 3);
  assert.equal(dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).concurrency, 3);
  assert.equal(dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).active, true);
  assert.equal(
    dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).preferred,
    false,
    'in-flight attempts do not change the queue-position markers',
  );
  assert.equal(
    dashboard.accounts.find((account) => account.id === TEST_KEYS[1].id).preferred,
    true,
    'the second selectable account stays 优先 while the head is in flight',
  );

  for (const entry of mock.manual) respondManual(entry, usagePayload(2, 2));
  const responses = await Promise.all(clients);
  for (const response of responses) assert.equal(response.status, 200);

  await waitFor(async () => (await getStatus(gateway)).keys.every((entry) => entry.inFlight === 0), {
    label: 'inFlight back to zero',
  });
  const finalStatus = await getStatus(gateway);
  assert.ok(statusEntry(finalStatus, TEST_KEYS[0].id).lastUsedAt, 'selected account must have lastUsedAt');
});

test('key selection follows the configured priority order and the queue labels follow eligibility', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 3, cooldownBaseMs: 150, cooldownMaxMs: 300 }),
  );
  const order = [];
  for (let index = 0; index < 3; index += 1) {
    mock.queue({ type: 'manual' });
    const clientPromise = request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    await waitFor(() => mock.manual.length === index + 1, { label: `manual attempt ${index + 1}` });
    order.push(authKeyFrom(mock.manual[index].record));
    respondManual(mock.manual[index], usagePayload(1, 1));
    const response = await clientPromise;
    assert.equal(response.status, 200);
    await waitFor(async () => (await getStatus(gateway)).keys.every((key) => key.inFlight === 0), {
      label: `inflight zero after request ${index + 1}`,
    });
  }
  assert.deepEqual(
    order,
    [TEST_KEYS[0].key, TEST_KEYS[0].key, TEST_KEYS[0].key],
    'every request starts from the highest-priority account regardless of history or concurrency',
  );
  let accounts = await getDashboardAccounts(gateway);
  // Queue positions, not history: the first selectable account is 使用中 and the
  // second is 优先.
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).active, true);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).preferred, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).active, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).preferred, true);
  assert.equal(accounts.filter((account) => account.active).length, 1);
  assert.equal(accounts.filter((account) => account.preferred).length, 1);

  // A 401 cools the priority account: the remaining only selectable account
  // becomes 使用中 and no 优先 is shown (the pool has just two enabled accounts).
  mock.queue(jsonResponse({ error: { message: 'invalid api key' } }, 401), jsonResponse(usagePayload(1, 1)));
  const retried = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(retried.status, 200);
  assert.equal(authKeyFrom(mock.requests[3]), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.requests[4]), TEST_KEYS[1].key);
  accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).status, 'cooldown');
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).active, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).preferred, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).active, true);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).preferred, false);
  assert.equal(accounts.filter((account) => account.preferred).length, 0);

  // When the cooldown expires the first account is selectable again, so the
  // labels move back to the top two immediately — no real request is needed.
  await waitFor(
    async () => (await getDashboardAccounts(gateway)).find((account) => account.id === TEST_KEYS[0].id).status === 'available',
    { label: 'cooldown expiry' },
  );
  accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).active, true);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).preferred, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).active, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).preferred, true);
  assert.equal(accounts.filter((account) => account.active).length, 1);
  assert.equal(accounts.filter((account) => account.preferred).length, 1);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const recovered = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(recovered.status, 200);
  assert.equal(authKeyFrom(mock.requests[5]), TEST_KEYS[0].key, 'recovered priority account is selected again');
  accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).active, true);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).preferred, false);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[1].id).preferred, true);
});

test('dashboard markers are pure queue positions and reorder immediately without a request', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 2, keys: cloneKeys({ 'account-c': { enabled: true } }) }),
  );
  const markers = (accounts) => ({
    active: (accounts.find((account) => account.active) || {}).id ?? null,
    preferred: (accounts.find((account) => account.preferred) || {}).id ?? null,
  });

  // No request and no usage history: the queue head is 使用中, the second is 优先.
  let accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[0].id, preferred: TEST_KEYS[1].id });
  assert.equal(accounts.filter((account) => account.active).length, 1);
  assert.equal(accounts.filter((account) => account.preferred).length, 1);
  assert.equal(mock.requests.length, 0);

  // A concurrent in-flight attempt on the head changes neither marker.
  mock.queue({ type: 'manual' });
  const pending = request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[0].id, preferred: TEST_KEYS[1].id });
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).concurrency, 1);
  respondManual(mock.manual[0], usagePayload(1, 1));
  assert.equal((await pending).status, 200);
  await waitFor(async () => (await getStatus(gateway)).keys.every((entry) => entry.inFlight === 0), {
    label: 'in-flight drained',
  });
  assert.ok(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).lastUsedAt, 'the attempt is still recorded as history');

  // 账号B first, 账号C second: they are immediately 使用中 / 优先 without any
  // new request, even though 账号A owns the newest lastUsedAt.
  let reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[1].id, preferred: TEST_KEYS[2].id });
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).active, false);
  assert.equal(
    accounts.find((account) => account.id === TEST_KEYS[0].id).preferred,
    false,
    'the most recently used account is not resurrected by history',
  );
  assert.equal(mock.requests.length, 1, 'reordering never performs a real request');

  // Swapping the first two reverses both markers immediately.
  reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[2].id, TEST_KEYS[1].id, TEST_KEYS[0].id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[2].id, preferred: TEST_KEYS[1].id });
  assert.equal(mock.requests.length, 1);
});

test('disable, archive and cooldown take the remaining selectable queue top two', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, {
      maxAttempts: 2,
      cooldownBaseMs: 150,
      cooldownMaxMs: 300,
      keys: cloneKeys({ 'account-c': { enabled: true } }),
    }),
  );
  const markers = (accounts) => ({
    active: (accounts.find((account) => account.active) || {}).id ?? null,
    preferred: (accounts.find((account) => account.preferred) || {}).id ?? null,
  });
  const byId = (accounts, id) => accounts.find((account) => account.id === id);

  // Queue order: 账号B (使用中), 账号C (优先), 账号A.
  let reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  let accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[1].id, preferred: TEST_KEYS[2].id });

  // Disabling the head promotes the remaining queue.
  const disable = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${TEST_KEYS[1].id}`, { enabled: false });
  assert.equal(disable.status, 200, disable.text);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[2].id, preferred: TEST_KEYS[0].id });

  // Archiving the head leaves one selectable account: only 使用中, no 优先.
  const archive = await managementCall(gateway, 'POST', `/api/admin/accounts/${TEST_KEYS[2].id}/archive`, {});
  assert.equal(archive.status, 200, archive.text);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[0].id, preferred: null });
  assert.equal(accounts.filter((account) => account.preferred).length, 0);

  // Restoring 账号C appends it behind 账号A, so the restored account becomes
  // the second selectable account immediately.
  const restore = await managementCall(gateway, 'POST', `/api/admin/accounts/${TEST_KEYS[2].id}/restore`, {});
  assert.equal(restore.status, 200, restore.text);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[0].id, preferred: TEST_KEYS[2].id });

  // Put 账号C first and cool it down with a real 429: the retry succeeds on
  // 账号A and the markers follow the remaining selectable queue. 账号B is in the
  // parked (disabled) partition and is therefore not part of the usable order.
  reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[2].id, TEST_KEYS[0].id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[2].id, preferred: TEST_KEYS[0].id });
  mock.queue(jsonResponse({ error: { message: 'rate limited' } }, 429), jsonResponse(usagePayload(1, 1)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[2].key);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[0].key);
  accounts = await getDashboardAccounts(gateway);
  assert.equal(byId(accounts, TEST_KEYS[2].id).status, 'cooldown');
  // 账号B is disabled and 账号C is cooling: only 账号A is selectable.
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[0].id, preferred: null });

  // Once the cooldown expires the top two are 账号C (first) and 账号A (second),
  // again without any new request.
  await waitFor(
    async () => (await getDashboardAccounts(gateway)).find((account) => account.id === TEST_KEYS[2].id).status === 'available',
    { label: 'cooldown expiry' },
  );
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(markers(accounts), { active: TEST_KEYS[2].id, preferred: TEST_KEYS[0].id });
});

test('an in-flight attempt is not aborted by a manual disable and leaves the queue labels to eligibility', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  const byId = (accounts, id) => accounts.find((account) => account.id === id);

  mock.queue({ type: 'manual' });
  const pending = request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);

  // Disabling the account mid-flight is allowed and aborts nothing. The markers
  // are queue positions, so the remaining selectable account becomes 使用中 and
  // the in-flight account is not labelled anymore.
  const disable = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${TEST_KEYS[0].id}`, {
    enabled: false,
  });
  assert.equal(disable.status, 200, disable.text);
  let accounts = await getDashboardAccounts(gateway);
  assert.equal(byId(accounts, TEST_KEYS[0].id).concurrency, 1);
  assert.equal(byId(accounts, TEST_KEYS[1].id).preferred, false);
  assert.equal(byId(accounts, TEST_KEYS[1].id).active, true);
  assert.equal(byId(accounts, TEST_KEYS[0].id).preferred, false);
  assert.equal(byId(accounts, TEST_KEYS[0].id).active, false, 'a disabled in-flight account is not 使用中');

  respondManual(mock.manual[0], usagePayload(3, 2));
  const response = await pending;
  assert.equal(response.status, 200, 'manual disable must not abort the in-flight attempt');
  await waitFor(async () => (await getStatus(gateway)).keys.every((entry) => entry.inFlight === 0), {
    label: 'in-flight drained',
  });
  accounts = await getDashboardAccounts(gateway);
  assert.equal(byId(accounts, TEST_KEYS[0].id).active, false, 'the disabled account cannot stay active');
  assert.equal(byId(accounts, TEST_KEYS[1].id).preferred, false, 'only one selectable account remains');
  assert.equal(byId(accounts, TEST_KEYS[1].id).active, true);
});

// ---------------------------------------------------------------------------
// 9. SSE handling
// ---------------------------------------------------------------------------

test('SSE is forwarded byte-for-byte and usage is taken from the last non-null usage', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  const eventText = [
    'data: {"model":"deepseek-v4.1-flash-1017","choices":[{"delta":{"content":"你"}}]}\r\n\r\n',
    ': this is a comment and must be ignored\r\n\r\n',
    'data: {"usage":{"prompt_tokens":99,"completion_tokens":99,"total_tokens":198},"choices":[]}\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\r\n',
    'data: {"choices":[{"delta":{"content":"!"}}]}\r\n\r\n',
    'data: {"usage":null,"choices":[]}\r\n\r\n',
    'data: {"usage":{"prompt_tokens":7,"completion_tokens":3,"total_tokens":10,"prompt_tokens_details":{"cached_tokens":4}},"choices":[]}\r\n\r\n',
    'data: [DONE]\r\n\r\n',
  ].join('');
  const fullBuffer = Buffer.from(eventText, 'utf8');
  const sizes = [3, 17, 2, 29, 5, 41, 7, 13];
  const chunks = [];
  let offset = 0;
  let sizeIndex = 0;
  while (offset < fullBuffer.length) {
    const size = sizes[sizeIndex % sizes.length];
    chunks.push(fullBuffer.subarray(offset, Math.min(offset + size, fullBuffer.length)));
    offset += size;
    sizeIndex += 1;
  }
  mock.queue({ type: 'sse', chunks });

  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 200);
  assert.match(String(response.headers['content-type']), /text\/event-stream/);
  assert.equal(Buffer.compare(response.body, fullBuffer), 0, 'SSE bytes must not be modified');

  const lines = await waitForFileLines(gateway.usagePath, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.status, 200);
  assert.equal(record.outcome, 'success');
  assert.equal(record.promptTokens, 7);
  assert.equal(record.completionTokens, 3);
  assert.equal(record.cacheTokens, 4);
  assert.equal(record.totalTokens, 10, 'cached tokens must not be added again');

  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  assert.deepEqual(dashboard.modelPrices, [
    { model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: 0.5 },
  ]);
  const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.deepEqual(account.usage, [
    {
      model: MODEL,
      todayInputTokens: 7,
      todayOutputTokens: 3,
      todayCacheTokens: 4,
      totalInputTokens: 7,
      totalOutputTokens: 3,
      totalCacheTokens: 4,
    },
  ]);
});

test('SSE closing with a single newline after the last event still records usage', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 1, keys: [cloneKeys()[0]] }));
  const tails = ['\n', '\r\n'];
  for (const tail of tails) {
    const event = Buffer.from(
      `data: {"model":"${MODEL}","usage":{"prompt_tokens":9,"completion_tokens":4,"total_tokens":13}}${tail}`,
    );
    mock.queue({ type: 'sse', chunks: [event] });
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    assert.equal(Buffer.compare(response.body, event), 0, 'raw SSE bytes must be forwarded unchanged');
  }
  const lines = await waitForFileLines(gateway.usagePath, 2);
  for (const line of lines) {
    const record = JSON.parse(line);
    assert.equal(record.promptTokens, 9, 'trailing event before a clean close must be dispatched');
    assert.equal(record.completionTokens, 4);
    assert.equal(record.totalTokens, 13);
    assert.equal(record.model, MODEL);
  }
});
test('SSE failure before the first body chunk retries with another key', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  mock.queue({ type: 'headers-then-destroy' }, jsonResponse(usagePayload(5, 5)));
  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 200);
  assert.equal(mock.requests.length, 2, 'a break before the first body chunk must be retried');
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);
  const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(entry.inFlight, 0);
  assert.equal(entry.cooldownUntil, null);
  assert.equal(entry.fails, 1);
});

test('SSE failure after commit does not retry and destroys the client response', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  mock.queue({
    type: 'sse',
    chunks: [Buffer.from('data: {"choices":[{"delta":{"content":"x"}}]}\n\n')],
    destroyAfterCount: 1,
  });
  const pending = openRequest(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  const result = await pending.promise;
  assert.equal(result.status, 200);
  assert.equal(Buffer.concat(result.chunks).toString('utf8'), 'data: {"choices":[{"delta":{"content":"x"}}]}\n\n');
  assert.ok(result.error, 'client response must be destroyed after a committed upstream failure');
  await delay(200);
  assert.equal(mock.requests.length, 1, 'committed responses must never be retried');
  const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(entry.inFlight, 0);
  assert.equal(entry.cooldownUntil, null);
});

test('client abort aborts the upstream attempt without key failure, cooldown or retry', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 3 }));
  mock.queue({ type: 'hold-first-chunk', chunk: 'data: {"choices":[]}\n\n' });
  const pending = openRequest(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.requests.length === 1, { label: 'upstream attempt' });
  await delay(150);
  pending.state.req.destroy();
  await pending.promise;
  await waitFor(() => mock.requests.length === 1 && mock.requests[0].aborted === true, {
    label: 'upstream aborted by gateway',
  });
  await delay(150);
  assert.equal(mock.requests.length, 1, 'client abort must not retry');
  const status = await getStatus(gateway);
  const entry = statusEntry(status, TEST_KEYS[0].id);
  assert.equal(entry.inFlight, 0);
  assert.equal(entry.fails, 0, 'client abort must not count as a key failure');
  assert.equal(entry.cooldownUntil, null);
  assert.equal(entry.state, 'healthy');
});

test('client abort preserves usage parsed before the abort without failing the key', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 3, keys: [cloneKeys()[0]] }));
  const event = Buffer.from(
    `data: {"model":"${MODEL}","usage":{"prompt_tokens":11,"completion_tokens":3,"total_tokens":14}}\n\n`,
  );
  mock.queue({ type: 'sse', chunks: [event], holdAfterChunks: true });
  const pending = openRequest(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.requests.length === 1, { label: 'upstream attempt' });
  await waitFor(() => Buffer.concat(pending.state.chunks).toString('utf8').includes('"usage"'), {
    label: 'usage event forwarded to client',
  });
  await delay(100);
  pending.state.req.destroy();
  await pending.promise;

  const lines = await waitForFileLines(gateway.usagePath, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.outcome, 'aborted');
  assert.equal(record.promptTokens, 11, 'last parsed usage before abort must be kept');
  assert.equal(record.completionTokens, 3);
  assert.equal(record.cacheTokens, 0);
  assert.equal(record.totalTokens, 14);
  assert.equal(record.model, MODEL);

  await delay(200);
  assert.equal(mock.requests.length, 1, 'client abort must not retry');
  const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(entry.inFlight, 0);
  assert.equal(entry.fails, 0, 'client abort after usage must not count as a key failure');
  assert.equal(entry.cooldownUntil, null);
  assert.equal(entry.state, 'healthy');
});
test('idle timeouts distinguish pre-commit retry from post-commit destruction', async (t) => {
  const mock = await startMock(t);

  await t.test('idle before first body chunk retries another key', async () => {
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, { maxAttempts: 2, idleTimeoutMs: 150, responseHeaderTimeoutMs: 2000 }),
    );
    mock.queue({ type: 'hold-headers' }, jsonResponse(usagePayload(4, 4)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);
    assert.equal(mock.requests.length, 2);
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.cooldownUntil, null);
    assert.equal(entry.fails, 1);
  });

  await t.test('idle after commit destroys the client response and never retries', async () => {
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, { maxAttempts: 2, idleTimeoutMs: 150, responseHeaderTimeoutMs: 2000 }),
    );
    const baseline = mock.requests.length;
    mock.queue({ type: 'hold-first-chunk', chunk: 'data: {"choices":[]}\n\n' }, jsonResponse(usagePayload(9, 9)));
    const pending = openRequest(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    const result = await pending.promise;
    assert.equal(result.status, 200);
    assert.ok(result.error, 'client response must be destroyed after a post-commit idle timeout');
    await delay(150);
    assert.equal(mock.requests.length - baseline, 1, 'post-commit idle timeout must not retry');
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.inFlight, 0);
    assert.equal(entry.cooldownUntil, null);
  });
});

test('a long SSE stream is not truncated by the response header timeout', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 1, responseHeaderTimeoutMs: 150, idleTimeoutMs: 400 }),
  );
  const chunks = [];
  for (let index = 0; index < 6; index += 1) {
    chunks.push(Buffer.from(`data: {"choices":[{"delta":{"content":"${index}"}}]}\n\n`));
  }
  mock.queue({ type: 'sse', chunks, delayMs: 80 });
  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 200);
  assert.equal(response.text, chunks.map((chunk) => chunk.toString('utf8')).join(''));
  await waitForFileLines(gateway.usagePath, 1);
});

// ---------------------------------------------------------------------------
// 10. health checks
// ---------------------------------------------------------------------------

test('health checks use the contract probe, skip disabled keys and probe cooling keys', async (t) => {
  const mock = await startMock(t);
  mock.probeBehavior = jsonResponse({ choices: [] });
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, {
      healthCheckIntervalMs: 100,
      maxAttempts: 1,
      cooldownBaseMs: 5000,
      cooldownMaxMs: 5000,
    }),
  );
  mock.queue(jsonResponse({ error: { message: 'invalid api key' } }, 401));
  const business = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(business.status, 401);

  // Runtime-disable the second key: it must not be probed.
  const disableResponse = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodeURIComponent(TEST_KEYS[1].name)}/disable`,
    headers: adminHeaders(),
  });
  assert.equal(disableResponse.status, 200);

  await waitFor(() => mock.probeRequests.length >= 2, { label: 'health probe cycles' });
  for (const probe of mock.probeRequests) {
    assert.equal(probe.method, 'POST');
    assert.equal(probe.url, PROBE_PATH);
    assert.equal(probe.headers.authorization, `Bearer ${TEST_KEYS[0].key}`, 'only enabled, cooling first key is probed');
    assert.equal(probe.headers['accept-encoding'], 'identity');
    assert.equal(probe.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(probe.body.toString('utf8')), {
      model: MODEL,
      messages: [{ role: 'user', content: 'ping' }],
      thinking: { type: 'disabled' },
      max_tokens: 1,
      stream: false,
    });
  }
  await waitForFileLines(gateway.usagePath, 1);
  await delay(150);
  assert.equal(readLines(gateway.usagePath).length, 1, 'health probes must not write usage');
  const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(entry.state, 'healthy', 'successful probe clears cooldown');
  assert.equal(entry.cooldownUntil, null);
  assert.equal(entry.backoffLevel, 0);
  assert.equal(entry.consecutiveAuthFailures, 0);
  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  assert.deepEqual(
    dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).usage,
    [],
    'a 401 response carries no tokens, so it must not create a usage row',
  );
  assert.equal(dashboard.accounts.find((account) => account.id === TEST_KEYS[1].id).status, 'disabled');
});

test('healthCheckIntervalMs 0 disables health checks', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { healthCheckIntervalMs: 0 }));
  await delay(300);
  assert.equal(mock.probeRequests.length, 0);
  assert.equal(mock.requests.length, 0);
});

test('health probe failures follow the probe state machine without touching business usage', async (t) => {
  let mockUrlHolder = { value: '' };
  const probeConfig = (extra = {}) =>
    makeConfig(mockUrlHolder.value, {
      healthCheckIntervalMs: 50,
      cooldownBaseMs: 200,
      cooldownMaxMs: 400,
      keys: [cloneKeys()[0]],
      ...extra,
    });

  await t.test('401/402 probes add auth strikes, cool, then disable without business fails', async () => {
    const mock = await startMock(t);
    mockUrlHolder.value = mock.url;
    mock.probeBehavior = jsonResponse({ error: { message: 'invalid api key' } }, 401);
    const gateway = await startGateway(t, probeConfig());
    await waitFor(
      async () => statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state === 'disabled',
      { timeoutMs: 8000, label: 'probe 401 disable' },
    );
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.consecutiveAuthFailures, 3);
    assert.equal(entry.state, 'disabled');
    assert.equal(entry.fails, 0, 'probe failures must not increase business fails');
    assert.equal(entry.inFlight, 0);
    assert.equal(readLines(gateway.usagePath).length, 0, 'probe failures must not write usage');
  });

  await t.test('403/429 probes cool without auth strikes and increase backoff', async () => {
    const mock = await startMock(t);
    mockUrlHolder.value = mock.url;
    mock.probeBehavior = jsonResponse({ error: { message: 'rate limited' } }, 429);
    const gateway = await startGateway(t, probeConfig());
    await waitFor(
      async () => {
        const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
        return entry.backoffLevel >= 2 ? entry : null;
      },
      { timeoutMs: 8000, label: 'probe 429 backoff' },
    );
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.consecutiveAuthFailures, 0);
    assert.equal(entry.fails, 0);
    assert.equal(entry.state, 'cooldown');
    assert.ok(entry.cooldownUntil, 'probe failure must set cooldown');
    assert.equal(readLines(gateway.usagePath).length, 0);
  });

  await t.test('5xx probes cool and back off without business fails', async () => {
    const mock = await startMock(t);
    mockUrlHolder.value = mock.url;
    mock.probeBehavior = jsonResponse({ error: { message: 'upstream down' } }, 503);
    const gateway = await startGateway(t, probeConfig());
    await waitFor(
      async () => {
        const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
        return entry.backoffLevel >= 1 ? entry : null;
      },
      { timeoutMs: 8000, label: 'probe 5xx backoff' },
    );
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.state, 'cooldown');
    assert.equal(entry.consecutiveAuthFailures, 0);
    assert.equal(entry.fails, 0);
    assert.equal(entry.inFlight, 0);
    assert.equal(readLines(gateway.usagePath).length, 0);
  });

  await t.test('network probe failures cool and back off without business fails', async () => {
    const mock = await startMock(t);
    mockUrlHolder.value = mock.url;
    mock.probeBehavior = { type: 'destroy' };
    const gateway = await startGateway(t, probeConfig());
    await waitFor(
      async () => {
        const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
        return entry.backoffLevel >= 1 ? entry : null;
      },
      { timeoutMs: 8000, label: 'probe network backoff' },
    );
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.state, 'cooldown');
    assert.equal(entry.consecutiveAuthFailures, 0);
    assert.equal(entry.fails, 0);
    assert.equal(readLines(gateway.usagePath).length, 0);
  });

  await t.test('other 4xx probe responses only log and leave state untouched', async () => {
    const mock = await startMock(t);
    mockUrlHolder.value = mock.url;
    mock.probeBehavior = jsonResponse({ error: { message: 'bad model' } }, 404);
    const gateway = await startGateway(t, probeConfig());
    await waitFor(() => mock.probeRequests.length >= 3, { label: 'probe 404 cycles' });
    const entry = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(entry.state, 'healthy');
    assert.equal(entry.cooldownUntil, null);
    assert.equal(entry.backoffLevel, 0);
    assert.equal(entry.consecutiveAuthFailures, 0);
    assert.equal(entry.fails, 0);
    assert.equal(readLines(gateway.usagePath).length, 0);
  });

  await t.test('shutdown-aborted probes leave key state untouched', async () => {
    const mock = await startMock(t);
    const dir = makeTempDir(t);
    const rawConfig = makeConfig(mock.url, { healthCheckIntervalMs: 50, keys: [cloneKeys()[0]] });
    const configPath = path.join(dir, 'keys.json');
    fs.writeFileSync(configPath, JSON.stringify(rawConfig), 'utf8');
    mock.probeBehavior = { type: 'stall' };
    const gateway = new Gateway(validateConfig(rawConfig), configPath, { quiet: true });
    await gateway.start();
    await waitFor(() => mock.probeRequests.length >= 1, { label: 'probe in flight' });
    const key = gateway.keys.get(TEST_KEYS[0].id);
    const before = {
      state: key.state(Date.now()),
      cooldownUntil: key.cooldownUntil,
      backoffLevel: key.backoffLevel,
      consecutiveAuthFailures: key.consecutiveAuthFailures,
      fails: key.fails,
    };
    await gateway.shutdown('SIGTERM', { exitProcess: false });
    assert.equal(key.state(Date.now()), before.state);
    assert.equal(key.cooldownUntil, before.cooldownUntil);
    assert.equal(key.backoffLevel, before.backoffLevel);
    assert.equal(key.consecutiveAuthFailures, before.consecutiveAuthFailures);
    assert.equal(key.fails, before.fails);
    assert.equal(key.state(Date.now()), 'healthy');
    assert.equal(readLines(path.join(dir, 'usage.jsonl')).length, 0);
  });
});
// ---------------------------------------------------------------------------
// 11. usage ledger + dashboard
// ---------------------------------------------------------------------------

test('live usage is aggregated per model in status and dashboard', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
  mock.queue(jsonResponse(usagePayload(10, 5)), jsonResponse(usagePayload(7, 3, 4)));
  const first = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  const second = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  await waitForFileLines(gateway.usagePath, 2);
  const liveRecords = readLines(gateway.usagePath).map((line) => JSON.parse(line));
  assert.equal(liveRecords.length, 2);
  assert.equal(liveRecords[1].cacheTokens, 4);
  assert.equal(liveRecords[1].totalTokens, 10, 'cached tokens must not be added to totalTokens');
  assert.equal(liveRecords[1].promptTokens, 7);
  await waitFor(
    async () => {
      const current = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
      return current.today.requests === 2 ? current : null;
    },
    { label: 'usage aggregation visible in status' },
  );
  const status = await getStatus(gateway);
  const entry = statusEntry(status, TEST_KEYS[0].id);
  assert.equal(entry.today.requests, 2);
  assert.equal(entry.today.totalTokens, 25);
  assert.equal(entry.total.requests, 2);
  assert.equal(entry.total.totalTokens, 25);

  const dashboardResponse = await getDashboard(gateway);
  assert.equal(dashboardResponse.status, 200);
  const dashboard = JSON.parse(dashboardResponse.text);
  assert.equal(dashboard.modelPrices.length, 1);
  assert.deepEqual(dashboard.modelPrices[0], {
    model: MODEL,
    inputCnyPerMillion: 2,
    outputCnyPerMillion: 3,
    cachedInputCnyPerMillion: 0.5,
  });
  const account = dashboard.accounts.find((candidate) => candidate.id === TEST_KEYS[0].id);
  assert.deepEqual(account.usage, [
    {
      model: MODEL,
      todayInputTokens: 17,
      todayOutputTokens: 8,
      todayCacheTokens: 4,
      totalInputTokens: 17,
      totalOutputTokens: 8,
      totalCacheTokens: 4,
    },
  ]);
  assert.equal('calibrationCostCny' in account, false, 'calibrationCostCny is omitted without a calibration query');
  // (17-4)*2 + 4*0.5 + 8*3 = 52 per million; the dashboard always publishes
  // the cumulative cost even without a calibration anchor.
  assert.equal(account.totalCostCny, 0.000052, 'totalCostCny is present without a calibration query');
  assert.equal(dashboard.accounts.length, 1);
});

test('cached prompt tokens are discounted while token totals never double-count them', async (t) => {
  await t.test('a single cache-hit record is priced and aggregated with the cache discount', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
    mock.queue(jsonResponse(usagePayload(1000000, 500000, 400000)));
    const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(response.status, 200);

    const lines = await waitForFileLines(gateway.usagePath, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.promptTokens, 1000000);
    assert.equal(record.completionTokens, 500000);
    assert.equal(record.cacheTokens, 400000);
    assert.equal(record.totalTokens, 1500000, 'cached tokens stay inside promptTokens');

    const status = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(status.today.totalTokens, 1500000, 'status token totals must not add cache again');
    assert.equal(status.total.totalTokens, 1500000);

    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    assert.deepEqual(dashboard.modelPrices, [
      { model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: 0.5 },
    ]);
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.deepEqual(account.usage, [
      {
        model: MODEL,
        todayInputTokens: 1000000,
        todayOutputTokens: 500000,
        todayCacheTokens: 400000,
        totalInputTokens: 1000000,
        totalOutputTokens: 500000,
        totalCacheTokens: 400000,
      },
    ]);
    assert.ok(account.usage[0].totalCacheTokens <= account.usage[0].totalInputTokens);
    // (1000000 - 400000) * 2 + 400000 * 0.5 + 500000 * 3, all per million tokens.
    assert.equal(account.calibrationCostCny, 2.9);
    assert.ok(
      account.calibrationCostCny < 3.5,
      'a cache hit must be cheaper than charging every prompt token at the input price',
    );
  });

  await t.test('mixed cached and uncached usage aggregates each counter and costs exactly', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
    mock.queue(
      jsonResponse(usagePayload(1000000, 1000000)),
      jsonResponse(usagePayload(3000000, 1000000, 2000000)),
    );
    assert.equal((await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }))).status, 200);
    assert.equal((await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }))).status, 200);

    const lines = await waitForFileLines(gateway.usagePath, 2);
    const records = lines.map((line) => JSON.parse(line));
    assert.deepEqual(
      records.map((record) => record.cacheTokens),
      [0, 2000000],
    );

    const status = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
    assert.equal(status.today.requests, 2);
    assert.equal(status.today.totalTokens, 6000000, 'totals are the sum of prompt + completion only');

    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.deepEqual(account.usage, [
      {
        model: MODEL,
        todayInputTokens: 4000000,
        todayOutputTokens: 2000000,
        todayCacheTokens: 2000000,
        totalInputTokens: 4000000,
        totalOutputTokens: 2000000,
        totalCacheTokens: 2000000,
      },
    ]);
    // Record 1: 1e6 * 2 + 1e6 * 3 = 5
    // Record 2: (3e6 - 2e6) * 2 + 2e6 * 0.5 + 1e6 * 3 = 2 + 1 + 3 = 6
    assert.equal(account.calibrationCostCny, 11);
    assert.equal(
      account.usage[0].todayCacheTokens,
      records.reduce((sum, record) => sum + record.cacheTokens, 0),
      'cache counters are the sum of the ledger cache fields',
    );
  });

  await t.test('a missing cached price falls back to the input price', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(
      t,
      makeConfig(mock.url, {
        keys: [cloneKeys()[0]],
        modelPrices: [{ model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3 }],
      }),
    );
    mock.queue(jsonResponse(usagePayload(1000000, 500000, 400000)));
    assert.equal((await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }))).status, 200);
    await waitForFileLines(gateway.usagePath, 1);

    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    assert.deepEqual(dashboard.modelPrices, [
      { model: MODEL, inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: 2 },
    ]);
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.equal(account.usage[0].totalCacheTokens, 400000, 'cache hits are still reported without a cache price');
    assert.equal(account.calibrationCostCny, 3.5, 'without a cache price every prompt token costs the input price');
  });

  await t.test('cache tokens are clamped to the prompt tokens for one live record', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
    // Upstream reports more cached tokens than prompt tokens (malformed); the
    // gateway must keep cache <= input so the discount cannot go negative.
    mock.queue(
      jsonResponse({
        model: MODEL,
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          prompt_tokens_details: { cached_tokens: 999 },
        },
      }),
    );
    assert.equal((await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }))).status, 200);
    const lines = await waitForFileLines(gateway.usagePath, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.cacheTokens, 10, 'cache tokens are clamped to promptTokens');
    assert.equal(record.totalTokens, 15);

    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    const row = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id).usage[0];
    assert.equal(row.totalCacheTokens, 10);
    assert.ok(row.totalCacheTokens <= row.totalInputTokens);
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    // 10 cached prompt tokens * 0.5 / 1e6 + 5 output tokens * 3 / 1e6
    assert.equal(account.calibrationCostCny, 0.00002);
  });
});

test('ledger replay prices cache tokens the same way as live usage', async (t) => {
  const mock = await startMock(t);
  const now = Date.now();
  const early = new Date(now - 20000).toISOString();
  const late = new Date(now - 10000).toISOString();
  const usageLines = [
    {
      ts: early,
      requestId: 'cache-seed-1',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 1000000,
      completionTokens: 1000000,
      cacheTokens: 0,
      totalTokens: 2000000,
      latencyMs: 10,
      outcome: 'success',
    },
    {
      ts: late,
      requestId: 'cache-seed-2',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 3000000,
      completionTokens: 1000000,
      cacheTokens: 2000000,
      totalTokens: 4000000,
      latencyMs: 10,
      outcome: 'success',
    },
    {
      // A hand-edited / legacy row without a cache field must be treated as 0.
      ts: late,
      requestId: 'cache-seed-3',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 1000000,
      completionTokens: 0,
      totalTokens: 1000000,
      latencyMs: 10,
      outcome: 'success',
    },
    {
      // Malformed row: cache exceeds prompt, so replay must clamp it.
      ts: late,
      requestId: 'cache-seed-4',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 100,
      completionTokens: 0,
      cacheTokens: 100000,
      totalTokens: 100,
      latencyMs: 10,
      outcome: 'success',
    },
  ];
  const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }), { usageLines });
  await waitFor(
    () => {
      try {
        return fs.readFileSync(gateway.logPath, 'utf8').includes('usage ledger replayed') ? true : null;
      } catch {
        return null;
      }
    },
    { label: 'ledger replay log' },
  );

  const status = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(status.total.requests, 4);
  assert.equal(status.total.totalTokens, 7000100, 'replay must not add cache tokens to the total');

  const dashboard = JSON.parse(
    (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
  );
  const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(account.usage.length, 1, 'all models collapse into one row');
  assert.equal(account.usage[0].totalInputTokens, 5000100);
  assert.equal(account.usage[0].totalOutputTokens, 2000000);
  assert.equal(account.usage[0].totalCacheTokens, 2000100, 'missing cache field is 0 and oversized cache is clamped');
  // 5 (uncached) + 6 (partly cached) + 2 (legacy row without cache field)
  // + 100 fully cached prompt tokens * 0.5 / 1e6 = 13.00005,
  // at input 2 / cached 0.5 / output 3 per million tokens.
  assert.equal(account.calibrationCostCny, 13.00005);
  assert.equal(account.usage[0].todayInputTokens, account.usage[0].totalInputTokens);
  assert.equal(account.usage[0].todayCacheTokens, account.usage[0].totalCacheTokens);
});

test('calibrationCostCny timeline uses the cache discount for SSE and aborted usage', async (t) => {
  await t.test('SSE usage before the abort keeps its discounted price in the timeline', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
    const event = Buffer.from(
      `data: {"model":"${MODEL}","usage":{"prompt_tokens":1000000,"completion_tokens":500000,"total_tokens":1500000,"prompt_tokens_details":{"cached_tokens":400000}}}\n\n`,
    );
    mock.queue({ type: 'sse', chunks: [event], holdAfterChunks: true });
    const pending = openRequest(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    await waitFor(() => mock.requests.length === 1, { label: 'upstream attempt' });
    await waitFor(() => Buffer.concat(pending.state.chunks).toString('utf8').includes('"usage"'), {
      label: 'usage event forwarded to client',
    });
    await delay(100);
    pending.state.req.destroy();
    await pending.promise;

    const lines = await waitForFileLines(gateway.usagePath, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.outcome, 'aborted');
    assert.equal(record.cacheTokens, 400000, 'aborted usage keeps the parsed cache count');

    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.equal(account.usage[0].totalCacheTokens, 400000);
    assert.equal(account.usage[0].totalInputTokens, 1000000);
    assert.equal(account.calibrationCostCny, 2.9, 'aborted cache-hit usage is discounted too');
  });

  await t.test('a calibration anchor before a cache hit costs the full input price', async () => {
    const mock = await startMock(t);
    const dir = makeTempDir(t);
    const now = Date.now();
    const firstTs = new Date(now - 30000).toISOString();
    const secondTs = new Date(now - 10000).toISOString();
    const anchor = new Date(now - 20000).toISOString();
    const usageLines = [
      {
        ts: firstTs,
        requestId: 'timeline-1',
        attempt: 1,
        keyId: TEST_KEYS[0].id,
        key: TEST_KEYS[0].name,
        keySuffix: '0001',
        model: MODEL,
        status: 200,
        promptTokens: 1000000,
        completionTokens: 0,
        cacheTokens: 0,
        totalTokens: 1000000,
        latencyMs: 10,
        outcome: 'success',
      },
      {
        ts: secondTs,
        requestId: 'timeline-2',
        attempt: 1,
        keyId: TEST_KEYS[0].id,
        key: TEST_KEYS[0].name,
        keySuffix: '0001',
        model: MODEL,
        status: 200,
        promptTokens: 1000000,
        completionTokens: 0,
        cacheTokens: 1000000,
        totalTokens: 1000000,
        latencyMs: 10,
        outcome: 'success',
      },
    ];
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }), { dir, usageLines });
    await waitFor(
      () => {
        try {
          return fs.readFileSync(gateway.logPath, 'utf8').includes('usage ledger replayed') ? true : null;
        } catch {
          return null;
        }
      },
      { label: 'ledger replay log' },
    );

    const beforeHit = JSON.parse((await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, anchor)}`)).text);
    const afterHit = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    assert.equal(beforeHit.accounts[0].calibrationCostCny, 2, 'only the uncached record is inside the anchor');
    assert.equal(afterHit.accounts[0].calibrationCostCny, 2.5, 'fully cached input costs 0.5 instead of 2');
    assert.ok(
      afterHit.accounts[0].calibrationCostCny >= beforeHit.accounts[0].calibrationCostCny,
      'a later anchor must never cost less than an earlier one',
    );
  });
});

test('computeCostCny applies the cache discount and keeps the old signature working', () => {
  const price = { inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: 0.5 };
  assert.equal(computeCostCny(1000000, 500000, price), 3.5, 'three arguments behave like cacheTokens = 0');
  assert.equal(computeCostCny(1000000, 500000, price, 0), 3.5);
  assert.equal(computeCostCny(1000000, 500000, price, 400000), 2.9);
  assert.equal(computeCostCny(1000000, 0, price, 1000000), 0.5, 'a fully cached input costs the cached price');
  assert.equal(computeCostCny(100, 0, price, 1000), 0.00005, 'cache tokens above the input are clamped');
  assert.equal(computeCostCny(100, 0, price, -5), 0.0002, 'negative cache tokens are treated as 0');
  assert.equal(computeCostCny(10, 10, price, Number.NaN), 0.00005, 'a non-finite cache count is treated as 0');

  // No cached price in the object: cache hits fall back to the input price.
  const legacyPrice = { inputCnyPerMillion: 2, outputCnyPerMillion: 3 };
  assert.equal(computeCostCny(1000000, 500000, legacyPrice, 400000), 3.5);
  assert.equal(computeCostCny(1000000, 500000, legacyPrice), 3.5);

  // A zero cached price makes cache hits free.
  assert.equal(computeCostCny(1000000, 0, { ...price, cachedInputCnyPerMillion: 0 }, 1000000), 0);
  assert.equal(computeCostCny(1000, 1000, null), null, 'no price still means no cost');
});

test('time-of-day prices use each record timestamp in the platform time zone', () => {
  const price = {
    inputCnyPerMillion: 2,
    outputCnyPerMillion: 8,
    cachedInputCnyPerMillion: 0.04,
    offPeak: {
      startHour: 22,
      endHour: 8,
      inputCnyPerMillion: 1,
      outputCnyPerMillion: 4,
      cachedInputCnyPerMillion: 0.02,
    },
  };
  const busy = '2026-11-20T04:00:00.000Z'; // 12:00 Asia/Shanghai
  const offPeak = '2026-11-20T18:00:00.000Z'; // 02:00 Asia/Shanghai
  assert.equal(pricingLocalHour(Date.parse(busy)), 12);
  assert.equal(pricingLocalHour(Date.parse(offPeak)), 2);
  assert.equal(isOffPeakAt(price, Date.parse(busy)), false);
  assert.equal(isOffPeakAt(price, Date.parse(offPeak)), true);
  // Window boundaries: 08:00 is busy again and 22:00 is off-peak again.
  assert.equal(isOffPeakAt(price, Date.parse('2026-11-20T00:00:00.000Z')), false); // 08:00
  assert.equal(isOffPeakAt(price, Date.parse('2026-11-19T23:59:59.000Z')), true); // 07:59:59
  assert.equal(isOffPeakAt(price, Date.parse('2026-11-20T14:00:00.000Z')), true); // 22:00
  assert.equal(isOffPeakAt(price, Date.parse('2026-11-20T13:59:59.000Z')), false); // 21:59:59
  // The off-peak window wraps over midnight (22:00 -> 08:00 next day).
  assert.equal(isOffPeakAt(price, Date.parse('2026-11-20T16:30:00.000Z')), true); // 00:30
  assert.deepEqual(priceRatesAt(price, Date.parse(busy)), {
    inputCnyPerMillion: 2,
    outputCnyPerMillion: 8,
    cachedInputCnyPerMillion: 0.04,
  });
  assert.deepEqual(priceRatesAt(price, Date.parse(offPeak)), {
    inputCnyPerMillion: 1,
    outputCnyPerMillion: 4,
    cachedInputCnyPerMillion: 0.02,
  });
  // 0.6M plain input + 0.4M cache-hit input + 0.5M output.
  assert.equal(computeCostCny(1000000, 500000, price, 400000, Date.parse(busy)), 5.216);
  assert.equal(computeCostCny(1000000, 500000, price, 400000, Date.parse(offPeak)), 2.608);
  // Flat prices without offPeak keep the old behaviour, including the 3/4 arg signature.
  const flat = { inputCnyPerMillion: 2, outputCnyPerMillion: 3, cachedInputCnyPerMillion: 0.5 };
  assert.equal(computeCostCny(1000000, 500000, flat), 3.5);
  // The window is evaluated in the configured zone, not in the host's zone.
  const tokyo = { ...price, offPeak: { ...price.offPeak, timeZone: 'Asia/Tokyo' } };
  assert.equal(pricingLocalHour(Date.parse('2026-11-20T14:30:00.000Z'), 'Asia/Tokyo'), 23);
  assert.equal(isOffPeakAt(tokyo, Date.parse('2026-11-20T14:30:00.000Z')), true);
  assert.equal(pricingLocalHour(Date.parse('2026-11-20T14:30:00.000Z'), 'UTC'), 14);
});

// --- Synthetic A/B interval fixture (hand-computed expectations) -------------
// A small hand-designed ledger interval that exercises the same rules as the
// original replay: two models, cached-input discount, and the DeepSeek off-peak
// window (local 22:00-08:00 Asia/Shanghai) crossed mid-interval. Every token
// count is round and every expected constant below is derived by hand from
// docs/pricing.md (no import of the gateway's own pricing functions).
//   calibration anchor: local 21:48
//   A boundary:         local 22:00 (last busy-window record before the switch)
//   B boundary:         end of the interval
const A_B_CALIBRATION_TS = '2026-11-20T13:48:00.000Z';
const A_BOUNDARY_TS = '2026-11-20T14:00:00.000Z';
const A_B_RECORDS = [
  { ts: '2026-11-20T13:50:00.000Z', model: 'kimi-k3.1-pro', promptTokens: 1000, completionTokens: 100, cacheTokens: 0, totalTokens: 1100 },
  { ts: '2026-11-20T13:55:00.000Z', model: 'deepseek-v4.1-flash-1017', promptTokens: 2000, completionTokens: 200, cacheTokens: 1000, totalTokens: 2200 },
  { ts: '2026-11-20T14:05:00.000Z', model: 'deepseek-v4.1-flash-1017', promptTokens: 4000, completionTokens: 400, cacheTokens: 2000, totalTokens: 4400 },
  { ts: '2026-11-20T14:10:00.000Z', model: 'kimi-k3.1-pro', promptTokens: 2000, completionTokens: 200, cacheTokens: 1000, totalTokens: 2200 },
  { ts: '2026-11-20T15:30:00.000Z', model: 'deepseek-v4.1-flash-1017', promptTokens: 8000, completionTokens: 800, cacheTokens: 0, totalTokens: 8800 },
  { ts: '2026-11-20T18:00:00.000Z', model: 'deepseek-v4.1-flash-1017', promptTokens: 16000, completionTokens: 1600, cacheTokens: 8000, totalTokens: 17600 },
  { ts: '2026-11-20T19:15:00.000Z', model: 'kimi-k3.1-pro', promptTokens: 3000, completionTokens: 300, cacheTokens: 1500, totalTokens: 3300 },
];
const REAL_PRICES = [
  { model: 'kimi-k3.1-pro', inputCnyPerMillion: 13, outputCnyPerMillion: 68, cachedInputCnyPerMillion: 1.3 },
  {
    model: MODEL,
    inputCnyPerMillion: 2,
    outputCnyPerMillion: 8,
    cachedInputCnyPerMillion: 0.04,
    offPeak: {
      startHour: 22,
      endHour: 8,
      timeZone: 'Asia/Shanghai',
      inputCnyPerMillion: 1,
      outputCnyPerMillion: 4,
      cachedInputCnyPerMillion: 0.02,
    },
  },
];
const priceForRecord = (record) => REAL_PRICES.find((price) => price.model === record.model);
const costForRecords = (records, { zoned }) => records.reduce(
  (sum, record) => {
    const price = priceForRecord(record);
    const effective = zoned || price.model === 'kimi-k3.1-pro'
      ? price
      : { inputCnyPerMillion: price.inputCnyPerMillion, outputCnyPerMillion: price.outputCnyPerMillion, cachedInputCnyPerMillion: price.cachedInputCnyPerMillion };
    return sum + computeCostCny(record.promptTokens, record.completionTokens, effective, record.cacheTokens, Date.parse(record.ts));
  },
  0,
);

test('A->B synthetic ledger replay: time-of-day pricing removes most of the drift', async (t) => {
  const usageLines = A_B_RECORDS.map((record) => ({
    ...record,
    keyId: 'account-c',
    key: '账号C',
    keySuffix: 'a1b2',
    requestId: `replay-${record.ts}`,
    attempt: 1,
    status: 200,
    latencyMs: 1,
    outcome: 'success',
  }));
  const gateway = await startGateway(t, makeConfig('http://127.0.0.1:1', { modelPrices: REAL_PRICES }), { usageLines });
  await waitFor(
    () => {
      try {
        return fs.readFileSync(gateway.logPath, 'utf8').includes('usage ledger replayed') ? true : null;
      } catch {
        return null;
      }
    },
    { label: 'A/B ledger replay log' },
  );

  const recordsAfterA = A_B_RECORDS.filter((record) => record.ts > A_BOUNDARY_TS);
  const expectedTokensAfterA = recordsAfterA.reduce(
    (sum, record) => sum + record.promptTokens + record.completionTokens,
    0,
  );
  assert.equal(expectedTokensAfterA, 36300, 'A->B token delta matches the synthetic records');
  const expectedNewAtoB = costForRecords(recordsAfterA, { zoned: true });
  const expectedLegacyAtoB = costForRecords(recordsAfterA, { zoned: false });
  const expectedNewTotal = costForRecords(A_B_RECORDS, { zoned: true });

  const withAnchor = JSON.parse(
    (await getDashboard(gateway, `?${calibrationParam('account-c', A_B_CALIBRATION_TS)}`)).text,
  );
  const deepseekPrice = withAnchor.modelPrices.find((price) => price.model === MODEL);
  assert.deepEqual(deepseekPrice.offPeak, {
    startHour: 22,
    endHour: 8,
    timeZone: 'Asia/Shanghai',
    inputCnyPerMillion: 1,
    outputCnyPerMillion: 4,
    cachedInputCnyPerMillion: 0.02,
  });
  assert.equal('offPeak' in withAnchor.modelPrices.find((price) => price.model === 'kimi-k3.1-pro'), false);
  const atB = withAnchor.accounts.find((account) => account.id === 'account-c');
  assert.equal(atB.usage[0].model, 'deepseek-v4.1-flash-1017', 'usage rows are sorted by model');
  assert.ok(Math.abs(atB.totalCostCny - expectedNewTotal) < 1e-6, 'dashboard total uses busy/off-peak prices');
  const totalTokens = atB.usage.reduce(
    (sum, row) => sum + row.totalInputTokens + row.totalOutputTokens,
    0,
  );
  assert.equal(totalTokens, 39600, 'tokens are not affected by pricing');

  const atA = JSON.parse((await getDashboard(gateway, `?${calibrationParam('account-c', A_BOUNDARY_TS)}`)).text)
    .accounts.find((account) => account.id === 'account-c');
  assert.ok(Math.abs(atA.calibrationCostCny - 0.023440000000000003) < 1e-6, 'A-boundary calibration cost');
  assert.ok(Math.abs((atB.totalCostCny - atA.calibrationCostCny) - expectedNewAtoB) < 2e-6, 'A->B replay cost');

  // Frozen hand-computed constants for the synthetic fixture:
  assert.ok(Math.abs(expectedNewAtoB - 0.09915) < 1e-9, 'fixed new A->B cost');
  assert.ok(Math.abs(expectedLegacyAtoB - 0.12855) < 1e-9, 'fixed legacy A->B cost');
  assert.ok(Math.abs(expectedNewTotal - 0.12259) < 1e-9, 'fixed new total since the calibration anchor');

  // The always-busy rule over-estimates the interval; the time-of-day rule is
  // closer to the hand-computed platform-equivalent value.
  const referenceCost = 0.09915000;
  const legacyError = Math.abs(expectedLegacyAtoB - referenceCost);
  const newError = Math.abs(expectedNewAtoB - referenceCost);
  assert.ok(legacyError > newError, 'the fixed rule must not increase the drift');
  assert.ok(Math.abs((expectedLegacyAtoB - expectedNewAtoB) - 0.02940000) < 1e-9);

  // Kimi rows have no time-of-day prices, so all of the change comes from the
  // DeepSeek off-peak rate.
  const kimiAfterA = recordsAfterA.filter((record) => record.model === 'kimi-k3.1-pro');
  const deepseekAfterA = recordsAfterA.filter((record) => record.model !== 'kimi-k3.1-pro');
  assert.ok(Math.abs(costForRecords(kimiAfterA, { zoned: true }) - 0.06975) < 1e-9);
  assert.ok(Math.abs(costForRecords(deepseekAfterA, { zoned: false }) - 0.0588) < 1e-9);
  assert.ok(Math.abs(costForRecords(deepseekAfterA, { zoned: true }) - 0.0294) < 1e-9);
});

test('usage pricing prefers the upstream response model and falls back to the request model', async (t) => {
  await t.test('response model wins over a request alias', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
    mock.queue({
      type: 'json',
      status: 200,
      payload: {
        model: MODEL,
        usage: { prompt_tokens: 1000000, completion_tokens: 500000, total_tokens: 1500000 },
      },
    });
    const aliasBody = JSON.stringify({ model: 'alias-routed-model', messages: [] });
    const response = await request(gateway.port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(aliasBody)) },
      body: aliasBody,
    });
    assert.equal(response.status, 200);
    const lines = await waitForFileLines(gateway.usagePath, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.model, MODEL, 'ledger must price the response model, not the request alias');

    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.deepEqual(account.usage, [
      {
        model: MODEL,
        todayInputTokens: 1000000,
        todayOutputTokens: 500000,
        todayCacheTokens: 0,
        totalInputTokens: 1000000,
        totalOutputTokens: 500000,
        totalCacheTokens: 0,
      },
    ]);
    assert.equal(account.calibrationCostCny, 3.5, 'priced via the response model');
    const spendingRow = dashboard.usageSpending.days.find((row) => row.accountId === TEST_KEYS[0].id);
    assert.ok(spendingRow);
    assert.ok(spendingRow.models.some((row) => row.model === MODEL),
      'the spending model breakdown also uses the response model');
    assert.ok(!spendingRow.models.some((row) => row.model === 'alias-routed-model'),
      'the request alias never becomes a spending model identity');
  });

  await t.test('request model is used when the response omits model', async () => {
    const mock = await startMock(t);
    const gateway = await startGateway(t, makeConfig(mock.url, { keys: [cloneKeys()[0]] }));
    mock.queue({
      type: 'json',
      status: 200,
      payload: { usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } },
    });
    const fallbackBody = JSON.stringify({ model: 'fallback-alias-model', messages: [] });
    const response = await request(gateway.port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(fallbackBody)) },
      body: fallbackBody,
    });
    assert.equal(response.status, 200);
    const lines = await waitForFileLines(gateway.usagePath, 1);
    assert.equal(JSON.parse(lines[0]).model, 'fallback-alias-model');
    const dashboard = JSON.parse(
      (await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`)).text,
    );
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.deepEqual(account.usage, [
      {
        model: 'fallback-alias-model',
        todayInputTokens: 2,
        todayOutputTokens: 1,
        todayCacheTokens: 0,
        totalInputTokens: 2,
        totalOutputTokens: 1,
        totalCacheTokens: 0,
      },
    ]);
    assert.equal(account.calibrationCostCny, null, 'unpriced fallback model cannot yield a cost');
    const fallbackSpending = dashboard.usageSpending.days.find((row) => row.accountId === TEST_KEYS[0].id);
    assert.ok(fallbackSpending);
    assert.ok(fallbackSpending.models.some((row) =>
      row.model === 'fallback-alias-model' && row.costCny === 0 && row.unpricedRequests === 1),
    'the fallback model stays named and unpriced in the spending breakdown');
  });
});
test('dashboard calibration costs, CORS and query validation follow the contract', async (t) => {
  const mock = await startMock(t);
  const dir = makeTempDir(t);
  const now = Date.now();
  const timestamp1 = new Date(now - 5000).toISOString();
  const timestamp2 = new Date(now - 3000).toISOString();
  const timestamp3 = new Date(now - 1000).toISOString();
  const between = new Date(now - 4000).toISOString();
  const usageLines = [
    {
      ts: timestamp1,
      requestId: 'seed-1',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 1000000,
      completionTokens: 500000,
      cacheTokens: 0,
      totalTokens: 1500000,
      latencyMs: 10,
      outcome: 'success',
    },
    {
      ts: timestamp2,
      requestId: 'seed-2',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 500000,
      completionTokens: 0,
      cacheTokens: 0,
      totalTokens: 500000,
      latencyMs: 10,
      outcome: 'success',
    },
    {
      ts: timestamp3,
      requestId: 'seed-3',
      attempt: 1,
      keyId: TEST_KEYS[1].id,
      key: TEST_KEYS[1].name,
      keySuffix: '0002',
      model: MODEL,
      status: 200,
      promptTokens: 2000000,
      completionTokens: 0,
      cacheTokens: 1000000,
      totalTokens: 2000000,
      latencyMs: 10,
      outcome: 'success',
    },
    'this line is corrupted and must be ignored',
    { ts: 'not-a-timestamp', keyId: TEST_KEYS[0].id },
    { ts: timestamp1, keyId: 'removed-account', model: MODEL, promptTokens: 10, completionTokens: 10, totalTokens: 20 },
  ];
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config, { dir, usageLines });

  const startupLog = await waitFor(
    () => {
      try {
        const text = fs.readFileSync(gateway.logPath, 'utf8');
        return text.includes('usage ledger replayed') ? text : null;
      } catch {
        return null;
      }
    },
    { label: 'ledger replay log' },
  );
  // The unknown-id record is no longer dropped: it is kept as a deleted-account
// aggregate (contract §3.1), so it counts as valid and is reported separately.
  assert.match(startupLog, /usage ledger replayed: 4 valid record\(s\), 2 invalid line\(s\) ignored, 1 deleted-account line\(s\) kept in aggregates/);
  assert.ok(!startupLog.includes('this line is corrupted'), 'corrupted ledger content must not be logged');
  assert.ok(!startupLog.includes('not-a-timestamp'), 'invalid ledger content must not be logged');

  // URLSearchParams must decode %2C encoded commas.
  const encoded = calibrationParam(TEST_KEYS[0].id, between);
  const response = await getDashboard(gateway, `?${encoded}`);
  assert.equal(response.status, 200, response.text);
  const dashboard = JSON.parse(response.text);
  assert.ok(Number.isFinite(Date.parse(dashboard.asOf)));
  const accountA = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(accountA.status, 'available');
  assert.equal(accountA.calibrationCostCny, 3.5, 'cost includes only records up to the calibration time');
  assert.equal(accountA.concurrency, 0);
  const expectedTodayInput = shanghaiDateKey(Date.parse(timestamp1)) === shanghaiDateKey(now) ? 1500000 : 0;
  const expectedTodayOutput = shanghaiDateKey(Date.parse(timestamp1)) === shanghaiDateKey(now) ? 500000 : 0;
  assert.equal(accountA.usage[0].totalInputTokens, 1500000);
  assert.equal(accountA.usage[0].totalOutputTokens, 500000);
  assert.equal(accountA.usage[0].todayInputTokens, expectedTodayInput);
  assert.equal(accountA.usage[0].todayOutputTokens, expectedTodayOutput);
  assert.equal(accountA.usage[0].totalCacheTokens, 0);
  assert.equal(accountA.usage[0].todayCacheTokens, 0);
  const accountB = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[1].id);
  assert.equal('calibrationCostCny' in accountB, false);
  assert.equal(accountB.usage[0].totalInputTokens, 2000000);
  assert.equal(accountB.usage[0].totalCacheTokens, 1000000, 'cache hits stay inside the input tokens');
  assert.ok(accountB.usage[0].totalCacheTokens <= accountB.usage[0].totalInputTokens);

  // Empty usage account calibration is exactly 0.
  const emptyCalibration = await getDashboard(
    gateway,
    `?${calibrationParam(TEST_KEYS[2].id, new Date().toISOString())}`,
  );
  assert.equal(emptyCalibration.status, 200);
  const emptyAccount = JSON.parse(emptyCalibration.text).accounts.find((entry) => entry.id === TEST_KEYS[2].id);
  assert.equal(emptyAccount.calibrationCostCny, 0);
  assert.equal(emptyAccount.status, 'disabled');

  // Multiple calibration params + query at the current time equals full cost.
  const multi = await getDashboard(
    gateway,
    `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}&${calibrationParam(TEST_KEYS[1].id, new Date().toISOString())}`,
  );
  assert.equal(multi.status, 200);
  const multiDashboard = JSON.parse(multi.text);
  assert.equal(multiDashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id).calibrationCostCny, 4.5);
  // 1,000,000 of the 2,000,000 prompt tokens are cache hits at 0.5 instead of 2.
  assert.equal(multiDashboard.accounts.find((entry) => entry.id === TEST_KEYS[1].id).calibrationCostCny, 2.5);

  // Calibration before every record is 0.
  const before = await getDashboard(
    gateway,
    `?${calibrationParam(TEST_KEYS[0].id, new Date(now - 60000).toISOString())}`,
  );
  assert.equal(before.status, 200);
  assert.equal(JSON.parse(before.text).accounts.find((entry) => entry.id === TEST_KEYS[0].id).calibrationCostCny, 0);

  // Duplicate, malformed and invalid timestamps are 400.
  for (const query of [
    `?${calibrationParam(TEST_KEYS[0].id, between)}&${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`,
    '?calibration=no-comma',
    `?calibration=${encodeURIComponent(`${TEST_KEYS[0].id},not-a-date`)}`,
    '?calibration=account-a%2C',
  ]) {
    const bad = await getDashboard(gateway, query);
    assert.equal(bad.status, 400, `query ${query} must be rejected`);
    assert.equal(JSON.parse(bad.text).error.code, 'INVALID_CALIBRATION');
  }

  // Unknown but well-formed account id is ignored (stale localStorage must not break the page).
  const unknown = await getDashboard(gateway, `?${calibrationParam('unknown-account', new Date().toISOString())}`);
  assert.equal(unknown.status, 200);
  assert.equal(JSON.parse(unknown.text).accounts.length, 3);

  // CORS: only loopback origins get a reflected origin, never a wildcard.
  const allowedOrigin = 'http://127.0.0.1:61608';
  const cors = await request(gateway.port, {
    path: '/api/admin/dashboard',
    headers: { origin: allowedOrigin, accept: 'application/json' },
  });
  assert.equal(cors.headers['access-control-allow-origin'], allowedOrigin);
  assert.match(String(cors.headers.vary), /Origin/);
  assert.notEqual(cors.headers['access-control-allow-origin'], '*');

  const evilOrigin = 'https://evil.example';
  const noCors = await request(gateway.port, {
    path: '/api/admin/dashboard',
    headers: { origin: evilOrigin, accept: 'application/json' },
  });
  assert.equal(noCors.status, 403);
  assert.equal(JSON.parse(noCors.text).error.code, 'FORBIDDEN');
  assert.equal(noCors.headers['access-control-allow-origin'], undefined);
  assert.ok(!noCors.text.includes(evilOrigin), '403 must not echo the Origin header');

  const preflight = await request(gateway.port, {
    method: 'OPTIONS',
    path: '/api/admin/dashboard',
    headers: {
      origin: allowedOrigin,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'accept, content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], allowedOrigin);
  assert.match(String(preflight.headers['access-control-allow-headers']), /Accept/);
  assert.match(String(preflight.headers['access-control-allow-headers']), /Content-Type/);
  assert.match(String(preflight.headers['access-control-allow-methods']), /GET/);

  const evilPreflight = await request(gateway.port, {
    method: 'OPTIONS',
    path: '/api/admin/dashboard',
    headers: { origin: evilOrigin, 'access-control-request-method': 'GET' },
  });
  assert.equal(evilPreflight.status, 403);
  assert.equal(evilPreflight.headers['access-control-allow-origin'], undefined);

  const wrongMethod = await request(gateway.port, {
    method: 'POST',
    path: '/api/admin/dashboard',
    headers: { 'content-length': '0' },
  });
  assert.equal(wrongMethod.status, 405);

  assert.equal(mock.requests.length, 0, 'dashboard reads must not touch upstream');
});

// ---------------------------------------------------------------------------
// 11b. DSH desktop renderer origin (dsh-app://app) read-only dashboard boundary
// ---------------------------------------------------------------------------

test('DSH desktop origin can read the dashboard over HTTP but nothing else', async (t) => {
  const mock = await startMock(t);
  const timestamp = new Date(Date.now() - 60000).toISOString();
  const usageLines = [
    {
      ts: timestamp,
      requestId: 'desktop-seed-1',
      attempt: 1,
      keyId: TEST_KEYS[0].id,
      key: TEST_KEYS[0].name,
      keySuffix: '0001',
      model: MODEL,
      status: 200,
      promptTokens: 1000000,
      completionTokens: 500000,
      cacheTokens: 0,
      totalTokens: 1500000,
      latencyMs: 10,
      outcome: 'success',
    },
  ];
  const gateway = await startGateway(t, makeConfig(mock.url), { usageLines });
  const after = new Date().toISOString();

  await t.test('GET dashboard with the desktop origin returns the snapshot and echoes the exact origin', async () => {
    const response = await request(gateway.port, {
      path: '/api/admin/dashboard',
      headers: { origin: DSH_DESKTOP_ORIGIN, accept: 'application/json' },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
    assert.notEqual(response.headers['access-control-allow-origin'], '*');
    assert.match(String(response.headers.vary), /Origin/);
    assert.match(String(response.headers['access-control-allow-methods']), /GET/);
    assert.match(String(response.headers['access-control-allow-methods']), /OPTIONS/);
    const dashboard = JSON.parse(response.text);
    assert.ok(Number.isFinite(Date.parse(dashboard.asOf)));
    assert.deepEqual(dashboard.accounts.map((account) => account.id), FIXED_IDS);
    const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
    assert.deepEqual(account.usage, [
      {
        model: MODEL,
        todayInputTokens: 1000000,
        todayOutputTokens: 500000,
        todayCacheTokens: 0,
        totalInputTokens: 1000000,
        totalOutputTokens: 500000,
        totalCacheTokens: 0,
      },
    ]);
    assert.equal(mock.requests.length, 0, 'desktop dashboard reads must not touch upstream');
  });

  await t.test('GET dashboard with calibration query keeps working for the desktop origin', async () => {
    const query = `?${calibrationParam(TEST_KEYS[0].id, after)}&${calibrationParam(TEST_KEYS[1].id, after)}`;
    const response = await request(gateway.port, {
      path: `${READ_ONLY_DASHBOARD_PATH}${query}`,
      headers: { origin: DSH_DESKTOP_ORIGIN, accept: 'application/json' },
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
    const dashboard = JSON.parse(response.text);
    assert.equal(dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id).calibrationCostCny, 3.5);
    assert.equal(dashboard.accounts.find((entry) => entry.id === TEST_KEYS[1].id).calibrationCostCny, 0);
    const invalid = await request(gateway.port, {
      path: `${READ_ONLY_DASHBOARD_PATH}?calibration=no-comma`,
      headers: { origin: DSH_DESKTOP_ORIGIN, accept: 'application/json' },
    });
    assert.equal(invalid.status, 400, 'query validation still applies to the desktop origin');
    assert.equal(JSON.parse(invalid.text).error.code, 'INVALID_CALIBRATION');
    assert.equal(mock.requests.length, 0);
  });

  await t.test('OPTIONS preflight from the desktop origin succeeds with 204 and no wildcard', async () => {
    const response = await request(gateway.port, {
      method: 'OPTIONS',
      path: '/api/admin/dashboard',
      headers: {
        origin: DSH_DESKTOP_ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'accept, content-type',
      },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
    assert.match(String(response.headers.vary), /Origin/);
    assert.match(String(response.headers['access-control-allow-methods']), /GET/);
    assert.match(String(response.headers['access-control-allow-headers']), /Accept/);
    assert.match(String(response.headers['access-control-allow-headers']), /Content-Type/);

    const withQuery = await request(gateway.port, {
      method: 'OPTIONS',
      path: `${READ_ONLY_DASHBOARD_PATH}?${calibrationParam(TEST_KEYS[0].id, after)}`,
      headers: { origin: DSH_DESKTOP_ORIGIN, 'access-control-request-method': 'GET' },
    });
    assert.equal(withQuery.status, 204);
    assert.equal(withQuery.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
    assert.equal(mock.requests.length, 0);
  });

  await t.test('the desktop origin is still rejected on status, admin writes and proxy paths', async () => {
    const adminPath = `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/disable`;
    const cases = [
      { label: 'status GET', method: 'GET', path: '/admin/status' },
      { label: 'status HEAD', method: 'HEAD', path: '/admin/status' },
      { label: 'admin disable', method: 'POST', path: adminPath, headers: adminHeaders() },
      { label: 'admin enable', method: 'POST', path: `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/enable`, headers: adminHeaders() },
      { label: 'unknown admin path', method: 'GET', path: '/admin/does-not-exist' },
      { label: 'dashboard POST write attempt', method: 'POST', path: '/api/admin/dashboard', headers: { 'content-length': '0' } },
      { label: 'dashboard DELETE', method: 'DELETE', path: '/api/admin/dashboard' },
      { label: 'dashboard path with suffix', method: 'GET', path: '/api/admin/dashboard/extra' },
      { label: 'dashboard path traversal', method: 'GET', path: '/api/admin/dashboard/../status' },
      { label: 'proxy GET', method: 'GET', path: '/v1/models' },
      { label: 'proxy chat completion', method: 'POST', path: '/v1/chat/completions', body: JSON.stringify({ model: MODEL, messages: [] }) },
      { label: 'root', method: 'GET', path: '/' },
    ];
    for (const testCase of cases) {
      const headers = { origin: DSH_DESKTOP_ORIGIN, ...(testCase.headers || {}) };
      if (testCase.body !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(testCase.body));
      }
      const response = await request(gateway.port, {
        method: testCase.method,
        path: testCase.path,
        headers,
        body: testCase.body,
      });
      assert.equal(response.status, 403, `${testCase.label} must be forbidden for the desktop origin`);
      if (testCase.method !== 'HEAD') {
        assert.equal(JSON.parse(response.text).error.code, 'FORBIDDEN', testCase.label);
        assert.ok(!response.text.includes(DSH_DESKTOP_ORIGIN), '403 must not echo the desktop Origin');
        assert.equal(response.headers['access-control-allow-origin'], undefined, testCase.label);
        assert.equal(mock.requests.length, 0, `${testCase.label} must never reach upstream`);
      }
    }
    assert.equal(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state, 'healthy', 'no admin write was applied');
    assert.equal(mock.requests.length, 0, 'desktop origin traffic never reaches upstream');
  });

  await t.test('look-alike schemes and hosts are still rejected', async () => {
    for (const origin of [
      'dsh-app://APP',
      'dsh-app://app/',
      'dsh-app://app.evil.com',
      'dsh-app://evil.example',
      'dsh-app://app:1234',
      'Dsh-App://app',
      'dsh_app://app',
      'dsh-app:app',
      'file://',
      'file:///C:/Windows/win.ini',
      'null',
    ]) {
      const response = await request(gateway.port, {
        path: '/api/admin/dashboard',
        headers: { origin, accept: 'application/json' },
      });
      assert.equal(response.status, 403, `Origin ${origin} must be rejected even on the dashboard`);
      assert.equal(JSON.parse(response.text).error.code, 'FORBIDDEN');
      assert.ok(!response.text.includes(origin), '403 must not echo the Origin value');
      assert.equal(response.headers['access-control-allow-origin'], undefined, origin);
    }
    assert.equal(mock.requests.length, 0);
  });

  await t.test('loopback origins and Origin-less clients keep their previous behaviour', async () => {
    const loopbackOrigin = `http://127.0.0.1:${mock.server.address().port}`;
    const dashboard = await request(gateway.port, {
      path: '/api/admin/dashboard',
      headers: { origin: loopbackOrigin, accept: 'application/json' },
    });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.headers['access-control-allow-origin'], loopbackOrigin);
    const status = await request(gateway.port, { path: '/admin/status', headers: { origin: loopbackOrigin } });
    assert.equal(status.status, 200, 'loopback origins may still use status');
    const noOrigin = await getDashboard(gateway);
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);
    assert.match(String(noOrigin.headers.vary), /Origin/);
    assert.equal(mock.requests.length, 0);
  });
});

test('usage ledger replay recovers aggregates after a restart', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config);
  mock.queue(jsonResponse(usagePayload(10, 5)), jsonResponse(usagePayload(7, 3)));
  await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitForFileLines(gateway.usagePath, 2);
  const statusBefore = await getStatus(gateway);
  const dashboardBefore = JSON.parse((await getDashboard(gateway)).text);

  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const statusAfter = await getStatus(restarted);
  const entryBefore = statusEntry(statusBefore, TEST_KEYS[0].id);
  const entryAfter = statusEntry(statusAfter, TEST_KEYS[0].id);
  assert.deepEqual(entryAfter.today, entryBefore.today);
  assert.deepEqual(entryAfter.total, entryBefore.total);
  const dashboardAfter = JSON.parse((await getDashboard(restarted)).text);
  assert.deepEqual(
    dashboardAfter.accounts.find((entry) => entry.id === TEST_KEYS[0].id).usage,
    dashboardBefore.accounts.find((entry) => entry.id === TEST_KEYS[0].id).usage,
  );

  mock.queue(jsonResponse(usagePayload(1, 1)));
  const response = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 200);
  const lines = await waitForFileLines(restarted.usagePath, 3);
  assert.equal(lines.length, 3, 'restart must append to the existing ledger');
});

test('usage ledger replay restores lastUsedAt for status without moving queue markers', async (t) => {
  const mock = await startMock(t);
  const now = Date.now();
  const staleB = new Date(now - 60000).toISOString();
  const olderA = new Date(now - 40000).toISOString();
  const newestB = new Date(now - 30000).toISOString();
  const record = (ts, keyId) => ({
    ts,
    requestId: `replay-active-${keyId}-${ts}`,
    attempt: 1,
    keyId,
    key: keyId,
    keySuffix: '0000',
    model: MODEL,
    status: 200,
    promptTokens: 0,
    completionTokens: 0,
    cacheTokens: 0,
    totalTokens: 0,
    latencyMs: 1,
    outcome: 'success',
  });
  // Both accounts have several records; B's newest record is written before its
  // stale line, so a naive "last line wins" replay would pick the wrong time.
  const usageLines = [
    record(staleB, TEST_KEYS[1].id),
    record(olderA, TEST_KEYS[0].id),
    record(newestB, TEST_KEYS[1].id),
  ];
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, { keys: cloneKeys({ 'account-c': { enabled: true } }) }),
    { usageLines },
  );
  const byId = (accounts, id) => accounts.find((account) => account.id === id);

  const status = await getStatus(gateway);
  assert.equal(Date.parse(statusEntry(status, TEST_KEYS[0].id).lastUsedAt), Date.parse(olderA));
  assert.equal(
    Date.parse(statusEntry(status, TEST_KEYS[1].id).lastUsedAt),
    Date.parse(newestB),
    'replay keeps the max ts per account instead of the last line',
  );

  // Replay restores lastUsedAt for /admin/status, but the dashboard markers are
  // queue positions: the configured head is 使用中 even though 账号B owns the
  // newest history.
  let accounts = await getDashboardAccounts(gateway);
  assert.equal(byId(accounts, TEST_KEYS[0].id).active, true);
  assert.equal(byId(accounts, TEST_KEYS[0].id).preferred, false);
  assert.equal(byId(accounts, TEST_KEYS[1].id).active, false);
  assert.equal(byId(accounts, TEST_KEYS[1].id).preferred, true);
  assert.equal(accounts.filter((account) => account.active).length, 1);
  assert.equal(accounts.filter((account) => account.preferred).length, 1);

  // Sorting swaps the markers immediately and never rewrites lastUsedAt.
  const reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  accounts = await getDashboardAccounts(gateway);
  assert.equal(byId(accounts, TEST_KEYS[1].id).active, true);
  assert.equal(byId(accounts, TEST_KEYS[1].id).preferred, false);
  assert.equal(byId(accounts, TEST_KEYS[0].id).preferred, true);
  assert.equal(
    Date.parse(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).lastUsedAt),
    Date.parse(olderA),
    'sorting never rewrites lastUsedAt',
  );

  // Live attempts keep working and update lastUsedAt as usual; the labels still
  // follow the queue, not the latest request.
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(served.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[1].key);
  accounts = await getDashboardAccounts(gateway);
  assert.equal(byId(accounts, TEST_KEYS[1].id).active, true);
  assert.equal(byId(accounts, TEST_KEYS[1].id).preferred, false);
  assert.equal(byId(accounts, TEST_KEYS[0].id).preferred, true);
});

// ---------------------------------------------------------------------------
// 12. admin endpoints
// ---------------------------------------------------------------------------

test('admin status and enable/disable endpoints follow the contract', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));

  const statusResponse = await request(gateway.port, { path: '/admin/status' });
  assert.equal(statusResponse.status, 200);
  const status = JSON.parse(statusResponse.text);
  assert.equal(status.version, '1');
  assert.ok(Number.isInteger(status.uptimeSec) && status.uptimeSec >= 0);
  assert.equal(status.keys.length, 3);
  assert.deepEqual(status.keys.map((entry) => entry.id), FIXED_IDS);
  for (const entry of status.keys) {
    assert.equal(typeof entry.name, 'string');
    assert.match(entry.keySuffix, /^(0001|0002|0003)$/);
    assert.ok(['healthy', 'cooldown', 'disabled'].includes(entry.state));
    assert.equal(typeof entry.enabled, 'boolean');
    assert.ok(Number.isInteger(entry.inFlight));
    assert.ok(Number.isInteger(entry.fails));
    assert.ok(Number.isInteger(entry.consecutiveAuthFailures));
    assert.ok(Number.isInteger(entry.backoffLevel));
    assert.equal(entry.cooldownUntil, null);
    assert.equal(typeof entry.today.requests, 'number');
    assert.equal(typeof entry.total.totalTokens, 'number');
    assert.ok(!FULL_TEST_KEYS.includes(entry.key));
  }
  assert.equal(statusEntry(status, TEST_KEYS[2].id).state, 'disabled');
  assert.equal(statusEntry(status, TEST_KEYS[0].id).state, 'healthy');

  const disableResponse = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/disable`,
    headers: adminHeaders(),
  });
  assert.equal(disableResponse.status, 200);
  assert.deepEqual(JSON.parse(disableResponse.text), { ok: true, name: TEST_KEYS[0].name, state: 'disabled' });
  assert.equal(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state, 'disabled');

  mock.queue(jsonResponse(usagePayload(1, 1)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[1].key, 'disabled key must be skipped');

  const enableResponse = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/enable`,
    headers: adminHeaders(),
  });
  assert.equal(enableResponse.status, 200);
  assert.equal(JSON.parse(enableResponse.text).state, 'healthy');
  assert.ok(!enableResponse.text.includes(TEST_KEYS[0].key));

  const adminCallCount = mock.requests.length;
  const unknown = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodeURIComponent('不存在')}/enable`,
    headers: adminHeaders(),
  });
  assert.equal(unknown.status, 404);
  assert.equal(JSON.parse(unknown.text).error.code, 'UNKNOWN_KEY');

  const wrongMethod = await request(gateway.port, {
    path: `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/enable`,
    headers: adminHeaders(),
  });
  assert.equal(wrongMethod.status, 405);
  assert.equal(JSON.parse(wrongMethod.text).error.code, 'METHOD_NOT_ALLOWED');

  const statusWrongMethod = await request(gateway.port, {
    method: 'POST',
    path: '/admin/status',
    headers: { 'content-length': '0' },
  });
  assert.equal(statusWrongMethod.status, 405);

  const unknownAdmin = await request(gateway.port, { path: '/admin/does-not-exist' });
  assert.equal(unknownAdmin.status, 404);
  assert.equal(mock.requests.length, adminCallCount, 'admin requests must never be proxied');
});

test('enable overrides a config-disabled key in memory; restart restores the config', async (t) => {
  const mock = await startMock(t);
  const disabledKey = { ...TEST_KEYS[2], enabled: false };
  const config = makeConfig(mock.url, { keys: [disabledKey] });
  const gateway = await startGateway(t, config);
  const enabledName = encodeURIComponent(disabledKey.name);
  const enablePath = `/admin/keys/${enabledName}/enable`;

  const before = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(before.status, 503, 'config-disabled key is not usable before enable');

  const noHeader = await request(gateway.port, { method: 'POST', path: enablePath });
  assert.equal(noHeader.status, 403);
  assert.equal(JSON.parse(noHeader.text).error.code, 'FORBIDDEN');

  const enableResponse = await request(gateway.port, { method: 'POST', path: enablePath, headers: adminHeaders() });
  assert.equal(enableResponse.status, 200);
  assert.deepEqual(JSON.parse(enableResponse.text), {
    ok: true,
    name: disabledKey.name,
    state: 'healthy',
  }, 'enabled key must not report ok:true with a disabled state');

  const status = await getStatus(gateway);
  const entry = statusEntry(status, disabledKey.id);
  assert.equal(entry.state, 'healthy');
  assert.equal(entry.enabled, true);
  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  assert.equal(dashboard.accounts[0].status, 'available');

  mock.queue(jsonResponse(usagePayload(3, 2)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200, 'runtime-enabled config-disabled key must serve traffic');
  assert.equal(mock.requests.length, 1);
  assert.equal(authKeyFrom(mock.requests[0]), disabledKey.key);

  const onDisk = JSON.parse(fs.readFileSync(gateway.configPath, 'utf8'));
  assert.equal(onDisk.keys[0].enabled, false, 'enable must not rewrite the config file');

  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const restartedStatus = statusEntry(await getStatus(restarted), disabledKey.id);
  assert.equal(restartedStatus.state, 'disabled');
  assert.equal(restartedStatus.enabled, false);
  const afterRestart = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(afterRestart.status, 503, 'config enabled:false must apply again after restart');
});

test('loopback Host/Origin and X-KeyPool-Admin checks block cross-site and rebinding requests', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const adminPath = `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/disable`;
  const evilOrigin = 'https://evil.example';

  // CSRF: simple POST without the custom header must never change state.
  for (const headers of [
    { 'content-type': 'text/plain' },
    { 'content-type': 'text/plain', origin: 'http://127.0.0.1:61608' },
    { 'content-type': 'text/plain', 'x-keypool-admin': '0' },
    { 'content-type': 'text/plain', 'x-keypool-admin': 'true' },
  ]) {
    const response = await request(gateway.port, { method: 'POST', path: adminPath, headers });
    assert.equal(response.status, 403, `headers ${JSON.stringify(headers)} must be rejected`);
    assert.equal(JSON.parse(response.text).error.code, 'FORBIDDEN');
  }
  assert.equal(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state, 'healthy');

  // Evil / null Origin is rejected even when the admin header is present.
  for (const origin of [evilOrigin, 'null']) {
    const response = await request(gateway.port, {
      method: 'POST',
      path: adminPath,
      headers: adminHeaders({ origin }),
    });
    assert.equal(response.status, 403, `Origin ${origin} must be rejected`);
    assert.ok(!response.text.includes(origin), '403 must not echo the Origin value');
  }
  assert.equal(statusEntry(await getStatus(gateway), TEST_KEYS[0].id).state, 'healthy');

  // Evil / DNS-rebinding Host is rejected for proxy and admin routes; upstream is untouched.
  const proxyOptions = jsonRequestOptions({ model: MODEL, messages: [] });
  for (const host of [evilOrigin, '127.0.0.1.evil.example', 'localhost.evil.example']) {
    const response = await request(gateway.port, {
      ...proxyOptions,
      headers: { ...proxyOptions.headers, host },
    });
    assert.equal(response.status, 403, `Host ${host} must be rejected`);
    assert.equal(JSON.parse(response.text).error.code, 'FORBIDDEN');
    assert.ok(!response.text.includes(host), '403 must not echo the Host value');
  }
  const evilHostStatus = await request(gateway.port, {
    path: '/admin/status',
    headers: { host: 'rebind.evil.example' },
  });
  assert.equal(evilHostStatus.status, 403);
  const evilHostDashboard = await request(gateway.port, {
    path: '/api/admin/dashboard',
    headers: { host: 'rebind.evil.example', accept: 'application/json' },
  });
  assert.equal(evilHostDashboard.status, 403);
  assert.equal(mock.requests.length, 0, 'forbidden requests must never reach upstream');

  // Evil Origin on the data plane is rejected without touching upstream.
  const evilOriginProxy = await request(gateway.port, {
    ...proxyOptions,
    headers: { ...proxyOptions.headers, origin: evilOrigin },
  });
  assert.equal(evilOriginProxy.status, 403);
  assert.equal(mock.requests.length, 0);

  // Valid loopback Host variants and no-Origin clients are still allowed.
  const loopbackStatus = await request(gateway.port, {
    path: '/admin/status',
    headers: { host: `localhost:${gateway.port}` },
  });
  assert.equal(loopbackStatus.status, 200);
  const ipv6Status = await request(gateway.port, {
    path: '/admin/status',
    headers: { host: `[::1]:${gateway.port}` },
  });
  assert.equal(ipv6Status.status, 200);

  mock.queue(jsonResponse(usagePayload(2, 2)));
  const allowedProxy = await request(gateway.port, proxyOptions);
  assert.equal(allowedProxy.status, 200, 'ordinary non-browser client without Origin must work');
  assert.equal(mock.requests.length, 1);
});
// ---------------------------------------------------------------------------
// 13. secret hygiene
// ---------------------------------------------------------------------------

test('logs, status and usage never contain a full key', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  mock.queue(
    jsonResponse({ error: { message: 'invalid api key' } }, 401),
    jsonResponse(usagePayload(5, 5)),
  );
  const body = JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'TOP-SECRET-REQUEST-BODY' }] });
  const response = await request(gateway.port, {
    method: 'POST',
    path: '/v1/chat/completions',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      authorization: 'Bearer TOP-SECRET-CLIENT-AUTH',
    },
    body,
  });
  assert.equal(response.status, 200);
  await waitForFileLines(gateway.usagePath, 2);

  const log = await waitFor(
    () => {
      try {
        const text = fs.readFileSync(gateway.logPath, 'utf8');
        return text.includes('attempt complete') ? text : null;
      } catch {
        return null;
      }
    },
    { label: 'log flush' },
  );
  const statusText = (await request(gateway.port, { path: '/admin/status' })).text;
  const dashboardText = (await getDashboard(gateway)).text;
  const usageText = fs.readFileSync(gateway.usagePath, 'utf8');

  for (const fullKey of FULL_TEST_KEYS) {
    assert.ok(!log.includes(fullKey), 'log file must not contain a full key');
    assert.ok(!statusText.includes(fullKey), 'admin status must not contain a full key');
    assert.ok(!dashboardText.includes(fullKey), 'dashboard must not contain a full key');
    assert.ok(!usageText.includes(fullKey), 'usage ledger must not contain a full key');
  }
  assert.ok(!log.includes('TOP-SECRET-CLIENT-AUTH'), 'log must not contain Authorization');
  assert.ok(!log.includes('TOP-SECRET-REQUEST-BODY'), 'log must not contain request bodies');
  assert.ok(log.includes('0001'), 'log should contain the safe key suffix');
  assert.ok(log.includes(TEST_KEYS[0].id), 'log should contain the account id');
  assert.ok(`${log}\n${statusText}\n${usageText}`.includes(TEST_KEYS[0].name), 'account names are allowed');
});

// ---------------------------------------------------------------------------
// 14. graceful shutdown (in-process Gateway so the test can invoke shutdown)
// ---------------------------------------------------------------------------

test('graceful shutdown stops new requests, drains in-flight work and flushes the ledger', async (t) => {
  const mock = await startMock(t);
  const dir = makeTempDir(t);
  const rawConfig = makeConfig(mock.url, { port: 0, keys: [cloneKeys()[0]] });
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(rawConfig), 'utf8');
  const config = validateConfig(rawConfig);
  const gateway = new Gateway(config, configPath, { quiet: true });
  await gateway.start();
  const port = gateway.server.address().port;

  mock.queue({ type: 'manual' });
  const clientPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight upstream attempt' });

  const shutdownPromise = gateway.shutdown('SIGTERM', { exitProcess: false });
  let rejected = false;
  const deadline = Date.now() + 3000;
  while (!rejected && Date.now() < deadline) {
    try {
      const response = await request(port, { path: '/admin/status', timeoutMs: 500 });
      if (response.status === 503) rejected = true;
    } catch {
      rejected = true;
    }
  }
  assert.ok(rejected, 'shutdown must reject new requests');
  assert.equal(gateway.shuttingDown, true);

  respondManual(mock.manual[0], usagePayload(3, 1));
  const inFlightResponse = await clientPromise;
  assert.equal(inFlightResponse.status, 200, 'in-flight request must be allowed to finish');
  await shutdownPromise;

  const lines = readLines(path.join(dir, 'usage.jsonl'));
  assert.equal(lines.length, 1, 'ledger must be flushed before shutdown resolves');
  const log = fs.readFileSync(path.join(dir, 'keypool.log'), 'utf8');
  assert.match(log, /received SIGTERM/);
  assert.match(log, /shutdown complete/);
  assert.equal(gateway.server.listening, false);
});

// ---------------------------------------------------------------------------
// 15. missing prices must not invent a calibration cost
// ---------------------------------------------------------------------------

test('missing model prices make calibration unavailable instead of inventing a cost', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { modelPrices: [], keys: [cloneKeys()[0]] }));
  mock.queue(jsonResponse(usagePayload(10, 5)));
  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 200);
  await waitForFileLines(gateway.usagePath, 1);

  const dashboardResponse = await getDashboard(
    gateway,
    `?${calibrationParam(TEST_KEYS[0].id, new Date().toISOString())}`,
  );
  assert.equal(dashboardResponse.status, 200);
  const dashboard = JSON.parse(dashboardResponse.text);
  assert.deepEqual(dashboard.modelPrices, []);
  const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(account.totalCostCny, null, 'unpriced usage must not produce a partial cumulative cost');
  assert.equal(account.calibrationCostCny, null, 'unknown prices must produce null, not a guessed number');
  assert.deepEqual(account.usage, [
    {
      model: MODEL,
      todayInputTokens: 10,
      todayOutputTokens: 5,
      todayCacheTokens: 0,
      totalInputTokens: 10,
      totalOutputTokens: 5,
      totalCacheTokens: 0,
    },
  ]);
});

// ---------------------------------------------------------------------------
// 16. pure unit tests
// ---------------------------------------------------------------------------

test('SSEUsageParser handles chunk boundaries, CRLF, comments, multiline data and [DONE]', () => {
  const text = [
    ': comment line\r\n\r\n',
    'data: {"model":"m1","choices":[]}\r\n\r\n',
    'data: {"usage":null,"choices":[]}\r\n\r\n',
    'data: {"usage":{"prompt_tokens":1,\r\n',
    'data: "completion_tokens":2,"total_tokens":3}}\r\n\r\n',
    'data: [DONE]\r\n\r\n',
  ].join('');
  const parser = new SSEUsageParser();
  const buffer = Buffer.from(text, 'utf8');
  for (let offset = 0; offset < buffer.length; offset += 7) {
    parser.push(buffer.subarray(offset, Math.min(offset + 7, buffer.length)));
  }
  const result = parser.end();
  assert.equal(result.model, 'm1');
  assert.equal(result.done, true);
  assert.deepEqual(normalizeUsage(result.usage), {
    promptTokens: 1,
    completionTokens: 2,
    cacheTokens: 0,
    totalTokens: 3,
  });
});

test('SSEUsageParser dispatches a trailing event without a blank line', () => {
  const cases = [
    ['no newline', 'data: {"model":"m","usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}'],
    ['single LF', 'data: {"model":"m","usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n'],
    ['single CRLF', 'data: {"model":"m","usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\r\n'],
    [
      'multiline data without blank line',
      'data: {"usage":{"prompt_tokens":5,\r\ndata: "completion_tokens":2,"total_tokens":7}}\r\n',
    ],
  ];
  for (const [label, text] of cases) {
    const parser = new SSEUsageParser();
    parser.push(Buffer.from(text, 'utf8'));
    const result = parser.end();
    const usage = normalizeUsage(result.usage);
    assert.ok(usage, `${label} must dispatch its trailing event`);
    assert.equal(usage.promptTokens, 5, label);
    assert.equal(usage.completionTokens, 2, label);
    assert.equal(usage.totalTokens, 7, label);
  }

  const doneParser = new SSEUsageParser();
  doneParser.push(Buffer.from('data: [DONE]', 'utf8'));
  assert.equal(doneParser.end().done, true, '[DONE] without a blank line must still mark the stream done');
});

test('isLoopbackHostHeader only accepts exact loopback hosts', () => {
  for (const host of [
    '127.0.0.1',
    '127.0.0.1:8788',
    'localhost',
    'LOCALHOST:61608',
    '[::1]',
    '[::1]:8788',
  ]) {
    assert.equal(isLoopbackHostHeader(host), true, host);
  }
  for (const host of [
    'evil.example',
    '127.0.0.1.evil.example',
    'localhost.evil.example',
    'http://127.0.0.1:8788',
    '127.0.0.1:8788/path',
    '127.0.0.1@evil.example',
    'null',
    '',
    '::1',
    undefined,
  ]) {
    assert.equal(isLoopbackHostHeader(host), false, String(host));
  }
});
test('normalizeUsage never double-counts cached tokens', () => {
  assert.deepEqual(
    normalizeUsage({
      prompt_tokens: 100,
      completion_tokens: 50,
      total_tokens: 150,
      prompt_tokens_details: { cached_tokens: 40 },
    }),
    { promptTokens: 100, completionTokens: 50, cacheTokens: 40, totalTokens: 150 },
  );
  assert.deepEqual(normalizeUsage({ prompt_tokens: 10, completion_tokens: 2 }), {
    promptTokens: 10,
    completionTokens: 2,
    cacheTokens: 0,
    totalTokens: 12,
  });
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({ prompt_tokens: 5, prompt_tokens_details: { cached_tokens: 99 } }).cacheTokens, 5);
});

test('isLoopbackOrigin only accepts loopback HTTP(S) origins', () => {
  for (const origin of [
    'http://127.0.0.1:61608',
    'http://localhost:8788',
    'https://127.0.0.1:443',
    'https://localhost',
    'http://[::1]:1234',
  ]) {
    assert.equal(isLoopbackOrigin(origin), true, origin);
  }
  for (const origin of [
    'https://evil.example',
    'http://192.168.1.10:8788',
    'null',
    '',
    'http://127.0.0.1:1234/path',
    'ftp://127.0.0.1:21',
  ]) {
    assert.equal(isLoopbackOrigin(origin), false, origin);
  }
});

test('dashboard origin trust boundary helpers keep the desktop origin read-only', () => {
  // Only the exact desktop origin is added; `isLoopbackOrigin` itself is unchanged.
  assert.equal(isLoopbackOrigin(DSH_DESKTOP_ORIGIN), false, 'isLoopbackOrigin must not be relaxed');
  for (const origin of [DSH_DESKTOP_ORIGIN, 'http://127.0.0.1:8788', 'https://localhost', 'http://[::1]:1234']) {
    assert.equal(isDashboardReadableOrigin(origin), true, origin);
  }
  for (const origin of [
    'dsh-app://APP',
    'dsh-app://app/',
    'dsh-app://app.evil.com',
    'dsh-app://',
    'dsh-app://app?x=1',
    'dsh-app://app#f',
    'file://',
    'file:///app',
    'null',
    '',
    'https://evil.example',
    undefined,
  ]) {
    assert.equal(isDashboardReadableOrigin(origin), false, String(origin));
  }

  // Read-only dashboard boundary: GET/OPTIONS on the dashboard path only.
  assert.equal(READ_ONLY_DASHBOARD_PATH, '/api/admin/dashboard');
  assert.equal(isDesktopReadOnlyDashboardRequest('GET', READ_ONLY_DASHBOARD_PATH, DSH_DESKTOP_ORIGIN), true);
  assert.equal(isDesktopReadOnlyDashboardRequest('OPTIONS', READ_ONLY_DASHBOARD_PATH, DSH_DESKTOP_ORIGIN), true);
  assert.equal(isDesktopReadOnlyDashboardRequest('get', READ_ONLY_DASHBOARD_PATH, DSH_DESKTOP_ORIGIN), true);
  for (const [method, pathname] of [
    ['POST', READ_ONLY_DASHBOARD_PATH],
    ['PUT', READ_ONLY_DASHBOARD_PATH],
    ['DELETE', READ_ONLY_DASHBOARD_PATH],
    ['PATCH', READ_ONLY_DASHBOARD_PATH],
    ['HEAD', READ_ONLY_DASHBOARD_PATH],
    ['GET', '/admin/status'],
    ['POST', '/admin/keys/%E6%B5%8B%E8%AF%95%E8%B4%A6%E5%8F%B7/disable'],
    ['GET', '/v1/models'],
    ['POST', '/v1/chat/completions'],
    ['GET', '/api/admin/dashboard/extra'],
    ['GET', '/api/admin/dashboard/../status'],
    ['GET', '/'],
    ['GET', null],
  ]) {
    assert.equal(
      isDesktopReadOnlyDashboardRequest(method, pathname, DSH_DESKTOP_ORIGIN),
      false,
      `${method} ${pathname} must stay outside the read-only boundary`,
    );
  }
  // The same dashboard GET is only trusted together with the desktop origin.
  for (const origin of [undefined, 'http://127.0.0.1:8788', 'https://evil.example', 'null']) {
    assert.equal(
      isDesktopReadOnlyDashboardRequest('GET', READ_ONLY_DASHBOARD_PATH, origin),
      false,
      String(origin),
    );
  }
});

test('shanghaiDateKey uses the Asia/Shanghai calendar day', () => {
  assert.equal(shanghaiDateKey(Date.parse('2026-11-18T16:00:00.000Z')), '2026-11-19');
  assert.equal(shanghaiDateKey(Date.parse('2026-11-19T15:59:59.999Z')), '2026-11-19');
  assert.equal(shanghaiDateKey(Date.parse('2026-11-19T16:00:00.000Z')), '2026-11-20');
});

// ---------------------------------------------------------------------------
// 17. contract config template sanity
// ---------------------------------------------------------------------------

test('keys.example.json is valid, uses an empty price template and is a single-account template', () => {
  const examplePath = path.join(path.dirname(SERVER_PATH), 'keys.example.json');
  const raw = JSON.parse(fs.readFileSync(examplePath, 'utf8'));
  assert.deepEqual(raw.modelPrices, [], 'template must not invent prices');
  assert.equal(raw.keys.length, 1, 'template keeps the friend-facing one-account shape');
  assert.equal(raw.keys[0].id, 'account-a');
  for (const entry of raw.keys) {
    assert.equal(typeof entry.key, 'string');
    assert.ok(entry.key.length > 0);
    assert.equal(typeof entry.enabled, 'boolean');
    // The template documents the full account shape, including archive fields.
    assert.equal(entry.archived, false);
    assert.equal(entry.archiveReason, null);
    assert.equal(entry.archivedAt, null);
  }
  const config = validateConfig(raw);
  assert.equal(config.keys.length, raw.keys.length);
  assert.equal(config.priceByModel.size, 0);
  for (const entry of config.keys) {
    assert.equal(entry.archived, false);
    assert.equal(entry.archiveReason, null);
    assert.equal(entry.archivedAt, null);
  }
});

// ---------------------------------------------------------------------------
// 19. persisted account queue management (docs/contracts/account-management.md)
// ---------------------------------------------------------------------------

function archivedAccountFields(extra = {}) {
  return {
    archived: true,
    archiveReason: 'exhausted',
    archivedAt: new Date(Date.now() - 3600 * 1000).toISOString(),
    ...extra,
  };
}

test('account management can create a new account and persist it', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config);
  const newKey = 'sk-test-new-account-SECRET-9001';

  const create = await managementCall(gateway, 'POST', '/api/admin/accounts', {
    name: '  新账号  ',
    key: `  ${newKey}  `,
  });
  assert.equal(create.status, 201, create.text);
  const created = JSON.parse(create.text);
  assert.equal(created.ok, true);
  const account = created.account;
  assert.match(account.id, /^account-[0-9a-f]+$/, 'server generates an account-<hex> id');
  assert.equal(account.name, '新账号', 'name is trimmed');
  assert.equal(account.keySuffix, '9001');
  assert.equal(account.enabled, true);
  assert.equal(account.active, false, 'appended account is not the priority account');
  assert.equal(account.archived, false);
  assert.equal(account.archiveReason, null);
  assert.equal(account.archivedAt, null);
  assert.ok(!create.text.includes(newKey), 'create response must never echo the full key');

  let accounts = await getDashboardAccounts(gateway);
  // Dashboard order = usable queue (账号A, 账号B, new account) + parked partition
  // (the config-disabled 账号C): a new enabled account joins the usable tail.
  assert.deepEqual(accounts.map((entry) => entry.id), [FIXED_IDS[0], FIXED_IDS[1], account.id, FIXED_IDS[2]]);
  assert.equal(accounts[2].id, account.id);
  assert.equal(accounts[2].name, '新账号');
  assert.equal(accounts[2].keySuffix, '9001');
  assert.equal(accounts[2].status, 'available');
  assert.equal(accounts[2].archived, false);
  assert.equal(accounts[2].active, false);
  assert.equal(accounts.filter((entry) => entry.active).length, 1);

  const onDisk = readGatewayConfig(gateway);
  assert.equal(onDisk.keys.length, 4);
  assert.equal(onDisk.keys[2].id, account.id);
  assert.equal(onDisk.keys[2].name, '新账号');
  assert.equal(onDisk.keys[2].key, newKey);
  assert.equal(onDisk.keys[2].enabled, true);
  assert.equal(onDisk.keys[2].archived, false);
  assert.equal(onDisk.keys[2].archiveReason, null);
  assert.equal(onDisk.keys[2].archivedAt, null);
  assert.equal(onDisk.keys[3].id, TEST_KEYS[2].id, 'the parked account is persisted after the usable queue');
  assert.equal(onDisk.upstream, config.upstream, 'other top-level config values are preserved');
  assert.equal(onDisk.maxAttempts, config.maxAttempts);
  assert.deepEqual(onDisk.modelPrices, config.modelPrices);
  const configText = readGatewayConfigText(gateway);
  assert.notEqual(configText.charCodeAt(0), 0xfeff, 'rewritten config must stay UTF-8 without BOM');
  assert.deepEqual(leftoverTempFiles(gateway.dir), [], 'atomic writes must not leave temporary files');

  // The new account serves traffic once it reaches the head of the queue. The
  // usable order only contains usable accounts, so the parked 账号C is excluded.
  const usableOrder = [account.id, TEST_KEYS[0].id, TEST_KEYS[1].id];
  const reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: usableOrder,
  });
  assert.equal(reorder.status, 200, reorder.text);
  assert.deepEqual(JSON.parse(reorder.text).ids, usableOrder);
  mock.queue(jsonResponse(usagePayload(2, 1)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), newKey);

  // Response, dashboard, status and logs never expose a full key.
  const statusText = (await request(gateway.port, { path: '/admin/status' })).text;
  const dashboardText = (await getDashboard(gateway)).text;
  const logText = fs.readFileSync(gateway.logPath, 'utf8');
  for (const text of [create.text, statusText, dashboardText, logText]) {
    assert.ok(!text.includes(newKey), 'full key must never appear in responses or logs');
  }
});

test('account creation rejects duplicates and invalid payloads without side effects', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const configTextBefore = readGatewayConfigText(gateway);
  const baseKey = 'sk-test-created-validation-SECRET-7100';
  const created = await managementCall(gateway, 'POST', '/api/admin/accounts', { name: '校验账号', key: baseKey });
  assert.equal(created.status, 201, created.text);
  const configTextAfterCreate = readGatewayConfigText(gateway);
  assert.equal(readGatewayConfig(gateway).keys.length, 4);

  const cases = [
    { label: 'duplicate name', payload: { name: '校验账号', key: 'sk-test-other-SECRET-7101' }, status: 409, code: 'DUPLICATE_ACCOUNT_NAME' },
    { label: 'duplicate key', payload: { name: '另一个名字', key: baseKey }, status: 409, code: 'DUPLICATE_ACCOUNT_KEY' },
    { label: 'missing name', payload: { key: 'sk-test-x-SECRET-7102' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'empty name', payload: { name: '   ', key: 'sk-test-x-SECRET-7103' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'name too long', payload: { name: 'x'.repeat(81), key: 'sk-test-x-SECRET-7104' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'name control char', payload: { name: 'bad\nname', key: 'sk-test-x-SECRET-7105' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'missing key', payload: { name: '缺 key' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'empty key', payload: { name: '空 key', key: '   ' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'key control char', payload: { name: '控制 key', key: 'sk-x\u0000y' }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'key too long', payload: { name: '超长 key', key: `sk-${'a'.repeat(4096)}` }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'unknown field', payload: { name: '多余字段', key: 'sk-test-x-SECRET-7106', enabled: false }, status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'array body', payload: [], status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'string body', payload: '"just-a-string"', status: 400, code: 'INVALID_ACCOUNT' },
    { label: 'no body', payload: undefined, status: 400, code: 'INVALID_ACCOUNT' },
  ];
  for (const testCase of cases) {
    const response = await managementCall(gateway, 'POST', '/api/admin/accounts', testCase.payload);
    assert.equal(response.status, testCase.status, `${testCase.label}: ${response.text}`);
    assert.equal(JSON.parse(response.text).error.code, testCase.code, testCase.label);
    if (
      typeof testCase.payload === 'object' &&
      testCase.payload !== null &&
      typeof testCase.payload.key === 'string' &&
      testCase.payload.key.length > 3
    ) {
      assert.ok(!response.text.includes(testCase.payload.key), `${testCase.label} must not echo the key`);
    }
  }

  const invalidJson = await managementCall(gateway, 'POST', '/api/admin/accounts', '{ not json');
  assert.equal(invalidJson.status, 400);
  assert.equal(JSON.parse(invalidJson.text).error.code, 'INVALID_REQUEST');

  const oversizedBody = JSON.stringify({ name: '大请求', key: 'sk-test-x-SECRET-7107', padding: 'p'.repeat(70 * 1024) });
  let tooLarge = null;
  try {
    tooLarge = await managementCall(gateway, 'POST', '/api/admin/accounts', oversizedBody);
  } catch {
    // Some platforms reset the socket after an early 413 before the client has
    // finished writing the oversized body; the response itself is still a 413.
    tooLarge = null;
  }
  if (tooLarge) {
    assert.equal(tooLarge.status, 413);
    assert.equal(JSON.parse(tooLarge.text).error.code, 'REQUEST_BODY_TOO_LARGE');
  }
  assert.equal(readGatewayConfig(gateway).keys.length, 4, 'oversized create must not change the config');

  const finalConfig = readGatewayConfig(gateway);
  assert.equal(finalConfig.keys.length, 4, 'rejected creates must not change the account list');
  assert.deepEqual(leftoverTempFiles(gateway.dir), [], 'rejected creates must not leave temporary files');
  assert.notEqual(configTextAfterCreate, configTextBefore);
  assert.equal((await getDashboardAccounts(gateway)).filter((entry) => entry.name === '校验账号').length, 1);
});

test('persistent enable/disable survives restart and affects selection immediately', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;

  const disable = await managementCall(gateway, 'PATCH', accountAPath, { enabled: false });
  assert.equal(disable.status, 200, disable.text);
  const disabledAccount = JSON.parse(disable.text).account;
  assert.deepEqual(
    {
      id: disabledAccount.id,
      name: disabledAccount.name,
      keySuffix: disabledAccount.keySuffix,
      enabled: disabledAccount.enabled,
      active: disabledAccount.active,
      archived: disabledAccount.archived,
    },
    {
      id: TEST_KEYS[0].id,
      name: TEST_KEYS[0].name,
      keySuffix: '0001',
      enabled: false,
      active: false,
      archived: false,
    },
  );
  assert.ok(!disable.text.includes(TEST_KEYS[0].key));

  let accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[0].id).status, 'disabled');
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[0].id).active, false);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[1].id).active, true, 'next account becomes active');
  let onDisk = readGatewayConfig(gateway);
  assert.deepEqual(
    onDisk.keys.map((entry) => entry.id),
    [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id],
    'persisted order = usable queue + parked partition (the disabled account joins the parked tail)',
  );
  assert.equal(onDisk.keys[2].id, TEST_KEYS[0].id);
  assert.equal(onDisk.keys[2].enabled, false, 'disable is persisted');
  assert.equal(onDisk.keys[2].archived, false, 'a disabled account is parked, not archived');
  assert.equal(onDisk.keys[2].archiveReason, null);
  assert.equal(onDisk.keys[2].archivedAt, null);

  mock.queue(jsonResponse(usagePayload(1, 1)));
  let proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[1].key, 'disabled account is skipped immediately');

  let restarted = await restartGateway(t, gateway);
  accounts = await getDashboardAccounts(restarted);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[0].id).enabled, false);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[0].id).status, 'disabled');
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[1].id).active, true);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  proxied = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key, 'persisted disable applies after restart');

  const enable = await managementCall(restarted, 'PATCH', accountAPath, { enabled: true });
  assert.equal(enable.status, 200, enable.text);
  assert.equal(JSON.parse(enable.text).account.enabled, true);
  assert.equal(
    JSON.parse(enable.text).account.active,
    false,
    'the re-enabled account returns to the usable queue tail instead of the head',
  );
  onDisk = readGatewayConfig(restarted);
  assert.deepEqual(
    onDisk.keys.map((entry) => entry.id),
    [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id],
    'enable appends to the usable queue tail and removes the account from the parked partition',
  );
  assert.equal(onDisk.keys[1].id, TEST_KEYS[0].id);
  assert.equal(onDisk.keys[1].enabled, true);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  proxied = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[2]), TEST_KEYS[1].key, 'the queue head keeps serving after an enable');

  // A re-enabled account is fully usable again: promoting it makes it serve.
  const promote = await managementCall(restarted, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[0].id, TEST_KEYS[1].id],
  });
  assert.equal(promote.status, 200, promote.text);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  proxied = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[3]), TEST_KEYS[0].key, 'the re-enabled account serves from the usable queue');

  const configText = readGatewayConfigText(restarted);
  for (const payload of [{}, { enabled: 'yes' }, { enabled: true, extra: 1 }, { enabled: false, name: '   ' }, []]) {
    const bad = await managementCall(restarted, 'PATCH', accountAPath, payload);
    assert.equal(bad.status, 400, JSON.stringify(payload));
    assert.equal(JSON.parse(bad.text).error.code, 'INVALID_ACCOUNT');
  }
  const unknown = await managementCall(restarted, 'PATCH', '/api/admin/accounts/does-not-exist', { enabled: false });
  assert.equal(unknown.status, 404);
  assert.equal(JSON.parse(unknown.text).error.code, 'UNKNOWN_ACCOUNT');
  const wrongMethod = await request(restarted.port, { ...managementOptions('GET', undefined), path: accountAPath });
  assert.equal(wrongMethod.status, 405);
  assert.match(String(wrongMethod.headers.allow), /PATCH/);
  assert.equal(readGatewayConfigText(restarted), configText, 'rejected requests must not rewrite the config');
});

test('editing an account renames and re-keys it, resets verification state and persists across restart', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;
  const renamedKey = 'sk-test-account-a-renamed-SECRET-9001';
  const bothKey = 'sk-test-account-a-both-SECRET-9002';

  // Rename only: the key, the suffix and the queue position are untouched.
  const rename = await managementCall(gateway, 'PATCH', accountAPath, { name: '  账号A改名  ' });
  assert.equal(rename.status, 200, rename.text);
  let account = JSON.parse(rename.text).account;
  assert.equal(account.name, '账号A改名');
  assert.equal(account.keySuffix, '0001');
  assert.equal(account.active, true);
  assert.ok(!rename.text.includes(TEST_KEYS[0].key), 'a rename must never echo the key');
  let onDisk = readGatewayConfig(gateway);
  assert.equal(onDisk.keys[0].name, '账号A改名');
  assert.equal(onDisk.keys[0].key, TEST_KEYS[0].key, 'a rename must not change the stored key');

  // Re-key only: the suffix follows the new key and the change is persisted.
  const rekey = await managementCall(gateway, 'PATCH', accountAPath, { key: renamedKey });
  assert.equal(rekey.status, 200, rekey.text);
  account = JSON.parse(rekey.text).account;
  assert.equal(account.name, '账号A改名');
  assert.equal(account.keySuffix, '9001');
  assert.ok(!rekey.text.includes(renamedKey), 'a re-key must never echo the key');
  onDisk = readGatewayConfig(gateway);
  assert.equal(onDisk.keys[0].key, renamedKey, 'the new key is written');
  assert.equal(onDisk.keys[0].name, '账号A改名');

  // Both at once, in one transaction.
  const both = await managementCall(gateway, 'PATCH', accountAPath, { name: '同时改', key: bothKey });
  assert.equal(both.status, 200, both.text);
  account = JSON.parse(both.text).account;
  assert.equal(account.name, '同时改');
  assert.equal(account.keySuffix, '9002');
  let accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[0].id).name, '同时改');

  // The new key is used upstream, and it survives a restart with the new name.
  mock.queue(jsonResponse(usagePayload(2, 1)));
  let proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), bothKey, 'the replaced key is the one sent upstream');

  const restarted = await restartGateway(t, gateway);
  accounts = await getDashboardAccounts(restarted);
  const persisted = accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(persisted.name, '同时改');
  assert.equal(persisted.keySuffix, '9002');
  assert.equal(readGatewayConfig(restarted).keys[0].key, bothKey);
  mock.queue(jsonResponse(usagePayload(2, 1)));
  proxied = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), bothKey, 'the re-keyed account still routes after restart');

  // Uniqueness is checked against other accounts only.
  const duplicateName = await managementCall(restarted, 'PATCH', accountAPath, { name: TEST_KEYS[1].name });
  assert.equal(duplicateName.status, 409, duplicateName.text);
  assert.equal(JSON.parse(duplicateName.text).error.code, 'DUPLICATE_ACCOUNT_NAME');
  const duplicateKey = await managementCall(restarted, 'PATCH', accountAPath, { key: TEST_KEYS[1].key });
  assert.equal(duplicateKey.status, 409, duplicateKey.text);
  assert.equal(JSON.parse(duplicateKey.text).error.code, 'DUPLICATE_ACCOUNT_KEY');
  assert.ok(!duplicateKey.text.includes(TEST_KEYS[1].key), 'a rejected re-key must not echo the key');

  // Re-sending the account's own name/key is a legal no-op.
  const before = readGatewayConfigText(restarted);
  const sameName = await managementCall(restarted, 'PATCH', accountAPath, { name: '同时改' });
  assert.equal(sameName.status, 200, sameName.text);
  const sameKey = await managementCall(restarted, 'PATCH', accountAPath, { key: bothKey });
  assert.equal(sameKey.status, 200, sameKey.text);
  assert.equal(readGatewayConfigText(restarted), before, 'a no-op edit must not rewrite the config');

  // Invalid payloads and unknown ids change nothing.
  for (const payload of [
    {},
    { enabled: 'yes' },
    { name: 'x'.repeat(81) },
    { name: 'ok', bogus: 1 },
    [],
  ]) {
    const bad = await managementCall(restarted, 'PATCH', accountAPath, payload);
    assert.equal(bad.status, 400, JSON.stringify(payload));
    assert.equal(JSON.parse(bad.text).error.code, 'INVALID_ACCOUNT');
  }
  for (const payload of [{ key: '   ' }, { key: 'sk-x\u0000y' }]) {
    const bad = await managementCall(restarted, 'PATCH', accountAPath, payload);
    assert.equal(bad.status, 400, JSON.stringify(payload));
    assert.equal(JSON.parse(bad.text).error.code, 'INVALID_ACCOUNT');
  }
  const unknown = await managementCall(restarted, 'PATCH', '/api/admin/accounts/does-not-exist', { name: 'x' });
  assert.equal(unknown.status, 404);
  assert.equal(JSON.parse(unknown.text).error.code, 'UNKNOWN_ACCOUNT');
  assert.equal(readGatewayConfigText(restarted), before, 'rejected edits must not rewrite the config');

  // A management write without the CSRF header is refused (edit and delete).
  const noHeader = { accept: 'application/json', 'content-type': 'application/json' };
  const forbiddenEdit = await request(restarted.port, {
    method: 'PATCH', path: accountAPath, headers: noHeader, body: JSON.stringify({ name: '越权改名' }),
  });
  assert.equal(forbiddenEdit.status, 403);
  assert.equal(JSON.parse(forbiddenEdit.text).error.code, 'FORBIDDEN');
  const forbiddenDelete = await request(restarted.port, { method: 'DELETE', path: accountAPath, headers: noHeader });
  assert.equal(forbiddenDelete.status, 403);
  assert.equal(JSON.parse(forbiddenDelete.text).error.code, 'FORBIDDEN');

  // No response and no log line may ever contain a full key.
  const logs = fs.readFileSync(path.join(restarted.dir, 'keypool.log'), 'utf8');
  for (const secret of [...FULL_TEST_KEYS, renamedKey, bothKey]) {
    assert.ok(!logs.includes(secret), 'the log must never contain a full key');
  }
});

test('replacing a key clears the cooldown of an unverified new key', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;

  // 429 cools the first account down without disabling it.
  mock.queue(jsonResponse({ error: { message: 'limited' } }, 429));
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const first = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(first.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key, 'the cooled account is skipped');
  let account = (await getDashboardAccounts(gateway)).find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(account.status, 'cooldown');

  // A new key is unverified: the old cooldown must not silence it.
  const newKey = 'sk-test-account-a-cooled-SECRET-9003';
  const rekey = await managementCall(gateway, 'PATCH', accountAPath, { key: newKey });
  assert.equal(rekey.status, 200, rekey.text);
  account = (await getDashboardAccounts(gateway)).find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(account.status, 'available', 'a re-keyed account starts unverified, not cooling');
  assert.equal(account.keySuffix, '9003');
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const next = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(next.status, 200);
  assert.equal(authKeyFrom(mock.requests[2]), newKey, 'the re-keyed account is selectable again');
});

test('deleting an account removes it from the config but keeps its ledger history and totals', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const accountAId = TEST_KEYS[0].id;

  // One real request so the ledger has history for this account.
  mock.queue(jsonResponse(usagePayload(1000, 500)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);
  const ledgerPath = path.join(gateway.dir, 'usage.jsonl');
  const ledgerBefore = await waitForFileLines(ledgerPath, 1, 'seed ledger line');
  assert.equal(ledgerBefore.length, 1);

  const del = await managementCall(gateway, 'DELETE', `/api/admin/accounts/${accountAId}`);
  assert.equal(del.status, 200, del.text);
  assert.deepEqual(JSON.parse(del.text).account, {
    id: accountAId,
    name: TEST_KEYS[0].name,
    keySuffix: '0001',
  });
  assert.ok(!del.text.includes(TEST_KEYS[0].key), 'a delete must never echo the key');

  // Config: gone. Ledger: byte-identical.
  let onDisk = readGatewayConfig(gateway);
  assert.deepEqual(onDisk.keys.map((entry) => entry.id), ['account-b', 'account-c']);
  const ledgerAfter = readLines(ledgerPath);
  assert.deepEqual(ledgerAfter, ledgerBefore, 'deleting an account must not rewrite the ledger');

  // Dashboard: no account row, but the retired totals keep the spend.
  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  assert.deepEqual(dashboard.accounts.map((entry) => entry.id), ['account-b', 'account-c']);
  assert.equal(dashboard.accounts.find((entry) => entry.id === 'account-b').active, true,
    'the next account becomes the queue head');
  const retired = dashboard.retiredAccounts.find((entry) => entry.id === accountAId);
  assert.ok(retired, 'the deleted account keeps a retired totals row');
  assert.equal(retired.totalTokens, 1500);
  assert.equal(typeof retired.totalCostCny, 'number');
  assert.ok(dashboard.usageHeatmap.days.some((row) => row.accountId === accountAId),
    'its history stays in the heatmap rows');

  // Routing simply continues with the next account.
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const next = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(next.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);

  // A second delete is a 404, and GET stays a 405 that advertises DELETE.
  const again = await managementCall(gateway, 'DELETE', `/api/admin/accounts/${accountAId}`);
  assert.equal(again.status, 404);
  assert.equal(JSON.parse(again.text).error.code, 'UNKNOWN_ACCOUNT');
  const wrongMethod = await request(gateway.port, { ...managementOptions('GET', undefined), path: `/api/admin/accounts/${accountAId}` });
  assert.equal(wrongMethod.status, 405);
  assert.match(String(wrongMethod.headers.allow), /DELETE/);

  // Restart: replay rebuilds the deleted account's aggregates from the ledger.
  const restarted = await restartGateway(t, gateway);
  const afterRestart = JSON.parse((await getDashboard(restarted)).text);
  assert.deepEqual(afterRestart.accounts.map((entry) => entry.id), ['account-b', 'account-c']);
  const retiredAfter = afterRestart.retiredAccounts.find((entry) => entry.id === accountAId);
  assert.ok(retiredAfter, 'history survives a restart without resurrecting the account');
  assert.equal(retiredAfter.totalTokens, 1500);
  assert.ok(afterRestart.usageHeatmap.days.some((row) => row.accountId === accountAId));
  assert.deepEqual(readGatewayConfig(restarted).keys.map((entry) => entry.id), ['account-b', 'account-c']);

  // An archived account can be deleted as well.
  const archivedAt = new Date(Date.now() - 3600 * 1000).toISOString();
  const archivedGateway = await startGateway(t, makeConfig(restarted.config.upstream, {
    keys: cloneKeys({ 'account-c': archivedAccountFields({ enabled: true, archivedAt }) }),
  }));
  const archivedDelete = await managementCall(archivedGateway, 'DELETE', '/api/admin/accounts/account-c');
  assert.equal(archivedDelete.status, 200, archivedDelete.text);
  assert.deepEqual(readGatewayConfig(archivedGateway).keys.map((entry) => entry.id), ['account-a', 'account-b']);
  const archivedDashboard = JSON.parse((await getDashboard(archivedGateway)).text);
  assert.equal(archivedDashboard.accounts.some((entry) => entry.archived), false);
});

test('deleting the last usable account keeps the existing no-available-key behaviour', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, {
    keys: cloneKeys({ 'account-b': { enabled: false } }),
  }));
  const del = await managementCall(gateway, 'DELETE', '/api/admin/accounts/account-a');
  assert.equal(del.status, 200, del.text);
  const remaining = JSON.parse((await getDashboard(gateway)).text).accounts;
  assert.deepEqual(remaining.map((entry) => entry.id), ['account-b', 'account-c']);
  assert.equal(remaining.every((entry) => entry.active === false && entry.preferred === false), true);
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 503);
  assert.equal(JSON.parse(proxied.text).error.code, 'NO_AVAILABLE_KEY');
  assert.equal(mock.requests.length, 0, 'no upstream attempt is made without a usable account');
});

test('deleting the only account leaves an empty pool with the same 503 and no invalid config', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, {
    keys: [{ ...TEST_KEYS[0] }],
  }));
  const del = await managementCall(gateway, 'DELETE', '/api/admin/accounts/account-a');
  assert.equal(del.status, 200, del.text);
  const onDisk = readGatewayConfig(gateway);
  assert.deepEqual(onDisk.keys, []);
  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  assert.deepEqual(dashboard.accounts, []);
  assert.deepEqual(dashboard.retiredAccounts.map((entry) => entry.id), ['account-a']);
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 503);
  // The empty config still validates, so a restart keeps working.
  const restarted = await restartGateway(t, gateway);
  assert.deepEqual(JSON.parse((await getDashboard(restarted)).text).accounts, []);
  const again = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(again.status, 503);
});

test('desktop origin may preflight and perform the account DELETE write', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;
  const preflight = await request(gateway.port, {
    method: 'OPTIONS',
    path: accountAPath,
    headers: { origin: 'dsh-app://app', 'access-control-request-method': 'DELETE' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], 'dsh-app://app');
  assert.match(String(preflight.headers['access-control-allow-methods']), /DELETE/);
  assert.match(String(preflight.headers['access-control-allow-headers']), /X-KeyPool-Admin/);
  const del = await managementCall(gateway, 'DELETE', accountAPath, undefined, { origin: 'dsh-app://app' });
  assert.equal(del.status, 200, del.text);
  assert.equal(del.headers['access-control-allow-origin'], 'dsh-app://app');
  // The desktop origin stays out of every other account-management method pair.
  const notDeclared = await request(gateway.port, {
    ...managementOptions('POST', {}),
    path: `/api/admin/accounts/${TEST_KEYS[1].id}`,
    headers: { ...managementOptions('POST', {}).headers, origin: 'dsh-app://app' },
  });
  assert.equal(notDeclared.status, 403);
});

test('drag sorting persists the complete active order and keeps archived accounts at the end', async (t) => {
  const mock = await startMock(t);
  const archivedAt = new Date(Date.now() - 3600 * 1000).toISOString();
  const config = makeConfig(mock.url, {
    keys: cloneKeys({ 'account-c': archivedAccountFields({ enabled: true, archivedAt }) }),
  });
  const gateway = await startGateway(t, config);

  let accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(accounts.map((entry) => entry.id), FIXED_IDS);
  const archived = accounts[2];
  assert.equal(archived.archived, true);
  assert.equal(archived.archiveReason, 'exhausted');
  assert.equal(archived.archivedAt, new Date(Date.parse(archivedAt)).toISOString());
  assert.equal(archived.enabled, false);
  assert.equal(archived.status, 'disabled');
  assert.equal(mock.requests.length, 0);

  // Archived ids cannot be in the order payload, and a name colliding with an
  // archived account is still a duplicate.
  const archivedInOrder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id],
  });
  assert.equal(archivedInOrder.status, 400);
  assert.equal(JSON.parse(archivedInOrder.text).error.code, 'INVALID_ORDER');
  const archivedName = await managementCall(gateway, 'POST', '/api/admin/accounts', {
    name: TEST_KEYS[2].name,
    key: 'sk-test-archived-name-SECRET-7200',
  });
  assert.equal(archivedName.status, 409);
  assert.equal(JSON.parse(archivedName.text).error.code, 'DUPLICATE_ACCOUNT_NAME');

  const reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[1].id, TEST_KEYS[0].id],
  });
  assert.equal(reorder.status, 200, reorder.text);
  assert.deepEqual(JSON.parse(reorder.text), { ok: true, ids: [TEST_KEYS[1].id, TEST_KEYS[0].id] });
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id]);
  assert.equal(accounts[0].active, true);
  let onDisk = readGatewayConfig(gateway);
  assert.deepEqual(onDisk.keys.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id]);
  assert.equal(onDisk.keys[2].archived, true);

  mock.queue(jsonResponse(usagePayload(1, 1)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[1].key, 'new priority applies to the next attempt');

  const restarted = await restartGateway(t, gateway);
  accounts = await getDashboardAccounts(restarted);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id]);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const afterRestart = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(afterRestart.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key, 'persisted order applies after restart');

  const configTextBeforeInvalid = readGatewayConfigText(restarted);
  const invalidOrders = [
    { ids: [] },
    { ids: [TEST_KEYS[1].id] },
    { ids: [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id] },
    { ids: [TEST_KEYS[1].id, TEST_KEYS[1].id] },
    { ids: [TEST_KEYS[1].id, 'unknown-account'] },
    { ids: 'not-an-array' },
    { ids: [1, 2] },
    {},
    [],
  ];
  for (const payload of invalidOrders) {
    const response = await managementCall(restarted, 'PUT', '/api/admin/accounts/order', payload);
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.equal(JSON.parse(response.text).error.code, 'INVALID_ORDER');
  }
  assert.equal(readGatewayConfigText(restarted), configTextBeforeInvalid, 'invalid orders must not rewrite the config');
  accounts = await getDashboardAccounts(restarted);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id]);
});

test('sorting accepts an empty order when every account is archived', async (t) => {
  const mock = await startMock(t);
  const config = makeConfig(mock.url, {
    keys: cloneKeys({
      'account-a': archivedAccountFields({ enabled: false }),
      'account-b': archivedAccountFields({ enabled: false }),
      'account-c': archivedAccountFields({ enabled: false }),
    }),
  });
  const gateway = await startGateway(t, config);
  const accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts.length, 3);
  for (const account of accounts) {
    assert.equal(account.archived, true);
    assert.equal(account.enabled, false);
    assert.equal(account.status, 'disabled');
    assert.equal(account.active, false);
    assert.equal(account.preferred, false);
  }
  const reorder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [] });
  assert.equal(reorder.status, 200, reorder.text);
  assert.deepEqual(JSON.parse(reorder.text), { ok: true, ids: [] });

  const response = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(response.status, 503);
  assert.equal(JSON.parse(response.text).error.code, 'NO_AVAILABLE_KEY');
  assert.equal(mock.requests.length, 0, 'fully archived pool never reaches upstream');

  const invalid = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [TEST_KEYS[0].id] });
  assert.equal(invalid.status, 400);
  assert.equal(JSON.parse(invalid.text).error.code, 'INVALID_ORDER');

  // Restoring one account gives exactly one active id: a single-id order is valid.
  const restoreOne = await managementCall(gateway, 'POST', `/api/admin/accounts/${TEST_KEYS[1].id}/restore`, {});
  assert.equal(restoreOne.status, 200, restoreOne.text);
  const singleOrder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [TEST_KEYS[1].id] });
  assert.equal(singleOrder.status, 200, singleOrder.text);
  assert.deepEqual(JSON.parse(singleOrder.text), { ok: true, ids: [TEST_KEYS[1].id] });
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(served.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[1].key, 'restored account serves traffic again');
});

test('restore appends an archived account to the queue tail and persists it', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 1 }));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;

  mock.queue(jsonResponse({ error: { message: 'payment required' } }, 402));
  const exhausted = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(exhausted.status, 402, 'the last attempt still forwards the upstream 402 response');
  await waitFor(
    () => {
      try {
        return readGatewayConfig(gateway).keys.some((entry) => entry.id === TEST_KEYS[0].id && entry.archived === true);
      } catch {
        return false;
      }
    },
    { label: 'persisted archive before restore' },
  );
  let accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);

  const legacyEnable = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/enable`,
    headers: adminHeaders(),
  });
  assert.equal(legacyEnable.status, 409, 'the legacy runtime-only enable cannot resurrect an archived account');
  assert.equal(JSON.parse(legacyEnable.text).error.code, 'ARCHIVED_ACCOUNT');

  const enableArchived = await managementCall(gateway, 'PATCH', accountAPath, { enabled: true });
  assert.equal(enableArchived.status, 409);
  assert.equal(JSON.parse(enableArchived.text).error.code, 'ARCHIVED_ACCOUNT');
  const configTextAfterConflict = readGatewayConfigText(gateway);

  const disableArchived = await managementCall(gateway, 'PATCH', accountAPath, { enabled: false });
  assert.equal(disableArchived.status, 200, disableArchived.text);
  const disabledArchived = JSON.parse(disableArchived.text).account;
  assert.equal(disabledArchived.archived, true);
  assert.equal(disabledArchived.enabled, false);
  assert.equal(readGatewayConfigText(gateway), configTextAfterConflict, 'disabling an archived account is a no-op');

  const restoreUnknown = await managementCall(gateway, 'POST', '/api/admin/accounts/does-not-exist/restore', {});
  assert.equal(restoreUnknown.status, 404);
  assert.equal(JSON.parse(restoreUnknown.text).error.code, 'UNKNOWN_ACCOUNT');
  const restoreExtra = await managementCall(gateway, 'POST', `${accountAPath}/restore`, { extra: true });
  assert.equal(restoreExtra.status, 400);
  assert.equal(JSON.parse(restoreExtra.text).error.code, 'INVALID_REQUEST');
  assert.equal(readGatewayConfigText(gateway), configTextAfterConflict, 'invalid restore must not rewrite the config');

  const restore = await managementCall(gateway, 'POST', `${accountAPath}/restore`, {});
  assert.equal(restore.status, 200, restore.text);
  const restored = JSON.parse(restore.text).account;
  assert.deepEqual(
    {
      enabled: restored.enabled,
      active: restored.active,
      archived: restored.archived,
      archiveReason: restored.archiveReason,
      archivedAt: restored.archivedAt,
    },
    { enabled: true, active: false, archived: false, archiveReason: null, archivedAt: null },
    'restored account is enabled but appended behind the current head',
  );
  accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(
    accounts.map((entry) => entry.id),
    [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id],
    'the restored account joins the usable queue tail; the config-disabled account stays last',
  );
  // Queue positions: the head is 使用中 and the restored tail is 优先 immediately,
  // without waiting for a real selection.
  assert.equal(accounts[0].active, true);
  assert.equal(accounts[0].preferred, false);
  assert.equal(accounts[1].active, false);
  assert.equal(accounts[1].preferred, true);
  assert.equal(accounts[2].enabled, false, 'the parked account stays disabled');
  assert.equal(accounts[2].active, false);
  assert.equal(accounts[2].preferred, false);
  let onDisk = readGatewayConfig(gateway);
  assert.equal(onDisk.keys[1].id, TEST_KEYS[0].id);
  assert.equal(onDisk.keys[1].archived, false);
  assert.equal(onDisk.keys[1].enabled, true);
  assert.equal(onDisk.keys[1].archiveReason, null);
  assert.equal(onDisk.keys[1].archivedAt, null);

  // Restoring an already-active account is idempotent and must not move it to the head.
  const restoreActive = await managementCall(gateway, 'POST', `/api/admin/accounts/${TEST_KEYS[1].id}/restore`, {});
  assert.equal(restoreActive.status, 200, restoreActive.text);
  assert.equal(JSON.parse(restoreActive.text).account.archived, false);
  assert.deepEqual(
    (await getDashboardAccounts(gateway)).map((entry) => entry.id),
    [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id],
  );

  mock.queue(jsonResponse(usagePayload(1, 1)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key, 'restored account waits its turn at the tail');
  accounts = await getDashboardAccounts(gateway);
  assert.equal(accounts[0].active, true, 'the queue head stays 使用中 after the real request');
  assert.equal(accounts[0].preferred, false);
  assert.equal(accounts[1].active, false);
  assert.equal(accounts[1].preferred, true);

  const restarted = await restartGateway(t, gateway);
  accounts = await getDashboardAccounts(restarted);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[0].id, TEST_KEYS[2].id]);
  const restartedAccountA = accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(restartedAccountA.archived, false);
  assert.equal(restartedAccountA.enabled, true);
});

test('manual archive confirms exhausted balance, waits for persistence and is idempotent', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}/archive`;

  // Give the queue head a real request so usage history exists; the queue labels
  // must still come from positions only.
  mock.queue(jsonResponse(usagePayload(10, 5)));
  const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(served.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);

  const archive = await managementCall(gateway, 'POST', accountAPath, {});
  assert.equal(archive.status, 200, archive.text);
  const archived = JSON.parse(archive.text);
  assert.equal(archived.ok, true);
  assert.equal(archived.account.id, TEST_KEYS[0].id);
  assert.equal(archived.account.archived, true);
  assert.equal(archived.account.archiveReason, 'exhausted');
  assert.ok(Number.isFinite(Date.parse(archived.account.archivedAt)));
  assert.equal(archived.account.enabled, false);
  assert.equal(archived.account.active, false);
  for (const fullKey of FULL_TEST_KEYS) assert.ok(!archive.text.includes(fullKey));

  // The account left the active queue immediately and the response already means
  // "persisted": the config is checked without polling.
  const archivedAt = archived.account.archivedAt;
  let accounts = await getDashboardAccounts(gateway);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  const accountA = accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(accountA.archived, true);
  assert.equal(accountA.active, false);
  assert.equal(accountA.preferred, false);
  assert.equal(
    accounts.find((entry) => entry.id === TEST_KEYS[1].id).preferred,
    false,
    'only one selectable account remains, so there is no 优先',
  );
  assert.equal(
    accounts.find((entry) => entry.id === TEST_KEYS[1].id).active,
    true,
    'the remaining selectable account becomes 使用中 immediately',
  );
  let onDisk = readGatewayConfig(gateway);
  assert.deepEqual(onDisk.keys.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  assert.equal(onDisk.keys[2].archived, true);
  assert.equal(onDisk.keys[2].archiveReason, 'exhausted');
  assert.equal(onDisk.keys[2].archivedAt, archivedAt);
  assert.equal(onDisk.keys[2].key, TEST_KEYS[0].key, 'manual archive never deletes the key');
  assert.doesNotThrow(() => validateConfig(onDisk));
  assert.deepEqual(leftoverTempFiles(gateway.dir), []);

  // Idempotent: re-archiving succeeds without rewriting the config or changing
  // the original archive time.
  const configText = readGatewayConfigText(gateway);
  const again = await managementCall(gateway, 'POST', accountAPath, {});
  assert.equal(again.status, 200, again.text);
  assert.equal(JSON.parse(again.text).account.archivedAt, archivedAt, 'idempotent archive keeps archivedAt');
  assert.equal(readGatewayConfigText(gateway), configText, 'idempotent archive must not rewrite the config');

  // The next business attempt skips the archived account.
  mock.queue(jsonResponse(usagePayload(2, 2)));
  const next = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(next.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);
  await waitForFileLines(gateway.usagePath, 2);

  // Strict empty-body/method/header/unknown-id rules match the other routes.
  const configTextAfter = readGatewayConfigText(gateway);
  for (const payload of [{ extra: true }, { archived: true }, [], 'x']) {
    const bad = await managementCall(gateway, 'POST', accountAPath, payload);
    assert.equal(bad.status, 400, JSON.stringify(payload));
    assert.equal(JSON.parse(bad.text).error.code, 'INVALID_REQUEST');
  }
  const unknown = await managementCall(gateway, 'POST', '/api/admin/accounts/does-not-exist/archive', {});
  assert.equal(unknown.status, 404);
  assert.equal(JSON.parse(unknown.text).error.code, 'UNKNOWN_ACCOUNT');
  const wrongMethod = await request(gateway.port, { ...managementOptions('GET', undefined), path: accountAPath });
  assert.equal(wrongMethod.status, 405);
  assert.match(String(wrongMethod.headers.allow), /POST/);
  const noHeader = await request(gateway.port, {
    method: 'POST',
    path: accountAPath,
    headers: { accept: 'application/json', 'content-type': 'application/json', 'content-length': '2' },
    body: '{}',
  });
  assert.equal(noHeader.status, 403);
  assert.equal(JSON.parse(noHeader.text).error.code, 'FORBIDDEN');
  assert.equal(readGatewayConfigText(gateway), configTextAfter, 'rejected archive requests must not rewrite the config');

  // Restart keeps the manual archive, its timestamp and the queue markers.
  const restarted = await restartGateway(t, gateway);
  accounts = await getDashboardAccounts(restarted);
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  const restartedAccountA = accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(restartedAccountA.archived, true);
  assert.equal(restartedAccountA.archivedAt, archivedAt);
  assert.equal(restartedAccountA.active, false);
  assert.equal(restartedAccountA.preferred, false);
  assert.equal(
    accounts.find((entry) => entry.id === TEST_KEYS[1].id).active,
    true,
    'the remaining selectable account is 使用中 after restart',
  );
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[1].id).preferred, false);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const afterRestart = await request(restarted.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(afterRestart.status, 200);
  assert.equal(authKeyFrom(mock.requests[2]), TEST_KEYS[1].key, 'manually archived account is never selected');
});

test('manual archive never aborts an in-flight attempt', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}/archive`;

  mock.queue({ type: 'manual' });
  const pending = request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);

  const archive = await managementCall(gateway, 'POST', accountAPath, {});
  assert.equal(archive.status, 200, archive.text);
  const during = statusEntry(await getStatus(gateway), TEST_KEYS[0].id);
  assert.equal(during.inFlight, 1, 'manual archive must not abort the in-flight attempt');
  assert.equal(during.state, 'disabled');
  assert.equal(readGatewayConfig(gateway).keys.find((entry) => entry.id === TEST_KEYS[0].id).archived, true);

  respondManual(mock.manual[0], usagePayload(4, 2));
  const completed = await pending;
  assert.equal(completed.status, 200, 'the in-flight request still completes against the archived account');
  await waitFor(async () => (await getStatus(gateway)).keys.every((entry) => entry.inFlight === 0), {
    label: 'in-flight drained',
  });
  const dashboard = JSON.parse((await getDashboard(gateway)).text);
  const accountA = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(accountA.archived, true);
  assert.equal(accountA.usage[0].totalInputTokens, 4, 'in-flight usage of the archived account is still recorded');
});

test('health probes archive a 402 account immediately and stop probing it', async (t) => {
  const mock = await startMock(t);
  mock.probeBehavior = jsonResponse({ error: { message: 'payment required' } }, 402);
  const gateway = await startGateway(t, makeConfig(mock.url, { healthCheckIntervalMs: 60 }));
  const accounts = await waitFor(
    async () => {
      const current = await getDashboardAccounts(gateway);
      return current.filter((account) => account.archived).length === 2 ? current : null;
    },
    { timeoutMs: 8000, label: 'probe 402 archives both enabled accounts' },
  );
  const archived = accounts.filter((account) => account.archived);
  assert.deepEqual(archived.map((account) => account.id), [TEST_KEYS[0].id, TEST_KEYS[1].id]);
  for (const account of archived) {
    assert.equal(account.archiveReason, 'exhausted');
    assert.ok(Number.isFinite(Date.parse(account.archivedAt)));
    assert.equal(account.enabled, false);
    assert.equal(account.status, 'disabled');
    assert.equal(account.active, false);
    assert.equal(account.preferred, false);
  }
  assert.equal(readLines(gateway.usagePath).length, 0, 'health probes never write usage');
  const probeKeys = new Set(mock.probeRequests.map((probe) => authKeyFrom(probe)));
  assert.ok(probeKeys.has(TEST_KEYS[0].key) && probeKeys.has(TEST_KEYS[1].key));
  assert.ok(!probeKeys.has(TEST_KEYS[2].key), 'configuration-disabled accounts are never probed');

  const probeCount = mock.probeRequests.length;
  await delay(250);
  assert.equal(mock.probeRequests.length, probeCount, 'archived accounts are not probed again');

  const persisted = await waitFor(
    () => {
      try {
        const config = readGatewayConfig(gateway);
        return config.keys.filter((entry) => entry.archived === true).length === 2 ? config : null;
      } catch {
        return null;
      }
    },
    { label: 'probe 402 archives persisted' },
  );
  assert.deepEqual(persisted.keys.map((entry) => entry.id), [TEST_KEYS[2].id, TEST_KEYS[0].id, TEST_KEYS[1].id]);
  const logText = await waitFor(
    () => {
      try {
        const text = fs.readFileSync(gateway.logPath, 'utf8');
        return text.includes('health probe payment required') && text.includes('account archived:') ? text : null;
      } catch {
        return null;
      }
    },
    { label: 'probe archive log lines' },
  );
  for (const fullKey of FULL_TEST_KEYS) {
    assert.ok(!logText.includes(fullKey), 'probe archive logs must not contain a full key');
  }
});

test('failed config writes never report success and roll memory back', async (t) => {
  const mock = await startMock(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keypool-test-'));
  const rawConfig = makeConfig(mock.url, { keys: cloneKeys({ 'account-c': { enabled: true } }) });
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(rawConfig, null, 2), 'utf8');
  const gateway = new Gateway(validateConfig(rawConfig), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    // Let the best-effort icacls child's exit callback finish logging before the
    // temporary directory disappears (otherwise it logs a spurious ENOENT).
    await delay(300);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = gateway.server.address().port;
  const call = (method, requestPath, payload) =>
    request(port, { ...managementOptions(method, payload), path: requestPath });

  // Sanity: a normal create persists atomically before it reports success.
  const created = await call('POST', '/api/admin/accounts', {
    name: '持久账号',
    key: 'sk-test-persist-SECRET-8100',
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).keys.length, 4);
  const createdId = JSON.parse(created.text).account.id;
  const allActiveIds = [TEST_KEYS[0].id, TEST_KEYS[1].id, TEST_KEYS[2].id, createdId];

  // Replace the config file with a directory so every rename/overwrite fails.
  const originalConfigText = fs.readFileSync(configPath, 'utf8');
  fs.rmSync(configPath);
  fs.mkdirSync(configPath);

  const failedCreate = await call('POST', '/api/admin/accounts', {
    name: '失败账号',
    key: 'sk-test-fail-SECRET-8101',
  });
  assert.equal(failedCreate.status, 500, failedCreate.text);
  assert.equal(JSON.parse(failedCreate.text).error.code, 'CONFIG_WRITE_FAILED');
  assert.ok(!failedCreate.text.includes('sk-test-fail-SECRET-8101'));
  let dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  assert.equal(dashboard.accounts.length, 4, 'failed create must not add an account');
  assert.ok(!dashboard.accounts.some((account) => account.name === '失败账号'));

  const failedDisable = await call('PATCH', `/api/admin/accounts/${TEST_KEYS[0].id}`, { enabled: false });
  assert.equal(failedDisable.status, 500);
  assert.equal(JSON.parse(failedDisable.text).error.code, 'CONFIG_WRITE_FAILED');
  const status = JSON.parse((await request(port, { path: '/admin/status' })).text);
  assert.equal(statusEntry(status, TEST_KEYS[0].id).state, 'healthy', 'failed disable must roll back in memory');

  const failedOrder = await call('PUT', '/api/admin/accounts/order', {
    ids: [TEST_KEYS[2].id, TEST_KEYS[1].id, TEST_KEYS[0].id, createdId],
  });
  assert.equal(failedOrder.status, 500);
  assert.equal(JSON.parse(failedOrder.text).error.code, 'CONFIG_WRITE_FAILED');
  dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  assert.deepEqual(
    dashboard.accounts.filter((account) => !account.archived).map((account) => account.id),
    allActiveIds,
    'failed reorder must roll back the in-memory priority',
  );
  assert.deepEqual(leftoverTempFiles(dir), [], 'failed atomic writes must clean up their temporary file');

  // A 402 must still archive immediately (blocking selection) even though the
  // config save fails: the response continues with the next account.
  mock.queue(jsonResponse({ error: { message: 'payment required' } }, 402), jsonResponse(usagePayload(1, 1)));
  const proxied = await request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);
  dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  assert.equal(dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).archived, true);
  mock.queue(jsonResponse(usagePayload(1, 1)));
  const afterArchive = await request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(afterArchive.status, 200);
  assert.equal(authKeyFrom(mock.requests[2]), TEST_KEYS[1].key, 'auto-archive blocks selection even when persistence failed');

  const failedRestore = await call('POST', `/api/admin/accounts/${TEST_KEYS[0].id}/restore`, {});
  assert.equal(failedRestore.status, 500);
  assert.equal(JSON.parse(failedRestore.text).error.code, 'CONFIG_WRITE_FAILED');
  dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  assert.equal(dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).archived, true, 'failed restore is rolled back');

  const logText = await waitFor(
    () => {
      try {
        const text = fs.readFileSync(path.join(dir, 'keypool.log'), 'utf8');
        return text.includes('after automatic archive') && text.includes('config save failed') ? text : null;
      } catch {
        return null;
      }
    },
    { label: 'safe config failure logs' },
  );
  for (const fullKey of [...FULL_TEST_KEYS, 'sk-test-persist-SECRET-8100', 'sk-test-fail-SECRET-8101']) {
    assert.ok(!logText.includes(fullKey), 'config failure logs must not contain full keys');
  }

  // Repairing the path makes a retried write succeed (the queue keeps working).
  fs.rmSync(configPath, { recursive: true, force: true });
  fs.writeFileSync(configPath, originalConfigText, 'utf8');
  const restored = await call('POST', `/api/admin/accounts/${TEST_KEYS[0].id}/restore`, {});
  assert.equal(restored.status, 200, restored.text);
  assert.equal(JSON.parse(restored.text).account.archived, false);
  assert.ok(readGatewayConfig(gateway).keys.some((entry) => entry.id === TEST_KEYS[0].id && entry.archived === false));
});

test('failed edit and delete writes roll the account back exactly', async (t) => {
  const mock = await startMock(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keypool-test-'));
  const rawConfig = makeConfig(mock.url);
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(rawConfig, null, 2), 'utf8');
  const gateway = new Gateway(validateConfig(rawConfig), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = gateway.server.address().port;
  const call = (method, requestPath, payload) =>
    request(port, { ...managementOptions(method, payload), path: requestPath });
  const accountAPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;
  const originalConfigText = fs.readFileSync(configPath, 'utf8');

  // Replace the config file with a directory so every rename/overwrite fails.
  fs.rmSync(configPath);
  fs.mkdirSync(configPath);

  const newKey = 'sk-test-rollback-SECRET-8200';
  const failedEdit = await call('PATCH', accountAPath, { name: '回滚改名', key: newKey });
  assert.equal(failedEdit.status, 500, failedEdit.text);
  assert.equal(JSON.parse(failedEdit.text).error.code, 'CONFIG_WRITE_FAILED');
  assert.ok(!failedEdit.text.includes(newKey), 'a failed edit must not echo the key');
  let dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  const accountAAccount = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.ok(accountAAccount, 'a failed edit must keep the account');
  assert.equal(accountAAccount.name, TEST_KEYS[0].name, 'a failed edit rolls the name back');
  assert.equal(accountAAccount.keySuffix, '0001', 'a failed edit rolls the key suffix back');

  const failedDelete = await call('DELETE', accountAPath);
  assert.equal(failedDelete.status, 500, failedDelete.text);
  assert.equal(JSON.parse(failedDelete.text).error.code, 'CONFIG_WRITE_FAILED');
  dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  assert.deepEqual(dashboard.accounts.map((entry) => entry.id), FIXED_IDS,
    'a failed delete restores the account and its exact queue position');
  assert.equal(dashboard.retiredAccounts.some((entry) => entry.id === TEST_KEYS[0].id), false,
    'a failed delete must not leave a retired-usage ghost behind');
  assert.equal(dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id).active, true,
    'the rolled-back account is back in its original position');
  const status = JSON.parse((await request(port, { path: '/admin/status' })).text);
  assert.equal(statusEntry(status, TEST_KEYS[0].id).state, 'healthy');

  // Repairing the path lets both writes succeed on retry.
  fs.rmSync(configPath, { recursive: true, force: true });
  fs.writeFileSync(configPath, originalConfigText, 'utf8');
  const edited = await call('PATCH', accountAPath, { name: '恢复后改名' });
  assert.equal(edited.status, 200, edited.text);
  assert.equal(JSON.parse(edited.text).account.name, '恢复后改名');
  const deleted = await call('DELETE', `/api/admin/accounts/${TEST_KEYS[1].id}`);
  assert.equal(deleted.status, 200, deleted.text);
  const finalConfig = readGatewayConfig(gateway);
  assert.deepEqual(finalConfig.keys.map((entry) => entry.id), [TEST_KEYS[0].id, TEST_KEYS[2].id]);
});

test('a manual archive write failure rolls back while an automatic 402 archive keeps its account', async (t) => {
  const mock = await startMock(t);
  const { gateway, configPath, port } = await startInProcessGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 3, keys: cloneKeys({ 'account-c': { enabled: true } }) }),
  );

  // Hold one business attempt on the queue head; it will receive a 402 while the
  // manual archive write is pending.
  mock.queue({ type: 'manual' });
  const inFlightPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);

  // Start a manual archive of the second account and block its config write.
  const blockedWrite = blockNextConfigWrite(t, gateway);
  const archivePromise = request(port, {
    ...managementOptions('POST', {}),
    path: `/api/admin/accounts/${TEST_KEYS[1].id}/archive`,
  });
  await blockedWrite.waitForBlock();
  assert.equal(gateway.keys.get(TEST_KEYS[1].id).archived, true, 'manual archive blocks selection immediately');
  assert.ok(!gateway.activeOrder.includes(TEST_KEYS[1].id));

  // While that write is pending, the in-flight attempt gets a 402: the automatic
  // archive applies immediately and queues its own persist behind the blocked one.
  mock.queue(jsonResponse(usagePayload(1, 1)));
  respondManual(mock.manual[0], { error: { message: 'payment required' } }, 402);
  const inFlightResponse = await inFlightPromise;
  assert.equal(inFlightResponse.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[2].key);
  await waitFor(() => gateway.keys.get(TEST_KEYS[0].id).archived === true, { label: 'automatic 402 archive' });

  // Fail the manual write: its rollback must restore the second account but must
  // never resurrect the automatically archived first account.
  blockedWrite.fail('EPERM');
  const archiveResponse = await archivePromise;
  assert.equal(archiveResponse.status, 500, archiveResponse.text);
  assert.equal(JSON.parse(archiveResponse.text).error.code, 'CONFIG_WRITE_FAILED');
  assert.equal(gateway.keys.get(TEST_KEYS[1].id).archived, false, 'failed manual archive is rolled back');
  assert.equal(gateway.keys.get(TEST_KEYS[0].id).archived, true, 'automatic archive is never rolled back');
  assert.equal(new Set(gateway.activeOrder).size, gateway.activeOrder.length, 'activeOrder must be unique');
  assert.equal(new Set(gateway.archivedOrder).size, gateway.archivedOrder.length, 'archivedOrder must be unique');
  assert.deepEqual(gateway.activeOrder, [TEST_KEYS[1].id, TEST_KEYS[2].id]);
  assert.deepEqual(gateway.archivedOrder, [TEST_KEYS[0].id]);

  const accounts = JSON.parse(
    (await request(port, { path: '/api/admin/dashboard', headers: { accept: 'application/json' } })).text,
  ).accounts;
  assert.deepEqual(accounts.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[1].id).archived, false);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[1].id).active, true);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[1].id).preferred, false);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[2].id).active, false);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[2].id).preferred, true);
  assert.equal(accounts.find((entry) => entry.id === TEST_KEYS[0].id).archived, true);

  // The queued automatic-archive persist still lands and stays validateConfig-clean.
  const persisted = await waitFor(
    () => {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const first = config.keys.find((entry) => entry.id === TEST_KEYS[0].id);
        const second = config.keys.find((entry) => entry.id === TEST_KEYS[1].id);
        const ids = config.keys.map((entry) => entry.id);
        return first &&
          first.archived === true &&
          second &&
          second.archived === false &&
          new Set(ids).size === ids.length
          ? config
          : null;
      } catch {
        return null;
      }
    },
    { label: 'persisted config after failed manual archive' },
  );
  assert.doesNotThrow(() => validateConfig(persisted));
  assert.deepEqual(persisted.keys.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);

  // A retried manual archive now succeeds and persists atomically.
  const retried = await request(port, {
    ...managementOptions('POST', {}),
    path: `/api/admin/accounts/${TEST_KEYS[1].id}/archive`,
  });
  assert.equal(retried.status, 200, retried.text);
  const finalConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(finalConfig.keys.find((entry) => entry.id === TEST_KEYS[1].id).archived, true);
  assert.equal(finalConfig.keys.find((entry) => entry.id === TEST_KEYS[0].id).archived, true);
  assert.deepEqual(finalConfig.keys.map((entry) => entry.id), [TEST_KEYS[2].id, TEST_KEYS[0].id, TEST_KEYS[1].id]);
});

test('a concurrent 402 on the same account prevents a failed manual archive from resurrecting it', async (t) => {
  const mock = await startMock(t);
  const { gateway, configPath, port } = await startInProcessGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 3, keys: cloneKeys({ 'account-c': { enabled: true } }) }),
  );

  // Hold an attempt on the account that the user is about to archive manually.
  mock.queue({ type: 'manual' });
  const inFlightPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);

  const blockedWrite = blockNextConfigWrite(t, gateway);
  const archivePromise = request(port, {
    ...managementOptions('POST', {}),
    path: `/api/admin/accounts/${TEST_KEYS[0].id}/archive`,
  });
  await blockedWrite.waitForBlock();
  assert.equal(gateway.keys.get(TEST_KEYS[0].id).archived, true);

  // The same in-flight attempt now gets a 402: independent proof that the
  // account is exhausted while the manual archive write is still pending.
  mock.queue(jsonResponse(usagePayload(1, 1)));
  respondManual(mock.manual[0], { error: { message: 'payment required' } }, 402);
  const inFlightResponse = await inFlightPromise;
  assert.equal(inFlightResponse.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);
  const logText = await waitFor(
    () => {
      try {
        const text = fs.readFileSync(gateway.logPath, 'utf8');
        return text.includes('402 confirmed an account whose manual archive is pending') ? text : null;
      } catch {
        return null;
      }
    },
    { label: 'concurrent 402 evidence log' },
  );
  for (const fullKey of FULL_TEST_KEYS) assert.ok(!logText.includes(fullKey));

  // Fail the manual write. It reports failure but must keep the archive: an
  // automatic-archive persist is queued instead of rolling the account back.
  blockedWrite.fail('EPERM');
  const archiveResponse = await archivePromise;
  assert.equal(archiveResponse.status, 500, archiveResponse.text);
  assert.equal(JSON.parse(archiveResponse.text).error.code, 'CONFIG_WRITE_FAILED');
  assert.equal(
    gateway.keys.get(TEST_KEYS[0].id).archived,
    true,
    'concurrent 402 evidence must prevent resurrecting the account',
  );
  assert.ok(!gateway.activeOrder.includes(TEST_KEYS[0].id));

  const persisted = await waitFor(
    () => {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const first = config.keys.find((entry) => entry.id === TEST_KEYS[0].id);
        const ids = config.keys.map((entry) => entry.id);
        return first && first.archived === true && new Set(ids).size === ids.length ? config : null;
      } catch {
        return null;
      }
    },
    { label: 'persisted archive after concurrent 402 evidence' },
  );
  assert.doesNotThrow(() => validateConfig(persisted));
  assert.equal(persisted.keys.find((entry) => entry.id === TEST_KEYS[0].id).archiveReason, 'exhausted');
});

test('a reorder rollback racing an automatic 402 archive never duplicates or unarchives accounts', async (t) => {
  const mock = await startMock(t);
  const { gateway, configPath, port } = await startInProcessGateway(t, makeConfig(mock.url, { maxAttempts: 3 }));

  // Hold a real business attempt on the priority account, then start a reorder
  // whose config write is blocked before it can be persisted.
  mock.queue({ type: 'manual' });
  const inFlightPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 1, { label: 'in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);

  const blockedWrite = blockNextConfigWrite(t, gateway);
  const reorderPromise = request(port, {
    ...managementOptions('PUT', { ids: [TEST_KEYS[1].id, TEST_KEYS[0].id] }),
    path: '/api/admin/accounts/order',
  });
  await blockedWrite.waitForBlock();

  // While the reorder write is pending, the in-flight request gets a 402: the
  // account is archived and removed from the active queue immediately.
  mock.queue(jsonResponse(usagePayload(1, 1)));
  respondManual(mock.manual[0], { error: { message: 'payment required' } }, 402);
  await waitFor(() => gateway.keys.get(TEST_KEYS[0].id).archived === true, { label: 'automatic 402 archive' });
  assert.equal(gateway.archivedOrder.filter((id) => id === TEST_KEYS[0].id).length, 1);

  // Only now fail the persisted write: the reorder rollback must combine the old
  // snapshot with the archive that happened meanwhile.
  blockedWrite.fail('EPERM');
  const reorderResponse = await reorderPromise;
  assert.equal(reorderResponse.status, 500, reorderResponse.text);
  assert.equal(JSON.parse(reorderResponse.text).error.code, 'CONFIG_WRITE_FAILED');
  const inFlightResponse = await inFlightPromise;
  assert.equal(inFlightResponse.status, 200);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);

  // Live partitions: unique, partition-correct, archive not rolled back.
  assert.equal(new Set(gateway.activeOrder).size, gateway.activeOrder.length, 'activeOrder must be unique');
  assert.equal(new Set(gateway.archivedOrder).size, gateway.archivedOrder.length, 'archivedOrder must be unique');
  assert.ok(!gateway.activeOrder.includes(TEST_KEYS[0].id), 'archived account must not return to activeOrder');
  for (const id of gateway.activeOrder) {
    assert.equal(gateway.keys.get(id).archived, false, `activeOrder must not contain archived account ${id}`);
  }
  const accounts = JSON.parse(
    (await request(port, { path: '/api/admin/dashboard', headers: { accept: 'application/json' } })).text,
  ).accounts;
  const ids = accounts.map((account) => account.id);
  assert.equal(new Set(ids).size, ids.length, 'dashboard must expose each account id exactly once');
  assert.deepEqual(accounts.filter((account) => account.archived).map((account) => account.id), [TEST_KEYS[0].id]);
  assert.equal(accounts.find((account) => account.id === TEST_KEYS[0].id).archived, true);
  assert.deepEqual(ids, [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);

  // The queued archive persist writes a duplicate-free, validateConfig-clean file.
  const persisted = await waitFor(
    () => {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const configIds = config.keys.map((entry) => entry.id);
        const entry = config.keys.find((candidate) => candidate.id === TEST_KEYS[0].id);
        return entry && entry.archived === true && new Set(configIds).size === configIds.length ? config : null;
      } catch {
        return null;
      }
    },
    { label: 'persisted config after reorder rollback' },
  );
  assert.doesNotThrow(() => validateConfig(persisted), 'persisted config must validate without duplicate ids');
  assert.deepEqual(persisted.keys.map((entry) => entry.id), [TEST_KEYS[1].id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  assert.equal(persisted.keys.filter((entry) => entry.id === TEST_KEYS[0].id).length, 1);
  assert.equal(persisted.keys.find((entry) => entry.id === TEST_KEYS[0].id).archived, true);

  // A later management write still succeeds on the serialized queue.
  const disable = await request(port, {
    ...managementOptions('PATCH', { enabled: false }),
    path: `/api/admin/accounts/${TEST_KEYS[1].id}`,
  });
  assert.equal(disable.status, 200, disable.text);
  const laterConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.doesNotThrow(() => validateConfig(laterConfig));
  assert.equal(laterConfig.keys.find((entry) => entry.id === TEST_KEYS[1].id).enabled, false);
});

test('a restore rollback racing a second 402 archive keeps archived entries unique and preserves other archives', async (t) => {
  const mock = await startMock(t);
  const { gateway, configPath, port } = await startInProcessGateway(
    t,
    makeConfig(mock.url, { maxAttempts: 3, keys: cloneKeys({ 'account-c': { enabled: true } }) }),
  );

  // Two in-flight requests both hold the priority account (concurrency does not
  // skip ahead). The first one gets 402, which archives the account and completes.
  mock.queue({ type: 'manual' }, { type: 'manual' });
  const firstPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  const secondPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 2, { label: 'two in-flight attempts' });
  assert.equal(authKeyFrom(mock.manual[0].record), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.manual[1].record), TEST_KEYS[0].key);

  mock.queue(jsonResponse(usagePayload(1, 1)));
  respondManual(mock.manual[0], { error: { message: 'payment required' } }, 402);
  const firstResponse = await firstPromise;
  assert.equal(firstResponse.status, 200);
  await waitFor(() => gateway.keys.get(TEST_KEYS[0].id).archived === true, { label: 'first 402 archive' });

  // A third in-flight request now holds the next account; it will archive that
  // different account while the restore write is pending.
  mock.queue({ type: 'manual' });
  const thirdPromise = request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  await waitFor(() => mock.manual.length === 3, { label: 'third in-flight attempt' });
  assert.equal(authKeyFrom(mock.manual[2].record), TEST_KEYS[1].key);

  // Start restoring the archived account, with its config write blocked.
  const blockedWrite = blockNextConfigWrite(t, gateway);
  const restorePromise = request(port, {
    ...managementOptions('POST', {}),
    path: `/api/admin/accounts/${TEST_KEYS[0].id}/restore`,
  });
  await blockedWrite.waitForBlock();
  assert.equal(gateway.keys.get(TEST_KEYS[0].id).archived, false, 'restore unarchived the account in memory');
  assert.equal(gateway.activeOrder.filter((id) => id === TEST_KEYS[0].id).length, 1);

  // The older in-flight request for that same account now gets its own 402: it is
  // archived again while the restore write is pending. The third request's 402
  // archives a different account at the same time.
  mock.queue(jsonResponse(usagePayload(1, 1)), jsonResponse(usagePayload(1, 1)));
  respondManual(mock.manual[1], { error: { message: 'payment required' } }, 402);
  respondManual(mock.manual[2], { error: { message: 'payment required' } }, 402);
  await waitFor(
    () => {
      const restored = gateway.keys.get(TEST_KEYS[0].id);
      const other = gateway.keys.get(TEST_KEYS[1].id);
      return restored.archived === true && other.archived === true && !gateway.activeOrder.includes(TEST_KEYS[0].id);
    },
    { label: 'second archive of the restored account and another account archive' },
  );
  assert.equal(
    gateway.archivedOrder.filter((id) => id === TEST_KEYS[0].id).length,
    1,
    're-archive must not duplicate the archived entry',
  );

  // Fail the restore write: its rollback must dedupe the archived entry, keep the
  // archive of the other account, and leave both queues partitioned.
  blockedWrite.fail('EPERM');
  const restoreResponse = await restorePromise;
  assert.equal(restoreResponse.status, 500, restoreResponse.text);
  assert.equal(JSON.parse(restoreResponse.text).error.code, 'CONFIG_WRITE_FAILED');
  const secondResponse = await secondPromise;
  const thirdResponse = await thirdPromise;
  assert.equal(secondResponse.status, 200);
  assert.equal(thirdResponse.status, 200);

  assert.equal(new Set(gateway.activeOrder).size, gateway.activeOrder.length, 'activeOrder must be unique');
  assert.equal(new Set(gateway.archivedOrder).size, gateway.archivedOrder.length, 'archivedOrder must be unique');
  assert.ok(!gateway.activeOrder.includes(TEST_KEYS[0].id));
  assert.ok(!gateway.activeOrder.includes(TEST_KEYS[1].id), 'other account archive must not be rolled back into active');
  assert.equal(gateway.archivedOrder.filter((id) => id === TEST_KEYS[0].id).length, 1);
  assert.equal(gateway.archivedOrder.filter((id) => id === TEST_KEYS[1].id).length, 1);
  assert.equal(gateway.keys.get(TEST_KEYS[0].id).archived, true);
  assert.equal(gateway.keys.get(TEST_KEYS[1].id).archived, true);

  const accounts = JSON.parse(
    (await request(port, { path: '/api/admin/dashboard', headers: { accept: 'application/json' } })).text,
  ).accounts;
  const ids = accounts.map((account) => account.id);
  assert.equal(new Set(ids).size, ids.length, 'dashboard must expose each account id exactly once');
  assert.deepEqual(
    accounts.filter((account) => account.archived).map((account) => account.id),
    [TEST_KEYS[0].id, TEST_KEYS[1].id],
  );
  assert.equal(accounts.filter((account) => account.active).length, 1);
  assert.deepEqual(ids, [TEST_KEYS[2].id, TEST_KEYS[0].id, TEST_KEYS[1].id]);

  const persisted = await waitFor(
    () => {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const configIds = config.keys.map((entry) => entry.id);
        const archivedIds = config.keys.filter((entry) => entry.archived === true).map((entry) => entry.id);
        return archivedIds.length === 2 &&
          archivedIds.includes(TEST_KEYS[0].id) &&
          archivedIds.includes(TEST_KEYS[1].id) &&
          new Set(configIds).size === configIds.length
          ? config
          : null;
      } catch {
        return null;
      }
    },
    { label: 'persisted config after restore rollback' },
  );
  assert.doesNotThrow(() => validateConfig(persisted), 'persisted config must validate without duplicate ids');
  for (const id of FIXED_IDS) {
    assert.equal(persisted.keys.filter((entry) => entry.id === id).length, 1, `${id} must appear exactly once`);
  }
});

test('concurrent account mutations are serialized without losing updates', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const created = await Promise.all(
    [1, 2, 3, 4, 5].map((index) =>
      managementCall(gateway, 'POST', '/api/admin/accounts', {
        name: `并发账号${index}`,
        key: `sk-test-concurrent-SECRET-82${index}`,
      }),
    ),
  );
  for (const response of created) assert.equal(response.status, 201, response.text);
  const createdIds = created.map((response) => JSON.parse(response.text).account.id);
  assert.equal(new Set(createdIds).size, 5);
  const configAfterCreates = readGatewayConfig(gateway);
  assert.equal(configAfterCreates.keys.length, 8, 'concurrent creates must all persist');
  assert.equal(new Set(configAfterCreates.keys.map((entry) => entry.id)).size, 8);
  for (const id of createdIds) assert.ok(configAfterCreates.keys.some((entry) => entry.id === id));
  assert.deepEqual(leftoverTempFiles(gateway.dir), []);

  const dashboardBefore = await getDashboardAccounts(gateway);
  const allIds = dashboardBefore.map((account) => account.id);
  assert.equal(allIds.length, 8);
  // Only the usable queue is ordered by §4.3; the parked partition is ordered by
  // §4.8, so the two complete submitted permutations cover usable accounts only.
  const usableIds = dashboardBefore
    .filter((account) => account.enabled && !account.archived)
    .map((account) => account.id);
  assert.equal(usableIds.length, 7, 'the config-disabled account is parked');
  const orderA = usableIds.slice().reverse();
  const orderB = [usableIds[1], ...usableIds.filter((_, index) => index !== 1)];
  const [firstOrder, secondOrder] = await Promise.all([
    managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: orderA }),
    managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: orderB }),
  ]);
  assert.equal(firstOrder.status, 200, firstOrder.text);
  assert.equal(secondOrder.status, 200, secondOrder.text);
  const finalDashboardOrder = (await getDashboardAccounts(gateway)).map((account) => account.id);
  const finalConfigOrder = readGatewayConfig(gateway).keys.map((entry) => entry.id);
  assert.deepEqual(finalDashboardOrder, finalConfigOrder, 'persisted order must match the live dashboard order');
  const finalUsableOrder = finalDashboardOrder.slice(0, usableIds.length);
  assert.ok(
    [orderA.join(','), orderB.join(',')].includes(finalUsableOrder.join(',')),
    'final order must be one of the two complete submitted permutations',
  );

  const disableResults = await Promise.all(
    TEST_KEYS.map((key) => managementCall(gateway, 'PATCH', `/api/admin/accounts/${key.id}`, { enabled: false })),
  );
  for (const response of disableResults) assert.equal(response.status, 200, response.text);
  const persistedKeys = readGatewayConfig(gateway).keys.filter((entry) =>
    TEST_KEYS.some((key) => key.id === entry.id),
  );
  for (const entry of persistedKeys) assert.equal(entry.enabled, false, 'every concurrent disable is persisted');
});

test('dashboard exposes account management fields and supports dynamic calibration ids', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { maxAttempts: 2 }));
  const dashboardResponse = await getDashboard(gateway);
  assert.equal(dashboardResponse.status, 200);
  const dashboardText = dashboardResponse.text;
  const dashboard = JSON.parse(dashboardText);
  assert.equal(dashboard.accounts.length, 3);
  for (const account of dashboard.accounts) {
    assert.equal(typeof account.id, 'string');
    assert.ok(typeof account.name === 'string' && account.name.length > 0);
    assert.match(account.keySuffix, /^(\*{1,4}|[^*]{4})$/);
    assert.equal(typeof account.enabled, 'boolean');
    assert.equal(typeof account.active, 'boolean');
    assert.equal(typeof account.preferred, 'boolean');
    assert.equal(account.archived, false);
    assert.equal(account.archiveReason, null);
    assert.equal(account.archivedAt, null);
    assert.ok(['available', 'cooldown', 'disabled'].includes(account.status));
    assert.equal(typeof account.concurrency, 'number');
    assert.ok(Array.isArray(account.usage));
    assert.ok('totalCostCny' in account);
  }
  assert.equal(dashboard.accounts.filter((account) => account.active).length, 1);
  assert.equal(dashboard.accounts.filter((account) => account.preferred).length, 1);
  assert.equal(dashboard.accounts[0].active, true);
  assert.equal(dashboard.accounts[0].preferred, false, 'the queue head is 使用中, not 优先');
  assert.equal(dashboard.accounts[1].preferred, true, 'the second selectable account is 优先');
  assert.equal(dashboard.accounts[0].name, TEST_KEYS[0].name);
  assert.equal(dashboard.accounts[0].keySuffix, '0001');
  for (const fullKey of FULL_TEST_KEYS) {
    assert.ok(!dashboardText.includes(fullKey), 'dashboard must never contain a full key');
  }

  // No eligible account: every `active`/`preferred` flag is false and proxy traffic gets 503.
  for (const key of TEST_KEYS) {
    const disabled = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${key.id}`, { enabled: false });
    assert.equal(disabled.status, 200, disabled.text);
  }
  const inactive = await getDashboardAccounts(gateway);
  assert.equal(inactive.filter((account) => account.active).length, 0);
  assert.equal(inactive.filter((account) => account.preferred).length, 0);
  for (const account of inactive) {
    assert.equal(account.enabled, false);
    assert.equal(account.status, 'disabled');
    assert.equal(account.preferred, false);
  }
  const unavailable = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(unavailable.status, 503);
  assert.equal(mock.requests.length, 0);

  // A dynamic account id is usable for calibration queries.
  const dynamicKey = 'sk-test-calibration-SECRET-8400';
  const created = await managementCall(gateway, 'POST', '/api/admin/accounts', {
    name: '校准账号',
    key: dynamicKey,
  });
  assert.equal(created.status, 201, created.text);
  const dynamicAccount = JSON.parse(created.text).account;
  const enabled = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${dynamicAccount.id}`, {
    enabled: true,
  });
  assert.equal(enabled.status, 200, enabled.text);
  const activeDashboard = await getDashboardAccounts(gateway);
  assert.equal(activeDashboard.find((account) => account.id === dynamicAccount.id).active, true);
  assert.equal(
    activeDashboard.find((account) => account.id === dynamicAccount.id).preferred,
    false,
    'the only selectable account has no 优先 marker',
  );

  mock.queue(jsonResponse(usagePayload(7, 3)));
  const proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), dynamicKey);
  await waitForFileLines(gateway.usagePath, 1);
  const calibrated = JSON.parse(
    (
      await getDashboard(gateway, `?${calibrationParam(dynamicAccount.id, new Date().toISOString())}`)
    ).text,
  );
  const calibratedAccount = calibrated.accounts.find((account) => account.id === dynamicAccount.id);
  assert.equal(typeof calibratedAccount.totalCostCny, 'number');
  assert.equal(calibratedAccount.calibrationCostCny, calibratedAccount.totalCostCny);
  assert.deepEqual(calibratedAccount.usage, [
    {
      model: MODEL,
      todayInputTokens: 7,
      todayOutputTokens: 3,
      todayCacheTokens: 0,
      totalInputTokens: 7,
      totalOutputTokens: 3,
      totalCacheTokens: 0,
    },
  ]);
});

test('account management enforces the admin header, origin boundary and CORS', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url));
  const createPath = '/api/admin/accounts';
  const patchPath = `/api/admin/accounts/${TEST_KEYS[0].id}`;
  const orderPath = '/api/admin/accounts/order';
  const restorePath = `/api/admin/accounts/${TEST_KEYS[1].id}/restore`;
  const archivePath = `/api/admin/accounts/${TEST_KEYS[2].id}/archive`;
  const loopbackOrigin = 'http://127.0.0.1:61608';
  const newKey = 'sk-test-cors-SECRET-8300';
  const createPayload = { name: '跨域账号', key: newKey };

  // Missing or wrong CSRF header never changes state on any write route.
  const writes = [
    ['POST', createPath, createPayload],
    ['PATCH', patchPath, { enabled: false }],
    ['PUT', orderPath, { ids: FIXED_IDS }],
    ['POST', restorePath, {}],
    ['POST', archivePath, {}],
  ];
  for (const [method, requestPath, payload] of writes) {
    const body = JSON.stringify(payload);
    for (const headerValue of [undefined, 'true', '0', '01', '1x']) {
      const headers = {
        accept: 'application/json',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      };
      if (headerValue !== undefined) headers['x-keypool-admin'] = headerValue;
      const response = await request(gateway.port, { method, path: requestPath, headers, body });
      assert.equal(response.status, 403, `${method} ${requestPath} with admin header ${String(headerValue)}`);
      assert.equal(JSON.parse(response.text).error.code, 'FORBIDDEN');
      assert.equal(response.headers['access-control-allow-origin'], undefined);
    }
  }
  assert.deepEqual((await getDashboardAccounts(gateway)).map((account) => account.id), FIXED_IDS);
  assert.equal(readGatewayConfig(gateway).keys.length, 3);

  // A loopback origin gets an exact CORS echo and the write succeeds.
  const created = await request(gateway.port, {
    ...managementOptions('POST', createPayload, { origin: loopbackOrigin }),
    path: createPath,
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.headers['access-control-allow-origin'], loopbackOrigin);
  assert.notEqual(created.headers['access-control-allow-origin'], '*');
  assert.match(String(created.headers.vary), /Origin/);
  assert.match(String(created.headers['access-control-allow-headers']), /X-KeyPool-Admin/);
  const newAccountId = JSON.parse(created.text).account.id;

  // The exact desktop origin may call the declared pairs (with the admin header).
  const desktopDisable = await request(gateway.port, {
    ...managementOptions('PATCH', { enabled: false }, { origin: DSH_DESKTOP_ORIGIN }),
    path: patchPath,
  });
  assert.equal(desktopDisable.status, 200, desktopDisable.text);
  assert.equal(desktopDisable.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
  assert.match(String(desktopDisable.headers['access-control-allow-methods']), /PATCH/);
  assert.match(String(desktopDisable.headers['access-control-allow-headers']), /X-KeyPool-Admin/);
  assert.equal(
    (await getDashboardAccounts(gateway)).find((account) => account.id === TEST_KEYS[0].id).enabled,
    false,
    'desktop management write is applied',
  );

  // The desktop origin may also confirm "balance exhausted" manually.
  const desktopArchive = await request(gateway.port, {
    ...managementOptions('POST', {}, { origin: DSH_DESKTOP_ORIGIN }),
    path: archivePath,
  });
  assert.equal(desktopArchive.status, 200, desktopArchive.text);
  assert.equal(desktopArchive.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
  assert.match(String(desktopArchive.headers['access-control-allow-methods']), /POST/);
  assert.match(String(desktopArchive.headers['access-control-allow-headers']), /X-KeyPool-Admin/);
  assert.equal(
    (await getDashboardAccounts(gateway)).find((account) => account.id === TEST_KEYS[2].id).archived,
    true,
    'desktop manual archive is applied',
  );

  // Preflights for every declared route: 204, echoed origin, no wildcard, no state change.
  const stateBeforePreflight = readGatewayConfigText(gateway);
  for (const [method, requestPath] of [
    ['POST', createPath],
    ['PATCH', patchPath],
    // Editing and deleting share one route, so the desktop origin may preflight
    // both write methods there (contract §5).
    ['DELETE', patchPath],
    ['PUT', orderPath],
    ['POST', restorePath],
    ['POST', archivePath],
  ]) {
    const preflight = await request(gateway.port, {
      method: 'OPTIONS',
      path: requestPath,
      headers: {
        origin: DSH_DESKTOP_ORIGIN,
        'access-control-request-method': method,
        'access-control-request-headers': 'accept, content-type, x-keypool-admin',
      },
    });
    assert.equal(preflight.status, 204, `${method} ${requestPath} preflight`);
    assert.equal(preflight.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
    assert.notEqual(preflight.headers['access-control-allow-origin'], '*');
    assert.match(String(preflight.headers['access-control-allow-methods']), new RegExp(method));
    assert.match(String(preflight.headers['access-control-allow-headers']), /X-KeyPool-Admin/);
  }
  assert.equal(readGatewayConfigText(gateway), stateBeforePreflight, 'preflights must not modify state');

  // The desktop origin stays forbidden outside the exact route/method pairs.
  const desktopForbidden = [
    ['GET', createPath, undefined],
    ['PATCH', orderPath, { ids: FIXED_IDS }],
    ['POST', orderPath, { ids: FIXED_IDS }],
    ['GET', restorePath, undefined],
    ['PUT', patchPath, { enabled: true }],
    ['GET', archivePath, undefined],
    ['PATCH', archivePath, { enabled: false }],
    ['GET', '/admin/status', undefined],
    ['POST', `/admin/keys/${encodeURIComponent(TEST_KEYS[1].name)}/disable`, undefined],
    ['POST', '/api/admin/dashboard', undefined],
    ['POST', '/v1/chat/completions', { model: MODEL, messages: [] }],
  ];
  for (const [method, requestPath, payload] of desktopForbidden) {
    const options =
      payload === undefined
        ? { method, path: requestPath, headers: { origin: DSH_DESKTOP_ORIGIN, accept: 'application/json' } }
        : { ...managementOptions(method, payload, { origin: DSH_DESKTOP_ORIGIN }), path: requestPath };
    const response = await request(gateway.port, options);
    assert.equal(response.status, 403, `${method} ${requestPath} must stay forbidden for the desktop origin`);
    assert.equal(JSON.parse(response.text).error.code, 'FORBIDDEN');
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.ok(!response.text.includes(DSH_DESKTOP_ORIGIN), '403 must not echo the desktop Origin');
  }
  assert.equal(mock.requests.length, 0, 'forbidden desktop traffic never reaches upstream');

  // Non-loopback Origin and rebinding Host are rejected even with the admin header.
  const evilOrigin = await request(gateway.port, {
    ...managementOptions('POST', createPayload, { origin: 'https://evil.example' }),
    path: createPath,
  });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.headers['access-control-allow-origin'], undefined);
  assert.ok(!evilOrigin.text.includes('evil.example'));
  const evilHostTemplate = managementOptions('POST', createPayload);
  const evilHost = await request(gateway.port, {
    method: 'POST',
    path: createPath,
    headers: { ...evilHostTemplate.headers, host: '127.0.0.1.evil.example' },
    body: evilHostTemplate.body,
  });
  assert.equal(evilHost.status, 403);
  assert.ok(!evilHost.text.includes('evil.example'));
  assert.equal(readGatewayConfig(gateway).keys.length, 4, 'rejected requests must not change the config');

  // Wrong methods answer 405 with an Allow header.
  for (const [method, requestPath, allowPattern] of [
    ['GET', createPath, /POST/],
    ['POST', orderPath, /PUT/],
    // PATCH and DELETE share the account route, so its Allow lists both.
    ['GET', patchPath, /PATCH, DELETE/],
    ['PUT', patchPath, /PATCH, DELETE/],
    ['GET', restorePath, /POST/],
    ['GET', archivePath, /POST/],
  ]) {
    const response = await request(gateway.port, {
      method,
      path: requestPath,
      headers: adminHeaders({ accept: 'application/json' }),
    });
    assert.equal(response.status, 405, `${method} ${requestPath}`);
    assert.match(String(response.headers.allow), allowPattern);
  }

  // Malformed percent-encoding and invalid JSON answer 400.
  const badEncoding = await request(gateway.port, {
    ...managementOptions('PATCH', { enabled: true }),
    path: '/api/admin/accounts/%E4%ZZ',
  });
  assert.equal(badEncoding.status, 400);
  assert.equal(JSON.parse(badEncoding.text).error.code, 'INVALID_REQUEST');
  const invalidJson = await managementCall(gateway, 'POST', createPath, '{ nope');
  assert.equal(invalidJson.status, 400);
  assert.equal(JSON.parse(invalidJson.text).error.code, 'INVALID_REQUEST');
  const wrongContentTypeBody = JSON.stringify({ name: '非 JSON 类型', key: 'sk-test-x-SECRET-8301' });
  const wrongContentType = await request(gateway.port, {
    method: 'POST',
    path: createPath,
    headers: {
      'x-keypool-admin': '1',
      accept: 'application/json',
      'content-type': 'text/plain',
      'content-length': String(Buffer.byteLength(wrongContentTypeBody)),
    },
    body: wrongContentTypeBody,
  });
  assert.equal(wrongContentType.status, 400);
  assert.equal(JSON.parse(wrongContentType.text).error.code, 'INVALID_REQUEST');

  const finalAccounts = await getDashboardAccounts(gateway);
  assert.ok(finalAccounts.some((account) => account.id === newAccountId));
  const logText = fs.readFileSync(gateway.logPath, 'utf8');
  for (const fullKey of [...FULL_TEST_KEYS, newKey]) {
    assert.ok(!logText.includes(fullKey), 'management logs must not contain a full key');
  }
  assert.equal(mock.requests.length, 0, 'management traffic must never be proxied');
});

// ---------------------------------------------------------------------------
// 18. desktop account-management origin boundary helper
// ---------------------------------------------------------------------------

test('desktop origin is only trusted for the exact declared management routes', () => {
  const createPath = '/api/admin/accounts';
  const orderPath = '/api/admin/accounts/order';
  const patchPath = '/api/admin/accounts/account-a';
  const restorePath = '/api/admin/accounts/account-a/restore';
  const archivePath = '/api/admin/accounts/account-a/archive';
  const allowed = [
    ['POST', createPath],
    ['OPTIONS', createPath],
    ['PUT', orderPath],
    ['OPTIONS', orderPath],
    ['PATCH', patchPath],
    ['OPTIONS', patchPath],
    ['POST', restorePath],
    ['OPTIONS', restorePath],
    ['POST', archivePath],
    ['OPTIONS', archivePath],
  ];
  for (const [method, pathname] of allowed) {
    assert.equal(isDesktopAccountManagementRequest(method, pathname, DSH_DESKTOP_ORIGIN), true, `${method} ${pathname}`);
  }
  const rejected = [
    ['GET', createPath],
    ['DELETE', createPath],
    ['POST', patchPath],
    ['GET', patchPath],
    ['PATCH', orderPath],
    ['POST', orderPath],
    ['GET', restorePath],
    ['PUT', restorePath],
    ['GET', archivePath],
    ['PUT', archivePath],
    ['PATCH', archivePath],
    ['POST', '/admin/status'],
    ['POST', '/admin/keys/%E6%B5%8B%E8%AF%95%E8%B4%A6%E5%8F%B7/disable'],
    ['GET', '/api/admin/dashboard'],
    ['POST', '/api/admin/dashboard'],
    ['POST', '/v1/chat/completions'],
    ['POST', '/'],
    ['POST', '/api/admin/accounts/extra/segments'],
    ['POST', null],
  ];
  for (const [method, pathname] of rejected) {
    assert.equal(
      isDesktopAccountManagementRequest(method, pathname, DSH_DESKTOP_ORIGIN),
      false,
      `${method} ${pathname} must stay outside the management boundary`,
    );
  }
  for (const origin of [undefined, 'http://127.0.0.1:8788', 'https://evil.example', 'null', 'dsh-app://APP']) {
    assert.equal(isDesktopAccountManagementRequest('POST', createPath, origin), false, String(origin));
  }
});

test('desktop origin reaches exactly the view-preference route and nothing else', () => {
  const preferencesPath = '/api/admin/view-preferences';
  // The DSH Electron renderer really is `dsh-app://app`; without this exact
  // exception every preference read/write from the desktop app would 403.
  for (const method of ['GET', 'PUT', 'OPTIONS', 'get', 'put', 'options']) {
    assert.equal(isDesktopViewPreferencesRequest(method, preferencesPath, DSH_DESKTOP_ORIGIN), true, method);
  }
  const rejected = [
    ['POST', preferencesPath],
    ['DELETE', preferencesPath],
    ['PATCH', preferencesPath],
    ['HEAD', preferencesPath],
    ['GET', preferencesPath + '/extra'],
    ['PUT', preferencesPath + '/'],
    ['GET', '/api/admin/view-preferences2'],
    ['GET', '/api/admin/dashboard'],
    ['POST', '/api/admin/dashboard'],
    ['POST', '/api/admin/accounts'],
    ['PUT', '/api/admin/accounts/order'],
    ['GET', '/admin/status'],
    ['POST', '/admin/keys/%E6%B5%8B%E8%AF%95%E8%B4%A6%E5%8F%B7/disable'],
    ['POST', '/v1/chat/completions'],
    ['GET', '/'],
    ['GET', null],
    ['GET', undefined],
  ];
  for (const [method, pathname] of rejected) {
    assert.equal(
      isDesktopViewPreferencesRequest(method, pathname, DSH_DESKTOP_ORIGIN),
      false,
      `${method} ${pathname} must stay outside the view-preference boundary`,
    );
  }
  for (const origin of [undefined, 'http://127.0.0.1:8788', 'https://evil.example', 'null', 'dsh-app://APP']) {
    assert.equal(isDesktopViewPreferencesRequest('GET', preferencesPath, origin), false, String(origin));
  }
});

// ---------------------------------------------------------------------------
// 20. annual usage heatmap (docs/contracts/usage-heatmap.md)
// ---------------------------------------------------------------------------

const MS_PER_DAY = 86400000;

/** An ISO timestamp at 12:00 Asia/Shanghai on the given YYYY-MM-DD date key. */
function shanghaiNoonIso(dateKey) {
  return new Date(Date.parse(`${dateKey}T12:00:00+08:00`)).toISOString();
}

/** Milliseconds of 00:00:00.000 Asia/Shanghai on the given date key. */
function shanghaiMidnightMs(dateKey) {
  return Date.parse(`${dateKey}T00:00:00+08:00`);
}

/** One usage.jsonl record exactly as the gateway writes it (replay input). */
function replayUsageRecord({ ts, keyId, promptTokens = 0, completionTokens = 0, cacheTokens = 0, totalTokens, model = MODEL }) {
  return {
    ts,
    requestId: `heatmap-${keyId}-${ts}`,
    attempt: 1,
    keyId,
    key: keyId,
    keySuffix: '0000',
    model,
    status: 200,
    promptTokens,
    completionTokens,
    cacheTokens,
    totalTokens: totalTokens ?? promptTokens + completionTokens,
    latencyMs: 1,
    outcome: 'success',
  };
}

async function getDashboardJson(gateway) {
  const response = await getDashboard(gateway);
  assert.equal(response.status, 200, response.text);
  return JSON.parse(response.text);
}

/**
 * Validate the contract window fields of a dashboard `usageHeatmap` value and
 * return the parsed window. `days` content is asserted separately.
 */
function assertHeatmapWindow(heatmap, expectedEndDate) {
  assert.ok(heatmap && typeof heatmap === 'object' && !Array.isArray(heatmap), 'usageHeatmap must always be present');
  assert.deepEqual(Object.keys(heatmap).sort(),
    ['costSupported', 'days', 'endDate', 'gridEndDate', 'modelBreakdownSupported', 'startDate', 'timeZone']);
  assert.equal(heatmap.timeZone, USAGE_HEATMAP_TIME_ZONE);
  assert.equal(heatmap.timeZone, 'Asia/Shanghai');
  assert.equal(USAGE_HEATMAP_WEEKS, 53);
  assert.equal(heatmap.costSupported, true,
    'the new gateway always advertises the daily cost extension');
  assert.equal(heatmap.modelBreakdownSupported, true,
    'the new gateway always advertises the per-day model breakdown');
  assert.equal(heatmap.endDate, expectedEndDate);
  const startMs = parseUtcDateKey(heatmap.startDate);
  const endMs = parseUtcDateKey(heatmap.endDate);
  const gridEndMs = parseUtcDateKey(heatmap.gridEndDate);
  assert.notEqual(startMs, null, `invalid startDate ${heatmap.startDate}`);
  assert.notEqual(endMs, null, `invalid endDate ${heatmap.endDate}`);
  assert.notEqual(gridEndMs, null, `invalid gridEndDate ${heatmap.gridEndDate}`);
  assert.equal(new Date(startMs).getUTCDay(), 0, 'startDate must be a Sunday');
  assert.equal(new Date(gridEndMs).getUTCDay(), 6, 'gridEndDate must be a Saturday');
  assert.equal(gridEndMs - startMs, (USAGE_HEATMAP_WEEKS * 7 - 1) * MS_PER_DAY, 'grid must be 53x7 = 371 cells');
  assert.ok(startMs <= endMs && endMs <= gridEndMs, 'startDate <= endDate <= gridEndDate');
  assert.ok(Array.isArray(heatmap.days), 'days must be an array');
  for (const row of heatmap.days) {
    assert.deepEqual(Object.keys(row).sort(),
      ['accountId', 'costCny', 'date', 'models', 'requests', 'tokens', 'unpricedRequests']);
    assert.ok(typeof row.costCny === 'number' && Number.isFinite(row.costCny) && row.costCny >= 0,
      `${row.date}|${row.accountId} costCny must be a nonnegative finite number`);
    assert.ok(Number.isSafeInteger(row.unpricedRequests) && row.unpricedRequests >= 0,
      `${row.date}|${row.accountId} unpricedRequests must be a nonnegative safe integer`);
    assert.ok(Array.isArray(row.models) && row.models.length <= USAGE_SPENDING_MODEL_LIMIT,
      `${row.date}|${row.accountId} models must be a bounded array`);
    let previous = null;
    let listedCost = 0;
    let listedTokens = 0;
    let listedUnpriced = 0;
    const seen = new Set();
    for (const modelRow of row.models) {
      assert.deepEqual(Object.keys(modelRow).sort(),
        ['costCny', 'model', 'tokens', 'unpricedRequests']);
      assert.equal(typeof modelRow.model, 'string');
      assert.ok(modelRow.model.length > 0 && modelRow.model.length <= 160);
      assert.ok(Number.isFinite(modelRow.costCny) && modelRow.costCny >= 0);
      assert.ok(Number.isSafeInteger(modelRow.unpricedRequests) && modelRow.unpricedRequests >= 0);
      assert.ok(Number.isSafeInteger(modelRow.tokens) && modelRow.tokens >= 0);
      assert.ok(modelRow.costCny > 0 || modelRow.unpricedRequests > 0,
        'a retained model row always carries cost or an unpriced request');
      assert.ok(!seen.has(modelRow.model), `${row.date}|${row.accountId}: duplicate model`);
      seen.add(modelRow.model);
      if (previous !== null) {
        assert.ok(modelRow.costCny < previous.costCny
          || (modelRow.costCny === previous.costCny && modelRow.model > previous.model),
        `${row.date}|${row.accountId}: models sorted by cost desc then model`);
      }
      previous = modelRow;
      listedCost += modelRow.costCny;
      listedTokens += modelRow.tokens;
      listedUnpriced += modelRow.unpricedRequests;
    }
    // Listed models may cover less than the row (unreadable model names, the
    // twelve-model cap, zero-priced records) but never more money or tokens.
    assert.ok(listedCost <= row.costCny + 1e-6,
      `${row.date}|${row.accountId}: model costs cannot exceed the day cost`);
    assert.ok(listedTokens <= row.tokens,
      `${row.date}|${row.accountId}: model tokens cannot exceed the day tokens`);
    assert.ok(listedUnpriced <= row.unpricedRequests,
      `${row.date}|${row.accountId}: model unpriced requests cannot exceed the day count`);
  }
  return { startMs, endMs, gridEndMs };
}

/** Strip the cost extension for readable base-field assertions. */
function heatmapBaseDays(days) {
  return days.map(({ date, accountId, tokens, requests }) => ({ date, accountId, tokens, requests }));
}

/**
 * Independently recompute each (date, accountId) row's daily cost from explicit
 * fake ledger records: per-record computeCostCny at the record's own ts, only
 * records inside the heatmap window. `expectedUnpriced` records cost 0 and one
 * unpriced request each (token-bearing records without a configured price).
 */
function expectedHeatmapCostRows(records, { startDate, endDate, unpricedModels = [] }) {
  const unpriced = new Set(unpricedModels);
  const map = new Map();
  for (const record of records) {
    const tsMs = Date.parse(record.ts);
    const date = shanghaiDateKey(tsMs);
    if (date < startDate || date > endDate) continue;
    const key = date + '|' + record.keyId;
    const row = map.get(key) || { costCny: 0, unpricedRequests: 0 };
    if (record.model !== undefined && unpriced.has(record.model)) {
      if (record.promptTokens > 0 || record.completionTokens > 0) row.unpricedRequests += 1;
    } else {
      row.costCny += computeCostCny(
        record.promptTokens,
        record.completionTokens,
        MODEL_PRICE,
        record.cacheTokens,
        tsMs,
      );
    }
    map.set(key, row);
  }
  return map;
}

/** Assert every heatmap row's cost matches the independent per-record sum. */
function assertHeatmapCosts(days, records, options) {
  const expected = expectedHeatmapCostRows(records, options);
  assert.equal(days.length, expected.size, 'every returned row must have an expected cost');
  for (const row of days) {
    const key = row.date + '|' + row.accountId;
    const wanted = expected.get(key);
    assert.ok(wanted, `unexpected heatmap row ${key}`);
    assert.ok(Math.abs(row.costCny - wanted.costCny) <= 1e-9,
      `${key}: cost ${row.costCny} != expected ${wanted.costCny}`);
    assert.equal(row.unpricedRequests, wanted.unpricedRequests, `${key}: unpricedRequests`);
  }
}

test('usageHeatmapDateRange builds the contract 53-week Sunday-first window', () => {
  // Contract example: 2026-11-21 is a Saturday, so its week ends on itself.
  assert.deepEqual(usageHeatmapDateRange('2026-11-21'), {
    startDate: '2025-11-16',
    endDate: '2026-11-21',
    gridEndDate: '2026-11-21',
  });
  // Every day of the same Sunday-first week shares one grid; endDate only moves.
  assert.deepEqual(usageHeatmapDateRange('2026-11-15'), {
    startDate: '2025-11-16',
    endDate: '2026-11-15',
    gridEndDate: '2026-11-21',
  });
  assert.deepEqual(usageHeatmapDateRange('2026-11-16'), {
    startDate: '2025-11-16',
    endDate: '2026-11-16',
    gridEndDate: '2026-11-21',
  });
  // Leap day and year boundaries keep the same 371-day grid invariant.
  assert.deepEqual(usageHeatmapDateRange('2028-02-29'), {
    startDate: '2027-02-28',
    endDate: '2028-02-29',
    gridEndDate: '2028-03-04',
  });
  assert.deepEqual(usageHeatmapDateRange('2025-01-01'), {
    startDate: '2023-12-31',
    endDate: '2025-01-01',
    gridEndDate: '2025-01-04',
  });
  // Invalid calendar keys never fabricate a window.
  for (const invalid of [
    '2026-02-30',
    '2026-02-29',
    '2026-11-31',
    '2026-13-01',
    '2026-00-10',
    '2026-1-01',
    '2026-11-21T00:00:00Z',
    '2026/11/21',
    '',
    null,
    undefined,
    20261121,
  ]) {
    assert.equal(usageHeatmapDateRange(invalid), null, String(invalid));
  }
  // Sweep every weekday plus leap years: always Sunday..Saturday, exactly 53 weeks.
  for (const key of ['2024-12-31', '2025-03-01', '2025-06-15', '2026-01-01', '2026-11-21', '2027-02-28', '2028-12-31']) {
    const range = usageHeatmapDateRange(key);
    assert.notEqual(range, null, key);
    const startMs = parseUtcDateKey(range.startDate);
    const endMs = parseUtcDateKey(range.endDate);
    const gridEndMs = parseUtcDateKey(range.gridEndDate);
    assert.ok(startMs <= endMs && endMs <= gridEndMs, key);
    assert.equal(new Date(startMs).getUTCDay(), 0, key);
    assert.equal(new Date(gridEndMs).getUTCDay(), 6, key);
    assert.equal((gridEndMs - startMs) / MS_PER_DAY, USAGE_HEATMAP_WEEKS * 7 - 1, key);
  }
});

test('UTC date key helpers are strict and DST-independent', () => {
  assert.equal(parseUtcDateKey('2026-11-21'), Date.UTC(2026, 10, 21));
  assert.equal(parseUtcDateKey('2028-02-29'), Date.UTC(2028, 1, 29));
  assert.equal(formatUtcDateKey(Date.UTC(2026, 10, 21)), '2026-11-21');
  assert.equal(formatUtcDateKey(Date.UTC(2028, 1, 29)), '2028-02-29');
  assert.equal(formatUtcDateKey(NaN), null);
  assert.equal(formatUtcDateKey(undefined), null);
  for (const invalid of ['2026-02-29', '2026-02-30', '2026-11-31', '2026-11-00', '2026-00-01', '2026-11-32', '', 'x', null]) {
    assert.equal(parseUtcDateKey(invalid), null, String(invalid));
  }
  // Shifting is pure UTC calendar arithmetic: US/EU DST switch days and leap
  // days must stay exactly one day apart, with no local-time gap or repeat.
  assert.equal(shiftUtcDateKey('2026-03-07', 1), '2026-03-08');
  assert.equal(shiftUtcDateKey('2026-03-08', 1), '2026-03-09');
  assert.equal(shiftUtcDateKey('2026-11-01', 1), '2026-11-02');
  assert.equal(shiftUtcDateKey('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftUtcDateKey('2028-02-29', 1), '2028-03-01');
  assert.equal(shiftUtcDateKey('2026-01-01', -1), '2025-12-31');
  assert.equal(shiftUtcDateKey('2026-11-21', -370), '2025-11-16');
  assert.equal(shiftUtcDateKey('2026-11-21', 370), '2027-11-26');
  // The whole contract window enumerates exactly 371 unique consecutive days.
  const range = usageHeatmapDateRange('2026-11-21');
  const cells = [];
  let cursor = range.startDate;
  for (let index = 0; index < USAGE_HEATMAP_WEEKS * 7; index += 1) {
    cells.push(cursor);
    cursor = shiftUtcDateKey(cursor, 1);
  }
  assert.equal(cells.length, 371);
  assert.equal(new Set(cells).size, 371, 'no day may repeat or be skipped');
  assert.equal(cells[0], range.startDate);
  assert.equal(cells[370], range.gridEndDate);
  assert.equal(shiftUtcDateKey(cells[370], 1), '2026-11-22');
  // Invalid input stays null instead of silently shifting "now".
  for (const [key, delta] of [
    ['2026-02-30', 1],
    ['2026-11-21', 1.5],
    ['2026-11-21', NaN],
    ['2026-11-21', undefined],
    [null, 1],
  ]) {
    assert.equal(shiftUtcDateKey(key, delta), null, `${key} + ${delta}`);
  }
});

test('heatmap date arithmetic does not depend on the host time zone', () => {
  const script = [
    "import { pathToFileURL } from 'node:url';",
    'const mod = await import(pathToFileURL(process.env.KEYPOOL_SERVER_PATH).href);',
    'const result = {',
    "  range: mod.usageHeatmapDateRange('2026-11-21'),",
    "  beforeMidnight: mod.shanghaiDateKey(Date.parse('2026-11-21T15:59:59.999Z')),",
    "  atMidnight: mod.shanghaiDateKey(Date.parse('2026-11-21T16:00:00.000Z')),",
    '};',
    'process.stdout.write(JSON.stringify(result));',
  ].join('\n');
  const expected = {
    range: { startDate: '2025-11-16', endDate: '2026-11-21', gridEndDate: '2026-11-21' },
    beforeMidnight: '2026-11-21',
    atMidnight: '2026-11-22',
  };
  for (const timeZone of ['UTC', 'America/New_York', 'Europe/Berlin', 'Pacific/Kiritimati']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, KEYPOOL_SERVER_PATH: SERVER_PATH, TZ: timeZone },
      encoding: 'utf8',
    });
    assert.equal(child.status, 0, `${timeZone}: ${child.stderr}`);
    assert.deepEqual(JSON.parse(child.stdout), expected, timeZone);
  }
});

test('collectUsageHeatmapDays filters the window, keeps zero-token requests and sorts uniquely', () => {
  const accountADaily = new Map([
    ['2025-11-15', { requests: 1, totalTokens: 999, costCny: 99, unpricedRequests: 1 }], // before startDate
    ['2025-11-16', { requests: 2, totalTokens: 10, costCny: 0.25, unpricedRequests: 1 }], // startDate boundary, inclusive
    // A malformed negative cost/unpriced count is sanitized instead of leaking.
    ['2025-11-17', { requests: 1, totalTokens: 1, costCny: -5, unpricedRequests: -2 }],
    ['2026-11-20', { requests: 1, totalTokens: 0, costCny: 0, unpricedRequests: 0 }], // zero tokens but a real request record
    ['2026-11-21', { requests: 3, totalTokens: 30, costCny: 1.5, unpricedRequests: 0 }], // endDate boundary, inclusive
    ['2026-11-22', { requests: 4, totalTokens: 40, costCny: 4, unpricedRequests: 2 }], // future date
    ['not-a-date', { requests: 5, totalTokens: 50, costCny: 5, unpricedRequests: 1 }], // malformed map key is ignored
  ]);
  const accountBDaily = new Map([
    ['2025-11-16', { requests: 1, totalTokens: 5, costCny: 0.125, unpricedRequests: 0 }],
    // Missing cost fields (an in-memory row from an older runtime) fall back to 0
    // rather than leaking undefined/NaN into the response.
    ['2026-11-21', { requests: 2, totalTokens: 7 }],
  ]);
  // Only the one row that carries a per-model accumulator lists models; every
  // other row keeps an empty array (never a fabricated zero-model row).
  const modelCosts = { models: new Map() };
  addSpendingModelCost(modelCosts, 'qwen-max', 0.3, 0, 1, 12);
  addSpendingModelCost(modelCosts, 'qwen-plus', 0.2, 1, 1, 7);
  accountADaily.get('2026-11-21').modelCosts = modelCosts;
  const days = collectUsageHeatmapDays(
    [
      { accountId: 'b-account', daily: accountBDaily },
      { accountId: 'a-account', daily: accountADaily },
      // A duplicate account entry must not duplicate (date, accountId) rows.
      { accountId: 'a-account', daily: new Map([['2026-11-21', { requests: 99, totalTokens: 99 }]]) },
      { accountId: '', daily: accountADaily },
      { accountId: 'c-account', daily: null },
      null,
    ],
    '2025-11-16',
    '2026-11-21',
  );
  assert.deepEqual(days, [
    { date: '2025-11-16', accountId: 'a-account', tokens: 10, requests: 2, costCny: 0.25, unpricedRequests: 1, models: [] },
    { date: '2025-11-16', accountId: 'b-account', tokens: 5, requests: 1, costCny: 0.125, unpricedRequests: 0, models: [] },
    { date: '2025-11-17', accountId: 'a-account', tokens: 1, requests: 1, costCny: 0, unpricedRequests: 0, models: [] },
    { date: '2026-11-20', accountId: 'a-account', tokens: 0, requests: 1, costCny: 0, unpricedRequests: 0, models: [] },
    {
      date: '2026-11-21',
      accountId: 'a-account',
      tokens: 30,
      requests: 3,
      costCny: 1.5,
      unpricedRequests: 0,
      models: [
        { model: 'qwen-max', costCny: 0.3, unpricedRequests: 0, tokens: 12 },
        { model: 'qwen-plus', costCny: 0.2, unpricedRequests: 1, tokens: 7 },
      ],
    },
    { date: '2026-11-21', accountId: 'b-account', tokens: 7, requests: 2, costCny: 0, unpricedRequests: 0, models: [] },
  ]);
  assert.equal(new Set(days.map((day) => `${day.date}|${day.accountId}`)).size, days.length, 'unique keys');
  // No records -> [] (never null), invalid or reversed windows -> [].
  assert.deepEqual(collectUsageHeatmapDays([], '2025-11-16', '2026-11-21'), []);
  assert.deepEqual(collectUsageHeatmapDays([{ accountId: 'a', daily: new Map() }], '2025-11-16', '2026-11-21'), []);
  assert.deepEqual(collectUsageHeatmapDays([{ accountId: 'a', daily: accountADaily }], '2026-11-21', '2025-11-16'), []);
});

test('dashboard heatmap replays the annual per-account usage window', async (t) => {
  const mock = await startMock(t);
  const today = shanghaiDateKey(Date.now());
  const range = usageHeatmapDateRange(today);
  const startDate = range.startDate;
  const previousDay = shiftUtcDateKey(today, -1);
  const tomorrow = shiftUtcDateKey(today, 1);
  const todayMidnightMs = shanghaiMidnightMs(today);
  const usageLines = [
    // Same account, same Shanghai day: several ledger rows aggregate into one row.
    replayUsageRecord({
      ts: shanghaiNoonIso(today),
      keyId: TEST_KEYS[0].id,
      promptTokens: 100,
      completionTokens: 20,
      cacheTokens: 60,
      totalTokens: 120,
    }),
    replayUsageRecord({
      ts: new Date(todayMidnightMs + 3600 * 1000).toISOString(),
      keyId: TEST_KEYS[0].id,
      promptTokens: 30,
      completionTokens: 10,
      totalTokens: 40,
    }),
    // Exactly at 00:00 Asia/Shanghai is the new day; one ms earlier is the old day.
    replayUsageRecord({
      ts: new Date(todayMidnightMs).toISOString(),
      keyId: TEST_KEYS[0].id,
      promptTokens: 9,
      completionTokens: 0,
      totalTokens: 9,
    }),
    replayUsageRecord({
      ts: new Date(todayMidnightMs - 1).toISOString(),
      keyId: TEST_KEYS[0].id,
      promptTokens: 8,
      completionTokens: 0,
      totalTokens: 8,
    }),
    // Previous Shanghai day has history for two accounts, including a zero-token request.
    replayUsageRecord({
      ts: shanghaiNoonIso(previousDay),
      keyId: TEST_KEYS[0].id,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    }),
    replayUsageRecord({
      ts: shanghaiNoonIso(previousDay),
      keyId: TEST_KEYS[1].id,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }),
    // A second account on the same day must stay a separate row.
    replayUsageRecord({
      ts: shanghaiNoonIso(today),
      keyId: TEST_KEYS[1].id,
      promptTokens: 5,
      completionTokens: 5,
      totalTokens: 10,
    }),
    // Archived accounts keep their historical rows.
    replayUsageRecord({
      ts: shanghaiNoonIso(today),
      keyId: TEST_KEYS[2].id,
      promptTokens: 7,
      completionTokens: 3,
      totalTokens: 10,
    }),
    // The first grid day is included...
    replayUsageRecord({
      ts: new Date(shanghaiMidnightMs(startDate)).toISOString(),
      keyId: TEST_KEYS[0].id,
      promptTokens: 2,
      completionTokens: 2,
      totalTokens: 4,
    }),
    // ...the instant before it belongs to the previous Shanghai day and is out of range.
    replayUsageRecord({
      ts: new Date(shanghaiMidnightMs(startDate) - 1).toISOString(),
      keyId: TEST_KEYS[0].id,
      promptTokens: 500,
      completionTokens: 500,
      totalTokens: 1000,
    }),
    // Future ledger lines never leak into the response.
    replayUsageRecord({
      ts: shanghaiNoonIso(tomorrow),
      keyId: TEST_KEYS[0].id,
      promptTokens: 900,
      completionTokens: 100,
      totalTokens: 1000,
    }),
  ];
  const config = makeConfig(mock.url, {
    keys: cloneKeys({ 'account-c': archivedAccountFields({ enabled: true }) }),
  });
  const gateway = await startGateway(t, config, { usageLines });
  const dashboard = await getDashboardJson(gateway);
  const heatmap = dashboard.usageHeatmap;
  const window = assertHeatmapWindow(heatmap, today);
  assert.equal(heatmap.startDate, range.startDate);
  assert.equal(heatmap.gridEndDate, range.gridEndDate);
  // 120 for the first record, not 180: its 60 cache tokens are already inside
  // prompt tokens and must never be added a second time.
  assert.deepEqual(heatmapBaseDays(heatmap.days), [
    { date: startDate, accountId: TEST_KEYS[0].id, tokens: 4, requests: 1 },
    { date: previousDay, accountId: TEST_KEYS[0].id, tokens: 10, requests: 2 },
    { date: previousDay, accountId: TEST_KEYS[1].id, tokens: 0, requests: 1 },
    { date: today, accountId: TEST_KEYS[0].id, tokens: 169, requests: 3 },
    { date: today, accountId: TEST_KEYS[1].id, tokens: 10, requests: 1 },
    { date: today, accountId: TEST_KEYS[2].id, tokens: 10, requests: 1 },
  ]);
  // Daily cost is the gateway's own per-record computeCostCny accumulation from
  // the same replay records (out-of-window/future rows excluded), never a
  // client-side repricing.
  assertHeatmapCosts(heatmap.days, usageLines, { startDate: range.startDate, endDate: today });
  // Every row exposes only the contract fields, is inside the window and is unique.
  const configuredIds = new Set(config.keys.map((entry) => entry.id));
  for (const day of heatmap.days) {
    const dateMs = parseUtcDateKey(day.date);
    assert.notEqual(dateMs, null, day.date);
    assert.ok(dateMs >= window.startMs && dateMs <= window.endMs, `${day.date} must be inside the window`);
    assert.ok(configuredIds.has(day.accountId), `${day.accountId} must be a configured account`);
    assert.ok(Number.isSafeInteger(day.tokens) && day.tokens >= 0);
    assert.ok(Number.isSafeInteger(day.requests) && day.requests >= 0);
    assert.ok(!(day.tokens === 0 && day.requests === 0), 'a returned row must represent a real record');
  }
  assert.equal(new Set(heatmap.days.map((day) => `${day.date}|${day.accountId}`)).size, heatmap.days.length);
  assert.ok(heatmap.days.length <= config.keys.length * USAGE_HEATMAP_WEEKS * 7, 'bounded by accounts x 371');
  // Archived account history is preserved and still listed as archived.
  const archivedAccount = dashboard.accounts.find((account) => account.id === TEST_KEYS[2].id);
  assert.equal(archivedAccount.archived, true);
  assert.ok(heatmap.days.some((day) => day.accountId === TEST_KEYS[2].id));
  // The pre-existing dashboard fields are untouched.
  assert.ok(Array.isArray(dashboard.modelPrices));
  assert.equal(dashboard.accounts.length, config.keys.length);
  // Repeated dashboard reads are stable.
  const again = await getDashboardJson(gateway);
  assert.deepEqual(again.usageHeatmap, heatmap);
});

test('live usage heatmap equals the restart replay and never double-counts cache', async (t) => {
  const mock = await startMock(t);
  const today = shanghaiDateKey(Date.now());
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config);
  mock.queue(
    jsonResponse(usagePayload(100, 50, 40)),
    jsonResponse(usagePayload(20, 5, 10)),
    jsonResponse(usagePayload(0, 0)),
  );
  for (let index = 0; index < 3; index += 1) {
    const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(served.status, 200, served.text);
    assert.equal(authKeyFrom(mock.requests[index]), TEST_KEYS[0].key, 'all live requests use the queue head');
  }
  await waitForFileLines(gateway.usagePath, 3);
  const dashboardBefore = await getDashboardJson(gateway);
  const heatmapBefore = dashboardBefore.usageHeatmap;
  assertHeatmapWindow(heatmapBefore, today);
  // 150 + 25 + 0 = 175. The 40/10 cached tokens are already inside prompt
  // tokens, so any extra addition would raise the expected totals.
  assert.deepEqual(heatmapBaseDays(heatmapBefore.days), [
    { date: today, accountId: TEST_KEYS[0].id, tokens: 175, requests: 3 },
  ]);
  // Cost uses the same per-record computeCostCny path (flat test price, so the
  // record timestamp cannot change the expectation); the zero-token request
  // contributes 0 and is not an unpriced record.
  const expectedLiveCost = computeCostCny(100, 50, MODEL_PRICE, 40)
    + computeCostCny(20, 5, MODEL_PRICE, 10)
    + computeCostCny(0, 0, MODEL_PRICE, 0);
  assert.ok(Math.abs(heatmapBefore.days[0].costCny - expectedLiveCost) <= 1e-9,
    `live daily cost ${heatmapBefore.days[0].costCny} != ${expectedLiveCost}`);
  assert.equal(heatmapBefore.days[0].unpricedRequests, 0);
  assert.equal(dashboardBefore.usageHeatmap.costSupported, true);
  const status = await getStatus(gateway);
  assert.deepEqual(statusEntry(status, TEST_KEYS[0].id).today, { requests: 3, totalTokens: 175 });

  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const dashboardAfter = await getDashboardJson(restarted);
  assert.deepEqual(dashboardAfter.usageHeatmap, heatmapBefore, 'restart replay reproduces the live heatmap exactly');
});

test('heatmap daily cost reuses the spending/calibration pricing and marks unpriced days', async (t) => {
  const mock = await startMock(t);
  const today = shanghaiDateKey(Date.now());
  const previousDay = shiftUtcDateKey(today, -1);
  const range = usageHeatmapDateRange(today);
  // Keep today's records at 00:00:01 Asia/Shanghai so they are never in a
  // future hour of the spending chart regardless of when the suite runs.
  const todayEarlyIso = new Date(shanghaiMidnightMs(today) + 1000).toISOString();
  const knownRecords = [
    replayUsageRecord({
      ts: todayEarlyIso, keyId: TEST_KEYS[0].id,
      promptTokens: 100, completionTokens: 20, cacheTokens: 10,
    }),
    replayUsageRecord({
      ts: todayEarlyIso, keyId: TEST_KEYS[0].id,
      promptTokens: 30, completionTokens: 10,
    }),
    replayUsageRecord({
      ts: shanghaiNoonIso(previousDay), keyId: TEST_KEYS[0].id,
      promptTokens: 8, completionTokens: 2,
    }),
  ];
  const zeroRecord = replayUsageRecord({
    ts: todayEarlyIso, keyId: TEST_KEYS[0].id,
    promptTokens: 0, completionTokens: 0, totalTokens: 0,
  });
  const unpricedRecord = replayUsageRecord({
    ts: todayEarlyIso, keyId: TEST_KEYS[1].id,
    promptTokens: 40, completionTokens: 5, model: 'unknown-alias',
  });
  const usageLines = [...knownRecords, zeroRecord, unpricedRecord];
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config, { usageLines });
  const dashboard = await getDashboardJson(gateway);
  const heatmap = dashboard.usageHeatmap;
  assertHeatmapWindow(heatmap, today);
  // Base rows: the zero-token request is real, and the unpriced record keeps its
  // tokens/request count even though its money is unknown.
  assert.deepEqual(heatmapBaseDays(heatmap.days), [
    { date: previousDay, accountId: TEST_KEYS[0].id, tokens: 10, requests: 1 },
    { date: today, accountId: TEST_KEYS[0].id, tokens: 160, requests: 3 },
    { date: today, accountId: TEST_KEYS[1].id, tokens: 45, requests: 1 },
  ]);
  // Daily cost is the per-record computeCostCny sum from the same replay path;
  // the unknown alias contributes 0 money but one unpriced request, and the
  // zero-token record is not treated as unpriced.
  assertHeatmapCosts(heatmap.days, usageLines, {
    startDate: range.startDate,
    endDate: today,
    unpricedModels: ['unknown-alias'],
  });
  const knownRow = heatmap.days.find((row) => row.date === today && row.accountId === TEST_KEYS[0].id);
  const knownExpected = computeCostCny(100, 20, MODEL_PRICE, 10, Date.parse(todayEarlyIso))
    + computeCostCny(30, 10, MODEL_PRICE, 0, Date.parse(todayEarlyIso));
  assert.ok(Math.abs(knownRow.costCny - knownExpected) <= 1e-9, 'known records use the exact computeCostCny result');
  assert.equal(knownRow.unpricedRequests, 0);
  // The same records also produce exactly one model row: the total is the sum of
  // the record totals (cache already inside prompt tokens, never added again),
  // and the zero-token record created no model entry.
  assert.deepEqual(knownRow.models, [{
    model: MODEL, costCny: knownRow.costCny, unpricedRequests: 0, tokens: 160,
  }]);
  const unpricedRow = heatmap.days.find((row) => row.date === today && row.accountId === TEST_KEYS[1].id);
  assert.equal(unpricedRow.costCny, 0, 'an unpriced record contributes no fabricated money');
  assert.equal(unpricedRow.unpricedRequests, 1);
  assert.deepEqual(unpricedRow.models, [{
    model: 'unknown-alias', costCny: 0, unpricedRequests: 1, tokens: 45,
  }], 'an unknown price keeps its named model row with tokens and an unpriced count');
  // Both views read the same `daily` pricing accumulator, but today's spending
  // row is rebuilt from the visible hour buckets only (future hours excluded, and
  // the retained top-K can differ). Past days are therefore identical row by row;
  // today's spending view is only a subset of the heatmap's daily row.
  for (const row of heatmap.days) {
    const spendingRow = dashboard.usageSpending.days.find((entry) => entry.date === row.date
      && entry.accountId === row.accountId);
    assert.ok(spendingRow, `usageSpending must expose ${row.date}|${row.accountId}`);
    if (row.date !== today) {
      assert.equal(spendingRow.costCny, row.costCny);
      assert.equal(spendingRow.unpricedRequests, row.unpricedRequests);
      assert.equal(spendingRow.tokens, row.tokens);
      assert.deepEqual(spendingRow.models, row.models, 'past days share the identical per-day model rows');
    } else {
      assert.ok(spendingRow.costCny <= row.costCny + 1e-9, 'visible hours never exceed the daily spend');
      assert.ok(spendingRow.tokens <= row.tokens);
      assert.ok(spendingRow.unpricedRequests <= row.unpricedRequests);
      const heatmapModels = new Set(row.models.map((entry) => entry.model));
      for (const modelRow of spendingRow.models) {
        assert.ok(heatmapModels.has(modelRow.model),
          'the visible-hour rebuild only uses models of the same daily accumulator');
      }
    }
  }
  const knownAccount = dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id);
  assert.ok(Math.abs(knownAccount.totalCostCny - (knownExpected + computeCostCny(8, 2, MODEL_PRICE))) <= 1e-6,
    'the account cumulative cost covers the same records');
  const unpricedAccount = dashboard.accounts.find((account) => account.id === TEST_KEYS[1].id);
  assert.equal(unpricedAccount.totalCostCny, null, 'an unpriced account never reports a partial total');
  // Restart replay reproduces the same cost-bearing rows.
  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const replayed = await getDashboardJson(restarted);
  assert.deepEqual(replayed.usageHeatmap, heatmap, 'restart replay reproduces the daily cost rows exactly');
});

test('heatmap per-day model rows match an independent per-record recomputation across days and accounts', async (t) => {
  const today = shanghaiDateKey(Date.now());
  const yesterday = shiftUtcDateKey(today, -1);
  const earlier = shiftUtcDateKey(today, -12);
  const records = [
    // Same account and day, two billing models; the first carries cache hits that
    // are already inside its prompt tokens and must never be added again.
    replayUsageRecord({ ts: shanghaiNoonIso(yesterday), keyId: TEST_KEYS[0].id, model: MODEL,
      promptTokens: 1_000_000, completionTokens: 0, cacheTokens: 500_000, totalTokens: 1_000_000 }),
    replayUsageRecord({ ts: shanghaiNoonIso(yesterday), keyId: TEST_KEYS[0].id, model: SECOND_SPENDING_MODEL,
      promptTokens: 500_000, completionTokens: 100_000 }),
    // Another account of the same day keeps its own row and model list.
    replayUsageRecord({ ts: shanghaiNoonIso(yesterday), keyId: TEST_KEYS[1].id, model: SECOND_SPENDING_MODEL,
      promptTokens: 200_000, completionTokens: 50_000 }),
    // A different calendar day with an unknown alias (0 known money, 1 unpriced)
    // and a zero-token request that must not invent a model row.
    replayUsageRecord({ ts: shanghaiNoonIso(earlier), keyId: TEST_KEYS[1].id, model: 'unknown-alias',
      promptTokens: 100, completionTokens: 100 }),
    replayUsageRecord({ ts: shanghaiNoonIso(earlier), keyId: TEST_KEYS[1].id, model: MODEL,
      promptTokens: 0, completionTokens: 0 }),
    // Archived account history keeps its own model row.
    replayUsageRecord({ ts: shanghaiNoonIso(earlier), keyId: TEST_KEYS[2].id, model: THIRD_SPENDING_MODEL,
      promptTokens: 100_000, completionTokens: 0 }),
  ];
  const prices = [SPENDING_PRICE, SECOND_SPENDING_PRICE, THIRD_SPENDING_PRICE];
  const config = spendingConfig('http://127.0.0.1:1', {
    modelPrices: prices,
    keys: cloneKeys({ 'account-c': archivedAccountFields({ enabled: true }) }),
  });
  const gateway = await startGateway(t, config, { usageLines: records });
  const dashboard = await getDashboardJson(gateway);
  const heatmap = dashboard.usageHeatmap;
  assertHeatmapWindow(heatmap, today);
  // Independent expectation: per-record computeCostCny at the record's own ts,
  // Shanghai day keys, the same bounded top-12 accumulator, and the same
  // provider price table the gateway was configured with.
  const expected = expectedSpending(records, {
    startDate: heatmap.startDate,
    endDate: heatmap.endDate,
    asOfMs: Date.parse(dashboard.asOf),
    currentHour: 23,
    prices,
  });
  const expectedByKey = new Map(expected.days.map((row) => [row.date + '|' + row.accountId, row]));
  assert.equal(heatmap.days.length, expected.days.length, 'every heatmap row has an expected counterpart');
  for (const row of heatmap.days) {
    const key = row.date + '|' + row.accountId;
    const want = expectedByKey.get(key);
    assert.ok(want, `unexpected heatmap row ${key}`);
    assert.equal(row.tokens, want.tokens, `${key}: tokens`);
    assert.equal(row.requests, want.requests, `${key}: requests`);
    assert.equal(row.unpricedRequests, want.unpricedRequests, `${key}: unpricedRequests`);
    assert.ok(Math.abs(row.costCny - want.costCny) <= 1e-9, `${key}: cost`);
    assertModelRowsClose(row.models, want.models, `${key} heatmap`);
    // Listed models plus the gateway overflow are exactly the day total, and the
    // retained model tokens never claim more than the day recorded.
    const listedCost = row.models.reduce((total, entry) => total + entry.costCny, 0)
      + want.modelOverflow.costCny;
    assert.ok(Math.abs(listedCost - row.costCny) <= 1e-9, `${key}: models plus overflow equal the day cost`);
    const listedTokens = row.models.reduce((total, entry) => total + entry.tokens, 0);
    assert.ok(listedTokens <= row.tokens, `${key}: retained model tokens fit the day tokens`);
  }
  // Spot-check the semantics the client relies on.
  const accountARow = heatmap.days.find((row) => row.date === yesterday && row.accountId === TEST_KEYS[0].id);
  // Known spend descending: 500k prompt + 100k output at the second model's
  // price outranks the 1M prompt record with half its prompt cached.
  assert.deepEqual(accountARow.models.map((row) => row.model), [SECOND_SPENDING_MODEL, MODEL]);
  assert.equal(accountARow.models[0].tokens, 600_000);
  assert.equal(accountARow.models[1].tokens, 1_000_000, 'cache is never added on top of the record total');
  assert.ok(Math.abs(accountARow.models.reduce((total, row) => total + row.tokens, 0) - accountARow.tokens) < 1e-9);
  const accountBRow = heatmap.days.find((row) => row.date === yesterday && row.accountId === TEST_KEYS[1].id);
  assert.deepEqual(accountBRow.models.map((row) => row.model), [SECOND_SPENDING_MODEL],
    'another account of the same day never merges into the first account row');
  const unpricedRow = heatmap.days.find((row) => row.date === earlier && row.accountId === TEST_KEYS[1].id);
  assert.deepEqual(unpricedRow.models, [{
    model: 'unknown-alias', costCny: 0, unpricedRequests: 1, tokens: 200,
  }]);
  const archivedRow = heatmap.days.find((row) => row.date === earlier && row.accountId === TEST_KEYS[2].id);
  assert.equal(archivedRow.models[0].model, THIRD_SPENDING_MODEL);
  assert.equal(archivedRow.models[0].tokens, 100_000);
  // Restart replay reproduces the identical model rows.
  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const replayed = await getDashboardJson(restarted);
  assert.deepEqual(replayed.usageHeatmap, heatmap, 'restart replay reproduces the per-day model rows');
});

test('an empty usage ledger still yields a valid empty 53-week heatmap', async (t) => {
  const mock = await startMock(t);
  const today = shanghaiDateKey(Date.now());
  const config = makeConfig(mock.url);
  const gateway = await startGateway(t, config);
  const dashboard = await getDashboardJson(gateway);
  assertHeatmapWindow(dashboard.usageHeatmap, today);
  assert.deepEqual(dashboard.usageHeatmap.days, []);
  assert.deepEqual(
    dashboard.accounts.map((account) => account.id),
    [TEST_KEYS[0].id, TEST_KEYS[1].id, TEST_KEYS[2].id],
  );
  const again = await getDashboardJson(gateway);
  assert.deepEqual(again.usageHeatmap, dashboard.usageHeatmap, 'repeated reads stay byte-for-byte stable');

  // An existing but blank ledger file also replays to the same empty grid.
  await gateway.stop();
  fs.writeFileSync(path.join(gateway.dir, 'usage.jsonl'), '\r\n\n', 'utf8');
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const replayed = await getDashboardJson(restarted);
  assertHeatmapWindow(replayed.usageHeatmap, today);
  assert.deepEqual(replayed.usageHeatmap.days, []);
});

test('archiving an account keeps its annual usage history in the heatmap', async (t) => {
  const mock = await startMock(t);
  const today = shanghaiDateKey(Date.now());
  const config = makeConfig(mock.url, { maxAttempts: 2 });
  const gateway = await startGateway(t, config);
  mock.queue(jsonResponse(usagePayload(10, 5)), jsonResponse(usagePayload(4, 4)));
  const first = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(first.status, 200, first.text);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);

  const archive = await managementCall(gateway, 'POST', `/api/admin/accounts/${TEST_KEYS[0].id}/archive`, {});
  assert.equal(archive.status, 200, archive.text);
  assert.equal(JSON.parse(archive.text).account.archived, true);

  const second = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(second.status, 200, second.text);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key, 'the archived account is skipped');
  await waitForFileLines(gateway.usagePath, 2);

  const expectedDays = [
    {
      date: today,
      accountId: TEST_KEYS[0].id,
      tokens: 15,
      requests: 1,
      costCny: computeCostCny(10, 5, MODEL_PRICE),
      unpricedRequests: 0,
      models: [{ model: MODEL, costCny: computeCostCny(10, 5, MODEL_PRICE), unpricedRequests: 0, tokens: 15 }],
    },
    {
      date: today,
      accountId: TEST_KEYS[1].id,
      tokens: 8,
      requests: 1,
      costCny: computeCostCny(4, 4, MODEL_PRICE),
      unpricedRequests: 0,
      models: [{ model: MODEL, costCny: computeCostCny(4, 4, MODEL_PRICE), unpricedRequests: 0, tokens: 8 }],
    },
  ];
  let dashboard = await getDashboardJson(gateway);
  assertHeatmapWindow(dashboard.usageHeatmap, today);
  assert.deepEqual(dashboard.usageHeatmap.days, expectedDays, 'archiving never erases history');
  assert.equal(dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id).archived, true);

  const restarted = await restartGateway(t, gateway);
  dashboard = await getDashboardJson(restarted);
  assertHeatmapWindow(dashboard.usageHeatmap, today);
  assert.deepEqual(dashboard.usageHeatmap.days, expectedDays, 'archived history survives the restart replay');
});

// ---------------------------------------------------------------------------
// 21. spending chart (docs/contracts/usage-spending-chart.md)
// ---------------------------------------------------------------------------

const SPENDING_PRICE = {
  model: MODEL,
  inputCnyPerMillion: 2,
  outputCnyPerMillion: 8,
  cachedInputCnyPerMillion: 0.04,
  offPeak: {
    startHour: 22,
    endHour: 8,
    timeZone: 'Asia/Shanghai',
    inputCnyPerMillion: 1,
    outputCnyPerMillion: 4,
    cachedInputCnyPerMillion: 0.02,
  },
};
// Two extra billed models for the per-model breakdown tests. Distinct flat
// prices make a cross-model attribution mistake visible instead of hiding
// behind the same per-token rate.
const SECOND_SPENDING_MODEL = 'qwen-test-second';
const SECOND_SPENDING_PRICE = {
  model: SECOND_SPENDING_MODEL,
  inputCnyPerMillion: 3,
  outputCnyPerMillion: 6,
  cachedInputCnyPerMillion: 0.3,
};
const THIRD_SPENDING_MODEL = 'qwen-test-third';
const THIRD_SPENDING_PRICE = {
  model: THIRD_SPENDING_MODEL,
  inputCnyPerMillion: 4,
  outputCnyPerMillion: 10,
  cachedInputCnyPerMillion: 0.4,
};

function spendingConfig(upstream, overrides = {}) {
  return makeConfig(upstream, { modelPrices: [SPENDING_PRICE], ...overrides });
}

/**
 * Independent recomputation of the contract buckets from explicit fake ledger
 * records: per-record computeCostCny at the record's own ts, Shanghai day/hour
 * keys, future-ts and out-of-window records excluded exactly as the gateway
 * must exclude them.
 */
function expectedSpending(records, { startDate, endDate, asOfMs, currentHour, prices = [SPENDING_PRICE] }) {
  const priceByModel = new Map(prices.map((price) => [price.model, price]));
  const dayRows = new Map();
  const hourRows = new Map();
  const emptyModels = () => ({ models: new Map(), overflowCostCny: 0, overflowUnpricedRequests: 0, overflowRecords: 0 });
  const addModel = (bucket, model, cost, unpriced, record) => {
    if ((cost > 0 || unpriced > 0) === false) return;
    const name = normalizeSpendingModelName(model);
    if (name === null) {
      bucket.overflowCostCny += cost;
      bucket.overflowUnpricedRequests += unpriced;
      bucket.overflowRecords += 1;
      return;
    }
    const existing = bucket.models.get(name);
    if (existing) {
      existing.costCny += cost;
      existing.unpricedRequests += unpriced;
      existing.tokens += record.totalTokens;
    } else {
      bucket.models.set(name, {
        costCny: cost,
        unpricedRequests: unpriced,
        tokens: record.totalTokens,
      });
    }
  };
  const add = (map, key, row, tokens, requests, cost, unpriced, model, modelCost, record) => {
    let existing = map.get(key);
    if (!existing) {
      existing = { ...row, tokens, requests, costCny: cost, unpricedRequests: unpriced, ...emptyModels() };
      map.set(key, existing);
    } else {
      existing.tokens += tokens;
      existing.requests += requests;
      existing.costCny += cost;
      existing.unpricedRequests += unpriced;
    }
    addModel(existing, model, modelCost, unpriced, record);
  };
  for (const record of records) {
    const tsMs = Date.parse(record.ts);
    if (tsMs > asOfMs) continue;
    const date = shanghaiDateKey(tsMs);
    if (date < startDate || date > endDate) continue;
    const price = priceByModel.get(record.model) || null;
    const cost = price
      ? computeCostCny(record.promptTokens, record.completionTokens, price, record.cacheTokens, tsMs)
      : 0;
    const unpriced = !price && (record.promptTokens > 0 || record.completionTokens > 0) ? 1 : 0;
    add(dayRows, `${date}|${record.keyId}`, { date, accountId: record.keyId },
      record.totalTokens, 1, cost, unpriced, record.model, cost, record);
    if (date !== endDate) continue;
    const hour = pricingLocalHour(tsMs);
    if (hour > currentHour) continue;
    add(hourRows, `${hour}|${record.keyId}`, { date, hour, accountId: record.keyId },
      record.totalTokens, 1, cost, unpriced, record.model, cost, record);
  }
  const finish = rows => [...rows.values()].map((row) => {
    const {
      models,
      overflowCostCny,
      overflowUnpricedRequests,
      overflowRecords,
      ...rest
    } = row;
    return {
      ...rest,
      models: [...models].map(([model, entry]) => ({ model, ...entry })).sort((a, b) => (a.costCny === b.costCny
        ? (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
        : b.costCny - a.costCny)),
      modelOverflow: {
        costCny: overflowCostCny,
        unpricedRequests: overflowUnpricedRequests,
        records: overflowRecords,
      },
    };
  });
  const days = finish(dayRows).sort((a, b) => (a.date === b.date
    ? (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0)
    : a.date < b.date ? -1 : 1));
  const hours = finish(hourRows).sort((a, b) => (a.hour === b.hour
    ? (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0)
    : a.hour - b.hour));
  return { days, hours };
}

function assertModelRowsClose(actual, expected, label) {
  assert.ok(Array.isArray(actual), `${label}: models must be an array`);
  assert.ok(actual.length <= USAGE_SPENDING_MODEL_LIMIT, `${label}: models are bounded`);
  assert.deepEqual(actual.map((row) => row.model), expected.map((row) => row.model), `${label}: model identity/order`);
  for (let index = 0; index < actual.length; index += 1) {
    assert.equal(actual[index].unpricedRequests, expected[index].unpricedRequests,
      `${label}: model ${index} unpricedRequests`);
    assert.ok(Math.abs(actual[index].costCny - expected[index].costCny) < 1e-9,
      `${label}: model ${index} cost ${actual[index].costCny} != ${expected[index].costCny}`);
    assert.equal(actual[index].tokens, expected[index].tokens,
      `${label}: model ${index} tokens ${actual[index].tokens} != ${expected[index].tokens}`);
  }
}

function assertSpendingShape(spending, expectedEndDate) {
  assert.ok(spending && typeof spending === 'object' && !Array.isArray(spending), 'usageSpending must always be present');
  assert.deepEqual(Object.keys(spending).sort(),
    ['currentHour', 'days', 'endDate', 'futureTruncated', 'hours', 'modelBreakdownSupported',
      'modelTokenBreakdownSupported', 'startDate', 'timeZone']);
  assert.equal(spending.timeZone, USAGE_SPENDING_TIME_ZONE);
  assert.equal(spending.timeZone, 'Asia/Shanghai');
  assert.equal(USAGE_SPENDING_DAYS, 30);
  assert.equal(spending.modelBreakdownSupported, true);
  assert.equal(spending.modelTokenBreakdownSupported, true);
  assert.equal(typeof spending.futureTruncated, 'boolean');
  assert.equal(spending.endDate, expectedEndDate);
  assert.equal(spending.startDate, shiftUtcDateKey(expectedEndDate, -(USAGE_SPENDING_DAYS - 1)));
  assert.ok(Number.isSafeInteger(spending.currentHour) && spending.currentHour >= 0 && spending.currentHour <= 23);
  assert.ok(Array.isArray(spending.days));
  assert.ok(Array.isArray(spending.hours));
  const dayKeys = ['accountId', 'costCny', 'date', 'modelOverflow', 'models', 'requests', 'tokens', 'unpricedRequests'];
  const hourKeys = ['accountId', 'costCny', 'date', 'hour', 'modelOverflow', 'models', 'requests', 'tokens', 'unpricedRequests'];
  for (const row of spending.days) {
    assert.deepEqual(Object.keys(row).sort(), dayKeys);
    assert.ok(Number.isFinite(row.costCny) && row.costCny >= 0);
    assert.ok(Number.isSafeInteger(row.unpricedRequests) && row.unpricedRequests >= 0);
    assert.ok(Array.isArray(row.models) && row.models.length <= USAGE_SPENDING_MODEL_LIMIT);
    const seen = new Set();
    let previous = null;
    for (const modelRow of row.models) {
      assert.deepEqual(Object.keys(modelRow).sort(), ['costCny', 'model', 'tokens', 'unpricedRequests'],
        `${row.date}|${row.accountId}: a retained model row carries spending, unpriced count and total tokens only`);
      assert.equal(typeof modelRow.model, 'string');
      assert.ok(modelRow.model.length > 0 && modelRow.model.length <= 160);
      assert.ok(Number.isFinite(modelRow.costCny) && modelRow.costCny >= 0);
      assert.ok(Number.isSafeInteger(modelRow.unpricedRequests) && modelRow.unpricedRequests >= 0);
      assert.ok(modelRow.costCny > 0 || modelRow.unpricedRequests > 0);
      assert.ok(Number.isSafeInteger(modelRow.tokens) && modelRow.tokens >= 0,
        `${row.date}|${row.accountId}: model tokens must be a non-negative safe integer`);
      assert.ok(!seen.has(modelRow.model), `${row.date}|${row.accountId}: duplicate model`);
      seen.add(modelRow.model);
      if (previous) {
        assert.ok(modelRow.costCny < previous.costCny
          || (modelRow.costCny === previous.costCny && modelRow.model > previous.model),
        `${row.date}|${row.accountId}: models sorted by cost desc then model`);
      }
      previous = modelRow;
    }
    assert.deepEqual(Object.keys(row.modelOverflow).sort(), ['costCny', 'records', 'unpricedRequests']);
    assert.ok(Number.isFinite(row.modelOverflow.costCny) && row.modelOverflow.costCny >= 0);
    assert.ok(Number.isSafeInteger(row.modelOverflow.unpricedRequests) && row.modelOverflow.unpricedRequests >= 0);
    assert.ok(Number.isSafeInteger(row.modelOverflow.records) && row.modelOverflow.records >= 0);
    const modelCost = row.models.reduce((total, entry) => total + entry.costCny, 0) + row.modelOverflow.costCny;
    assert.ok(modelCost <= row.costCny + 1e-6, `${row.date}|${row.accountId}: model cost cannot exceed bucket cost`);
    const modelTokens = row.models.reduce((total, entry) => total + entry.tokens, 0);
    assert.ok(modelTokens <= row.tokens,
      `${row.date}|${row.accountId}: retained model tokens cannot exceed the bucket tokens`);
  }
  for (const row of spending.hours) {
    assert.deepEqual(Object.keys(row).sort(), hourKeys);
    assert.equal(row.date, expectedEndDate);
    assert.ok(row.hour <= spending.currentHour, 'future hours are never returned');
    assert.ok(row.models.length <= USAGE_SPENDING_MODEL_LIMIT);
  }
  assert.equal(new Set(spending.days.map((row) => `${row.date}|${row.accountId}`)).size, spending.days.length);
  assert.equal(new Set(spending.hours.map((row) => `${row.hour}|${row.accountId}`)).size, spending.hours.length);
}

function assertCostRowsClose(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: row count`);
  for (let index = 0; index < actual.length; index += 1) {
    const a = actual[index];
    const e = expected[index];
    const strip = (row) => {
      const { models, modelOverflow, ...rest } = row;
      return { ...rest, costCny: 0 };
    };
    assert.deepEqual(strip(a), strip(e), `${label}: row ${index} identity/tokens/requests`);
    assert.ok(Math.abs(a.costCny - e.costCny) < 1e-9, `${label}: row ${index} cost ${a.costCny} != ${e.costCny}`);
    assertModelRowsClose(a.models, e.models, `${label}: row ${index}`);
    assert.equal(a.modelOverflow.unpricedRequests, e.modelOverflow.unpricedRequests,
      `${label}: row ${index} overflow unpriced`);
    assert.equal(a.modelOverflow.records, e.modelOverflow.records, `${label}: row ${index} overflow records`);
    assert.ok(Math.abs(a.modelOverflow.costCny - e.modelOverflow.costCny) < 1e-9,
      `${label}: row ${index} overflow cost`);
  }
}

test('usageSpendingDateRange and the spending collectors follow the 30-day contract', () => {
  assert.deepEqual(usageSpendingDateRange('2026-11-23'), { startDate: '2026-10-25', endDate: '2026-11-23' });
  assert.deepEqual(usageSpendingDateRange('2026-03-01'), { startDate: '2026-01-31', endDate: '2026-03-01' });
  assert.equal(usageSpendingDateRange('2026-02-30'), null);
  assert.equal(usageSpendingDateRange(null), null);
  const daily = new Map([
    ['2026-10-24', { requests: 1, totalTokens: 5, costCny: 1, unpricedRequests: 0 }],
    ['2026-10-25', { requests: 2, totalTokens: 0, costCny: 0, unpricedRequests: 0 }],
    ['2026-11-23', { requests: 1, totalTokens: 7, costCny: 0.5, unpricedRequests: 1 }],
    ['2026-11-24', { requests: 1, totalTokens: 9, costCny: 9, unpricedRequests: 0 }],
  ]);
  const hourly = new Map([
    ['2026-11-23', new Map([
      [23, { requests: 1, totalTokens: 9, costCny: 9, unpricedRequests: 0 }],
      [0, { requests: 2, totalTokens: 7, costCny: 0.5, unpricedRequests: 1 }],
      [24, { requests: 1, totalTokens: 1, costCny: 1, unpricedRequests: 0 }],
    ])],
  ]);
  const accounts = [
    { accountId: 'account-a', daily, hourly },
    { accountId: 'account-a', daily, hourly },
    { accountId: 'account-b', daily: new Map(), hourly: new Map() },
  ];
  // Out-of-window and future days are dropped; zero-token request days stay;
  // duplicate account ids cannot duplicate rows.
  assert.deepEqual(collectUsageSpendingDays(accounts, '2026-10-25', '2026-11-23'), [
    {
      date: '2026-10-25', accountId: 'account-a', tokens: 0, requests: 2, costCny: 0, unpricedRequests: 0,
      models: [], modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    },
    {
      date: '2026-11-23', accountId: 'account-a', tokens: 7, requests: 1, costCny: 0.5, unpricedRequests: 1,
      models: [], modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    },
  ]);
  // Hour rows sort by hour then account; invalid hour keys are ignored.
  assert.deepEqual(collectUsageSpendingHours(accounts, '2026-11-23'), [
    {
      date: '2026-11-23', hour: 0, accountId: 'account-a', tokens: 7, requests: 2, costCny: 0.5, unpricedRequests: 1,
      models: [], modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    },
    {
      date: '2026-11-23', hour: 23, accountId: 'account-a', tokens: 9, requests: 1, costCny: 9, unpricedRequests: 0,
      models: [], modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    },
  ]);
  assert.deepEqual(collectUsageSpendingHours(accounts, '2026-11-22'), []);
  assert.deepEqual(collectUsageSpendingDays(accounts, 'bad', '2026-11-23'), []);
  // The cache discount and the cross-midnight off-peak switch use the record ts.
  const busyTs = Date.parse('2026-11-23T12:00:00+08:00');
  const offPeakTs = Date.parse('2026-11-23T00:30:00+08:00');
  assert.equal(computeCostCny(1_000_000, 0, SPENDING_PRICE, 500_000, busyTs), 1.02);
  assert.equal(computeCostCny(1_000_000, 0, SPENDING_PRICE, 500_000, offPeakTs), 0.51);
  assert.equal(computeCostCny(1_000_000, 0, SPENDING_PRICE, 0, offPeakTs), 1);
  assert.equal(computeCostCny(1_000_000, 0, SPENDING_PRICE, 0, busyTs), 2);
});

test('dashboard spending replays hour/day buckets with off-peak, cache, unknown alias and future protection', async (t) => {
  const mock = await startMock(t);
  const now = Date.now();
  const today = shanghaiDateKey(now);
  const mid = shanghaiMidnightMs(today);
  const records = [
    // Just-elapsed records (always in the past at read time): cached input at
    // the busy/off-peak rate of the record ts, then a pure-output record.
    { ...replayUsageRecord({ ts: new Date(now - 120_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 1_000_000, completionTokens: 0, cacheTokens: 500_000, totalTokens: 1_000_000 }) },
    { ...replayUsageRecord({ ts: new Date(now - 60_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 0, completionTokens: 1_000_000, totalTokens: 1_000_000 }) },
    // 00:00 today is off-peak; 23:59:59 yesterday is off-peak; 21:30 yesterday
    // is busy: the cross-midnight switch follows each record's own ts.
    { ...replayUsageRecord({ ts: new Date(mid).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 }) },
    { ...replayUsageRecord({ ts: new Date(mid - 1000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 }) },
    { ...replayUsageRecord({ ts: new Date(mid - 9_000_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 }) },
    // Zero-token request yesterday on a second account.
    { ...replayUsageRecord({ ts: shanghaiNoonIso(shiftUtcDateKey(today, -1)), keyId: TEST_KEYS[1].id, promptTokens: 0, completionTokens: 0, totalTokens: 0 }) },
    // Second account just elapsed stays a separate row.
    { ...replayUsageRecord({ ts: new Date(now - 90_000).toISOString(), keyId: TEST_KEYS[1].id, promptTokens: 100, completionTokens: 100, totalTokens: 200 }) },
    // Unknown alias: unpriced request, never priced with another model's rates.
    { ...replayUsageRecord({ ts: new Date(now - 30_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 500, completionTokens: 500, totalTokens: 1000 }), model: 'unknown-alias' },
    // Archived account keeps its history.
    { ...replayUsageRecord({ ts: shanghaiNoonIso(shiftUtcDateKey(today, -1)), keyId: TEST_KEYS[2].id, promptTokens: 7, completionTokens: 3, totalTokens: 10 }) },
    // A ts ahead of the gateway clock: future hour today (or tomorrow). A
    // distinct model name proves the future contribution is removed from the
    // daily model breakdown too, not just from the total.
    { ...replayUsageRecord({ ts: new Date(now + 2 * 3600_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 900, completionTokens: 100, totalTokens: 1000 }), model: 'future-only-model' },
    // Outside the 30-day window: never in days[], still in the cost timeline.
    { ...replayUsageRecord({ ts: new Date(mid - 40 * 86_400_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 500_000, completionTokens: 0, totalTokens: 500_000 }) },
  ];
  const config = spendingConfig(mock.url, {
    keys: cloneKeys({ 'account-c': archivedAccountFields({ enabled: true }) }),
  });
  const gateway = await startGateway(t, config, { usageLines: records });
  const dashboard = await getDashboardJson(gateway);
  const spending = dashboard.usageSpending;
  assertSpendingShape(spending, today);
  const asOfMs = Date.parse(dashboard.asOf);
  const expected = expectedSpending(records, {
    startDate: spending.startDate,
    endDate: today,
    asOfMs,
    currentHour: spending.currentHour,
  });
  assert.equal(spending.currentHour, pricingLocalHour(asOfMs));
  assertCostRowsClose(spending.days, expected.days, 'days');
  assertCostRowsClose(spending.hours, expected.hours, 'hours');
  // Explicit cross-midnight off-peak expectations for the fully elapsed day.
  const yesterday = shiftUtcDateKey(today, -1);
  const yesterdayAccountA = spending.days.find((row) => row.date === yesterday && row.accountId === TEST_KEYS[0].id);
  assert.ok(Math.abs(yesterdayAccountA.costCny - 3) < 1e-9, '23:59 off-peak 1 + 21:30 busy 2');
  assert.equal(yesterdayAccountA.requests, 2);
  const yesterdayAccountB = spending.days.find((row) => row.date === yesterday && row.accountId === TEST_KEYS[1].id);
  assert.deepEqual(yesterdayAccountB, {
    date: yesterday,
    accountId: TEST_KEYS[1].id,
    tokens: 0,
    requests: 1,
    costCny: 0,
    unpricedRequests: 0,
    models: [],
    modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
  });
  // Unknown alias marks the account cost incomplete without inventing a price.
  const accountA = dashboard.accounts.find((account) => account.id === TEST_KEYS[0].id);
  assert.equal(accountA.totalCostCny, null);
  const unpricedRow = spending.hours.find((row) => row.accountId === TEST_KEYS[0].id && row.unpricedRequests > 0);
  assert.ok(unpricedRow, 'the unknown-alias record is counted as unpriced');
  // Archived history survives; out-of-window and future records never leak.
  assert.ok(spending.days.some((row) => row.accountId === TEST_KEYS[2].id));
  assert.ok(!spending.days.some((row) => row.date < spending.startDate));
  assert.ok(!spending.hours.some((row) => row.hour > spending.currentHour));
  const futureTs = now + 2 * 3600_000;
  if (shanghaiDateKey(futureTs) === today) {
    const todayAccountA = spending.days.find((row) => row.date === today && row.accountId === TEST_KEYS[0].id);
    const elapsedHours = spending.hours.filter((row) => row.accountId === TEST_KEYS[0].id);
    const hourCost = elapsedHours.reduce((total, row) => total + row.costCny, 0);
    assert.ok(Math.abs(todayAccountA.costCny - hourCost) < 1e-9, 'today total equals the elapsed hour buckets');
    assert.equal(todayAccountA.requests, elapsedHours.reduce((total, row) => total + row.requests, 0));
    assert.ok(!todayAccountA.models.some((row) => row.model === 'future-only-model'),
      'future-hour model cost is removed from the daily model breakdown');
  }
  // Bounded response and stable repeated reads.
  assert.ok(spending.days.length <= config.keys.length * USAGE_SPENDING_DAYS);
  assert.ok(spending.hours.length <= config.keys.length * 24);
  const again = await getDashboardJson(gateway);
  assert.deepEqual(again.usageSpending.days, spending.days);
  assert.deepEqual(again.usageSpending.hours, spending.hours);
});

test('live spending buckets equal the restart replay and empty ledgers stay empty', async (t) => {
  const mock = await startMock(t);
  const config = spendingConfig(mock.url);
  const gateway = await startGateway(t, config);
  mock.queue(jsonResponse(usagePayload(100, 50, 40)), jsonResponse(usagePayload(0, 0)));
  for (let index = 0; index < 2; index += 1) {
    const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(served.status, 200, served.text);
  }
  await waitForFileLines(gateway.usagePath, 2);
  // Derive the expected buckets from the recorded ts instead of assuming the
  // two back-to-back requests share one hour (or one day): an hour/midnight
  // boundary between them is legitimate and must not flake this test.
  const ledger = readLines(gateway.usagePath).map((line) => JSON.parse(line));
  const assertLiveBuckets = (dashboard, label) => {
    const spending = dashboard.usageSpending;
    assertSpendingShape(spending, shanghaiDateKey(Date.parse(dashboard.asOf)));
    const expected = expectedSpending(ledger, {
      startDate: spending.startDate,
      endDate: spending.endDate,
      asOfMs: Date.parse(dashboard.asOf),
      currentHour: spending.currentHour,
    });
    assertCostRowsClose(spending.days, expected.days, label + ' days');
    assertCostRowsClose(spending.hours, expected.hours, label + ' hours');
    assert.equal(expected.hours.reduce((total, row) => total + row.requests, 0), 2);
    assert.equal(expected.hours.reduce((total, row) => total + row.tokens, 0), 150,
      'cache tokens stay inside prompt tokens');
    assert.equal(spending.currentHour, pricingLocalHour(Date.parse(dashboard.asOf)));
    return spending;
  };
  const before = await getDashboardJson(gateway);
  const beforeSpending = assertLiveBuckets(before, 'live');
  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const after = await getDashboardJson(restarted);
  const afterSpending = assertLiveBuckets(after, 'replay');
  // Both reads match the same ledger-derived expectation, so live and restart
  // replay agree; a midnight boundary between the reads legitimately changes
  // the hour window, so the direct cross-read compare only runs within one day.
  if (afterSpending.endDate === beforeSpending.endDate) {
    assert.deepEqual(afterSpending.days, beforeSpending.days);
    assert.deepEqual(afterSpending.hours, beforeSpending.hours);
  }

  const empty = await startGateway(t, spendingConfig(mock.url));
  const emptyDashboard = await getDashboardJson(empty);
  assertSpendingShape(emptyDashboard.usageSpending, shanghaiDateKey(Date.now()));
  assert.deepEqual(emptyDashboard.usageSpending.days, []);
  assert.deepEqual(emptyDashboard.usageSpending.hours, []);
});

test('hourly spending aggregates stay bounded and match the cost timeline', async (t) => {
  const now = Date.now();
  const today = shanghaiDateKey(now);
  const mid = shanghaiMidnightMs(today);
  const usageLines = [];
  // 45 chronological days of history: the hour map must never grow with it.
  for (let day = 45; day >= 1; day -= 1) {
    usageLines.push(replayUsageRecord({
      ts: new Date(mid - day * 86_400_000 + 12 * 3600_000).toISOString(),
      keyId: TEST_KEYS[0].id,
      promptTokens: 1000,
      completionTokens: 100,
      totalTokens: 1100,
    }));
  }
  usageLines.push(replayUsageRecord({
    ts: new Date(mid + 60_000).toISOString(),
    keyId: TEST_KEYS[0].id,
    promptTokens: 10,
    completionTokens: 10,
    totalTokens: 20,
  }));
  // One record older than the whole annual heatmap grid: its daily row must
  // survive for any old history, but the model sub-map is out of the retained
  // window and must never be rebuilt.
  usageLines.push(replayUsageRecord({
    ts: new Date(mid - (USAGE_MODEL_DETAIL_DAYS + 5) * 86_400_000 + 12 * 3600_000).toISOString(),
    keyId: TEST_KEYS[0].id,
    promptTokens: 100,
    completionTokens: 10,
    totalTokens: 110,
  }));
  // One temp dir holding both the config and the fake ledger, so the replay
  // path can be inspected in process without touching any real ledger.
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  const config = spendingConfig('http://127.0.0.1:1');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), `${usageLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const replayedGateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await replayedGateway.start();
  t.after(async () => {
    try {
      await replayedGateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const replayed = { gateway: replayedGateway, port: replayedGateway.server.address().port };
  const key = replayed.gateway.keys.get(TEST_KEYS[0].id);
  assert.ok(key.hourly.size <= 2, `hourly map must stay bounded, got ${key.hourly.size} date keys`);
  assert.ok(key.hourly.has(today));
  // Historical daily rows stay for the heatmap, and their per-model cost maps are
  // retained for the whole annual heatmap grid (the day tooltip reads them), not
  // just the 30-day spending window.
  const recentDayKey = shiftUtcDateKey(today, -45);
  const oldSpendingDay = key.daily.get(recentDayKey);
  assert.ok(oldSpendingDay, 'the old daily row still exists for the heatmap');
  assert.ok(oldSpendingDay.modelCosts,
    'per-model maps are kept for every day inside the annual heatmap grid');
  // A day older than the whole grid loses only the model sub-map; its daily row
  // (and therefore any future heatmap-collector read) stays intact.
  const ancientDay = key.daily.get(shiftUtcDateKey(today, -(USAGE_MODEL_DETAIL_DAYS + 5)));
  assert.ok(ancientDay, 'the ancient daily row still exists for the heatmap');
  assert.equal(ancientDay.modelCosts, undefined,
    'per-model maps older than the annual heatmap grid are pruned');
  assert.ok(ancientDay.requests > 0 && ancientDay.totalTokens > 0);
  assert.ok(key.daily.get(today).modelCosts, 'today keeps its model cost map');
  // Daily cost accumulation equals the calibration timeline total.
  let dailyCost = 0;
  for (const day of key.daily.values()) dailyCost += day.costCny;
  assert.ok(Math.abs(dailyCost - key.currentCost().costCny) < 1e-6);
  // Today's hour buckets sum to today's daily row (no future records here).
  const todayRow = key.daily.get(today);
  let hourCost = 0;
  let hourRequests = 0;
  for (const bucket of key.hourly.get(today).values()) {
    hourCost += bucket.costCny;
    hourRequests += bucket.requests;
  }
  assert.ok(Math.abs(hourCost - todayRow.costCny) < 1e-9);
  assert.equal(hourRequests, todayRow.requests);
  const dashboard = await getDashboardJson(replayed);
  assertSpendingShape(dashboard.usageSpending, today);
  assert.equal(dashboard.usageSpending.days.length, USAGE_SPENDING_DAYS, 'one row per window day with history');
});

test('hourly retention is clamped to the gateway clock when ledger ts is days ahead', async (t) => {
  const now = Date.now();
  const today = shanghaiDateKey(now);
  const mid = shanghaiMidnightMs(today);
  const usageLines = [
    replayUsageRecord({ ts: new Date(mid).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 }),
    replayUsageRecord({ ts: new Date(now - 60_000).toISOString(), keyId: TEST_KEYS[0].id, promptTokens: 10, completionTokens: 10, totalTokens: 20 }),
    // +1/+2/+3 days ahead of the gateway clock: the old latest-date cutoff
    // evicted today's map here and detached every later today record.
    replayUsageRecord({ ts: shanghaiNoonIso(shiftUtcDateKey(today, 1)), keyId: TEST_KEYS[0].id, promptTokens: 900, completionTokens: 100, totalTokens: 1000 }),
    replayUsageRecord({ ts: shanghaiNoonIso(shiftUtcDateKey(today, 2)), keyId: TEST_KEYS[0].id, promptTokens: 900, completionTokens: 100, totalTokens: 1000 }),
    replayUsageRecord({ ts: shanghaiNoonIso(shiftUtcDateKey(today, 3)), keyId: TEST_KEYS[0].id, promptTokens: 900, completionTokens: 100, totalTokens: 1000 }),
  ];
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  const config = spendingConfig('http://127.0.0.1:1');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), `${usageLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const key = gateway.keys.get(TEST_KEYS[0].id);
  assert.ok(key.hourly.size <= USAGE_SPENDING_FUTURE_DAYS + 2,
    `hourly map must stay bounded, got ${key.hourly.size} date keys`);
  for (const dateKey of key.hourly.keys()) {
    assert.ok(
      dateKey >= shiftUtcDateKey(today, -1) && dateKey <= shiftUtcDateKey(today, USAGE_SPENDING_FUTURE_DAYS),
      `hourly date key ${dateKey} must stay inside yesterday..today+${USAGE_SPENDING_FUTURE_DAYS}`,
    );
  }
  assert.ok(key.hourly.has(today), 'today must survive future-dated ledger lines');
  for (const offset of [1, 2, 3]) {
    assert.ok(key.hourly.has(shiftUtcDateKey(today, offset)),
      `the bounded future window retains the +${offset}-day bucket`);
  }
  // A live-style record written after the future-dated replay still lands in
  // today's buckets instead of a detached map.
  const liveTs = Date.now();
  key.recordUsage({ tsMs: liveTs, model: MODEL, promptTokens: 5, completionTokens: 5, cacheTokens: 0, totalTokens: 10 });
  const dashboard = await getDashboardJson({ port: gateway.server.address().port });
  const spending = dashboard.usageSpending;
  assertSpendingShape(spending, today);
  const expected = expectedSpending(
    usageLines.concat([{
      ts: new Date(liveTs).toISOString(),
      keyId: TEST_KEYS[0].id,
      model: MODEL,
      promptTokens: 5,
      completionTokens: 5,
      cacheTokens: 0,
      totalTokens: 10,
    }]),
    { startDate: spending.startDate, endDate: today, asOfMs: Date.parse(dashboard.asOf), currentHour: spending.currentHour },
  );
  assertCostRowsClose(spending.days, expected.days, 'days');
  assertCostRowsClose(spending.hours, expected.hours, 'hours');
  const todayRow = spending.days.find((row) => row.date === today && row.accountId === TEST_KEYS[0].id);
  const hourRows = spending.hours.filter((row) => row.accountId === TEST_KEYS[0].id);
  assert.ok(hourRows.length >= 1, 'today hour buckets must not be empty');
  assert.equal(todayRow.requests, hourRows.reduce((total, row) => total + row.requests, 0));
  assert.equal(todayRow.tokens, hourRows.reduce((total, row) => total + row.tokens, 0));
  assert.ok(Math.abs(todayRow.costCny - hourRows.reduce((total, row) => total + row.costCny, 0)) < 1e-9);
  // Future dates never enter the 30-day window, but the cost timeline keeps them.
  assert.ok(!spending.days.some((row) => row.date > today));
  assert.ok(key.currentCost().costCny > todayRow.costCny);
  // Simulate the clock reaching each retained future date: its record must be
  // fully visible as today's hours, daily cost/counts and model breakdown.
  for (const offset of [1, 2, 3]) {
    const targetDate = shiftUtcDateKey(today, offset);
    const targetNoon = Date.parse(`${targetDate}T12:00:00+08:00`);
    const simulated = gateway._buildUsageSpending(targetNoon);
    assert.equal(simulated.endDate, targetDate);
    const simulatedDay = simulated.days.find((row) => row.date === targetDate
      && row.accountId === TEST_KEYS[0].id);
    assert.ok(simulatedDay, `+${offset}-day daily row must exist after the date becomes today`);
    assert.equal(simulatedDay.tokens, 1000);
    assert.equal(simulatedDay.requests, 1);
    assert.ok(simulatedDay.costCny > 0);
    assert.ok(simulatedDay.models.some((row) => row.model === MODEL),
      `+${offset}-day model detail survives the date transition`);
    const simulatedHour = simulated.hours.find((row) => row.hour === 12
      && row.accountId === TEST_KEYS[0].id);
    assert.ok(simulatedHour, `+${offset}-day hour bucket must exist after the transition`);
    assert.ok(Math.abs(simulatedHour.costCny - simulatedDay.costCny) < 1e-9);
    assert.deepEqual(simulatedDay.models, simulatedHour.models);
  }
});

test('spending per-model breakdown reuses the single pricing pass across models, accounts, archived history and replay', async (t) => {
  const now = Date.now();
  const yesterday = shiftUtcDateKey(shanghaiDateKey(now), -1);
  const ts = offset => new Date(now - offset).toISOString();
  const records = [
    // Same account, two actual billing models, cache discount on the first.
    replayUsageRecord({ ts: ts(120_000), keyId: TEST_KEYS[0].id, model: MODEL,
      promptTokens: 1_000_000, completionTokens: 0, cacheTokens: 500_000, totalTokens: 1_000_000 }),
    replayUsageRecord({ ts: ts(90_000), keyId: TEST_KEYS[0].id, model: SECOND_SPENDING_MODEL,
      promptTokens: 500_000, completionTokens: 100_000 }),
    // A third model on another account and an unknown alias (zero known cost,
    // one unpriced request).
    replayUsageRecord({ ts: ts(60_000), keyId: TEST_KEYS[1].id, model: THIRD_SPENDING_MODEL,
      promptTokens: 100_000, completionTokens: 0 }),
    replayUsageRecord({ ts: ts(30_000), keyId: TEST_KEYS[1].id, model: 'unknown-alias',
      promptTokens: 100, completionTokens: 100 }),
    // Zero tokens: a real request that must not invent a zero-cost model entry.
    replayUsageRecord({ ts: ts(10_000), keyId: TEST_KEYS[1].id, model: SECOND_SPENDING_MODEL,
      promptTokens: 0, completionTokens: 0 }),
    // Archived account history keeps its own model rows.
    replayUsageRecord({ ts: shanghaiNoonIso(yesterday), keyId: TEST_KEYS[2].id, model: SECOND_SPENDING_MODEL,
      promptTokens: 200_000, completionTokens: 50_000 }),
  ];
  const config = spendingConfig('http://127.0.0.1:1', {
    modelPrices: [SPENDING_PRICE, SECOND_SPENDING_PRICE, THIRD_SPENDING_PRICE],
    keys: cloneKeys({ 'account-c': archivedAccountFields({ enabled: true }) }),
  });
  const gateway = await startGateway(t, config, { usageLines: records });
  const dashboard = await getDashboardJson(gateway);
  const spending = dashboard.usageSpending;
  assertSpendingShape(spending, shanghaiDateKey(Date.parse(dashboard.asOf)));
  const expected = expectedSpending(records, {
    startDate: spending.startDate,
    endDate: spending.endDate,
    asOfMs: Date.parse(dashboard.asOf),
    currentHour: spending.currentHour,
    prices: [SPENDING_PRICE, SECOND_SPENDING_PRICE, THIRD_SPENDING_PRICE],
  });
  assertCostRowsClose(spending.days, expected.days, 'model breakdown days');
  assertCostRowsClose(spending.hours, expected.hours, 'model breakdown hours');

  const dateOf = record => shanghaiDateKey(Date.parse(record.ts));
  const accountARow = spending.days.find((row) => row.date === dateOf(records[0])
    && row.accountId === TEST_KEYS[0].id);
  assert.ok(accountARow);
  assert.deepEqual(accountARow.models.map((row) => row.model).sort(),
    [MODEL, SECOND_SPENDING_MODEL].sort());
  const accountAExpectedCost = computeCostCny(1_000_000, 0, SPENDING_PRICE, 500_000, Date.parse(records[0].ts))
    + computeCostCny(500_000, 100_000, SECOND_SPENDING_PRICE, 0, Date.parse(records[1].ts));
  assert.ok(Math.abs(accountARow.costCny - accountAExpectedCost) < 1e-9);
  const accountAModelCost = accountARow.models.reduce((total, row) => total + row.costCny, 0)
    + accountARow.modelOverflow.costCny;
  assert.ok(Math.abs(accountAModelCost - accountARow.costCny) < 1e-9, 'stacked segments equal the bucket cost');
  // Each model row carries exactly the total tokens of its own records: the
  // cache-hit prompt tokens are already inside the record total (never added
  // again), and the zero-token test record above contributes no model entry.
  // The removed prompt/completion/cache split must not reappear.
  const accountAPrimary = accountARow.models.find((row) => row.model === MODEL);
  assert.deepEqual(Object.keys(accountAPrimary).sort(), ['costCny', 'model', 'tokens', 'unpricedRequests']);
  assert.equal(accountAPrimary.tokens, 1_000_000);
  const accountASecondary = accountARow.models.find((row) => row.model === SECOND_SPENDING_MODEL);
  assert.equal(accountASecondary.tokens, 600_000);
  assert.ok(accountAPrimary.tokens + accountASecondary.tokens <= accountARow.tokens,
    'retained model tokens never exceed the bucket’s token total');

  const accountBRow = spending.days.find((row) => row.date === dateOf(records[2])
    && row.accountId === TEST_KEYS[1].id);
  assert.ok(accountBRow);
  const unknownEntry = accountBRow.models.find((row) => row.model === 'unknown-alias');
  assert.ok(unknownEntry, 'unknown model stays named instead of being folded into a known price');
  assert.equal(unknownEntry.costCny, 0);
  assert.equal(unknownEntry.unpricedRequests, 1);
  assert.equal(unknownEntry.tokens, 200,
    'an unpriced model still reports its own total token usage at zero known cost');
  assert.equal(accountBRow.models.some((row) => row.model === SECOND_SPENDING_MODEL), false,
    'a zero-token request never creates a model cost entry');
  assert.equal(accountBRow.unpricedRequests, 1);
  const accountBAccount = dashboard.accounts.find((account) => account.id === TEST_KEYS[1].id);
  assert.equal(accountBAccount.totalCostCny, null, 'unknown price still marks the account total incomplete');

  const archivedRow = spending.days.find((row) => row.date === yesterday
    && row.accountId === TEST_KEYS[2].id);
  assert.ok(archivedRow, 'archived history keeps its model breakdown');
  assert.deepEqual(archivedRow.models.map((row) => row.model), [SECOND_SPENDING_MODEL]);
  assert.ok(Math.abs(archivedRow.models[0].costCny
    - computeCostCny(200_000, 50_000, SECOND_SPENDING_PRICE, 0, Date.parse(records[5].ts))) < 1e-9);
  assert.equal(archivedRow.models[0].tokens, 250_000,
    'archived history keeps its model token total');

  // Restart replay produces exactly the same per-model aggregation.
  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const after = await getDashboardJson(restarted);
  assert.equal(after.usageSpending.endDate, spending.endDate);
  assert.deepEqual(after.usageSpending.days, spending.days);
  assert.deepEqual(after.usageSpending.hours, spending.hours);
});

test('a record with only total_tokens is unpriced but keeps its total tokens everywhere', async (t) => {
  const mock = await startMock(t);
  const today = shanghaiDateKey(Date.now());
  const config = spendingConfig(mock.url, {
    modelPrices: [MODEL_PRICE, SECOND_SPENDING_PRICE],
  });
  const gateway = await startGateway(t, config);
  mock.queue(
    // Only an aggregate total_tokens arrives: without the prompt/completion split
    // the two rates (and the cache discount) cannot be applied, so the record
    // must not be presented as a complete ¥0.00.
    jsonResponse({ model: SECOND_SPENDING_MODEL, usage: { total_tokens: 240 } }),
    // A normal, fully priced record of another model (with a cache hit).
    jsonResponse(usagePayload(100, 20, 10)),
    // Zero-token request: a real request that prices and unprices nothing.
    jsonResponse(usagePayload(0, 0)),
  );
  for (let index = 0; index < 3; index += 1) {
    const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(served.status, 200, served.text);
  }
  await waitForFileLines(gateway.usagePath, 3);
  const dashboard = await getDashboardJson(gateway);
  const heatmap = dashboard.usageHeatmap;
  assertHeatmapWindow(heatmap, today);
  const row = heatmap.days.find((entry) => entry.date === today && entry.accountId === TEST_KEYS[0].id);
  assert.ok(row);
  assert.equal(row.requests, 3);
  assert.equal(row.tokens, 120 + 240, 'the aggregate and priced record totals are both kept');
  assert.equal(row.unpricedRequests, 1, 'the unpriceable total-only record is marked unpriced');
  const expectedCost = computeCostCny(100, 20, MODEL_PRICE, 10);
  assert.ok(Math.abs(row.costCny - expectedCost) <= 1e-9, 'only the priceable record contributes money');
  // Model attribution: the priced model row keeps its money and its own tokens
  // (cache is already inside the record total), while the total-only record keeps
  // its named row with cost 0, one unpriced request and its 240 tokens instead of
  // being dropped from the model detail.
  assert.deepEqual(row.models.map((entry) => entry.model), [MODEL, SECOND_SPENDING_MODEL]);
  const pricedRow = row.models.find((entry) => entry.model === MODEL);
  assert.equal(pricedRow.tokens, 120, 'the cache-hit prompt tokens are not added twice');
  assert.ok(Math.abs(pricedRow.costCny - expectedCost) <= 1e-9);
  assert.equal(pricedRow.unpricedRequests, 0);
  const totalOnlyRow = row.models.find((entry) => entry.model === SECOND_SPENDING_MODEL);
  assert.equal(totalOnlyRow.costCny, 0);
  assert.equal(totalOnlyRow.unpricedRequests, 1);
  assert.equal(totalOnlyRow.tokens, 240);
  // The spending chart reads the same daily accumulator for past/today rows and
  // exposes the identical model rows and markers.
  const spendingRow = dashboard.usageSpending.days.find((entry) => entry.date === today
    && entry.accountId === TEST_KEYS[0].id);
  assert.ok(spendingRow);
  assert.equal(spendingRow.tokens, row.tokens);
  assert.equal(spendingRow.unpricedRequests, 1);
  assert.deepEqual(spendingRow.models, row.models);
  const hourRow = dashboard.usageSpending.hours.find((entry) => entry.accountId === TEST_KEYS[0].id);
  assert.ok(hourRow);
  assert.deepEqual(hourRow.models, row.models);
  // The account's cost is explicitly incomplete instead of a fabricated total.
  const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(account.totalCostCny, null, 'an unpriceable record keeps the account total unknown');
  // The calibration timeline also refuses to call this window fully known.
  const calibration = await getDashboardJson(gateway);
  assert.equal(calibration.accounts.find((entry) => entry.id === TEST_KEYS[0].id).totalCostCny, null);
  // Restart replay reproduces every field, including the unpriced marker.
  await gateway.stop();
  const restarted = await startGateway(t, config, { dir: gateway.dir });
  const replayed = await getDashboardJson(restarted);
  assert.deepEqual(replayed.usageHeatmap, heatmap, 'restart replay keeps the unpriced total-only record');
  assert.deepEqual(replayed.usageSpending.days, dashboard.usageSpending.days);
  assert.deepEqual(replayed.usageSpending.hours, dashboard.usageSpending.hours);
});

test('a total_tokens-only record keeps the calibration anchor and balance honest', async (t) => {
  const mock = await startMock(t);
  const config = spendingConfig(mock.url, { modelPrices: [MODEL_PRICE, SECOND_SPENDING_PRICE] });
  const gateway = await startGateway(t, config);
  mock.queue(
    jsonResponse({ model: SECOND_SPENDING_MODEL, usage: { total_tokens: 240 } }),
    jsonResponse(usagePayload(100, 20, 10)),
  );
  for (let index = 0; index < 2; index += 1) {
    const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
    assert.equal(served.status, 200, served.text);
  }
  await waitForFileLines(gateway.usagePath, 2);
  const anchor = new Date().toISOString();
  const response = await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, anchor)}`);
  assert.equal(response.status, 200, response.text);
  const dashboard = JSON.parse(response.text);
  const account = dashboard.accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  const pricedCost = computeCostCny(100, 20, MODEL_PRICE, 10);
  // The anchor window contains the unpriceable record, so the calibration cost is
// reported as unknown (null) instead of a partial number that would silently
// drop that record's spend; the account's cumulative cost is unknown as well.
  assert.equal(account.calibrationCostCny, null,
    'an unpriced record inside the anchor makes the calibration cost unknown');
  assert.equal(account.totalCostCny, null,
    'an unpriceable record never fabricates a complete cumulative cost');
  const usageByModel = new Map(account.usage.map((entry) => [entry.model, entry]));
  // The per-model account usage row shape only carries input/output/cache, so a
  // record without a prompt/completion split cannot be represented there (that is
  // the pre-existing usage-row behavior and unchanged by this fix); the day/hour
  // buckets and the per-model detail still keep its 240 tokens.
  assert.equal(usageByModel.has(SECOND_SPENDING_MODEL), false);
  assert.equal(usageByModel.get(MODEL).totalCacheTokens, 10);
  assert.equal(usageByModel.get(MODEL).totalInputTokens, 100);
  // The spending/heatmap buckets still expose the unpriced marker, so the UI can
  // show "includes unpriced usage" instead of a fully known amount, and the
  // total-only tokens stay in the day total.
  const heatmapRow = dashboard.usageHeatmap.days.find((entry) => entry.accountId === TEST_KEYS[0].id);
  assert.equal(heatmapRow.unpricedRequests, 1);
  assert.equal(heatmapRow.tokens, 360);
  assert.equal(dashboard.usageSpending.days
    .find((entry) => entry.accountId === TEST_KEYS[0].id).unpricedRequests, 1);
  // A calibration anchored before any record leaves nothing to price: the cost is
  // a real (known) zero for that window, not a fabricated partial amount.
  const before = new Date(Date.now() - 3600_000).toISOString();
  const early = await getDashboard(gateway, `?${calibrationParam(TEST_KEYS[0].id, before)}`);
  assert.equal(early.status, 200, early.text);
  const earlyAccount = JSON.parse(early.text).accounts.find((entry) => entry.id === TEST_KEYS[0].id);
  assert.equal(earlyAccount.calibrationCostCny, 0);
  assert.equal(earlyAccount.totalCostCny, null,
    'an earlier anchor never turns the unpriceable record into a known total');
});

test('spending model maps stay bounded, overflow keeps the money and names are made safe', async (t) => {
  const models = Array.from({ length: 20 }, (_, index) => `bulk-model-${String(index).padStart(2, '0')}`);
  const prices = models.map((model) => ({
    model,
    inputCnyPerMillion: 1,
    outputCnyPerMillion: 0,
    cachedInputCnyPerMillion: 0,
  }));
  const longModel = `${'x'.repeat(220)}\u0000tail`;
  const recordTs = new Date(Date.now() - 60_000).toISOString();
  const usageLines = models.map((model) => replayUsageRecord({
    ts: recordTs, keyId: TEST_KEYS[0].id, model,
    promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000,
  }));
  usageLines.push(replayUsageRecord({
    ts: recordTs, keyId: TEST_KEYS[1].id, model: longModel,
    promptTokens: 10, completionTokens: 0, totalTokens: 10,
  }));
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  const config = spendingConfig('http://127.0.0.1:1', { modelPrices: prices });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'),
    `${usageLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const dashboard = await getDashboardJson({ port: gateway.server.address().port });
  const spending = dashboard.usageSpending;
  const date = shanghaiDateKey(Date.parse(recordTs));
  assertSpendingShape(spending, shanghaiDateKey(Date.now()));
  const bulkRow = spending.days.find((row) => row.date === date && row.accountId === TEST_KEYS[0].id);
  assert.ok(bulkRow);
  assert.equal(bulkRow.models.length, USAGE_SPENDING_MODEL_LIMIT);
  assert.equal(bulkRow.models.length, 12);
  assert.deepEqual(bulkRow.models.map((row) => row.model), models.slice(0, 12));
  assert.equal(bulkRow.modelOverflow.records, 8);
  assert.equal(bulkRow.modelOverflow.unpricedRequests, 0);
  assert.ok(Math.abs(bulkRow.modelOverflow.costCny - 8) < 1e-9, 'overflow keeps the over-cap money');
  assert.ok(Math.abs(bulkRow.costCny - 20) < 1e-9);
  const knownCost = bulkRow.models.reduce((total, row) => total + row.costCny, 0)
    + bulkRow.modelOverflow.costCny;
  assert.ok(Math.abs(knownCost - bulkRow.costCny) < 1e-9, 'models plus overflow equal the bucket total');

  const longRow = spending.days.find((row) => row.date === date && row.accountId === TEST_KEYS[1].id);
  assert.ok(longRow);
  const safe = longRow.models[0];
  assert.ok(safe.model.length <= 160);
  assert.ok(safe.model.endsWith('…'));
  assert.doesNotMatch(safe.model, /[\u0000-\u001f\u007f]/);
  assert.equal(safe.unpricedRequests, 1);

  // The annual heatmap row carries the same bounded model detail from the same
  // daily accumulator. This fixture holds no future-hour records, so today's
  // visible-hour rebuild equals the daily row; the contract only guarantees the
  // shared pricing source (today's spending view may exclude future hours and
  // retain a different top-K set).
  const heatmap = dashboard.usageHeatmap;
  assertHeatmapWindow(heatmap, shanghaiDateKey(Date.now()));
  const heatmapRow = heatmap.days.find((row) => row.date === date && row.accountId === TEST_KEYS[0].id);
  assert.ok(heatmapRow, 'the heatmap exposes the same day');
  assert.equal(heatmapRow.models.length, USAGE_SPENDING_MODEL_LIMIT);
  assert.deepEqual(heatmapRow.models.map((row) => row.model), models.slice(0, 12));
  assert.deepEqual(heatmapRow.models, bulkRow.models,
    'with no future-hour records the visible-hour rebuild matches the daily accumulator');
  assert.ok(Math.abs(heatmapRow.costCny - 20) < 1e-9);
  const listed = heatmapRow.models.reduce((total, row) => total + row.costCny, 0);
  assert.ok(Math.abs(listed - 12) < 1e-9);
  assert.ok(Math.abs(heatmapRow.costCny - listed - 8) < 1e-9,
    'the over-cap money stays in the day total and is exactly the client other remainder');
  const listedTokens = heatmapRow.models.reduce((total, row) => total + row.tokens, 0);
  assert.equal(heatmapRow.tokens, 20_000_000);
  assert.equal(listedTokens, 12_000_000);
  assert.equal(heatmapRow.tokens - listedTokens, 8_000_000,
    'the over-cap tokens stay in the day total for the other row');
  const heatmapLongRow = heatmap.days.find((row) => row.date === date && row.accountId === TEST_KEYS[1].id);
  assert.ok(heatmapLongRow);
  assert.deepEqual(heatmapLongRow.models, longRow.models, 'sanitized model names are shared too');
});

test('today model breakdown is rebuilt from visible hours when future-hour records cross the cap', async (t) => {
  const today = shanghaiDateKey(Date.now());
  const lowModels = Array.from({ length: 12 }, (_, index) => `visible-low-${String(index).padStart(2, '0')}`);
  const futureLow = 'future-low-model';
  const prices = lowModels.concat([futureLow]).map((model) => ({
    model,
    inputCnyPerMillion: 1,
    outputCnyPerMillion: 0,
    cachedInputCnyPerMillion: 0,
  }));
  const record = (hour, model, promptTokens) => replayUsageRecord({
    ts: new Date(Date.parse(`${today}T${String(hour).padStart(2, '0')}:00:00+08:00`)).toISOString(),
    keyId: TEST_KEYS[0].id,
    model,
    promptTokens,
    completionTokens: 0,
    totalTokens: promptTokens,
  });
  const usageLines = lowModels.map((model) => record(12, model, 1_000_000));
  // The same visible model also has a future-hour record (identity overlap) and
  // a 13th model exists only in the future hour. The old daily-minus-future
  // subtraction left daily overflow behind and produced models+overflow>cost.
  usageLines.push(record(23, lowModels[0], 500_000));
  usageLines.push(record(23, futureLow, 500_000));
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  const config = spendingConfig('http://127.0.0.1:1', { modelPrices: prices });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'),
    `${usageLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  // Simulate 12:30 today: hour 12 is visible, hour 23 is future. This avoids a
  // wall-clock-dependent fixture while still exercising real recordUsage.
  const spending = gateway._buildUsageSpending(Date.parse(`${today}T12:30:00+08:00`));
  assertSpendingShape(spending, today);
  assert.equal(spending.currentHour, 12);
  assert.equal(spending.futureTruncated, false);
  const key = gateway.keys.get(TEST_KEYS[0].id);
  const dailyCosts = key.daily.get(today).modelCosts;
  assert.ok(dailyCosts.overflowCostCny > 0,
    'the daily capped structure is intentionally not a valid source for subtraction');
  const row = spending.days.find((entry) => entry.date === today && entry.accountId === TEST_KEYS[0].id);
  assert.ok(row);
  assert.ok(Math.abs(row.costCny - 12) < 1e-9, 'future-hour cost is excluded from the day total');
  assert.equal(row.tokens, 12_000_000);
  assert.equal(row.requests, 12);
  assert.equal(row.models.length, 12);
  assert.equal(row.modelOverflow.costCny, 0);
  assert.equal(row.modelOverflow.records, 0);
  assert.ok(row.models.every((modelRow) => lowModels.includes(modelRow.model)));
  assert.ok(!row.models.some((modelRow) => modelRow.model === futureLow));
  assert.equal(row.models.find((modelRow) => modelRow.model === lowModels[0]).costCny, 1);
  const modelCost = row.models.reduce((total, modelRow) => total + modelRow.costCny, 0)
    + row.modelOverflow.costCny;
  assert.ok(Math.abs(modelCost - row.costCny) < 1e-9,
    'visible daily model rows and overflow reconcile exactly with the day total');
  const hour12 = spending.hours.filter((entry) => entry.accountId === TEST_KEYS[0].id);
  assert.equal(hour12.length, 1);
  assert.equal(hour12[0].hour, 12);
  assert.ok(Math.abs(hour12[0].costCny - row.costCny) < 1e-9);
  assert.deepEqual(row.models, hour12[0].models);
});

test('the retained model set is chosen by known cost, so a high-spend 13th model is not buried', async (t) => {
  const today = shanghaiDateKey(Date.now());
  const lowModels = Array.from({ length: 12 }, (_, index) => `cost-low-${String(index).padStart(2, '0')}`);
  const highModel = 'cost-high-model';
  const prices = lowModels.concat([highModel]).map((model) => ({
    model,
    inputCnyPerMillion: 1,
    outputCnyPerMillion: 0,
    cachedInputCnyPerMillion: 0,
  }));
  const record = (hour, model, promptTokens) => replayUsageRecord({
    ts: new Date(Date.parse(`${today}T${String(hour).padStart(2, '0')}:00:00+08:00`)).toISOString(),
    keyId: TEST_KEYS[0].id,
    model,
    promptTokens,
    completionTokens: 0,
    totalTokens: promptTokens,
  });
  const usageLines = lowModels.map((model) => record(12, model, 1_000_000));
  usageLines.push(record(13, highModel, 5_000_000)); // 5 CNY, higher than every low model
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  const config = spendingConfig('http://127.0.0.1:1', { modelPrices: prices });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'),
    `${usageLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const spending = gateway._buildUsageSpending(Date.parse(`${today}T14:00:00+08:00`));
  assertSpendingShape(spending, today);
  const row = spending.days.find((entry) => entry.date === today && entry.accountId === TEST_KEYS[0].id);
  assert.ok(row);
  assert.equal(row.models.length, 12);
  assert.equal(row.models[0].model, highModel, 'the high-spend model is retained and sorted first');
  assert.equal(row.models[0].costCny, 5);
  assert.ok(row.modelOverflow.costCny > 0, 'the lowest-cost retained model moves to overflow');
  assert.equal(row.modelOverflow.records, 1);
  const known = row.models.reduce((total, modelRow) => total + modelRow.costCny, 0)
    + row.modelOverflow.costCny;
  assert.ok(Math.abs(known - row.costCny) < 1e-9);
  assert.ok(Math.abs(row.costCny - 17) < 1e-9);
});

test('future records beyond the retained window set an explicit truncation flag instead of silently vanishing', async (t) => {
  const today = shanghaiDateKey(Date.now());
  const farDate = shiftUtcDateKey(today, USAGE_SPENDING_FUTURE_DAYS + 1);
  const usageLines = [replayUsageRecord({
    ts: shanghaiNoonIso(farDate),
    keyId: TEST_KEYS[0].id,
    model: MODEL,
    promptTokens: 1_000_000,
    completionTokens: 0,
    totalTokens: 1_000_000,
  })];
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  const config = spendingConfig('http://127.0.0.1:1');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'),
    `${usageLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const key = gateway.keys.get(TEST_KEYS[0].id);
  assert.equal(key.spendingFutureTruncated, true);
  assert.ok(!key.hourly.has(farDate));
  const current = gateway._buildUsageSpending(Date.now());
  assertSpendingShape(current, today);
  assert.equal(current.futureTruncated, true);
  assert.ok(!current.days.some((row) => row.date === farDate));
  const later = gateway._buildUsageSpending(Date.parse(`${farDate}T12:30:00+08:00`));
  assert.equal(later.futureTruncated, true);
  assert.equal(later.hours.length, 0);
  assert.ok(!later.days.some((row) => row.date === farDate),
    'an incomplete future day is omitted and flagged, not rendered as a fake zero');
});

// ---------------------------------------------------------------------------
// View preferences (docs/contracts/view-preferences.md)
// ---------------------------------------------------------------------------

const VIEW_PREFERENCES_ROUTE = '/api/admin/view-preferences';
const DEFAULT_VIEW = {
  spendingRange: 'today',
  spendingByModel: false,
  spendingAccountId: null,
  heatmapAccountId: null,
  spendingMetric: 'cost',
};
// A deliberately distinctive stored document: the account scopes are two
// different accounts and the metric is not the default, so a bus that couples
// them (or silently drops the fifth field) would be caught immediately.
const STORED_VIEW = {
  spendingRange: '30d',
  spendingByModel: true,
  spendingAccountId: 'account-b',
  heatmapAccountId: 'account-a',
  spendingMetric: 'tokens',
};
// The four-field document a pre-v1.1 gateway/plugin wrote. It must stay legal on
// read (the metric defaults to `cost`) and is completed on the next write.
const LEGACY_VIEW = {
  spendingRange: '7d',
  spendingByModel: false,
  spendingAccountId: 'account-b',
  heatmapAccountId: null,
};

function viewPreferencesBody(view = STORED_VIEW) {
  return { version: 1, view };
}

async function getViewPreferences(port, headers = adminHeaders()) {
  return request(port, { path: VIEW_PREFERENCES_ROUTE, headers });
}

async function putViewPreferences(port, body, extraHeaders = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return request(port, {
    ...managementOptions('PUT', payload, extraHeaders),
    path: VIEW_PREFERENCES_ROUTE,
  });
}

test('view preferences start at the documented defaults and travel with the dashboard snapshot', async (t) => {
  const { gateway, dir, port } = await startInProcessGateway(t, makeConfig('http://127.0.0.1:1'));

  const first = await getViewPreferences(port);
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(JSON.parse(first.text), { version: 1, view: DEFAULT_VIEW });
  assert.equal(fs.existsSync(resolveViewPreferencesPath(path.join(dir, 'keys.json'))), false,
    'reading defaults must not create a file');

  const dashboard = JSON.parse((await request(port, {
    path: '/api/admin/dashboard',
    headers: { accept: 'application/json' },
  })).text);
  assert.deepEqual(dashboard.viewPreferences, { version: 1, view: DEFAULT_VIEW },
    'an untouched install still advertises the additive field with defaults');
  // The pre-existing snapshot fields keep their meaning.
  assert.ok(Array.isArray(dashboard.accounts));
  assert.ok(dashboard.usageHeatmap);
  assert.ok(dashboard.usageSpending);
  assert.ok(!('viewPreferences' in dashboard.accounts[0]));
});

test('view preferences round-trip, survive a gateway restart and never leak into keys.json or the log', async (t) => {
  const config = makeConfig('http://127.0.0.1:1');
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  const configBefore = fs.readFileSync(configPath, 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  const port = gateway.server.address().port;
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });

  const stored = await putViewPreferences(port, viewPreferencesBody());
  assert.equal(stored.status, 200, stored.text);
  assert.deepEqual(JSON.parse(stored.text), { version: 1, view: STORED_VIEW });

  const preferencesPath = resolveViewPreferencesPath(configPath);
  assert.equal(path.dirname(preferencesPath), dir, 'the preference file stays beside the config');
  const onDisk = JSON.parse(fs.readFileSync(preferencesPath, 'utf8'));
  assert.deepEqual(onDisk, { version: 1, view: STORED_VIEW });
  assert.deepEqual(leftoverTempFiles(dir), [], 'no temporary file may survive a successful write');
  // The account configuration is never rewritten by a view change.
  assert.equal(fs.readFileSync(configPath, 'utf8'), configBefore);

  const readBack = await getViewPreferences(port);
  assert.deepEqual(JSON.parse(readBack.text), { version: 1, view: STORED_VIEW });
  const dashboard = JSON.parse((await request(port, {
    path: '/api/admin/dashboard',
    headers: { accept: 'application/json' },
  })).text);
  assert.deepEqual(dashboard.viewPreferences, { version: 1, view: STORED_VIEW });

  // A full gateway restart (the same thing a DSH restart does to the backend)
  // re-reads the file, while the browser origin that held the page is gone.
  await gateway.shutdown('SIGTERM', { exitProcess: false });
  const restarted = new Gateway(validateConfig(config), configPath, { quiet: true });
  await restarted.start();
  t.after(async () => {
    try {
      await restarted.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const afterRestart = await getViewPreferences(restarted.server.address().port);
  assert.deepEqual(JSON.parse(afterRestart.text), { version: 1, view: STORED_VIEW },
    'the stored view must outlive the process that wrote it');

  // Preference content is private: the ledger/log never records the values.
  const logText = fs.existsSync(path.join(dir, 'keypool.log'))
    ? fs.readFileSync(path.join(dir, 'keypool.log'), 'utf8')
    : '';
  for (const needle of ['view-preferences', 'spendingRange', 'account-b', '30d', 'spendingMetric']) {
    assert.ok(!logText.includes(needle), `the log must not record preference content (${needle})`);
  }
});

test('a pre-v1.1 four-field document stays readable, is completed on write and survives a restart', async (t) => {
  const config = makeConfig('http://127.0.0.1:1');
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'keys.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  const gateway = new Gateway(validateConfig(config), configPath, { quiet: true });
  await gateway.start();
  const port = gateway.server.address().port;
  t.after(async () => {
    try {
      await gateway.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const preferencesPath = resolveViewPreferencesPath(configPath);
  fs.writeFileSync(preferencesPath, `${JSON.stringify({ version: 1, view: LEGACY_VIEW }, null, 2)}\n`, 'utf8');
  const legacyText = fs.readFileSync(preferencesPath, 'utf8');

  // Read tolerance: a missing `spendingMetric` is not illegal, it is the `cost`
  // default. The echoed (and dashboard) document is already five fields, so a
  // new plugin learns that this gateway can store the metric; the file itself
  // is never rewritten by a read.
  const read = await getViewPreferences(port);
  assert.equal(read.status, 200, read.text);
  assert.deepEqual(JSON.parse(read.text), { version: 1, view: { ...LEGACY_VIEW, spendingMetric: 'cost' } });
  assert.equal(fs.readFileSync(preferencesPath, 'utf8'), legacyText,
    'reading a four-field document must not rewrite the file');
  const dashboard = JSON.parse((await request(port, {
    path: '/api/admin/dashboard',
    headers: { accept: 'application/json' },
  })).text);
  assert.deepEqual(dashboard.viewPreferences,
    { version: 1, view: { ...LEGACY_VIEW, spendingMetric: 'cost' } },
    'the dashboard echoes the completed five-field document');

  // Write tolerance: an old plugin's four-field body is completed with `cost`
  // and stored as the full five-field document (never rejected).
  const legacyWrite = await putViewPreferences(port, { version: 1, view: LEGACY_VIEW });
  assert.equal(legacyWrite.status, 200, legacyWrite.text);
  assert.deepEqual(JSON.parse(legacyWrite.text),
    { version: 1, view: { ...LEGACY_VIEW, spendingMetric: 'cost' } });
  assert.deepEqual(JSON.parse(fs.readFileSync(preferencesPath, 'utf8')),
    { version: 1, view: { ...LEGACY_VIEW, spendingMetric: 'cost' } },
    'the stored document is rebuilt with the fifth field in its fixed position');

  // Writing the metric stores it, and a full gateway restart reads it back.
  assert.equal((await putViewPreferences(port, viewPreferencesBody(STORED_VIEW))).status, 200);
  await gateway.shutdown('SIGTERM', { exitProcess: false });
  const restarted = new Gateway(validateConfig(config), configPath, { quiet: true });
  await restarted.start();
  t.after(async () => {
    try {
      await restarted.shutdown('SIGTERM', { exitProcess: false });
    } catch {
      /* ignore */
    }
    await delay(300);
  });
  const afterRestart = await getViewPreferences(restarted.server.address().port);
  assert.deepEqual(JSON.parse(afterRestart.text), { version: 1, view: STORED_VIEW });
  assert.equal(JSON.parse(afterRestart.text).view.spendingMetric, 'tokens',
    'the stored metric survives a full gateway restart');
});

test('view preferences refuse out-of-contract documents without touching the stored file', async (t) => {
  const { gateway, dir, port } = await startInProcessGateway(t, makeConfig('http://127.0.0.1:1'));
  const preferencesPath = resolveViewPreferencesPath(path.join(dir, 'keys.json'));

  const accepted = await putViewPreferences(port, viewPreferencesBody());
  assert.equal(accepted.status, 200, accepted.text);
  const fileBefore = fs.readFileSync(preferencesPath, 'utf8');

  const invalidBodies = [
    ['wrong version', { version: 2, view: STORED_VIEW }],
    ['missing version', { view: STORED_VIEW }],
    ['view is not an object', { version: 1, view: [] }],
    ['unknown view field', { version: 1, view: { ...STORED_VIEW, extra: true } }],
    ['unknown top-level field', { ...viewPreferencesBody(), updatedAt: '2026-11-24T00:00:00Z' }],
    ['unknown range', { version: 1, view: { ...DEFAULT_VIEW, spendingRange: '90d' } }],
    ['range is not a string', { version: 1, view: { ...DEFAULT_VIEW, spendingRange: 7 } }],
    ['byModel is not a boolean', { version: 1, view: { ...DEFAULT_VIEW, spendingByModel: 'yes' } }],
    ['uppercase account id', { version: 1, view: { ...DEFAULT_VIEW, spendingAccountId: 'Account-B' } }],
    ['proto key account id', { version: 1, view: { ...DEFAULT_VIEW, heatmapAccountId: '__proto__' } }],
    ['numeric account id', { version: 1, view: { ...DEFAULT_VIEW, spendingAccountId: 7 } }],
    ['over-long account id', { version: 1, view: { ...DEFAULT_VIEW, spendingAccountId: 'a'.repeat(129) } }],
    ['missing field', { version: 1, view: { spendingRange: '7d', spendingByModel: false, spendingAccountId: null } }],
    ['metric case variant', { version: 1, view: { ...DEFAULT_VIEW, spendingMetric: 'Cost' } }],
    ['unknown metric', { version: 1, view: { ...DEFAULT_VIEW, spendingMetric: 'usage' } }],
    ['boolean metric', { version: 1, view: { ...DEFAULT_VIEW, spendingMetric: true } }],
    ['numeric metric', { version: 1, view: { ...DEFAULT_VIEW, spendingMetric: 1 } }],
    ['null metric', { version: 1, view: { ...DEFAULT_VIEW, spendingMetric: null } }],
    ['array metric', { version: 1, view: { ...DEFAULT_VIEW, spendingMetric: ['cost'] } }],
    ['not an object', [1, 2, 3]],
  ];
  for (const [label, body] of invalidBodies) {
    const response = await putViewPreferences(port, body);
    assert.equal(response.status, 400, `${label}: ${response.text}`);
    assert.equal(JSON.parse(response.text).error.code, 'INVALID_VIEW_PREFERENCES', label);
  }
  // `__proto__` smuggled as an own key is rejected instead of polluting anything.
  const polluted = await putViewPreferences(port, '{"version":1,"view":{"spendingRange":"7d","spendingByModel":false,"spendingAccountId":null,"heatmapAccountId":null,"__proto__":{"polluted":true}}}');
  assert.equal(polluted.status, 400, polluted.text);
  assert.deepEqual(validateViewPreferencesDocument(JSON.parse(
    '{"version":1,"view":{"spendingRange":"7d","spendingByModel":false,"spendingAccountId":null,"heatmapAccountId":null,"__proto__":{"polluted":true}}}',
  )), null);
  assert.equal({}.polluted, undefined, 'the prototype must stay untouched');

  assert.equal(fs.readFileSync(preferencesPath, 'utf8'), fileBefore,
    'a rejected document must never overwrite the accepted one');
  assert.deepEqual(JSON.parse((await getViewPreferences(port)).text), { version: 1, view: STORED_VIEW });

  // Transport contract: CSRF header, method, JSON content type, bounded body.
  const noCsrf = await request(port, {
    method: 'PUT',
    path: VIEW_PREFERENCES_ROUTE,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(viewPreferencesBody()),
  });
  assert.equal(noCsrf.status, 403, noCsrf.text);
  const wrongMethod = await request(port, { method: 'POST', path: VIEW_PREFERENCES_ROUTE, headers: adminHeaders() });
  assert.equal(wrongMethod.status, 405, wrongMethod.text);
  assert.equal(wrongMethod.headers.allow, 'GET, PUT, OPTIONS');
  const notJsonBody = JSON.stringify(viewPreferencesBody());
  const notJson = await request(port, {
    method: 'PUT',
    path: VIEW_PREFERENCES_ROUTE,
    headers: {
      ...adminHeaders(),
      accept: 'application/json',
      'content-type': 'text/plain',
      'content-length': String(Buffer.byteLength(notJsonBody)),
    },
    body: notJsonBody,
  });
  assert.equal(notJson.status, 400, notJson.text);
  const malformed = await putViewPreferences(port, '{"version":1,');
  assert.equal(malformed.status, 400, malformed.text);
  const oversized = await putViewPreferences(port, JSON.stringify({ ...viewPreferencesBody(), pad: 'x'.repeat(8192) }));
  assert.equal(oversized.status, 413, oversized.text);
  assert.equal(JSON.parse(oversized.text).error.code, 'REQUEST_BODY_TOO_LARGE');
  assert.equal(JSON.parse((await getViewPreferences(port)).text).view.spendingRange, '30d',
    'no transport failure may disturb the stored document');

  // Origin boundary: loopback origins follow the ordinary admin rule, and the
  // DSH desktop origin gets one narrow, exact-path exception for this route.
  const loopback = await getViewPreferences(port, { ...adminHeaders(), origin: 'http://127.0.0.1:61608' });
  assert.equal(loopback.status, 200, loopback.text);
  assert.equal(loopback.headers['access-control-allow-origin'], 'http://127.0.0.1:61608');
  assert.equal(loopback.headers.vary, 'Origin');
  // The real desktop renderer origin (`dsh-app://app`) must reach this route, or
  // restoring/saving preferences would silently stop working inside the app.
  const desktop = await getViewPreferences(port, { ...adminHeaders(), origin: DSH_DESKTOP_ORIGIN });
  assert.equal(desktop.status, 200, desktop.text);
  assert.equal(desktop.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
  assert.equal(desktop.headers.vary, 'Origin');
  assert.deepEqual(JSON.parse(desktop.text), { version: 1, view: STORED_VIEW });
  const desktopPreflight = await request(port, {
    method: 'OPTIONS',
    path: VIEW_PREFERENCES_ROUTE,
    headers: { origin: DSH_DESKTOP_ORIGIN },
  });
  assert.equal(desktopPreflight.status, 204, desktopPreflight.text);
  assert.equal(desktopPreflight.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
  assert.equal(desktopPreflight.headers['access-control-allow-methods'], 'GET, PUT, OPTIONS');
  assert.match(desktopPreflight.headers['access-control-allow-headers'], /X-KeyPool-Admin/i);
  assert.equal(desktopPreflight.headers.vary, 'Origin');
  const desktopWriteOptions = managementOptions(
    'PUT',
    JSON.stringify(viewPreferencesBody({ ...STORED_VIEW, spendingRange: '7d' })),
  );
  const desktopPut = await request(port, {
    ...desktopWriteOptions,
    path: VIEW_PREFERENCES_ROUTE,
    headers: { ...desktopWriteOptions.headers, origin: DSH_DESKTOP_ORIGIN },
  });
  assert.equal(desktopPut.status, 200, desktopPut.text);
  assert.equal(desktopPut.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
  assert.equal(JSON.parse(desktopPut.text).view.spendingRange, '7d');
  // ... and the dashboard keeps handing that stored document back to it.
  const desktopDashboard = await request(port, {
    path: '/api/admin/dashboard',
    headers: { accept: 'application/json', origin: DSH_DESKTOP_ORIGIN },
  });
  assert.equal(desktopDashboard.status, 200, desktopDashboard.text);
  assert.equal(JSON.parse(desktopDashboard.text).viewPreferences.view.spendingRange, '7d');
  // The management header is still mandatory on the write, even for the desktop
  // origin: the narrow exception only replaces the loopback-origin check.
  const desktopNoCsrfBody = JSON.stringify(viewPreferencesBody());
  const desktopNoCsrf = await request(port, {
    method: 'PUT',
    path: VIEW_PREFERENCES_ROUTE,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(desktopNoCsrfBody)),
      origin: DSH_DESKTOP_ORIGIN,
    },
    body: desktopNoCsrfBody,
  });
  assert.equal(desktopNoCsrf.status, 403, desktopNoCsrf.text);
  // Other desktop-origin routes stay outside the boundary exactly as before.
  for (const [method, requestPath] of [
    ['POST', VIEW_PREFERENCES_ROUTE],
    ['DELETE', VIEW_PREFERENCES_ROUTE],
    ['GET', '/admin/status'],
    ['POST', '/admin/keys/%E6%B5%8B%E8%AF%95%E8%B4%A6%E5%8F%B7/disable'],
    ['GET', VIEW_PREFERENCES_ROUTE + '/extra'],
  ]) {
    const rejected = await request(port, {
      method,
      path: requestPath,
      headers: { ...adminHeaders(), origin: DSH_DESKTOP_ORIGIN },
    });
    assert.equal(rejected.status, 403, `${method} ${requestPath} must stay 403 for the desktop origin`);
  }
  // Loopback origins keep the ordinary management boundary (no regression).
  const loopbackWriteOptions = managementOptions('PUT', JSON.stringify(viewPreferencesBody()));
  const loopbackPut = await request(port, {
    ...loopbackWriteOptions,
    path: VIEW_PREFERENCES_ROUTE,
    headers: { ...loopbackWriteOptions.headers, origin: 'http://127.0.0.1:61608' },
  });
  assert.equal(loopbackPut.status, 200, loopbackPut.text);
  assert.equal(loopbackPut.headers['access-control-allow-origin'], 'http://127.0.0.1:61608');
  const remote = await getViewPreferences(port, { ...adminHeaders(), origin: 'https://evil.example' });
  assert.equal(remote.status, 403, remote.text);
  const preflight = await request(port, {
    method: 'OPTIONS',
    path: VIEW_PREFERENCES_ROUTE,
    headers: { ...adminHeaders(), origin: 'http://127.0.0.1:61608' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-methods'], 'GET, PUT, OPTIONS');
  assert.match(preflight.headers['access-control-allow-headers'], /X-KeyPool-Admin/i);
  assert.equal(gateway.viewPreferencesPath, preferencesPath);
});

test('a corrupt, unsupported or unwritable preference document degrades to defaults without breaking the dashboard', async (t) => {
  const { gateway, dir, port } = await startInProcessGateway(t, makeConfig('http://127.0.0.1:1'));
  const preferencesPath = resolveViewPreferencesPath(path.join(dir, 'keys.json'));

  for (const corrupt of [
    'not json at all',
    '[]',
    '{"version":99,"view":{"spendingRange":"today","spendingByModel":false,"spendingAccountId":null,"heatmapAccountId":null}}',
    '{"version":1,"view":{"spendingRange":"yesterday","spendingByModel":false,"spendingAccountId":null,"heatmapAccountId":null}}',
    `\uFEFF${JSON.stringify(viewPreferencesBody())}`,
  ]) {
    fs.writeFileSync(preferencesPath, corrupt, 'utf8');
    const response = await getViewPreferences(port);
    assert.equal(response.status, 200, response.text);
    assert.deepEqual(JSON.parse(response.text), { version: 1, view: DEFAULT_VIEW }, corrupt);
    const dashboard = await request(port, { path: '/api/admin/dashboard', headers: { accept: 'application/json' } });
    assert.equal(dashboard.status, 200, 'the dashboard must stay readable with a corrupt preference file');
    assert.deepEqual(JSON.parse(dashboard.text).viewPreferences, { version: 1, view: DEFAULT_VIEW });
    assert.equal(readViewPreferencesDocument(preferencesPath), null);
  }

  // The very same file is repaired by the next accepted write.
  assert.equal((await putViewPreferences(port, viewPreferencesBody())).status, 200);
  assert.deepEqual(JSON.parse((await getViewPreferences(port)).text), { version: 1, view: STORED_VIEW });

  // A failing file write is reported by code only and leaves the old document,
  // the dashboard and every account route untouched.
  const originalWrite = gateway._writeViewPreferencesAtomically.bind(gateway);
  gateway._writeViewPreferencesAtomically = async () => {
    throw Object.assign(new Error('disk is read-only'), { code: 'EPERM' });
  };
  const failed = await putViewPreferences(port, viewPreferencesBody({ ...DEFAULT_VIEW, spendingRange: '7d' }));
  assert.equal(failed.status, 500, failed.text);
  assert.equal(JSON.parse(failed.text).error.code, 'VIEW_PREFERENCES_WRITE_FAILED');
  assert.ok(!failed.text.includes('disk is read-only'), 'the failure detail is never echoed');
  gateway._writeViewPreferencesAtomically = originalWrite;
  assert.deepEqual(JSON.parse((await getViewPreferences(port)).text), { version: 1, view: STORED_VIEW },
    'a failed write keeps the previously accepted document');
  const stillThere = await request(port, { path: '/api/admin/dashboard', headers: { accept: 'application/json' } });
  assert.equal(stillThere.status, 200);
  assert.deepEqual(JSON.parse(stillThere.text).viewPreferences, { version: 1, view: STORED_VIEW });
  assert.deepEqual(leftoverTempFiles(dir), []);
});

// ---------------------------------------------------------------------------
// 22. input-length price tiers (docs/contracts/model-pricing-tiers.md)
// ---------------------------------------------------------------------------

// The two real price baselines (docs/pricing.md): the base rates are the
// 256k<输入<=1m band and each tier caps a smaller input band.
const PLUS_TIER_PRICE = {
  model: 'qwen3.7-plus',
  inputCnyPerMillion: 4.8,
  outputCnyPerMillion: 19.2,
  cachedInputCnyPerMillion: 0.96,
  tiers: [
    {
      maxPromptTokens: 256000,
      inputCnyPerMillion: 1.6,
      outputCnyPerMillion: 6.4,
      cachedInputCnyPerMillion: 0.32,
    },
  ],
};
const FLASH_TIER_PRICE = {
  model: 'qwen3.7-flash',
  inputCnyPerMillion: 1.2,
  outputCnyPerMillion: 4.8,
  cachedInputCnyPerMillion: 0.24,
  tiers: [
    {
      maxPromptTokens: 32000,
      inputCnyPerMillion: 0.2,
      outputCnyPerMillion: 0.8,
      cachedInputCnyPerMillion: 0.04,
    },
    {
      maxPromptTokens: 256000,
      inputCnyPerMillion: 0.6,
      outputCnyPerMillion: 2.4,
      cachedInputCnyPerMillion: 0.12,
    },
  ],
};

/** Mirror the gateway''s calibration/total money precision (floor to 6 decimals). */
function floorCny(value) {
  return Math.floor(value * 1e6) / 1e6;
}

function configWithPrices(prices) {
  return makeConfig('https://example.test', { modelPrices: prices });
}

test('tiers config is parsed strictly and every invalid shape is a ConfigError', () => {
  const accepted = validateConfig(configWithPrices([PLUS_TIER_PRICE, FLASH_TIER_PRICE]));
  assert.deepEqual(
    accepted.priceByModel.get('qwen3.7-plus').tiers,
    PLUS_TIER_PRICE.tiers,
    'one tier is preserved on the normalized price',
  );
  assert.deepEqual(
    accepted.priceByModel.get('qwen3.7-flash').tiers,
    FLASH_TIER_PRICE.tiers,
    'two tiers keep their configured order',
  );
  // No tiers stays fully backward compatible (flat / off-peak pricing).
  const flat = validateConfig(configWithPrices([MODEL_PRICE]));
  assert.equal('tiers' in flat.priceByModel.get(MODEL), false);
  assert.deepEqual(flat.priceByModel.get(MODEL), {
    model: MODEL,
    inputCnyPerMillion: MODEL_PRICE.inputCnyPerMillion,
    outputCnyPerMillion: MODEL_PRICE.outputCnyPerMillion,
    cachedInputCnyPerMillion: MODEL_PRICE.cachedInputCnyPerMillion,
  });

  const tier = (overrides = {}) => ({
    maxPromptTokens: 256000,
    inputCnyPerMillion: 1.6,
    outputCnyPerMillion: 6.4,
    cachedInputCnyPerMillion: 0.32,
    ...overrides,
  });
  const withTiers = (tiers, overrides = {}) => ({
    model: 'qwen3.7-plus',
    inputCnyPerMillion: 4.8,
    outputCnyPerMillion: 19.2,
    cachedInputCnyPerMillion: 0.96,
    tiers,
    ...overrides,
  });
  const rejected = [
    ['empty array', withTiers([])],
    ['not an array', withTiers('256000')],
    ['null', withTiers(null)],
    ['nine tiers', withTiers(Array.from({ length: 9 }, (_, i) => tier({ maxPromptTokens: (i + 1) * 1000 })))],
    ['duplicate maxPromptTokens', withTiers([tier(), tier()])],
    ['non-increasing maxPromptTokens', withTiers([tier({ maxPromptTokens: 256000 }), tier({ maxPromptTokens: 32000 })])],
    ['zero maxPromptTokens', withTiers([tier({ maxPromptTokens: 0 })])],
    ['negative maxPromptTokens', withTiers([tier({ maxPromptTokens: -1 })])],
    ['float maxPromptTokens', withTiers([tier({ maxPromptTokens: 256000.5 })])],
    ['string maxPromptTokens', withTiers([tier({ maxPromptTokens: '256000' })])],
    ['missing cached price', withTiers([{ maxPromptTokens: 256000, inputCnyPerMillion: 1.6, outputCnyPerMillion: 6.4 }])],
    ['negative input price', withTiers([tier({ inputCnyPerMillion: -1 })])],
    ['non-finite output price', withTiers([tier({ outputCnyPerMillion: Number.POSITIVE_INFINITY })])],
    ['extra tier field', withTiers([tier({ label: 'short' })])],
    [
      'tiers combined with offPeak',
      withTiers([tier()], {
        offPeak: {
          startHour: 22,
          endHour: 8,
          inputCnyPerMillion: 1,
          outputCnyPerMillion: 4,
          cachedInputCnyPerMillion: 0.02,
        },
      }),
    ],
  ];
  for (const [label, price] of rejected) {
    assert.throws(
      () => validateConfig(configWithPrices([price])),
      ConfigError,
      `${label} must be rejected as a ConfigError`,
    );
  }
});

test('computeCostCny selects the input-length tier by the full prompt count', () => {
  // plus: one band (<=256k) plus the base 256k<输入<=1m rates.
  assert.equal(computeCostCny(255999, 0, PLUS_TIER_PRICE), 255999 * 1.6 / 1e6);
  assert.equal(computeCostCny(256000, 0, PLUS_TIER_PRICE), 256000 * 1.6 / 1e6);
  assert.equal(computeCostCny(256001, 0, PLUS_TIER_PRICE), 256001 * 4.8 / 1e6);
  // flash: three bands, boundaries -1 / = / +1 for each cap.
  assert.equal(computeCostCny(1, 0, FLASH_TIER_PRICE), 1 * 0.2 / 1e6);
  assert.equal(computeCostCny(31999, 0, FLASH_TIER_PRICE), 31999 * 0.2 / 1e6);
  assert.equal(computeCostCny(32000, 0, FLASH_TIER_PRICE), 32000 * 0.2 / 1e6);
  assert.equal(computeCostCny(32001, 0, FLASH_TIER_PRICE), 32001 * 0.6 / 1e6);
  assert.equal(computeCostCny(256000, 0, FLASH_TIER_PRICE), 256000 * 0.6 / 1e6);
  assert.equal(computeCostCny(256001, 0, FLASH_TIER_PRICE), 256001 * 1.2 / 1e6);

  // Cache hits count toward the tier: 300000 prompt tokens exceed the 256k cap,
  // so the base rates price the whole record even though 50000 uncached tokens
  // alone would look like the low band.
  const tieredRecord = computeCostCny(300000, 0, PLUS_TIER_PRICE, 250000);
  assert.equal(tieredRecord, (50000 * 4.8 + 250000 * 0.96) / 1e6);
  assert.notEqual(tieredRecord, (50000 * 1.6 + 250000 * 0.32) / 1e6, 'never tiers by promptTokens - cacheTokens');
  // A prompt inside the cap is tiered with the cache price of the same tier.
  assert.equal(
    computeCostCny(256000, 0, PLUS_TIER_PRICE, 250000),
    (6000 * 1.6 + 250000 * 0.32) / 1e6,
  );

  // Completion tokens never take part in tier selection.
  const shortOutput = computeCostCny(256000, 10, PLUS_TIER_PRICE);
  const longOutput = computeCostCny(256000, 1000000, PLUS_TIER_PRICE);
  assert.ok(
    Math.abs(longOutput - shortOutput - ((1000000 - 10) * 6.4) / 1e6) < 1e-12,
    'the same prompt uses the same tier output rate whatever the completion length',
  );

  // Degenerate records stay safe.
  assert.equal(computeCostCny(0, 0, PLUS_TIER_PRICE), 0);
  assert.equal(computeCostCny(0, 0, PLUS_TIER_PRICE, 0), 0);

  // Models without tiers keep the previous flat/off-peak results to the cent.
  assert.equal(computeCostCny(1000000, 500000, MODEL_PRICE, 400000), 2.9);
  const offPeakNoon = Date.parse('2026-11-27T04:00:00.000Z'); // 12:00 Asia/Shanghai
  const offPeakNight = Date.parse('2026-11-27T15:00:00.000Z'); // 23:00 Asia/Shanghai
  assert.equal(
    computeCostCny(100000, 0, SPENDING_PRICE, 0, offPeakNoon),
    100000 * 2 / 1e6,
    'a tierless off-peak model is priced exactly as before at noon',
  );
  assert.equal(
    computeCostCny(100000, 0, SPENDING_PRICE, 0, offPeakNight),
    100000 * 1 / 1e6,
    'a tierless off-peak model is priced exactly as before at night',
  );

  // The tier helper is the single selection point.
  assert.deepEqual(tierRatesForPromptTokens(PLUS_TIER_PRICE, 256000), {
    inputCnyPerMillion: 1.6,
    outputCnyPerMillion: 6.4,
    cachedInputCnyPerMillion: 0.32,
  });
  assert.equal(tierRatesForPromptTokens(PLUS_TIER_PRICE, 256001), null);
  assert.equal(tierRatesForPromptTokens(MODEL_PRICE, 10), null);
  assert.equal(tierRatesForPromptTokens(null, 10), null);
});

test('tiered prices stay consistent across live records, dashboard, charts and replay', async (t) => {
  const mock = await startMock(t);
  // Same bands as the real qwen3.7-plus baseline, under the model name the mock
  // upstream reports so the pricing lookup matches.
  const livePrice = { ...PLUS_TIER_PRICE, model: MODEL };
  // Two records for the first account: one above the tier cap (base rates, with
  // cache hits counted for the tier decision) and one exactly at the cap (tier).
  const baseRecord = { promptTokens: 300000, completionTokens: 1000, cacheTokens: 250000 };
  const tierRecord = { promptTokens: 256000, completionTokens: 1000, cacheTokens: 0 };
  const baseCost = computeCostCny(baseRecord.promptTokens, baseRecord.completionTokens, livePrice, baseRecord.cacheTokens);
  const tierCost = computeCostCny(tierRecord.promptTokens, tierRecord.completionTokens, livePrice);
  const expectedTotal = floorCny(baseCost + tierCost);

  const gateway = await startGateway(t, makeConfig(mock.url, { modelPrices: [livePrice] }));
  mock.queue(jsonResponse(usagePayload(baseRecord.promptTokens, baseRecord.completionTokens, baseRecord.cacheTokens)));
  let proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200, proxied.text);
  mock.queue(jsonResponse(usagePayload(tierRecord.promptTokens, tierRecord.completionTokens, tierRecord.cacheTokens)));
  proxied = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200, proxied.text);
  await waitForFileLines(gateway.usagePath, 2);

  const accountId = TEST_KEYS[0].id;
  const calibrationIso = new Date(Date.now() + 60000).toISOString();
  const dashboardWithCalibration = async (instance) => {
    const response = await getDashboard(instance, `?${calibrationParam(accountId, calibrationIso)}`);
    assert.equal(response.status, 200, response.text);
    return JSON.parse(response.text);
  };
  const checkSnapshot = (dashboard, label) => {
    const account = dashboard.accounts.find((entry) => entry.id === accountId);
    assert.ok(account, `${label}: account is missing`);
    assert.equal(account.totalCostCny, expectedTotal, `${label}: totalCostCny uses the tiered rates`);
    assert.equal(account.calibrationCostCny, expectedTotal, `${label}: the calibration timeline uses the same rates`);
    const heatmapCost = dashboard.usageHeatmap.days
      .filter((day) => day.accountId === accountId)
      .reduce((sum, day) => sum + day.costCny, 0);
    assert.ok(
      Math.abs(heatmapCost - expectedTotal) < 1e-9,
      `${label}: heatmap costCny ${heatmapCost} must equal ${expectedTotal}`,
    );
    const spendingCost = dashboard.usageSpending.days
      .filter((day) => day.accountId === accountId)
      .reduce((sum, day) => sum + day.costCny, 0);
    assert.ok(
      Math.abs(spendingCost - expectedTotal) < 1e-9,
      `${label}: spending costCny ${spendingCost} must equal ${expectedTotal}`,
    );
    assert.deepEqual(
      dashboard.modelPrices,
      [
        {
          model: livePrice.model,
          inputCnyPerMillion: livePrice.inputCnyPerMillion,
          outputCnyPerMillion: livePrice.outputCnyPerMillion,
          cachedInputCnyPerMillion: livePrice.cachedInputCnyPerMillion,
          tiers: livePrice.tiers,
        },
      ],
      `${label}: the dashboard echoes the configured tiers unchanged`,
    );
  };

  checkSnapshot(await dashboardWithCalibration(gateway), 'live');

  // Restart replays usage.jsonl with the same rules.
  let restarted = await restartGateway(t, gateway);
  checkSnapshot(await dashboardWithCalibration(restarted), 'replay');

  // Changing the tier rates reprices the whole ledger history on the next start.
  const persisted = readGatewayConfig(restarted);
  persisted.modelPrices = [
    {
      ...livePrice,
      tiers: [{ ...livePrice.tiers[0], inputCnyPerMillion: 3.2, outputCnyPerMillion: 12.8, cachedInputCnyPerMillion: 0.64 }],
    },
  ];
  fs.writeFileSync(restarted.configPath, JSON.stringify(persisted, null, 2), 'utf8');
  const repriced = await restartGateway(t, restarted);
  const repricedTierCost = (tierRecord.promptTokens * 3.2 + tierRecord.completionTokens * 12.8) / 1e6;
  const repricedTotal = floorCny(baseCost + repricedTierCost);
  const repricedDashboard = await getDashboardJson(repriced);
  const repricedAccount = repricedDashboard.accounts.find((entry) => entry.id === accountId);
  assert.equal(repricedAccount.totalCostCny, repricedTotal, 'a tier price change reprices the replayed history');
  assert.notEqual(repricedTotal, expectedTotal, 'the repriced total really moves');
  await repriced.stop();
});

// ---------------------------------------------------------------------------
// 23. size-based keypool.log rotation (README §1, docs/acceptance.md §17)
// ---------------------------------------------------------------------------

const ROTATE_STAMP = Date.parse('2026-11-27T23:30:05.000Z');

function archiveNamesIn(dir) {
  return fs.readdirSync(dir).filter((name) => /^keypool-.*\.log$/.test(name) && name !== 'keypool.log');
}

test('log archive names, collisions and the rotation plan are pure and ordered', () => {
  assert.equal(logArchiveName(ROTATE_STAMP, 0), 'keypool-20261127T233005Z.log');
  assert.equal(logArchiveName(ROTATE_STAMP, 1), 'keypool-20261127T233005Z-001.log');
  assert.equal(logArchiveName(ROTATE_STAMP, 12), 'keypool-20261127T233005Z-012.log');
  for (const name of [logArchiveName(ROTATE_STAMP, 0), logArchiveName(ROTATE_STAMP, 999), 'keypool.log']) {
    assert.match(name, /^[A-Za-z0-9._-]+$/, `${name} stays inside the archive charset`);
  }
  assert.equal(
    nextLogArchiveName(ROTATE_STAMP, ['keypool-20261127T233005Z.log']),
    'keypool-20261127T233005Z-001.log',
    'a same-second collision takes the next free sequence',
  );

  const files = [
    'keypool-20261127T100000Z.log',
    'keypool-20261127T110000Z.log',
    'keypool-20261127T120000Z.log',
    'keypool-20261127T120000Z-001.log',
    'keypool-20261127T130000Z.log',
    'keypool-20261127T140000Z.log',
    'keypool.log',
    'usage.jsonl',
    'notes.txt',
  ];
  const plan = planLogRotation({ files, keep: 5, timestampMs: ROTATE_STAMP });
  assert.equal(plan.archiveName, 'keypool-20261127T233005Z.log');
  assert.deepEqual(plan.remove, ['keypool-20261127T100000Z.log', 'keypool-20261127T110000Z.log']);
  // keep=1 means the new archive is the only one left.
  assert.deepEqual(
    planLogRotation({ files, keep: 1, timestampMs: ROTATE_STAMP }).remove,
    ['keypool-20261127T100000Z.log', 'keypool-20261127T110000Z.log', 'keypool-20261127T120000Z.log',
      'keypool-20261127T120000Z-001.log', 'keypool-20261127T130000Z.log', 'keypool-20261127T140000Z.log'],
    'oldest first, same-second archives ordered by sequence',
  );
  // Non-archive names are never planned for deletion.
  assert.ok(!plan.remove.includes('keypool.log'));
  assert.ok(!plan.remove.includes('usage.jsonl'));
});

test('the logger rotates keypool.log past the byte threshold and keeps appending', async (t) => {
  const dir = makeTempDir(t);
  const file = path.join(dir, 'keypool.log');
  const warned = [];
  const log = new Logger(file, {
    maxBytes: 220,
    keep: 5,
    now: () => ROTATE_STAMP,
    onWarn: (message) => warned.push(message),
  });
  await log.initialize();
  for (let index = 0; index < 40; index += 1) await log.info(`entry ${index}`);
  const archives = archiveNamesIn(dir);
  assert.ok(archives.length > 0, 'the oversized log was rotated at least once');
  assert.ok(
    archives.every((name) => name.startsWith('keypool-20261127T233005Z')),
    `every archive uses the fixed rotation instant, saw ${archives.join(',')}`,
  );
  assert.ok(archives.length <= 5, 'never more than five archives survive');
  assert.ok(fs.statSync(file).size < 220, 'the live log restarted after rotation');
  assert.equal(log.bytes, fs.statSync(file).size, 'the byte counter tracks the live file');
  assert.equal(log.failed, false);
  assert.deepEqual(warned, [], 'a healthy rotation warns about nothing');
});

test('startup rotation uses the existing size and prunes to five archives', async (t) => {
  const dir = makeTempDir(t);
  const file = path.join(dir, 'keypool.log');
  fs.writeFileSync(file, 'x'.repeat(5000), 'utf8');
  const stale = [
    'keypool-20261120T100000Z.log',
    'keypool-20261121T100000Z.log',
    'keypool-20261122T100000Z.log',
    'keypool-20261123T100000Z.log',
    'keypool-20261124T100000Z.log',
    'keypool-20261125T100000Z.log',
  ];
  for (const name of stale) fs.writeFileSync(path.join(dir, name), 'old\n', 'utf8');

  const log = new Logger(file, { maxBytes: 1024, keep: 5, now: () => ROTATE_STAMP });
  await log.initialize();
  const archives = archiveNamesIn(dir);
  assert.equal(archives.length, 5, `expected five archives, saw ${archives.join(',')}`);
  assert.ok(!archives.includes('keypool-20261120T100000Z.log'), 'the oldest archive is removed');
  assert.ok(!archives.includes('keypool-20261121T100000Z.log'));
  assert.ok(archives.includes('keypool-20261127T233005Z.log'), 'the oversized live log is archived at startup');
  assert.equal(log.bytes, 0, 'the counter resets for the recreated live file');
});

test('a same-second rotation gets a numbered archive and cleanup failures stay non-fatal', async (t) => {
  const dir = makeTempDir(t);
  const file = path.join(dir, 'keypool.log');
  const warned = [];
  // keep=8 keeps seven old archives, so a rotation with eight present prunes one
  // and exercises the cleanup path (whose injected unlink always fails).
  const stale = [
    'keypool-20261120T100000Z.log',
    'keypool-20261121T100000Z.log',
    'keypool-20261122T100000Z.log',
    'keypool-20261123T100000Z.log',
    'keypool-20261124T100000Z.log',
    'keypool-20261125T100000Z.log',
    'keypool-20261126T100000Z.log',
    'keypool-20261127T100000Z.log',
  ];
  for (const name of stale) fs.writeFileSync(path.join(dir, name), 'old\n', 'utf8');
  const log = new Logger(file, {
    maxBytes: 60,
    keep: 8,
    now: () => ROTATE_STAMP,
    onWarn: (message) => warned.push(message),
    unlinkFile: async () => {
      const error = new Error('denied');
      error.code = 'EACCES';
      throw error;
    },
  });
  await log.initialize();
  for (let index = 0; index < 12; index += 1) await log.info(`same second ${index}`);
  const archives = archiveNamesIn(dir);
  assert.ok(archives.includes('keypool-20261127T233005Z.log'));
  assert.ok(archives.includes('keypool-20261127T233005Z-001.log'), 'the second rotation in the same second is numbered');
  assert.ok(warned.some((message) => message.includes('cleanup failed (EACCES)')), 'cleanup failure is reported by code only');
  for (const message of warned) {
    assert.match(message, /^log archive cleanup failed \(EACCES\)$/, 'cleanup warnings carry only the error code');
  }
  assert.equal(log.failed, false);
});

test('a failing rename leaves the logger appending and only warns with the error code', async (t) => {
  const dir = makeTempDir(t);
  const file = path.join(dir, 'keypool.log');
  const warned = [];
  const log = new Logger(file, {
    maxBytes: 100,
    keep: 5,
    now: () => ROTATE_STAMP,
    onWarn: (message) => warned.push(message),
    renameFile: async () => {
      const error = new Error('locked');
      error.code = 'EBUSY';
      throw error;
    },
  });
  await log.initialize();
  for (let index = 0; index < 12; index += 1) await log.info(`still writing ${index}`);
  assert.equal(log.failed, false, 'a rotation failure never disables file logging');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('still writing 11'), 'appends continue into the live file');
  assert.deepEqual(archiveNamesIn(dir), []);
  assert.ok(warned.length > 0);
  for (const message of warned) {
    assert.match(message, /^log rotation failed \(EBUSY\); continuing to append$/);
    assert.ok(!message.includes('still writing'), 'warnings never quote log content');
  }
});

test('renameFileWithRetry retries a transient Windows sharing violation', async () => {
  const calls = [];
  const rename = async (from, to) => {
    calls.push([from, to]);
    if (calls.length === 1) {
      const error = new Error('busy');
      error.code = 'EBUSY';
      throw error;
    }
  };
  await renameFileWithRetry('a.tmp', 'a.log', { rename });
  assert.equal(calls.length, 2, 'the first EBUSY is retried');
  const fatal = async () => {
    const error = new Error('nope');
    error.code = 'EINVAL';
    throw error;
  };
  await assert.rejects(() => renameFileWithRetry('a.tmp', 'a.log', { rename: fatal }), /nope/);
});

// ---------------------------------------------------------------------------
// 24. archived-partition ordering (docs/contracts/account-management.md §4.8)
// ---------------------------------------------------------------------------

const ARCHIVED_ROUTE = '/api/admin/accounts/archived-order';
const ARCHIVED_SPARE = {
  id: 'account-spare',
  name: '备用账号',
  key: 'sk-test-spare-SECRET-9001',
  enabled: false,
  archived: true,
  archiveReason: 'exhausted',
  archivedAt: '2026-11-20T08:00:00.000Z',
};

function twoArchivedKeys() {
  return [
    { ...TEST_KEYS[0] },
    { ...TEST_KEYS[1] },
    {
      ...TEST_KEYS[2],
      enabled: false,
      archived: true,
      archiveReason: 'exhausted',
      archivedAt: '2026-11-19T08:00:00.000Z',
    },
    { ...ARCHIVED_SPARE },
  ];
}

test('the archived-order route is exact, validates the full archived set and keeps the id route intact', async (t) => {
  const mock = await startMock(t);
  const gateway = await startGateway(t, makeConfig(mock.url, { keys: twoArchivedKeys() }));
  const archivedIds = [TEST_KEYS[2].id, ARCHIVED_SPARE.id];
  const activeIds = [TEST_KEYS[0].id, TEST_KEYS[1].id];

  // Wrong methods answer 405 with the declared Allow set instead of falling into
  // the account-id routes.
  for (const method of ['GET', 'POST', 'DELETE', 'PATCH']) {
    const response = await managementCall(gateway, method, ARCHIVED_ROUTE);
    assert.equal(response.status, 405, `${method} must be 405`);
    assert.equal(response.headers.allow, 'PUT, OPTIONS');
  }
  const unauthenticated = await request(gateway.port, {
    method: 'PUT',
    path: ARCHIVED_ROUTE,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: archivedIds }),
  });
  assert.equal(unauthenticated.status, 403);
  assert.equal(JSON.parse(unauthenticated.text).error.code, 'FORBIDDEN');

  // The exact path must win over `/api/admin/accounts/:id`: a malformed body is
  // INVALID_ORDER, never UNKNOWN_ACCOUNT for an account literally named
  // "archived-order".
  const configBefore = readGatewayConfigText(gateway);
  const rejected = [
    { ids: 'x' },
    {},
    [],
    { ids: [] },
    { ids: [archivedIds[0]] },
    { ids: [archivedIds[0], archivedIds[0]] },
    { ids: [archivedIds[0], 'unknown-account'] },
    { ids: [activeIds[0], activeIds[1]] },
    { ids: [archivedIds[0], ARCHIVED_SPARE.id, TEST_KEYS[0].id] },
    { ids: [1, 2] },
    { ids: archivedIds, extra: true },
  ];
  for (const payload of rejected) {
    const response = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE, payload);
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.equal(JSON.parse(response.text).error.code, 'INVALID_ORDER', JSON.stringify(payload));
  }
  assert.equal(readGatewayConfigText(gateway), configBefore, 'rejected payloads must not rewrite the config');

  // Desktop origin narrow exception: preflight and the declared write only.
  const preflight = await request(gateway.port, {
    method: 'OPTIONS',
    path: ARCHIVED_ROUTE,
    headers: {
      origin: DSH_DESKTOP_ORIGIN,
      'access-control-request-method': 'PUT',
      'access-control-request-headers': 'content-type, x-keypool-admin',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);
  assert.match(String(preflight.headers.vary), /Origin/);
  assert.match(String(preflight.headers['access-control-allow-methods']), /PUT/);
  assert.match(String(preflight.headers['access-control-allow-headers']), /x-keypool-admin/i);

  const desktopWrite = await request(gateway.port, {
    method: 'PUT',
    path: ARCHIVED_ROUTE,
    headers: {
      origin: DSH_DESKTOP_ORIGIN,
      'content-type': 'application/json',
      'x-keypool-admin': '1',
    },
    body: JSON.stringify({ ids: [ARCHIVED_SPARE.id, TEST_KEYS[2].id] }),
  });
  assert.equal(desktopWrite.status, 200, desktopWrite.text);
  assert.equal(desktopWrite.headers['access-control-allow-origin'], DSH_DESKTOP_ORIGIN);

  const desktopWithoutHeader = await request(gateway.port, {
    method: 'PUT',
    path: ARCHIVED_ROUTE,
    headers: { origin: DSH_DESKTOP_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ ids: archivedIds }),
  });
  assert.equal(desktopWithoutHeader.status, 403);

  const lookalike = await request(gateway.port, {
    method: 'PUT',
    path: `${ARCHIVED_ROUTE}/x`,
    headers: {
      origin: DSH_DESKTOP_ORIGIN,
      'content-type': 'application/json',
      'x-keypool-admin': '1',
    },
    body: JSON.stringify({ ids: archivedIds }),
  });
  assert.equal(lookalike.status, 403, 'a look-alike desktop path stays forbidden');

  const reboundHost = await request(gateway.port, {
    method: 'PUT',
    path: ARCHIVED_ROUTE,
    headers: { host: '127.0.0.1.evil.example', 'content-type': 'application/json', 'x-keypool-admin': '1' },
    body: JSON.stringify({ ids: archivedIds }),
  });
  assert.equal(reboundHost.status, 403);
});

test('archived order persists, never reorders the active queue and follows restore/archive/delete', async (t) => {
  const mock = await startMock(t);
  let gateway = await startGateway(t, makeConfig(mock.url, { keys: twoArchivedKeys() }));
  const activeIds = [TEST_KEYS[0].id, TEST_KEYS[1].id];
  const archivedBefore = [TEST_KEYS[2].id, ARCHIVED_SPARE.id];
  const archivedAfter = [ARCHIVED_SPARE.id, TEST_KEYS[2].id];

  let response = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE, { ids: archivedAfter });
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(JSON.parse(response.text), { ok: true, ids: archivedAfter });

  let dashboard = await getDashboardJson(gateway);
  assert.deepEqual(dashboard.accounts.map((entry) => entry.id), [...activeIds, ...archivedAfter]);
  let onDisk = readGatewayConfig(gateway);
  assert.deepEqual(onDisk.keys.map((entry) => entry.id), [...activeIds, ...archivedAfter]);
  assert.deepEqual(
    dashboard.accounts.filter((entry) => !entry.archived).map((entry) => entry.id),
    activeIds,
    'archived sorting must not move active accounts',
  );

  // The queue order keeps the archived relative order untouched.
  response = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [activeIds[1], activeIds[0]] });
  assert.equal(response.status, 200, response.text);
  onDisk = readGatewayConfig(gateway);
  assert.deepEqual(onDisk.keys.map((entry) => entry.id), [activeIds[1], activeIds[0], ...archivedAfter]);
  dashboard = await getDashboardJson(gateway);
  assert.deepEqual(dashboard.accounts.map((entry) => entry.id), [activeIds[1], activeIds[0], ...archivedAfter]);

  // Persisted across a restart.
  gateway = await restartGateway(t, gateway);
  dashboard = await getDashboardJson(gateway);
  assert.deepEqual(dashboard.accounts.map((entry) => entry.id), [activeIds[1], activeIds[0], ...archivedAfter]);
  const status = await getStatus(gateway);
  assert.equal(statusEntry(status, activeIds[0]).state, 'healthy');
  assert.equal(status.keys.filter((entry) => entry.enabled).length, 2, 'archived accounts stay out of the active set');

  // Restore removes the id from the accepted archived set and appends to the
  // active tail.
  response = await managementCall(gateway, 'POST', `/api/admin/accounts/${ARCHIVED_SPARE.id}/restore`, {});
  assert.equal(response.status, 200, response.text);
  const staleOrder = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE, { ids: archivedAfter });
  assert.equal(staleOrder.status, 400);
  assert.equal(JSON.parse(staleOrder.text).error.code, 'INVALID_ORDER');
  response = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE, { ids: [TEST_KEYS[2].id] });
  assert.equal(response.status, 200, response.text);
  dashboard = await getDashboardJson(gateway);
  assert.deepEqual(dashboard.accounts.map((entry) => entry.id), [
    activeIds[1],
    activeIds[0],
    ARCHIVED_SPARE.id,
    TEST_KEYS[2].id,
  ]);

  // A fresh archive appends to the archived tail.
  response = await managementCall(gateway, 'POST', `/api/admin/accounts/${ARCHIVED_SPARE.id}/archive`, {});
  assert.equal(response.status, 200, response.text);
  dashboard = await getDashboardJson(gateway);
  assert.deepEqual(
    dashboard.accounts.filter((entry) => entry.archived).map((entry) => entry.id),
    [TEST_KEYS[2].id, ARCHIVED_SPARE.id],
    'a new archive lands at the archived tail',
  );

  // Deleting an archived account removes it from the accepted set.
  response = await managementCall(gateway, 'DELETE', `/api/admin/accounts/${TEST_KEYS[2].id}`);
  assert.equal(response.status, 200, response.text);
  const withDeleted = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE, {
    ids: [ARCHIVED_SPARE.id, TEST_KEYS[2].id],
  });
  assert.equal(withDeleted.status, 400);
  response = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE, { ids: [ARCHIVED_SPARE.id] });
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(JSON.parse(response.text).ids, [ARCHIVED_SPARE.id]);
});

test('a failing archived-order write rolls back and keeps a concurrent 402 archive exactly once', async (t) => {
  const mock = await startMock(t);
  const inproc = await startInProcessGateway(t, makeConfig(mock.url, { keys: twoArchivedKeys() }));
  const gateway = inproc.gateway;
  const port = inproc.port;
  const call = (method, requestPath, payload) =>
    request(port, { ...managementOptions(method, payload), path: requestPath });
  assert.deepEqual(gateway._parkedAccountIds(), [TEST_KEYS[2].id, ARCHIVED_SPARE.id]);

  // Hold the archived-order write open, archive a healthy account through a real
  // 402 in the meantime, then fail the held write. The rollback must restore the
  // previous archived order, keep the genuinely archived account, and never emit
  // a duplicate id.
  const blocked = blockNextConfigWrite(t, gateway);
  const pending = call('PUT', ARCHIVED_ROUTE, { ids: [ARCHIVED_SPARE.id, TEST_KEYS[2].id] });
  mock.queue(jsonResponse({ error: { message: 'payment required' } }, 402), jsonResponse(usagePayload(1, 1)));
  const proxied = await request(port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(proxied.status, 200, proxied.text);
  await waitFor(() => gateway.archivedOrder.includes(TEST_KEYS[0].id), { label: 'automatic 402 archive' });
  await blocked.waitForBlock();
  blocked.fail();
  const failed = await pending;
  assert.equal(failed.status, 500, failed.text);
  assert.equal(JSON.parse(failed.text).error.code, 'CONFIG_WRITE_FAILED');

  let dashboard = JSON.parse((await request(port, { path: '/api/admin/dashboard' })).text);
  const archivedNow = dashboard.accounts.filter((entry) => entry.archived).map((entry) => entry.id);
  assert.deepEqual(
    archivedNow,
    [TEST_KEYS[2].id, ARCHIVED_SPARE.id, TEST_KEYS[0].id],
    'the failed write restores the previous order and keeps the concurrent archive',
  );
  assert.equal(new Set(dashboard.accounts.map((entry) => entry.id)).size, dashboard.accounts.length, 'no duplicate ids');
  assert.deepEqual(gateway._parkedAccountIds(), archivedNow);

  // The same set now goes through when the write succeeds.
  const retried = await call('PUT', ARCHIVED_ROUTE, { ids: [ARCHIVED_SPARE.id, TEST_KEYS[2].id, TEST_KEYS[0].id] });
  assert.equal(retried.status, 200, retried.text);
  assert.deepEqual(JSON.parse(retried.text).ids, [ARCHIVED_SPARE.id, TEST_KEYS[2].id, TEST_KEYS[0].id]);
  const onDisk = JSON.parse(fs.readFileSync(inproc.configPath, 'utf8'));
  assert.deepEqual(
    onDisk.keys.filter((entry) => entry.archived).map((entry) => entry.id),
    [ARCHIVED_SPARE.id, TEST_KEYS[2].id, TEST_KEYS[0].id],
  );
  assert.deepEqual(
    onDisk.keys.filter((entry) => !entry.archived).map((entry) => entry.id),
    [TEST_KEYS[1].id],
    'the active partition keeps its order',
  );
  const logText = fs.readFileSync(path.join(inproc.dir, 'keypool.log'), 'utf8');
  for (const fullKey of FULL_TEST_KEYS) assert.ok(!logText.includes(fullKey), 'logs must not contain full keys');
});

// ---------------------------------------------------------------------------
// Two-partition account state machine (contract §1/§4.2/§4.3/§4.8)
// ---------------------------------------------------------------------------

function allUsableKeys() {
  return cloneKeys({ 'account-c': { enabled: true } });
}

/** Usable-queue / parked partition as the dashboard exposes them. */
function splitPartitions(accounts) {
  const usable = accounts.filter((account) => account.enabled && !account.archived).map((account) => account.id);
  const parked = accounts.filter((account) => !(account.enabled && !account.archived)).map((account) => account.id);
  return { usable, parked };
}

test('the state machine moves accounts between the usable queue and the parked partition', async (t) => {
  const mock = await startMock(t);
  let gateway = await startGateway(
    t,
    makeConfig(mock.url, {
      keys: allUsableKeys(),
      maxAttempts: 3,
      cooldownBaseMs: 60000,
      cooldownMaxMs: 60000,
    }),
  );
  const [aId, bId, cId] = FIXED_IDS;
  const dashboard = async () => getDashboardAccounts(gateway);
  const ids = async () => (await dashboard()).map((entry) => entry.id);
  const account = async (id) => (await dashboard()).find((entry) => entry.id === id);
  const partitionPair = async () => splitPartitions(await dashboard());
  const diskOrder = () => readGatewayConfig(gateway).keys.map((entry) => entry.id);

  // Every account starts usable, in config order.
  assert.deepEqual(await ids(), [aId, bId, cId]);
  assert.deepEqual(await partitionPair(), { usable: [aId, bId, cId], parked: [] });

  // 1. Real 401 on the head: strikes/cooldown live in the usable partition.
  mock.queue(jsonResponse({ error: { message: 'invalid api key' } }, 401), jsonResponse(usagePayload(1, 1)));
  const struck = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(struck.status, 200, 'the retry succeeds on the next usable account');
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key);
  assert.equal(authKeyFrom(mock.requests[1]), TEST_KEYS[1].key);
  let status = await getStatus(gateway);
  assert.equal(statusEntry(status, aId).state, 'cooldown');
  assert.equal(statusEntry(status, aId).consecutiveAuthFailures, 1);
  assert.equal(statusEntry(status, aId).backoffLevel, 1);

  // 2. 可用 → 禁用: leaves the usable queue, joins the parked tail, `archived`
  //    stays false and the archive fields stay null (contract §1/§4.2).
  const disable = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${aId}`, { enabled: false });
  assert.equal(disable.status, 200, disable.text);
  const disabledAccount = JSON.parse(disable.text).account;
  assert.deepEqual(
    {
      enabled: disabledAccount.enabled,
      archived: disabledAccount.archived,
      archiveReason: disabledAccount.archiveReason,
      archivedAt: disabledAccount.archivedAt,
      active: disabledAccount.active,
    },
    { enabled: false, archived: false, archiveReason: null, archivedAt: null, active: false },
  );
  assert.deepEqual(await ids(), [bId, cId, aId], 'a disabled account is appended to the parked tail');
  assert.deepEqual(await partitionPair(), { usable: [bId, cId], parked: [aId] });
  assert.deepEqual(diskOrder(), [bId, cId, aId]);
  const disabledOnDisk = readGatewayConfig(gateway).keys[2];
  assert.equal(disabledOnDisk.enabled, false);
  assert.equal(disabledOnDisk.archived, false);
  assert.equal(disabledOnDisk.archiveReason, null);
  assert.equal(disabledOnDisk.archivedAt, null);
  assert.doesNotThrow(() => validateConfig(readGatewayConfig(gateway)));
  assert.deepEqual(leftoverTempFiles(gateway.dir), []);

  // 3. Disabling again is an idempotent success: no rewrite, no move.
  const configTextAfterDisable = readGatewayConfigText(gateway);
  const disableAgain = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${aId}`, { enabled: false });
  assert.equal(disableAgain.status, 200, disableAgain.text);
  assert.equal(readGatewayConfigText(gateway), configTextAfterDisable, 'idempotent disable must not rewrite the config');
  assert.deepEqual(await ids(), [bId, cId, aId]);

  // 4. 禁用 → 启用: back to the usable queue tail with every runtime strike cleared.
  const enable = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${aId}`, { enabled: true });
  assert.equal(enable.status, 200, enable.text);
  assert.equal(JSON.parse(enable.text).account.enabled, true);
  assert.deepEqual(await ids(), [bId, cId, aId]);
  assert.deepEqual(await partitionPair(), { usable: [bId, cId, aId], parked: [] });
  status = await getStatus(gateway);
  assert.equal(statusEntry(status, aId).state, 'healthy');
  assert.equal(statusEntry(status, aId).enabled, true);
  assert.equal(statusEntry(status, aId).cooldownUntil, null);
  assert.equal(statusEntry(status, aId).backoffLevel, 0);
  assert.equal(statusEntry(status, aId).consecutiveAuthFailures, 0);
  assert.deepEqual(diskOrder(), [bId, cId, aId]);

  // 5. A legacy runtime disable also parks the account (derived partition) and it
  //    leaves the accepted usable order until it is enabled again.
  const runtimeDisable = await request(gateway.port, {
    method: 'POST',
    path: `/admin/keys/${encodeURIComponent(TEST_KEYS[0].name)}/disable`,
    headers: adminHeaders(),
  });
  assert.equal(runtimeDisable.status, 200, runtimeDisable.text);
  assert.deepEqual(await partitionPair(), { usable: [bId, cId], parked: [aId] });
  assert.equal((await account(aId)).status, 'disabled');
  const orderWithParked = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [bId, cId, aId],
  });
  assert.equal(orderWithParked.status, 400, 'a runtime-disabled account is not in the usable order');
  assert.equal(JSON.parse(orderWithParked.text).error.code, 'INVALID_ORDER');
  const usableOrder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [bId, cId] });
  assert.equal(usableOrder.status, 200, usableOrder.text);
  const runtimeEnable = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${aId}`, { enabled: true });
  assert.equal(runtimeEnable.status, 200, runtimeEnable.text);
  assert.equal(JSON.parse(runtimeEnable.text).account.active, false, 'enable returns to the usable tail, not the head');
  assert.deepEqual(await partitionPair(), { usable: [bId, cId, aId], parked: [] });

  // 6. 可用 → 手动归档: exhausted row at the parked tail with an ISO archive time.
  const archiveB = await managementCall(gateway, 'POST', `/api/admin/accounts/${bId}/archive`, {});
  assert.equal(archiveB.status, 200, archiveB.text);
  const archivedB = JSON.parse(archiveB.text).account;
  assert.equal(archivedB.archived, true);
  assert.equal(archivedB.archiveReason, 'exhausted');
  assert.ok(Number.isFinite(Date.parse(archivedB.archivedAt)));
  assert.deepEqual(await ids(), [cId, aId, bId]);
  assert.deepEqual(await partitionPair(), { usable: [cId, aId], parked: [bId] });

  // 7. 归档 → 恢复: back to the usable queue tail, archive fields cleared.
  const restoreB = await managementCall(gateway, 'POST', `/api/admin/accounts/${bId}/restore`, {});
  assert.equal(restoreB.status, 200, restoreB.text);
  const restoredB = JSON.parse(restoreB.text).account;
  assert.deepEqual(
    {
      enabled: restoredB.enabled,
      archived: restoredB.archived,
      archiveReason: restoredB.archiveReason,
      archivedAt: restoredB.archivedAt,
    },
    { enabled: true, archived: false, archiveReason: null, archivedAt: null },
  );
  assert.deepEqual(await ids(), [cId, aId, bId]);
  assert.deepEqual(await partitionPair(), { usable: [cId, aId, bId], parked: [] });

  // 8. 禁用 + 标记用尽 → 余额用尽: `archived` wins, the row keeps one shared
  //    parked order and records the archive time of this operation.
  const disableA = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${aId}`, { enabled: false });
  assert.equal(disableA.status, 200, disableA.text);
  const disableC = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${cId}`, { enabled: false });
  assert.equal(disableC.status, 200, disableC.text);
  assert.deepEqual(await partitionPair(), { usable: [bId], parked: [aId, cId] });
  const beforeArchive = Date.now();
  const archiveDisabledA = await managementCall(gateway, 'POST', `/api/admin/accounts/${aId}/archive`, {});
  assert.equal(archiveDisabledA.status, 200, archiveDisabledA.text);
  const exhaustedA = JSON.parse(archiveDisabledA.text).account;
  assert.equal(exhaustedA.archived, true);
  assert.equal(exhaustedA.archiveReason, 'exhausted');
  assert.ok(Date.parse(exhaustedA.archivedAt) >= beforeArchive - 1000, 'a disabled row records the new archive time');
  assert.deepEqual(await partitionPair(), { usable: [bId], parked: [cId, aId] }, 'marking exhausted re-tails the row');
  const archivedRow = await account(aId);
  assert.equal(archivedRow.archived, true);
  assert.equal(archivedRow.enabled, false);
  assert.equal(archivedRow.status, 'disabled', 'the status enum is unchanged for exhausted rows');

  // 9. 删除 removes the account from both partitions.
  const deleteParked = await managementCall(gateway, 'DELETE', `/api/admin/accounts/${aId}`);
  assert.equal(deleteParked.status, 200, deleteParked.text);
  assert.deepEqual(await partitionPair(), { usable: [bId], parked: [cId] });
  const deleteUsable = await managementCall(gateway, 'DELETE', `/api/admin/accounts/${bId}`);
  assert.equal(deleteUsable.status, 200, deleteUsable.text);
  assert.deepEqual(await ids(), [cId]);
  assert.deepEqual(diskOrder(), [cId]);
  assert.doesNotThrow(() => validateConfig(readGatewayConfig(gateway)));

  // 10. Restart keeps the parked partition, and enabling a parked account after a
  //     restart returns it to the usable queue.
  gateway = await restartGateway(t, gateway);
  assert.deepEqual(await ids(), [cId]);
  assert.deepEqual(await partitionPair(), { usable: [], parked: [cId] });
  const enableC = await managementCall(gateway, 'PATCH', `/api/admin/accounts/${cId}`, { enabled: true });
  assert.equal(enableC.status, 200, enableC.text);
  assert.deepEqual(await partitionPair(), { usable: [cId], parked: [] });
  gateway = await restartGateway(t, gateway);
  assert.deepEqual(await partitionPair(), { usable: [cId], parked: [] });
  assert.equal((await account(cId)).enabled, true);
});

test('failed enable and disable writes roll the partition back exactly', async (t) => {
  const mock = await startMock(t);
  const { gateway, configPath } = await startInProcessGateway(t, makeConfig(mock.url, { keys: allUsableKeys() }));
  const [aId, bId, cId] = FIXED_IDS;
  const call = (method, requestPath, payload) =>
    request(gateway.server.address().port, { ...managementOptions(method, payload), path: requestPath });
  const dashboard = async () => {
    const response = await request(gateway.server.address().port, { path: '/api/admin/dashboard' });
    assert.equal(response.status, 200, response.text);
    return JSON.parse(response.text).accounts;
  };
  const diskOrder = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).keys.map((entry) => entry.id);

  // A failing disable must not park the account.
  let blocked = blockNextConfigWrite(t, gateway);
  const failedDisable = call('PATCH', `/api/admin/accounts/${aId}`, { enabled: false });
  await blocked.waitForBlock();
  blocked.fail('EPERM');
  const failedDisableResponse = await failedDisable;
  assert.equal(failedDisableResponse.status, 500, failedDisableResponse.text);
  assert.equal(JSON.parse(failedDisableResponse.text).error.code, 'CONFIG_WRITE_FAILED');
  assert.equal(gateway.keys.get(aId).enabled, true, 'the enabled flag is rolled back');
  assert.deepEqual(gateway.activeOrder, [aId, bId, cId], 'the usable queue order is rolled back');
  assert.deepEqual(gateway.archivedOrder, [], 'the parked partition is rolled back');
  assert.deepEqual((await dashboard()).map((entry) => entry.id), [aId, bId, cId]);
  assert.deepEqual(diskOrder(), [aId, bId, cId], 'the config file is untouched by the failed write');

  // A real disable parks the account at the tail.
  const disableB = call('PATCH', `/api/admin/accounts/${bId}`, { enabled: false });
  assert.equal((await disableB).status, 200);
  assert.deepEqual(gateway.activeOrder, [aId, cId]);
  assert.deepEqual(gateway.archivedOrder, [bId]);

  // A failing enable must leave the account parked exactly where it was.
  blocked = blockNextConfigWrite(t, gateway);
  const failedEnable = call('PATCH', `/api/admin/accounts/${bId}`, { enabled: true });
  await blocked.waitForBlock();
  blocked.fail('EPERM');
  const failedEnableResponse = await failedEnable;
  assert.equal(failedEnableResponse.status, 500, failedEnableResponse.text);
  assert.equal(gateway.keys.get(bId).enabled, false, 'the enabled flag is rolled back');
  assert.deepEqual(gateway.activeOrder, [aId, cId], 'the usable queue is unchanged');
  assert.deepEqual(gateway.archivedOrder, [bId], 'the parked partition keeps the exact position');
  assert.deepEqual((await dashboard()).map((entry) => entry.id), [aId, cId, bId]);
  assert.deepEqual(diskOrder(), [aId, cId, bId]);

  // The next write still goes through the serialized queue.
  const enableB = call('PATCH', `/api/admin/accounts/${bId}`, { enabled: true });
  assert.equal((await enableB).status, 200);
  assert.deepEqual(gateway.activeOrder, [aId, cId, bId]);
  assert.deepEqual(gateway.archivedOrder, []);
  assert.deepEqual(diskOrder(), [aId, cId, bId]);
});

test('the two order endpoints follow their own partition and never reorder the other', async (t) => {
  const mock = await startMock(t);
  let gateway = await startGateway(t, makeConfig(mock.url));
  const [aId, bId, cId] = FIXED_IDS;
  const ARCHIVED_ROUTE_PATH = '/api/admin/accounts/archived-order';
  const dashboard = async () => getDashboardAccounts(gateway);
  const ids = async () => (await dashboard()).map((entry) => entry.id);

  // The config-disabled account is parked, so it is the only member of the
  // archived-order collection even though it is not "exhausted".
  const parkedOrder = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE_PATH, { ids: [cId] });
  assert.equal(parkedOrder.status, 200, parkedOrder.text);
  assert.deepEqual(JSON.parse(parkedOrder.text), { ok: true, ids: [cId] });

  // Archiving adds an exhausted row to the same shared parked order.
  const archive = await managementCall(gateway, 'POST', `/api/admin/accounts/${aId}/archive`, {});
  assert.equal(archive.status, 200, archive.text);
  assert.deepEqual(await ids(), [bId, cId, aId]);
  const reranked = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE_PATH, { ids: [aId, cId] });
  assert.equal(reranked.status, 200, reranked.text);
  assert.deepEqual(await ids(), [bId, aId, cId], 'the parked order changed and the usable queue did not');
  assert.deepEqual(readGatewayConfig(gateway).keys.map((entry) => entry.id), [bId, aId, cId]);

  // Usable-order writes reject parked ids and keep the parked order untouched.
  const orderWithParked = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', {
    ids: [aId, bId],
  });
  assert.equal(orderWithParked.status, 400);
  assert.equal(JSON.parse(orderWithParked.text).error.code, 'INVALID_ORDER');
  const usableOrder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [bId] });
  assert.equal(usableOrder.status, 200, usableOrder.text);
  assert.deepEqual(await ids(), [bId, aId, cId], 'the usable write keeps the parked order');

  // Full-permutation validation on both endpoints.
  for (const idsPayload of [[aId], [aId, cId, bId], [aId, aId], 'not-an-array']) {
    const bad = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE_PATH, { ids: idsPayload });
    assert.equal(bad.status, 400, JSON.stringify(idsPayload));
    assert.equal(JSON.parse(bad.text).error.code, 'INVALID_ORDER');
  }
  const emptyArchived = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE_PATH, { ids: [] });
  assert.equal(emptyArchived.status, 400, 'a non-empty parked partition cannot be ordered with []');

  // Empty boundaries: no usable account left, then no parked account left.
  assert.equal((await managementCall(gateway, 'PATCH', `/api/admin/accounts/${bId}`, { enabled: false })).status, 200);
  const emptyUsableOrder = await managementCall(gateway, 'PUT', '/api/admin/accounts/order', { ids: [] });
  assert.equal(emptyUsableOrder.status, 200, emptyUsableOrder.text);
  assert.deepEqual(JSON.parse(emptyUsableOrder.text), { ok: true, ids: [] });
  assert.deepEqual(await ids(), [aId, cId, bId], '[] for the usable queue keeps the parked order');
  const parkedRerank = await managementCall(gateway, 'PUT', ARCHIVED_ROUTE_PATH, { ids: [cId, bId, aId] });
  assert.equal(parkedRerank.status, 200, parkedRerank.text);
  assert.deepEqual(await ids(), [cId, bId, aId]);

  // A fresh gateway with no parked account accepts [] for the parked order.
  const emptyParked = await startGateway(t, makeConfig(mock.url, { keys: allUsableKeys() }));
  const emptyParkedOrder = await managementCall(emptyParked, 'PUT', ARCHIVED_ROUTE_PATH, { ids: [] });
  assert.equal(emptyParkedOrder.status, 200, emptyParkedOrder.text);
  assert.deepEqual(JSON.parse(emptyParkedOrder.text), { ok: true, ids: [] });
});

test('selection, status and health probes ignore every parked account', async (t) => {
  const mock = await startMock(t);
  mock.probeBehavior = jsonResponse({ choices: [] });
  const gateway = await startGateway(
    t,
    makeConfig(mock.url, { healthCheckIntervalMs: 120, maxAttempts: 2, cooldownBaseMs: 60000, cooldownMaxMs: 60000 }),
  );
  const [aId, bId, cId] = FIXED_IDS;

  // Only usable accounts are probed: the config-disabled account never is.
  await waitFor(() => mock.probeRequests.length >= 2, { label: 'first probe cycles' });
  const probedFirst = new Set(mock.probeRequests.map((probe) => probe.headers.authorization));
  assert.ok(probedFirst.has(`Bearer ${TEST_KEYS[0].key}`), 'the usable head is probed');
  assert.ok(probedFirst.has(`Bearer ${TEST_KEYS[1].key}`), 'the second usable account is probed');
  assert.ok(!probedFirst.has(`Bearer ${TEST_KEYS[2].key}`), 'a parked account is never probed');

  // Park the second account as exhausted: probes follow the usable queue only.
  const archive = await managementCall(gateway, 'POST', `/api/admin/accounts/${bId}/archive`, {});
  assert.equal(archive.status, 200, archive.text);
  const probeMark = mock.probeRequests.length;
  await waitFor(
    () => mock.probeRequests.slice(probeMark).some((probe) => probe.headers.authorization === `Bearer ${TEST_KEYS[0].key}`),
    { label: 'probe cycle after archiving' },
  );
  for (const probe of mock.probeRequests.slice(probeMark)) {
    assert.equal(
      probe.headers.authorization,
      `Bearer ${TEST_KEYS[0].key}`,
      'archived and disabled accounts are excluded from health probes',
    );
  }

  // /admin/status lists usable accounts first and keeps the unchanged enum.
  let status = await getStatus(gateway);
  assert.deepEqual(status.keys.map((entry) => entry.id), [aId, cId, bId]);
  assert.equal(statusEntry(status, bId).state, 'disabled');
  assert.equal(statusEntry(status, cId).state, 'disabled');
  assert.equal(statusEntry(status, cId).enabled, false);
  assert.equal(statusEntry(status, aId).enabled, true);

  // Selection still only takes `enabled && !archived && available`.
  mock.queue(jsonResponse(usagePayload(2, 1)));
  const served = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(served.status, 200);
  assert.equal(authKeyFrom(mock.requests[0]), TEST_KEYS[0].key, 'the usable head serves business traffic');

  // With every account parked the pool is unavailable and no probe keeps running.
  assert.equal((await managementCall(gateway, 'PATCH', `/api/admin/accounts/${aId}`, { enabled: false })).status, 200);
  const unavailable = await request(gateway.port, jsonRequestOptions({ model: MODEL, messages: [] }));
  assert.equal(unavailable.status, 503);
  assert.equal(JSON.parse(unavailable.text).error.code, 'NO_AVAILABLE_KEY');
  const staleMark = mock.probeRequests.length;
  await delay(400);
  assert.equal(mock.probeRequests.length, staleMark, 'a fully parked pool is never health-probed');
  status = await getStatus(gateway);
  assert.deepEqual(status.keys.map((entry) => entry.id), [cId, bId, aId], 'status order = usable + parked');
  assert.equal(status.keys.every((entry) => entry.enabled === false), true);
});
