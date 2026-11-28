#!/usr/bin/env node
/**
 * keypool gateway v1
 *
 * 零第三方依赖的本地千问号池网关。只监听回环地址，在多个上游 API key 之间
 * 做透明转发、冷却/鉴权重试、SSE 流式透传、用量台账与管理接口。
 *
 * 启动:
 *   node server.mjs                       # 读取同目录 keys.json
 *   KEYPOOL_CONFIG=/path/to/keys.json node server.mjs
 *
 * 共享契约见 docs/contracts/keypool.md（由主会话维护）。
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

export const VERSION = '1';

const SELF_PATH = fileURLToPath(import.meta.url);
const DEFAULT_CONFIG_NAME = 'keys.json';
const LISTEN_HOST = '127.0.0.1';
const SHUTDOWN_GRACE_MS = 10000;
const HEALTH_PROBE_TIMEOUT_MS = 30000;
const HEALTH_PROBE_PATH = '/compatible-mode/v1/chat/completions';
const HEALTH_PROBE_BODY = Object.freeze({
  model: 'deepseek-v4.1-flash-1017',
  messages: Object.freeze([Object.freeze({ role: 'user', content: 'ping' })]),
  thinking: Object.freeze({ type: 'disabled' }),
  max_tokens: 1,
  stream: false,
});
const MAX_RETRYABLE_RESPONSE_BYTES = 8 * 1024 * 1024;

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);
const CONFIG_FIELDS = new Set([
  'upstream',
  'port',
  'healthCheckIntervalMs',
  'maxAttempts',
  'requestBodyLimitBytes',
  'connectTimeoutMs',
  'responseHeaderTimeoutMs',
  'idleTimeoutMs',
  'cooldownBaseMs',
  'cooldownMaxMs',
  'modelPrices',
  'keys',
]);
const KEY_FIELDS = new Set(['id', 'name', 'key', 'enabled', 'archived', 'archiveReason', 'archivedAt']);
const ACCOUNT_ARCHIVE_REASON = 'exhausted';
const ADMIN_BODY_LIMIT_BYTES = 64 * 1024;
const ACCOUNT_NAME_MAX_LENGTH = 80;
const ACCOUNT_KEY_MAX_LENGTH = 4096;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
/** Declared methods (plus OPTIONS) for the persistent account-management routes. */
const ACCOUNT_ROUTE_METHODS = Object.freeze({
  create: Object.freeze(['POST', 'OPTIONS']),
  // One route, two operations: PATCH edits (enable/disable, rename, re-key) and
  // DELETE removes the account from the config while its paid-for history stays.
  patch: Object.freeze(['PATCH', 'DELETE', 'OPTIONS']),
  order: Object.freeze(['PUT', 'OPTIONS']),
  // Archived-partition ordering (contract §4.8). Kept separate from `order`: the
  // active queue and the archived list never rewrite each other's order.
  archivedOrder: Object.freeze(['PUT', 'OPTIONS']),
  restore: Object.freeze(['POST', 'OPTIONS']),
  archive: Object.freeze(['POST', 'OPTIONS']),
});
const ACCOUNT_ROUTE_ALLOW = Object.freeze({
  create: 'POST, OPTIONS',
  patch: 'PATCH, DELETE, OPTIONS',
  order: 'PUT, OPTIONS',
  archivedOrder: 'PUT, OPTIONS',
  restore: 'POST, OPTIONS',
  archive: 'POST, OPTIONS',
});
/**
 * View preferences (docs/contracts/view-preferences.md v1.1): the five purely
 * presentational dashboard choices the user expects to survive a page refresh,
 * a panel reopen and a full DSH restart. They live in their own non-secret file
 * next to the config so they are origin-independent (the DSH Web GUI binds a
 * fresh ephemeral loopback port on every restart, which would silently orphan
 * any browser-storage copy) and can never be mistaken for key material.
 */
const VIEW_PREFERENCES_PATH = '/api/admin/view-preferences';
const VIEW_PREFERENCES_FILE_NAME = 'view-preferences.json';
const VIEW_PREFERENCES_VERSION = 1;
const VIEW_PREFERENCES_BODY_LIMIT_BYTES = 4 * 1024;
const VIEW_PREFERENCES_RANGES = Object.freeze(['today', '7d', '30d']);
const VIEW_PREFERENCES_METRICS = Object.freeze(['cost', 'tokens']);
/** Exactly the five whitelisted fields; anything else is rejected, never merged. */
const VIEW_PREFERENCES_FIELDS = Object.freeze([
  'spendingRange',
  'spendingByModel',
  'spendingAccountId',
  'heatmapAccountId',
  'spendingMetric',
]);
const VIEW_PREFERENCES_ACCOUNT_ID_REGEX = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VIEW_PREFERENCES_ACCOUNT_ID_MAX = 128;
const PRICE_FIELDS = new Set([
  'model',
  'inputCnyPerMillion',
  'outputCnyPerMillion',
  'cachedInputCnyPerMillion',
  'offPeak',
  'tiers',
]);
/**
 * Input-length price tiers (docs/contracts/model-pricing-tiers.md §2): each tier
 * caps the prompt-token count and replaces all three rates for that record.
 * `tiers` lives inside a modelPrices entry and is mutually exclusive with
 * `offPeak`; the base prices stay required and mean "above every tier".
 */
const TIER_FIELDS = new Set([
  'maxPromptTokens',
  'inputCnyPerMillion',
  'outputCnyPerMillion',
  'cachedInputCnyPerMillion',
]);
const MAX_PRICE_TIERS = 8;
const OFF_PEAK_FIELDS = new Set([
  'startHour',
  'endHour',
  'timeZone',
  'inputCnyPerMillion',
  'outputCnyPerMillion',
  'cachedInputCnyPerMillion',
]);
const REQUIRED_CONFIG_FIELDS = ['upstream', 'port', 'keys'];
/**
 * Time-of-day prices are expressed in the platform's local billing clock.
 * The 2026-11-19 price screenshots state the DeepSeek off-peak window as
 * "22 点 - 次日 8 点", which is China Standard Time (UTC+8); it is the default
 * and may be overridden per price entry when another platform uses another zone.
 */
const DEFAULT_PRICING_TIME_ZONE = 'Asia/Shanghai';
const CONFIG_DEFAULTS = Object.freeze({
  healthCheckIntervalMs: 600000,
  maxAttempts: 3,
  requestBodyLimitBytes: 67108864,
  connectTimeoutMs: 10000,
  responseHeaderTimeoutMs: 120000,
  idleTimeoutMs: 180000,
  cooldownBaseMs: 60000,
  cooldownMaxMs: 600000,
});

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

class RequestTooLargeError extends Error {
  constructor() {
    super('request body exceeds configured limit');
    this.name = 'RequestTooLargeError';
  }
}

class ClientAbortError extends Error {
  constructor() {
    super('client aborted the request');
    this.name = 'ClientAbortError';
  }
}

class StartupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StartupError';
  }
}

class ConfigWriteError extends Error {
  constructor(cause) {
    super('config write failed');
    this.name = 'ConfigWriteError';
    this.cause = cause;
  }
}

/** A management request that was rejected with a specific HTTP status/code. */
class AccountOperationError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'AccountOperationError';
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function safeNonNegativeInt(value) {
  return isNonNegativeSafeInt(value) ? value : 0;
}

function headerTokens(value) {
  const tokens = new Set();
  if (typeof value === 'string') {
    for (const part of value.split(',')) {
      const token = part.trim().toLowerCase();
      if (token) tokens.add(token);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      for (const token of headerTokens(item)) tokens.add(token);
    }
  }
  return tokens;
}

/** Remove RFC 7230 hop-by-hop headers plus headers named by Connection. */
export function filterEndToEndHeaders(headers) {
  const connectionTokens = headerTokens(headers?.connection);
  const filtered = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) continue;
    filtered[lower] = value;
  }
  return filtered;
}

/** Mask to the last 4 characters; never expose a short key in full. */
function keySuffixFor(key) {
  if (typeof key !== 'string' || key.length === 0) return '****';
  if (key.length <= 4) return '*'.repeat(key.length);
  return key.slice(-4);
}

/**
 * Trimmed, printable account name of 1-80 characters, or null when invalid.
 * The returned value is the persisted/display name (never the raw input with
 * surrounding whitespace).
 */
function normalizeAccountName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (name.length < 1 || name.length > ACCOUNT_NAME_MAX_LENGTH) return null;
  if (CONTROL_CHAR_REGEX.test(name)) return null;
  return name;
}

/**
 * Trimmed API key of 1-4096 characters without control characters, or null.
 * The raw request value must never be logged or echoed back.
 */
function normalizeAccountKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (key.length < 1 || key.length > ACCOUNT_KEY_MAX_LENGTH) return null;
  if (CONTROL_CHAR_REGEX.test(key)) return null;
  return key;
}

/** Strict `POST /api/admin/accounts` body: only `name` and `key`. */
function parseCreateAccountInput(parsed) {
  if (!isPlainObject(parsed)) return null;
  for (const field of Object.keys(parsed)) {
    if (field !== 'name' && field !== 'key') return null;
  }
  const name = normalizeAccountName(parsed.name);
  const key = normalizeAccountKey(parsed.key);
  if (name === null || key === null) return null;
  return { name, key };
}

/** The three whitelisted `PATCH /api/admin/accounts/:id` fields. */
const ACCOUNT_EDIT_FIELDS = Object.freeze(['enabled', 'name', 'key']);

/**
 * Strict `PATCH /api/admin/accounts/:id` body: at most `enabled`, `name` and
 * `key`, at least one of them. Returns `{ enabled?, name?, key? }` carrying only
 * the fields the caller actually sent (absent means "leave unchanged"), or null
 * for anything the contract does not describe exactly. Validation order and the
 * name/key rules are the same as account creation, so a rename or a re-key can
 * never accept a value that creating an account would reject.
 */
function parseEditAccountInput(parsed) {
  if (!isPlainObject(parsed)) return null;
  const fields = Object.keys(parsed);
  if (fields.length === 0) return null;
  for (const field of fields) {
    if (!ACCOUNT_EDIT_FIELDS.includes(field)) return null;
  }
  const input = {};
  if (fields.includes('enabled')) {
    if (typeof parsed.enabled !== 'boolean') return null;
    input.enabled = parsed.enabled;
  }
  if (fields.includes('name')) {
    const name = normalizeAccountName(parsed.name);
    if (name === null) return null;
    input.name = name;
  }
  if (fields.includes('key')) {
    const key = normalizeAccountKey(parsed.key);
    if (key === null) return null;
    input.key = key;
  }
  return input;
}

function toIsoOrNull(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Calibration money precision. We always floor to 6 decimal places so a
 * calibration anchor can never be slightly greater than the caller's own
 * unrounded current-cost calculation (contract forbids floating-point
 * overshoot between current and calibration cost).
 */
function roundCny(value) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value * 1e6 + 1e-7) / 1e6;
}

// ---------------------------------------------------------------------------
// Config loading & strict validation
// ---------------------------------------------------------------------------

export function validateConfig(raw) {
  if (!isPlainObject(raw)) throw new ConfigError('config must be a JSON object');
  for (const field of Object.keys(raw)) {
    if (!CONFIG_FIELDS.has(field)) throw new ConfigError(`config has unknown field "${field}"`);
  }
  for (const field of REQUIRED_CONFIG_FIELDS) {
    if (!(field in raw)) throw new ConfigError(`config.${field} is required`);
  }

  if (typeof raw.upstream !== 'string' || raw.upstream.trim() === '') {
    throw new ConfigError('config.upstream must be a non-empty URL string');
  }
  let upstreamUrl;
  try {
    upstreamUrl = new URL(raw.upstream.trim());
  } catch {
    throw new ConfigError('config.upstream must be a valid absolute URL');
  }
  if (upstreamUrl.protocol !== 'https:' && upstreamUrl.protocol !== 'http:') {
    throw new ConfigError('config.upstream must use http or https');
  }
  if (upstreamUrl.username || upstreamUrl.password) {
    throw new ConfigError('config.upstream must not embed credentials');
  }
  if (upstreamUrl.pathname !== '/' || upstreamUrl.search || upstreamUrl.hash) {
    throw new ConfigError('config.upstream must be an origin without path, query or fragment');
  }
  if (upstreamUrl.protocol === 'http:' && !LOOPBACK_HOSTNAMES.has(upstreamUrl.hostname.toLowerCase())) {
    throw new ConfigError('config.upstream must use HTTPS unless it is a loopback host');
  }

  if (!isNonNegativeSafeInt(raw.port) || raw.port > 65535) {
    throw new ConfigError('config.port must be an integer between 0 and 65535');
  }

  const normalized = {
    upstream: upstreamUrl.origin,
    upstreamUrl,
    port: raw.port,
    healthCheckIntervalMs: CONFIG_DEFAULTS.healthCheckIntervalMs,
    maxAttempts: CONFIG_DEFAULTS.maxAttempts,
    requestBodyLimitBytes: CONFIG_DEFAULTS.requestBodyLimitBytes,
    connectTimeoutMs: CONFIG_DEFAULTS.connectTimeoutMs,
    responseHeaderTimeoutMs: CONFIG_DEFAULTS.responseHeaderTimeoutMs,
    idleTimeoutMs: CONFIG_DEFAULTS.idleTimeoutMs,
    cooldownBaseMs: CONFIG_DEFAULTS.cooldownBaseMs,
    cooldownMaxMs: CONFIG_DEFAULTS.cooldownMaxMs,
    modelPrices: [],
    priceByModel: new Map(),
    keys: [],
  };

  const intField = (field, min, max) => {
    const value = field in raw ? raw[field] : CONFIG_DEFAULTS[field];
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new ConfigError(`config.${field} must be an integer between ${min} and ${max}`);
    }
    normalized[field] = value;
  };
  intField('healthCheckIntervalMs', 0, 2 ** 31 - 1);
  intField('maxAttempts', 1, 100);
  intField('requestBodyLimitBytes', 1, 2 ** 31 - 1);
  intField('connectTimeoutMs', 1, 2 ** 31 - 1);
  intField('responseHeaderTimeoutMs', 1, 2 ** 31 - 1);
  intField('idleTimeoutMs', 1, 2 ** 31 - 1);

  const cooldownBase = raw.cooldownBaseMs === undefined ? CONFIG_DEFAULTS.cooldownBaseMs : raw.cooldownBaseMs;
  const cooldownMax = raw.cooldownMaxMs === undefined ? CONFIG_DEFAULTS.cooldownMaxMs : raw.cooldownMaxMs;
  if (!Number.isSafeInteger(cooldownBase) || cooldownBase < 1) {
    throw new ConfigError('config.cooldownBaseMs must be a positive integer');
  }
  if (!Number.isSafeInteger(cooldownMax) || cooldownMax < cooldownBase) {
    throw new ConfigError('config.cooldownMaxMs must be an integer greater than or equal to cooldownBaseMs');
  }
  normalized.cooldownBaseMs = cooldownBase;
  normalized.cooldownMaxMs = cooldownMax;

  const rawPrices = raw.modelPrices === undefined ? [] : raw.modelPrices;
  if (!Array.isArray(rawPrices)) throw new ConfigError('config.modelPrices must be an array');
  for (const [index, entry] of rawPrices.entries()) {
    if (!isPlainObject(entry)) throw new ConfigError(`config.modelPrices[${index}] must be an object`);
    for (const field of Object.keys(entry)) {
      if (!PRICE_FIELDS.has(field)) {
        throw new ConfigError(`config.modelPrices[${index}] has unknown field "${field}"`);
      }
    }
    if (typeof entry.model !== 'string' || entry.model.trim() === '') {
      throw new ConfigError(`config.modelPrices[${index}].model must be a non-empty string`);
    }
    for (const field of ['inputCnyPerMillion', 'outputCnyPerMillion']) {
      if (typeof entry[field] !== 'number' || !Number.isFinite(entry[field]) || entry[field] < 0) {
        throw new ConfigError(`config.modelPrices[${index}].${field} must be a non-negative number`);
      }
    }
    const model = entry.model.trim();
    if (normalized.priceByModel.has(model)) {
      throw new ConfigError('config.modelPrices contains duplicate model entries');
    }
    // cachedInputCnyPerMillion is optional; when absent, cache-hit prompt tokens
    // are billed at the normal input price so old configs keep working.
    let cachedInputCnyPerMillion = entry.inputCnyPerMillion;
    if (entry.cachedInputCnyPerMillion !== undefined) {
      if (
        typeof entry.cachedInputCnyPerMillion !== 'number' ||
        !Number.isFinite(entry.cachedInputCnyPerMillion) ||
        entry.cachedInputCnyPerMillion < 0
      ) {
        throw new ConfigError(
          `config.modelPrices[${index}].cachedInputCnyPerMillion must be a non-negative number`,
        );
      }
      cachedInputCnyPerMillion = entry.cachedInputCnyPerMillion;
    }
    // Optional input-length tiers (docs/contracts/model-pricing-tiers.md §2).
    // Kept as a null sentinel so "absent" stays distinguishable from "empty".
    let tiers = null;
    if (entry.tiers !== undefined) {
      const label = `config.modelPrices[${index}].tiers`;
      if (!Array.isArray(entry.tiers)) throw new ConfigError(`${label} must be an array`);
      if (entry.tiers.length < 1 || entry.tiers.length > MAX_PRICE_TIERS) {
        throw new ConfigError(`${label} must contain between 1 and ${MAX_PRICE_TIERS} tiers`);
      }
      tiers = [];
      let previousMax = null;
      for (const [tierIndex, rawTier] of entry.tiers.entries()) {
        const tierLabel = `${label}[${tierIndex}]`;
        if (!isPlainObject(rawTier)) throw new ConfigError(`${tierLabel} must be an object`);
        for (const field of Object.keys(rawTier)) {
          if (!TIER_FIELDS.has(field)) throw new ConfigError(`${tierLabel} has unknown field "${field}"`);
        }
        const maxPromptTokens = rawTier.maxPromptTokens;
        if (!Number.isSafeInteger(maxPromptTokens) || maxPromptTokens <= 0) {
          throw new ConfigError(`${tierLabel}.maxPromptTokens must be a positive safe integer`);
        }
        if (previousMax !== null && maxPromptTokens <= previousMax) {
          throw new ConfigError(`${label}.maxPromptTokens values must be strictly increasing`);
        }
        previousMax = maxPromptTokens;
        for (const field of ['inputCnyPerMillion', 'outputCnyPerMillion', 'cachedInputCnyPerMillion']) {
          if (
            typeof rawTier[field] !== 'number' ||
            !Number.isFinite(rawTier[field]) ||
            rawTier[field] < 0
          ) {
            throw new ConfigError(`${tierLabel}.${field} must be a non-negative number`);
          }
        }
        tiers.push({
          maxPromptTokens,
          inputCnyPerMillion: rawTier.inputCnyPerMillion,
          outputCnyPerMillion: rawTier.outputCnyPerMillion,
          cachedInputCnyPerMillion: rawTier.cachedInputCnyPerMillion,
        });
      }
    }
    const price = {
      model,
      inputCnyPerMillion: entry.inputCnyPerMillion,
      outputCnyPerMillion: entry.outputCnyPerMillion,
      cachedInputCnyPerMillion,
    };
    // Optional time-of-day pricing. The configured input/output/cached values
    // above are the price outside the configured off-peak window (for the
    // 2026-11-19 DeepSeek baseline that is the busy 08:00-22:00 price).
    if (entry.offPeak !== undefined) {
      const rawOffPeak = entry.offPeak;
      const label = `config.modelPrices[${index}].offPeak`;
      if (!isPlainObject(rawOffPeak)) throw new ConfigError(`${label} must be an object`);
      for (const field of Object.keys(rawOffPeak)) {
        if (!OFF_PEAK_FIELDS.has(field)) throw new ConfigError(`${label} has unknown field "${field}"`);
      }
      for (const field of ['startHour', 'endHour']) {
        if (!Number.isInteger(rawOffPeak[field]) || rawOffPeak[field] < 0 || rawOffPeak[field] > 23) {
          throw new ConfigError(`${label}.${field} must be an integer between 0 and 23`);
        }
      }
      if (rawOffPeak.startHour === rawOffPeak.endHour) {
        throw new ConfigError(`${label}.startHour and ${label}.endHour must define a non-empty window`);
      }
      for (const field of ['inputCnyPerMillion', 'outputCnyPerMillion', 'cachedInputCnyPerMillion']) {
        if (
          typeof rawOffPeak[field] !== 'number' ||
          !Number.isFinite(rawOffPeak[field]) ||
          rawOffPeak[field] < 0
        ) {
          throw new ConfigError(`${label}.${field} must be a non-negative number`);
        }
      }
      let timeZone = DEFAULT_PRICING_TIME_ZONE;
      if (rawOffPeak.timeZone !== undefined) {
        if (typeof rawOffPeak.timeZone !== 'string' || rawOffPeak.timeZone.trim() === '') {
          throw new ConfigError(`${label}.timeZone must be a non-empty IANA time zone name`);
        }
        timeZone = rawOffPeak.timeZone.trim();
        try {
          new Intl.DateTimeFormat('en-US', { timeZone });
        } catch {
          throw new ConfigError(`${label}.timeZone is not a supported IANA time zone`);
        }
      }
      price.offPeak = {
        startHour: rawOffPeak.startHour,
        endHour: rawOffPeak.endHour,
        timeZone,
        inputCnyPerMillion: rawOffPeak.inputCnyPerMillion,
        outputCnyPerMillion: rawOffPeak.outputCnyPerMillion,
        cachedInputCnyPerMillion: rawOffPeak.cachedInputCnyPerMillion,
      };
    }
    // v1 keeps tiers and off-peak pricing mutually exclusive: the price baseline
    // has no joint "tier x time-of-day" rates, so inventing off-peak tier prices
    // is forbidden (docs/contracts/model-pricing-tiers.md §2).
    if (price.offPeak !== undefined && tiers !== null) {
      throw new ConfigError(
        `config.modelPrices[${index}] cannot combine tiers with offPeak (v1 keeps them mutually exclusive)`,
      );
    }
    if (tiers !== null) price.tiers = tiers;
    normalized.modelPrices.push(price);
    normalized.priceByModel.set(model, price);
  }

  // Deleting the last account (contract account-management §4.7) leaves a valid
  // but empty pool: the gateway must still start, answer the dashboard with no
  // accounts and keep returning the existing "no available key" error until an
  // account is added again. An empty array is therefore legal; a missing field or
  // a non-array value is still a fatal configuration error.
  if (!Array.isArray(raw.keys)) {
    throw new ConfigError('config.keys must be an array');
  }
  const ids = new Set();
  const names = new Set();
  for (const [index, entry] of raw.keys.entries()) {
    if (!isPlainObject(entry)) throw new ConfigError(`config.keys[${index}] must be an object`);
    for (const field of Object.keys(entry)) {
      if (!KEY_FIELDS.has(field)) throw new ConfigError(`config.keys[${index}] has unknown field "${field}"`);
    }
    for (const field of ['id', 'name', 'key', 'enabled']) {
      if (!(field in entry)) throw new ConfigError(`config.keys[${index}].${field} is required`);
    }
    if (typeof entry.id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(entry.id)) {
      throw new ConfigError(`config.keys[${index}].id must be a lowercase slug`);
    }
    if (ids.has(entry.id)) throw new ConfigError('config.keys contains duplicate id values');
    ids.add(entry.id);
    if (typeof entry.name !== 'string' || entry.name.trim() === '') {
      throw new ConfigError(`config.keys[${index}].name must be a non-empty string`);
    }
    const name = entry.name.trim();
    if (names.has(name)) throw new ConfigError('config.keys contains duplicate name values');
    names.add(name);
    if (typeof entry.key !== 'string' || entry.key.length === 0) {
      throw new ConfigError(`config.keys[${index}].key must be a non-empty string`);
    }
    if (typeof entry.enabled !== 'boolean') {
      throw new ConfigError(`config.keys[${index}].enabled must be a boolean`);
    }
    // Archiving is optional in the config: existing keys.json files without an
    // `archived` field keep working and are treated as active accounts.
    let archived = false;
    if (entry.archived !== undefined) {
      if (typeof entry.archived !== 'boolean') {
        throw new ConfigError(`config.keys[${index}].archived must be a boolean`);
      }
      archived = entry.archived;
    }
    let archiveReason = null;
    let archivedAt = null;
    if (archived) {
      if (entry.archiveReason !== ACCOUNT_ARCHIVE_REASON) {
        throw new ConfigError(
          `config.keys[${index}].archiveReason must be "${ACCOUNT_ARCHIVE_REASON}" when archived is true`,
        );
      }
      if (typeof entry.archivedAt !== 'string' || !Number.isFinite(Date.parse(entry.archivedAt))) {
        throw new ConfigError(`config.keys[${index}].archivedAt must be a valid ISO timestamp when archived is true`);
      }
      archiveReason = ACCOUNT_ARCHIVE_REASON;
      archivedAt = new Date(Date.parse(entry.archivedAt)).toISOString();
    } else {
      if (entry.archiveReason !== undefined && entry.archiveReason !== null) {
        throw new ConfigError(`config.keys[${index}].archiveReason must be null when the account is not archived`);
      }
      if (entry.archivedAt !== undefined && entry.archivedAt !== null) {
        throw new ConfigError(`config.keys[${index}].archivedAt must be null when the account is not archived`);
      }
    }
    normalized.keys.push({
      id: entry.id,
      name,
      key: entry.key,
      keySuffix: keySuffixFor(entry.key),
      enabled: entry.enabled,
      archived,
      archiveReason,
      archivedAt,
    });
  }

  // Keep the parsed raw config for later persistent writes (non-enumerable so it
  // never changes the public shape of a normalized config object).
  Object.defineProperty(normalized, 'rawConfig', {
    value: raw,
    enumerable: false,
    configurable: true,
    writable: true,
  });

  return normalized;
}

export function resolveConfigPath() {
  const fromEnv = process.env.KEYPOOL_CONFIG;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    return path.resolve(process.cwd(), fromEnv.trim());
  }
  return path.join(path.dirname(SELF_PATH), DEFAULT_CONFIG_NAME);
}

export function loadConfig(configPath) {
  let text;
  try {
    text = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new ConfigError(`config file not found: ${configPath}`);
    }
    throw new ConfigError(`config file is not readable: ${configPath} (${(err && err.code) || 'error'})`);
  }
  if (text.charCodeAt(0) === 0xfeff) {
    throw new ConfigError('config file must be UTF-8 without BOM');
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`config file is not valid JSON: ${configPath}`);
  }
  return validateConfig(raw);
}

// ---------------------------------------------------------------------------
// Usage parsing / costing / dates / CORS
// ---------------------------------------------------------------------------

/**
 * Normalize an upstream OpenAI-style usage object.
 * cache tokens are reported separately but are already included in prompt tokens,
 * so they are never added to the total again.
 */
export function normalizeUsage(rawUsage) {
  if (!isPlainObject(rawUsage)) return null;
  const promptTokens = safeNonNegativeInt(rawUsage.prompt_tokens ?? rawUsage.input_tokens);
  const completionTokens = safeNonNegativeInt(rawUsage.completion_tokens ?? rawUsage.output_tokens);
  const details = isPlainObject(rawUsage.prompt_tokens_details) ? rawUsage.prompt_tokens_details : {};
  let cacheTokens = safeNonNegativeInt(
    details.cached_tokens ??
      rawUsage.cached_tokens ??
      rawUsage.cache_tokens ??
      rawUsage.cache_read_input_tokens ??
      rawUsage.prompt_cache_hit_tokens ??
      0,
  );
  if (cacheTokens > promptTokens) cacheTokens = promptTokens;
  let totalTokens = safeNonNegativeInt(rawUsage.total_tokens);
  if (totalTokens < promptTokens + completionTokens) totalTokens = promptTokens + completionTokens;
  return { promptTokens, completionTokens, cacheTokens, totalTokens };
}

const localHourFormatters = new Map();

/**
 * Local wall-clock hour (0-23) of `tsMs` in an IANA time zone. The pricing
 * baseline for the upstream platform is published in Asia/Shanghai time, so
 * the busy/off-peak switch must not depend on the machine's own time zone.
 */
export function pricingLocalHour(tsMs, timeZone = DEFAULT_PRICING_TIME_ZONE) {
  let formatter = localHourFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    });
    localHourFormatters.set(timeZone, formatter);
  }
  const ms = typeof tsMs === 'number' && Number.isFinite(tsMs) ? tsMs : Date.now();
  return Number(formatter.format(new Date(ms)));
}

/** True when `tsMs` falls inside the model's configured off-peak window. */
export function isOffPeakAt(price, tsMs) {
  if (!price || !price.offPeak) return false;
  const { startHour, endHour, timeZone } = price.offPeak;
  const hour = pricingLocalHour(tsMs, timeZone);
  // A window such as 22 -> 8 wraps over midnight; a window such as 8 -> 22
  // stays inside one day. startHour === endHour is rejected by config validation.
  return startHour < endHour
    ? hour >= startHour && hour < endHour
    : hour >= startHour || hour < endHour;
}

/**
 * Effective per-million rates for one usage record at `tsMs`. Base prices are
 * used outside the off-peak window; inside it the configured `offPeak` prices
 * replace all three rates. Absent `offPeak` keeps the previous flat pricing.
 */
export function priceRatesAt(price, tsMs) {
  if (!price) return null;
  const base = {
    inputCnyPerMillion: price.inputCnyPerMillion,
    outputCnyPerMillion: price.outputCnyPerMillion,
    cachedInputCnyPerMillion:
      typeof price.cachedInputCnyPerMillion === 'number' &&
      Number.isFinite(price.cachedInputCnyPerMillion) &&
      price.cachedInputCnyPerMillion >= 0
        ? price.cachedInputCnyPerMillion
        : price.inputCnyPerMillion,
  };
  if (!isOffPeakAt(price, tsMs)) return base;
  return {
    inputCnyPerMillion: price.offPeak.inputCnyPerMillion,
    outputCnyPerMillion: price.offPeak.outputCnyPerMillion,
    cachedInputCnyPerMillion: price.offPeak.cachedInputCnyPerMillion,
  };
}

/**
 * Rates for the first configured tier whose `maxPromptTokens` covers this
 * record's full prompt-token count, or null when the model has no tiers or the
 * count exceeds every tier (callers then fall back to the base rates).
 *
 * `promptTokens` is the complete input count including cache hits: the tier is
 * chosen by the whole request input, never by (prompt - cache)
 * (docs/contracts/model-pricing-tiers.md §3.3). `completionTokens` never takes
 * part in tier selection (§3.4), and the chosen tier prices the whole record
 * without progressive bands (§3.5).
 */
export function tierRatesForPromptTokens(price, promptTokens) {
  if (!price || !Array.isArray(price.tiers)) return null;
  const prompt = safeNonNegativeInt(promptTokens);
  for (const tier of price.tiers) {
    if (prompt <= tier.maxPromptTokens) {
      return {
        inputCnyPerMillion: tier.inputCnyPerMillion,
        outputCnyPerMillion: tier.outputCnyPerMillion,
        cachedInputCnyPerMillion: tier.cachedInputCnyPerMillion,
      };
    }
  }
  return null;
}

/**
 * Cost in CNY for one usage record under one model price at time `tsMs`.
 *
 * This is the single pricing point for every consumer (live records, ledger
 * replay, the calibration timeline, the heatmap and spending buckets). When the
 * model configures input-length `tiers`, the tier covering this record's whole
 * prompt-token count prices the entire record; otherwise the existing
 * busy/off-peak rules apply unchanged.
 *
 * Cache-hit prompt tokens are already counted inside promptTokens, so the
 * normal input portion is (promptTokens - cacheTokens) and the cached portion
 * is billed at cachedInputCnyPerMillion (falling back to the normal input
 * price when the config omits it). The optional fourth argument keeps the old
 * three-argument signature working; the optional fifth argument selects the
 * busy/off-peak rates by the record timestamp (defaulting to now).
 */
export function computeCostCny(promptTokens, completionTokens, price, cacheTokens = 0, tsMs = Date.now()) {
  if (!price) return null;
  const inputTokens = safeNonNegativeInt(promptTokens);
  const outputTokens = safeNonNegativeInt(completionTokens);
  let cachedTokens = safeNonNegativeInt(cacheTokens);
  if (cachedTokens > inputTokens) cachedTokens = inputTokens;
  const rates = tierRatesForPromptTokens(price, inputTokens) ?? priceRatesAt(price, tsMs);
  if (!rates) return null;
  return (
    ((inputTokens - cachedTokens) * rates.inputCnyPerMillion +
      cachedTokens * rates.cachedInputCnyPerMillion +
      outputTokens * rates.outputCnyPerMillion) /
    1e6
  );
}

/** True for a well-formed loopback Origin header. */
export function isLoopbackOrigin(origin) {
  if (typeof origin !== 'string' || origin.length === 0) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.pathname !== '/' || url.search || url.hash) return false;
  return LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase());
}

/**
 * Origin of the DSH Electron desktop renderer (`dsh-app://app`). This origin is
 * trusted for exactly three things: the read-only dashboard snapshot
 * (`isDesktopReadOnlyDashboardRequest`), the narrow, explicitly enumerated
 * persistent account-management routes (`isDesktopAccountManagementRequest`),
 * and the single persisted view-preference route with its declared
 * `GET`/`PUT`/`OPTIONS` methods (`isDesktopViewPreferencesRequest`). Every other
 * path, method and origin stays on the loopback/CSRF boundary defined by the
 * contracts.
 */
const DSH_DESKTOP_ORIGIN = 'dsh-app://app';
const READ_ONLY_DASHBOARD_PATH = '/api/admin/dashboard';
const READ_ONLY_DASHBOARD_METHODS = new Set(['GET', 'OPTIONS']);

/**
 * Dashboard origin trust boundary: an Origin may read the dashboard when it is
 * either a loopback HTTP(S) origin (unchanged browser behaviour) or exactly the
 * DSH desktop app origin. Nothing else about `isLoopbackOrigin` is relaxed; the
 * desktop origin additionally reaches the account-management routes through
 * `isDesktopAccountManagementRequest` and the view-preference route through
 * `isDesktopViewPreferencesRequest`, each matching only its declared
 * paths/methods.
 */
export function isDashboardReadableOrigin(origin) {
  return origin === DSH_DESKTOP_ORIGIN || isLoopbackOrigin(origin);
}

/**
 * True only for `dsh-app://app` requests that can never mutate state: GET or
 * OPTIONS on the dashboard path (any harmless query). Every other path or
 * method — status, admin writes, proxy traffic — is outside the boundary.
 */
export function isDesktopReadOnlyDashboardRequest(method, pathname, origin) {
  if (origin !== DSH_DESKTOP_ORIGIN) return false;
  if (typeof method !== 'string' || !READ_ONLY_DASHBOARD_METHODS.has(method.toUpperCase())) return false;
  return pathname === READ_ONLY_DASHBOARD_PATH;
}

/**
 * Resolve the persistent account-management routes. Matching only looks at the
 * pathname; the caller decides whether the method is declared for that route so
 * a wrong method can still answer 405 with an `Allow` header.
 */
export function matchAccountManagementRoute(pathname) {
  if (typeof pathname !== 'string') return null;
  if (pathname === '/api/admin/accounts') {
    return { kind: 'create', methods: ACCOUNT_ROUTE_METHODS.create, allow: ACCOUNT_ROUTE_ALLOW.create };
  }
  if (pathname === '/api/admin/accounts/order') {
    return { kind: 'order', methods: ACCOUNT_ROUTE_METHODS.order, allow: ACCOUNT_ROUTE_ALLOW.order };
  }
  // Exact archived ordering route. It MUST be matched before the generic
  // `/api/admin/accounts/:id` pattern below, otherwise "archived-order" would be
  // read as an account id (contract §4.8, route precedence).
  if (pathname === '/api/admin/accounts/archived-order') {
    return {
      kind: 'archivedOrder',
      methods: ACCOUNT_ROUTE_METHODS.archivedOrder,
      allow: ACCOUNT_ROUTE_ALLOW.archivedOrder,
    };
  }
  const restoreMatch = /^\/api\/admin\/accounts\/([^/]+)\/restore$/.exec(pathname);
  if (restoreMatch) {
    return {
      kind: 'restore',
      encodedId: restoreMatch[1],
      methods: ACCOUNT_ROUTE_METHODS.restore,
      allow: ACCOUNT_ROUTE_ALLOW.restore,
    };
  }
  const archiveMatch = /^\/api\/admin\/accounts\/([^/]+)\/archive$/.exec(pathname);
  if (archiveMatch) {
    return {
      kind: 'archive',
      encodedId: archiveMatch[1],
      methods: ACCOUNT_ROUTE_METHODS.archive,
      allow: ACCOUNT_ROUTE_ALLOW.archive,
    };
  }
  const patchMatch = /^\/api\/admin\/accounts\/([^/]+)$/.exec(pathname);
  if (patchMatch) {
    return {
      kind: 'patch',
      encodedId: patchMatch[1],
      methods: ACCOUNT_ROUTE_METHODS.patch,
      allow: ACCOUNT_ROUTE_ALLOW.patch,
    };
  }
  return null;
}

/**
 * Narrow desktop-origin exception for this round: `dsh-app://app` may only call
 * the exact account-management route/method pairs declared by the contract (and
 * their preflights). Every other desktop-origin request stays forbidden.
 */
export function isDesktopAccountManagementRequest(method, pathname, origin) {
  if (origin !== DSH_DESKTOP_ORIGIN) return false;
  if (typeof method !== 'string') return false;
  const route = matchAccountManagementRoute(pathname);
  if (!route) return false;
  return route.methods.includes(method.toUpperCase());
}

/**
 * Desktop-origin exception for the persisted view preferences: exactly one
 * path, and only the methods that route declares (`GET`, `PUT`, `OPTIONS`).
 * The DSH Electron renderer really runs as `dsh-app://app`, so without this the
 * preference read/write would never reach the handler there — restoring and
 * saving would silently stop working in the desktop app while working in a
 * browser tab. Nothing else is widened: `/admin/status`, the legacy
 * `/admin/keys/*` routes, proxy paths and look-alike origins stay forbidden,
 * and the write still requires `X-KeyPool-Admin: 1`, a JSON body and the strict
 * whitelist inside the handler.
 */
export function isDesktopViewPreferencesRequest(method, pathname, origin) {
  if (origin !== DSH_DESKTOP_ORIGIN) return false;
  if (typeof method !== 'string' || typeof pathname !== 'string') return false;
  if (pathname !== VIEW_PREFERENCES_PATH) return false;
  const verb = method.toUpperCase();
  return verb === 'GET' || verb === 'PUT' || verb === 'OPTIONS';
}

const LOOPBACK_HOST_HEADER_REGEX = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/**
 * Validate a client Host header without trusting URL parsing. Only exact
 * loopback hostnames (optionally with a numeric port) are accepted, so
 * DNS-rebinding style names such as `127.0.0.1.evil.example` are rejected.
 */
export function isLoopbackHostHeader(host) {
  if (typeof host !== 'string') return false;
  return LOOPBACK_HOST_HEADER_REGEX.test(host.trim());
}

// ---------------------------------------------------------------------------
// View preferences (docs/contracts/view-preferences.md)
// ---------------------------------------------------------------------------

/**
 * The pristine view state: today, single-color bars, every account. Used both
 * as the first-run answer and as the fallback for a missing, corrupt, older or
 * newer stored document, so an unusable file can never break the page.
 */
export function defaultViewPreferencesView() {
  return {
    spendingRange: 'today',
    spendingByModel: false,
    spendingAccountId: null,
    heatmapAccountId: null,
    spendingMetric: 'cost',
  };
}

/** A stored account scope: `null` means "all accounts", otherwise a gateway slug. */
function isViewPreferenceAccountId(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length === 0 || value.length > VIEW_PREFERENCES_ACCOUNT_ID_MAX) return false;
  return VIEW_PREFERENCES_ACCOUNT_ID_REGEX.test(value);
}

/**
 * Strict document validator for one stored or written preference document.
 * The result is a fresh object carrying only the five whitelisted fields, so a
 * `__proto__`/`constructor` key or an unexpected field can never be adopted,
 * merged or later echoed back. Returns `null` for anything the contract does
 * not describe exactly (wrong version, missing/extra field, wrong type, an
 * unknown range, an unknown metric, a non-slug account id). The one deliberate
 * leniency is `spendingMetric`: a document written before v1.1 (or by an older
 * plugin) simply lacks it and is read as `cost`; the rebuilt document always
 * carries the full five-field shape, so the next write starts persisting it.
 */
export function validateViewPreferencesDocument(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== VIEW_PREFERENCES_VERSION) return null;
  if (!isPlainObject(raw.view)) return null;
  for (const key of Object.keys(raw.view)) {
    if (!VIEW_PREFERENCES_FIELDS.includes(key)) return null;
  }
  const { spendingRange, spendingByModel, spendingAccountId, heatmapAccountId } = raw.view;
  const spendingMetric = raw.view.spendingMetric === undefined ? 'cost' : raw.view.spendingMetric;
  if (!VIEW_PREFERENCES_RANGES.includes(spendingRange)) return null;
  if (typeof spendingByModel !== 'boolean') return null;
  if (!isViewPreferenceAccountId(spendingAccountId)) return null;
  if (!isViewPreferenceAccountId(heatmapAccountId)) return null;
  if (!VIEW_PREFERENCES_METRICS.includes(spendingMetric)) return null;
  return {
    version: VIEW_PREFERENCES_VERSION,
    view: { spendingRange, spendingByModel, spendingAccountId, heatmapAccountId, spendingMetric },
  };
}

/**
 * Read one stored document from disk. Every failure mode — absent file, an
 * unreadable path, invalid JSON, an unsupported version — answers `null`; the
 * caller then serves defaults without touching the file.
 */
export function readViewPreferencesDocument(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  if (typeof text !== 'string' || text.charCodeAt(0) === 0xfeff) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  return validateViewPreferencesDocument(raw);
}

/** Preference file path: always beside the config file, never inside it. */
export function resolveViewPreferencesPath(configPath) {
  return path.join(path.dirname(configPath), VIEW_PREFERENCES_FILE_NAME);
}

let shanghaiFormatter;
/** YYYY-MM-DD for the Asia/Shanghai natural day containing `ms`. */
export function shanghaiDateKey(ms = Date.now()) {
  try {
    shanghaiFormatter ??= new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = shanghaiFormatter.formatToParts(new Date(ms));
    const get = (type) => parts.find((part) => part.type === type)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
}

// ---------------------------------------------------------------------------
// Annual usage heatmap (docs/contracts/usage-heatmap.md)
// ---------------------------------------------------------------------------

export const USAGE_HEATMAP_TIME_ZONE = 'Asia/Shanghai';
/** GitHub-style grid: 53 Sunday-first weeks = 371 day cells. */
export const USAGE_HEATMAP_WEEKS = 53;
const MS_PER_UTC_DAY = 86400000;
const UTC_DATE_KEY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse a strict `YYYY-MM-DD` calendar key as a UTC-midnight timestamp, or null
 * when the key is malformed or names a non-existent day (e.g. 2026-02-30).
 * Heatmap date arithmetic is done on these UTC timestamps on purpose: the grid
 * must not shift with the host time zone or daylight-saving transitions.
 */
export function parseUtcDateKey(dateKey) {
  if (typeof dateKey !== 'string') return null;
  const match = UTC_DATE_KEY_REGEX.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) return null;
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return ms;
}

/** Format a millisecond timestamp as a `YYYY-MM-DD` UTC calendar key. */
export function formatUtcDateKey(ms) {
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Shift a strict `YYYY-MM-DD` key by whole calendar days in UTC, or null. */
export function shiftUtcDateKey(dateKey, deltaDays) {
  const ms = parseUtcDateKey(dateKey);
  if (ms === null || !Number.isSafeInteger(deltaDays)) return null;
  return formatUtcDateKey(ms + deltaDays * MS_PER_UTC_DAY);
}

/**
 * The dashboard heatmap window for the Shanghai natural day `endDateKey`.
 *
 * The week is Sunday-first: `startDate` is the Sunday 52 full weeks before the
 * Sunday of `endDate`'s week and `gridEndDate` is that week's Saturday, giving
 * exactly `USAGE_HEATMAP_WEEKS * 7` cells with `startDate <= endDate <= gridEndDate`.
 * Returns null only for an invalid `endDateKey` (a real gateway never passes one).
 */
export function usageHeatmapDateRange(endDateKey) {
  const endMs = parseUtcDateKey(endDateKey);
  if (endMs === null) return null;
  const dayOfWeek = new Date(endMs).getUTCDay(); // 0 = Sunday
  const gridEndMs = endMs + (6 - dayOfWeek) * MS_PER_UTC_DAY;
  const startMs = gridEndMs - (USAGE_HEATMAP_WEEKS * 7 - 1) * MS_PER_UTC_DAY;
  return {
    startDate: formatUtcDateKey(startMs),
    endDate: formatUtcDateKey(endMs),
    gridEndDate: formatUtcDateKey(gridEndMs),
  };
}

/**
 * Flatten per-account `KeyRuntime.daily` maps into the contract's `days[]` rows.
 *
 * `accounts` is any iterable of `{ accountId, daily }`, where `daily` is a Map
 * of `YYYY-MM-DD -> { requests, totalTokens, costCny, unpricedRequests,
 * byModel, modelCosts }` maintained by live recording and ledger replay (it is
 * never re-read from disk here). Only rows whose date falls inside
 * `[startDate, endDate]` are returned, so future dates and out-of-window history
 * are excluded; rows are sorted by date then accountId and every
 * `(date, accountId)` pair appears at most once. A day with tokens 0 but
 * requests > 0 is a real record and is kept; `totalTokens` already includes
 * cache-hit prompt tokens, so nothing is added twice. `costCny`/
 * `unpricedRequests` are the exact aggregates `recordUsage` accumulated from the
 * same `computeCostCny` result that feeds the calibration timeline and the
 * spending chart, so this collector never prices a record a second time.
 *
 * `models` reuses the spending chart's bounded top-12 accumulator from that
 * single pricing pass (`{ model, costCny, unpricedRequests, tokens }`, known
 * cost descending then name ascending). Records that were not retained — more
 * than twelve distinct models, no readable model name, or a known price of zero
 * without unpriced requests — keep their money and tokens in the row totals, so
 * the client's "other" remainder (row total minus the listed models) stays
 * exact. An empty array therefore means "no per-model detail retained", never
 * "this day spent nothing".
 */
export function collectUsageHeatmapDays(accounts, startDate, endDate) {
  const startMs = parseUtcDateKey(startDate);
  const endMs = parseUtcDateKey(endDate);
  if (startMs === null || endMs === null || startMs > endMs) return [];
  const days = [];
  const seenAccountIds = new Set();
  for (const account of accounts || []) {
    if (!account || typeof account.accountId !== 'string' || account.accountId.length === 0) continue;
    // One row per account/date is the contract invariant; an already-seen id
    // must not be able to duplicate a date.
    if (seenAccountIds.has(account.accountId)) continue;
    seenAccountIds.add(account.accountId);
    const daily = account.daily;
    if (!daily || typeof daily[Symbol.iterator] !== 'function') continue;
    for (const [dateKey, day] of daily) {
      const dateMs = parseUtcDateKey(dateKey);
      if (dateMs === null || dateMs < startMs || dateMs > endMs) continue;
      if (!isPlainObject(day)) continue;
      days.push({
        date: formatUtcDateKey(dateMs),
        accountId: account.accountId,
        tokens: safeNonNegativeInt(day.totalTokens),
        requests: safeNonNegativeInt(day.requests),
        costCny:
          typeof day.costCny === 'number' && Number.isFinite(day.costCny) && day.costCny >= 0
            ? day.costCny
            : 0,
        unpricedRequests: safeNonNegativeInt(day.unpricedRequests),
        models: serializeSpendingModels(day.modelCosts),
      });
    }
  }
  days.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.accountId === b.accountId) return 0;
    return a.accountId < b.accountId ? -1 : 1;
  });
  return days;
}

// ---------------------------------------------------------------------------
// Spending chart (docs/contracts/usage-spending-chart.md)
// ---------------------------------------------------------------------------

export const USAGE_SPENDING_TIME_ZONE = 'Asia/Shanghai';
/** The dashboard spending window: 30 natural Shanghai days including today. */
export const USAGE_SPENDING_DAYS = 30;
/**
 * Maximum number of distinct billing models kept per daily/hourly bucket in
 * memory and in the dashboard payload. Every record that would exceed the cap
 * is still counted in the bucket's `modelOverflow` aggregate (cost, unpriced
 * count and record count), so the chart stays bounded without silently
 * dropping money. The client shows the best five models plus "other"; twelve
 * leaves ample room for that rule while keeping a 30-day payload small.
 */
export const USAGE_SPENDING_MODEL_LIMIT = 12;
/** Longest model identity retained for display; longer names are elided. */
export const USAGE_SPENDING_MODEL_NAME_MAX = 160;
/**
 * How far back `KeyRuntime.daily[*].modelCosts` is retained, in natural days.
 * Both the 30-day spending window and the annual heatmap tooltip read the same
 * per-day model accumulator, and the heatmap grid starts at most 52 full weeks
 * plus the `endDate` week before today (`USAGE_HEATMAP_WEEKS * 7 - 1` cells), so
 * a full grid plus one day of slack always covers every visible heatmap cell.
 * The map is therefore bounded by that calendar window, never by how much ledger
 * history was replayed.
 */
export const USAGE_MODEL_DETAIL_DAYS = USAGE_HEATMAP_WEEKS * 7 + 1;
/**
 * Future-dated hourly buckets are retained for this many days so a ledger
 * timestamp only slightly ahead of the gateway clock becomes today/yesterday
 * with its hours intact. The map stays bounded to `[yesterday,
 * today + FUTURE_DAYS]`; farther dates are flagged as truncated instead of
 * silently disappearing when they later enter the visible range.
 */
export const USAGE_SPENDING_FUTURE_DAYS = 7;

/**
 * Safe display identity for the actual billing model. The raw string is only
 * used for pricing lookup (by `KeyRuntime.recordUsage`); this helper never
 * participates in price decisions. Control characters are folded to spaces so
 * a malformed upstream `model` field cannot break the JSON contract or inject
 * visible line breaks into the legend/tooltip, and over-long names are elided
 * to keep the bounded model map small. `null` means "no usable identity": the
 * record's cost/unpriced count stays in the bucket overflow aggregate.
 */
export function normalizeSpendingModelName(model) {
  if (typeof model !== 'string') return null;
  const cleaned = model.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= USAGE_SPENDING_MODEL_NAME_MAX) return cleaned;
  return `${cleaned.slice(0, USAGE_SPENDING_MODEL_NAME_MAX - 1)}…`;
}

/** One bounded per-bucket model-cost accumulator. */
function createSpendingModelCosts() {
  return {
    models: new Map(),
    overflowCostCny: 0,
    overflowUnpricedRequests: 0,
    overflowRecords: 0,
  };
}

/**
 * Normalize the token total attached to one retained model entry: the record's
 * normalized `totalTokens` (cache-hit prompt tokens are already inside it, so
 * they are never added again). Missing/invalid values degrade to zero so a
 * legacy caller or a cost-only fixture keeps working.
 */
function safeModelTokens(tokens) {
  return safeNonNegativeInt(tokens);
}

/** Number of ledger records represented by one retained model entry. */
function modelEntryRecords(entry) {
  return entry && Number.isSafeInteger(entry.records) && entry.records > 0 ? entry.records : 1;
}

/**
 * Add one already-priced model aggregate to a bounded top-K accumulator. The
 * retained set is kept by known cost (descending, then model name ascending):
 * when the map is full, a new aggregate replaces the current lowest-cost entry
 * only if it is larger (or equal with a lexicographically smaller name).
 * Replaced entries move their whole cost, unpriced-request count and record count
 * into `overflow`, so no money is dropped and a high-spend model cannot silently
 * be buried by a cheaper one that arrived earlier. `overflow` intentionally keeps
 * no token field: the day/hour bucket total already includes those tokens, and the
 * client derives the unattributed token remainder by subtracting the retained
 * model rows from that total ("other"). `records` is the number of ledger records
 * represented by this aggregate (1 for a live record, the source entry's count
 * when merging hourly buckets). `tokens` is the total tokens of the same records;
 * it never participates in ranking or repricing.
 */
export function addSpendingModelCost(target, model, cost, unpriced, records = 1, tokens = 0) {
  if (!target || typeof target.models?.get !== 'function') return;
  const costCny = typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : 0;
  const unpricedRequests = safeNonNegativeInt(unpriced);
  const recordCount = Math.max(1, safeNonNegativeInt(records));
  if (costCny === 0 && unpricedRequests === 0) return;
  const modelTokens = safeModelTokens(tokens);
  const name = normalizeSpendingModelName(model);
  if (name === null) {
    target.overflowCostCny += costCny;
    target.overflowUnpricedRequests += unpricedRequests;
    target.overflowRecords += recordCount;
    return;
  }
  let entry = target.models.get(name);
  if (!entry) {
    if (target.models.size >= USAGE_SPENDING_MODEL_LIMIT) {
      let worstName = null;
      let worstEntry = null;
      for (const [candidateName, candidateEntry] of target.models) {
        if (worstEntry === null
          || candidateEntry.costCny < worstEntry.costCny
          || (candidateEntry.costCny === worstEntry.costCny && candidateName > worstName)) {
          worstEntry = candidateEntry;
          worstName = candidateName;
        }
      }
      const shouldRetain = worstEntry !== null
        && (costCny > worstEntry.costCny
          || (costCny === worstEntry.costCny && name < worstName));
      if (!shouldRetain) {
        target.overflowCostCny += costCny;
        target.overflowUnpricedRequests += unpricedRequests;
        target.overflowRecords += recordCount;
        return;
      }
      target.overflowCostCny += worstEntry.costCny;
      target.overflowUnpricedRequests += safeNonNegativeInt(worstEntry.unpricedRequests);
      target.overflowRecords += modelEntryRecords(worstEntry);
      target.models.delete(worstName);
    }
    entry = {
      costCny: 0,
      unpricedRequests: 0,
      records: 0,
      tokens: 0,
    };
    target.models.set(name, entry);
  }
  entry.costCny += costCny;
  entry.unpricedRequests += unpricedRequests;
  entry.records += recordCount;
  entry.tokens += modelTokens;
}

/**
 * Accumulate one live/replayed usage record into a bucket's bounded model-cost
 * map. `deltaCost`/`deltaUnpriced` are the exact values `recordUsage` derived
 * from the same single `computeCostCny` call (and the same price lookup) that
 * feed the calibration timeline, so this never re-prices anything. `tokens` is
 * the record's already-normalized total, not a second accounting.
 */
export function recordSpendingModelCost(target, model, deltaCost, deltaUnpriced, tokens = 0) {
  addSpendingModelCost(target, model, deltaCost, deltaUnpriced, 1, tokens);
}

/**
 * Serialize a bounded model-cost map into the contract's deterministic array:
 * known cost descending, then model name ascending. Zero-cost entries are kept
 * when they carry unpriced requests (a model whose price is unknown is never
 * silently treated as "no consumption"). Each row also carries the `tokens`
 * accumulated by the same records; cache-hit prompt tokens are already inside
 * the record total and are never added twice. Missing/legacy accumulators
 * produce an empty array rather than throwing.
 */
export function serializeSpendingModels(modelCosts) {
  if (!modelCosts || typeof modelCosts.models?.entries !== 'function') return [];
  const rows = [];
  for (const [model, entry] of modelCosts.models) {
    if (typeof model !== 'string' || model.length === 0 || !isPlainObject(entry)) continue;
    const costCny =
      typeof entry.costCny === 'number' && Number.isFinite(entry.costCny) && entry.costCny >= 0
        ? entry.costCny
        : 0;
    const unpricedRequests = safeNonNegativeInt(entry.unpricedRequests);
    if (costCny === 0 && unpricedRequests === 0) continue;
    rows.push({ model, costCny, unpricedRequests, tokens: safeModelTokens(entry.tokens) });
  }
  rows.sort((a, b) => {
    if (a.costCny !== b.costCny) return b.costCny - a.costCny;
    if (a.model === b.model) return 0;
    return a.model < b.model ? -1 : 1;
  });
  return rows;
}

/** Optional overflow aggregate for one bucket (zeros when nothing overflowed). */
function spendingModelOverflow(modelCosts) {
  const source = modelCosts && typeof modelCosts === 'object' ? modelCosts : null;
  return {
    costCny:
      source && typeof source.overflowCostCny === 'number' && Number.isFinite(source.overflowCostCny)
        && source.overflowCostCny >= 0
        ? source.overflowCostCny
        : 0,
    unpricedRequests: source ? safeNonNegativeInt(source.overflowUnpricedRequests) : 0,
    records: source ? safeNonNegativeInt(source.overflowRecords) : 0,
  };
}

/** Non-negative finite number helper used by the model-cost aggregation. */
function safeNonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * The dashboard spending window for the Shanghai natural day `endDateKey`:
 * `startDate` is 29 whole calendar days earlier, so `days[]` covers exactly
 * `USAGE_SPENDING_DAYS` natural days including today. The 7-day range is a
 * client-side sub-window of the same 30 days. Returns null only for an invalid
 * key (a real gateway never passes one).
 */
export function usageSpendingDateRange(endDateKey) {
  const endMs = parseUtcDateKey(endDateKey);
  if (endMs === null) return null;
  const startDate = shiftUtcDateKey(endDateKey, -(USAGE_SPENDING_DAYS - 1));
  if (startDate === null) return null;
  return { startDate, endDate: formatUtcDateKey(endMs) };
}

/**
 * Aggregate today's visible (hour <= currentHour) hourly buckets per account
 * into the exact daily spending row. This is the single source for today's
 * daily row instead of subtracting future hours from a separately capped daily
 * model map: per-hour top-K structures cannot be subtracted from the daily
 * top-K structure without identity mismatches (B1), but they can always be
 * re-aggregated with the same bounded top-K rule.
 *
 * The returned rows use the same contract shape as `collectUsageSpendingDays`,
 * including the bounded `models`/`modelOverflow` pair. An account with only
 * future-hour records yields no row, so a day with no elapsed data is omitted
 * rather than fabricating a zero. Zero-token requests are retained because
 * `requests > 0` keeps the row.
 */
export function collectUsageSpendingToday(accounts, dateKey, currentHour) {
  if (parseUtcDateKey(dateKey) === null || !Number.isSafeInteger(currentHour)
    || currentHour < 0 || currentHour > 23) return [];
  const rows = [];
  const seenAccountIds = new Set();
  for (const account of accounts || []) {
    if (!account || typeof account.accountId !== 'string' || account.accountId.length === 0) continue;
    if (seenAccountIds.has(account.accountId)) continue;
    seenAccountIds.add(account.accountId);
    const hourly = account.hourly;
    if (!hourly || typeof hourly.get !== 'function') continue;
    const buckets = hourly.get(dateKey);
    if (!buckets || typeof buckets[Symbol.iterator] !== 'function') continue;
    const aggregate = {
      requests: 0,
      totalTokens: 0,
      costCny: 0,
      unpricedRequests: 0,
      modelCosts: createSpendingModelCosts(),
    };
    let hasVisibleBucket = false;
    for (const [hour, bucket] of buckets) {
      if (!Number.isSafeInteger(hour) || hour < 0 || hour > currentHour) continue;
      if (!isPlainObject(bucket)) continue;
      hasVisibleBucket = true;
      aggregate.requests += safeNonNegativeInt(bucket.requests);
      aggregate.totalTokens += safeNonNegativeInt(bucket.totalTokens);
      aggregate.costCny += typeof bucket.costCny === 'number' && Number.isFinite(bucket.costCny) && bucket.costCny >= 0
        ? bucket.costCny
        : 0;
      aggregate.unpricedRequests += safeNonNegativeInt(bucket.unpricedRequests);
      if (bucket.modelCosts && bucket.modelCosts.models) {
        for (const [model, entry] of bucket.modelCosts.models) {
          addSpendingModelCost(
            aggregate.modelCosts,
            model,
            entry.costCny,
            entry.unpricedRequests,
            modelEntryRecords(entry),
            entry.tokens,
          );
        }
      }
      if (bucket.modelCosts) {
        aggregate.modelCosts.overflowCostCny += safeNonNegativeNumber(bucket.modelCosts.overflowCostCny);
        aggregate.modelCosts.overflowUnpricedRequests += safeNonNegativeInt(bucket.modelCosts.overflowUnpricedRequests);
        aggregate.modelCosts.overflowRecords += safeNonNegativeInt(bucket.modelCosts.overflowRecords);
      }
    }
    if (!hasVisibleBucket) continue;
    if (aggregate.requests <= 0 && aggregate.totalTokens <= 0 && aggregate.costCny <= 0
      && aggregate.unpricedRequests <= 0) continue;
    rows.push({
      date: dateKey,
      accountId: account.accountId,
      ...spendingBucketFields(aggregate),
    });
  }
  rows.sort((a, b) => (a.accountId === b.accountId ? 0 : a.accountId < b.accountId ? -1 : 1));
  return rows;
}

/**
 * The four contract value fields of one daily/hourly spending bucket. Costs
 * are accumulated by `recordUsage` from the very same `computeCostCny` result
 * that feeds the calibration timeline, so no second pricing path exists;
 * `unpricedRequests` counts token-bearing records without a configured price.
 */
function spendingBucketFields(bucket) {
  return {
    tokens: safeNonNegativeInt(bucket.totalTokens),
    requests: safeNonNegativeInt(bucket.requests),
    costCny:
      typeof bucket.costCny === 'number' && Number.isFinite(bucket.costCny) && bucket.costCny >= 0
        ? bucket.costCny
        : 0,
    unpricedRequests: safeNonNegativeInt(bucket.unpricedRequests),
    // Per-model known cost from the same pricing pass. `models` is capped by
    // `recordSpendingModelCost`; anything over the cap or without a readable
    // identity stays in `modelOverflow` so the client can show it under
    // "other" and never loses the money from the stack total.
    models: serializeSpendingModels(bucket.modelCosts),
    modelOverflow: spendingModelOverflow(bucket.modelCosts),
  };
}

/**
 * Flatten per-account `KeyRuntime.daily` maps into the spending contract's
 * `days[]` rows (30-day window). Same invariants as the heatmap collector:
 * only real records inside the window, one row per (date, accountId), sorted
 * by date then accountId, zero-token request days kept, archived history kept.
 */
export function collectUsageSpendingDays(accounts, startDate, endDate) {
  const startMs = parseUtcDateKey(startDate);
  const endMs = parseUtcDateKey(endDate);
  if (startMs === null || endMs === null || startMs > endMs) return [];
  const days = [];
  const seenAccountIds = new Set();
  for (const account of accounts || []) {
    if (!account || typeof account.accountId !== 'string' || account.accountId.length === 0) continue;
    if (seenAccountIds.has(account.accountId)) continue;
    seenAccountIds.add(account.accountId);
    const daily = account.daily;
    if (!daily || typeof daily[Symbol.iterator] !== 'function') continue;
    for (const [dateKey, day] of daily) {
      const dateMs = parseUtcDateKey(dateKey);
      if (dateMs === null || dateMs < startMs || dateMs > endMs) continue;
      if (!isPlainObject(day)) continue;
      days.push({ date: formatUtcDateKey(dateMs), accountId: account.accountId, ...spendingBucketFields(day) });
    }
  }
  days.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.accountId === b.accountId) return 0;
    return a.accountId < b.accountId ? -1 : 1;
  });
  return days;
}

/**
 * Flatten per-account `KeyRuntime.hourly` maps into the spending contract's
 * `hours[]` rows for one Shanghai date (today). Only hours with real records
 * are returned; elapsed hours without records are honest client-side zeros and
 * hours after `currentHour` are future buckets the client never fills.
 */
export function collectUsageSpendingHours(accounts, dateKey) {
  if (parseUtcDateKey(dateKey) === null) return [];
  const hours = [];
  const seenAccountIds = new Set();
  for (const account of accounts || []) {
    if (!account || typeof account.accountId !== 'string' || account.accountId.length === 0) continue;
    if (seenAccountIds.has(account.accountId)) continue;
    seenAccountIds.add(account.accountId);
    const hourly = account.hourly;
    if (!hourly || typeof hourly.get !== 'function') continue;
    const buckets = hourly.get(dateKey);
    if (!buckets || typeof buckets[Symbol.iterator] !== 'function') continue;
    for (const [hour, bucket] of buckets) {
      if (!Number.isSafeInteger(hour) || hour < 0 || hour > 23) continue;
      if (!isPlainObject(bucket)) continue;
      hours.push({ date: dateKey, hour, accountId: account.accountId, ...spendingBucketFields(bucket) });
    }
  }
  hours.sort((a, b) => {
    if (a.hour !== b.hour) return a.hour - b.hour;
    if (a.accountId === b.accountId) return 0;
    return a.accountId < b.accountId ? -1 : 1;
  });
  return hours;
}

// ---------------------------------------------------------------------------
// SSE usage parser
// ---------------------------------------------------------------------------

/**
 * Incremental Server-Sent Events parser extracting the last non-null `usage`
 * object (and last `model`) from `data:` payloads. It never mutates the bytes
 * being forwarded; callers feed a copy.
 */
export class SSEUsageParser {
  constructor() {
    this.decoder = new TextDecoder('utf-8');
    this.buffer = '';
    this.dataLines = [];
    this.usage = null;
    this.model = null;
    this.done = false;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.buffer += this.decoder.decode(chunk, { stream: true });
    this._drainLines();
  }

  end() {
    this.buffer += this.decoder.decode();
    if (this.buffer.length > 0) {
      let line = this.buffer;
      this.buffer = '';
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.length > 0) this._processLine(line);
    }
    // A clean upstream close may end with only a single \n or \r\n after the
    // last `data:` line (no trailing blank line). Always flush a pending event.
    this._dispatch();
    return { usage: this.usage, model: this.model, done: this.done };
  }

  _drainLines() {
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this._processLine(line);
    }
  }

  _processLine(line) {
    if (line === '') {
      this._dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.dataLines.push(value);
  }

  _dispatch() {
    if (this.dataLines.length === 0) return;
    const payload = this.dataLines.join('\n');
    this.dataLines = [];
    if (payload === '[DONE]') {
      this.done = true;
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    if (!isPlainObject(parsed)) return;
    if (typeof parsed.model === 'string') this.model = parsed.model;
    if (isPlainObject(parsed.usage)) this.usage = parsed.usage;
  }
}

function parseJsonUsageBuffer(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text) return { usage: null, model: null };
  try {
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) return { usage: null, model: null };
    return {
      usage: isPlainObject(parsed.usage) ? normalizeUsage(parsed.usage) : null,
      model: typeof parsed.model === 'string' ? parsed.model : null,
    };
  } catch {
    return { usage: null, model: null };
  }
}

// ---------------------------------------------------------------------------
// Logging & serialized ledger appends
// ---------------------------------------------------------------------------

// Size-based rotation for keypool.log only. The usage ledger is deliberately
// never rotated (docs/contracts/keypool.md §5, contracts read the ledger as one
// append-only file); archives are named after the rotation instant in UTC and a
// same-second collision gets a `-NNN` suffix.
const LOG_ROTATE_BYTES = 4 * 1024 * 1024;
const LOG_ARCHIVE_KEEP = 5;
const LOG_ARCHIVE_PATTERN = /^keypool-(\d{8}T\d{6}Z)(?:-(\d{3}))?\.log$/;

/** `keypool-YYYYMMDDTHHMMSSZ.log`, `-NNN` from sequence 1 on. UTC, safe charset. */
export function logArchiveName(timestampMs, sequence = 0) {
  const iso = new Date(timestampMs).toISOString();
  const stamp = `${iso.slice(0, 10).replace(/-/g, '')}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
  const suffix = sequence > 0 ? `-${String(sequence).padStart(3, '0')}` : '';
  return `keypool-${stamp}${suffix}.log`;
}

/** First unused archive name for that instant (base name, then -001, -002, …). */
export function nextLogArchiveName(timestampMs, existingNames = []) {
  const taken = new Set(existingNames);
  for (let sequence = 0; sequence < 1000; sequence += 1) {
    const candidate = logArchiveName(timestampMs, sequence);
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('log archive name space exhausted');
}

/**
 * Plan one rotation: the archive name for `timestampMs` plus the archives to
 * delete so that at most `keep` archives survive (the new one included, the live
 * log never counted). Pure: only names in, names out.
 */
export function planLogRotation({ files = [], keep = LOG_ARCHIVE_KEEP, timestampMs = Date.now() } = {}) {
  const archives = [];
  for (const name of files) {
    const match = LOG_ARCHIVE_PATTERN.exec(name);
    if (!match) continue;
    archives.push({ name, stamp: match[1], sequence: match[2] === undefined ? 0 : Number(match[2]) });
  }
  archives.sort((a, b) => (a.stamp === b.stamp ? a.sequence - b.sequence : a.stamp < b.stamp ? -1 : 1));
  const archiveName = nextLogArchiveName(timestampMs, files);
  const survivingExisting = Number.isInteger(keep) && keep > 0 ? Math.max(keep - 1, 0) : 0;
  const remove = archives.slice(0, Math.max(archives.length - survivingExisting, 0)).map((entry) => entry.name);
  return { archiveName, remove };
}

/**
 * Rename a fully written temporary file over a live file. Windows can briefly
 * report a sharing violation while another process (for example the best-effort
 * icacls refresh, a virus scanner or an editor) has the target open, so
 * transient errors are retried a few times before failing the write.
 *
 * `options.rename` lets tests inject the underlying rename call (defaults to
 * `fsp.rename`); production callers pass no options.
 */
export async function renameFileWithRetry(sourcePath, targetPath, options = {}) {
  const rename = typeof options.rename === 'function' ? options.rename : (from, to) => fsp.rename(from, to);
  const transientCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(sourcePath, targetPath);
      return;
    } catch (err) {
      if (attempt >= 4 || !transientCodes.has(err && err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

class Logger {
  /**
   * Serialized append log with best-effort size rotation.
   *
   * Every write goes through one promise chain, so the byte counter and the
   * rotation decision see the same order as the appends. Seams (`statFile`,
   * `listArchives`, `renameFile`, `unlinkFile`, `now`, `onWarn`) are injectable
   * for tests; production uses the real filesystem.
   */
  constructor(filePath, options = {}) {
    this.filePath = filePath;
    this.queue = Promise.resolve();
    this.failed = false;
    this.rotationEnabled = options.rotation !== false;
    this.maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : LOG_ROTATE_BYTES;
    this.keep = Number.isSafeInteger(options.keep) && options.keep >= 0 ? options.keep : LOG_ARCHIVE_KEEP;
    this.bytes = 0;
    this.now = options.now ?? (() => Date.now());
    this.statFile = options.statFile ?? ((target) => fs.statSync(target));
    this.listArchives = options.listArchives ?? ((dir) => fs.readdirSync(dir));
    this.renameFile = options.renameFile ?? renameFileWithRetry;
    this.unlinkFile = options.unlinkFile ?? ((target) => fsp.unlink(target));
    this.onWarn = options.onWarn ?? ((message) => {
      try {
        console.error(`[keypool] warning: ${message}`);
      } catch {
        /* ignore */
      }
    });
  }

  /**
   * Startup step: seed the byte counter from the existing log's size and rotate
   * once if the file is already past the threshold. Never throws.
   */
  initialize() {
    if (!this.rotationEnabled) return this.queue;
    try {
      const stats = this.statFile(this.filePath);
      const size = stats && Number.isFinite(stats.size) ? stats.size : 0;
      this.bytes = size > 0 ? size : 0;
    } catch {
      this.bytes = 0;
    }
    this.queue = this.queue.then(() => this._rotateIfNeeded());
    return this.queue;
  }

  _warn(message) {
    try {
      this.onWarn(message);
    } catch {
      /* warnings never break logging */
    }
  }

  _archiveNames(dir) {
    try {
      const entries = this.listArchives(dir);
      return Array.isArray(entries) ? entries.filter((name) => LOG_ARCHIVE_PATTERN.test(name)) : [];
    } catch {
      return [];
    }
  }

  /**
   * Rotate the live log once its size reached the threshold, then prune old
   * archives. Called inside the append queue; never throws and never stops the
   * caller from appending to the current file.
   */
  async _rotateIfNeeded() {
    if (!this.rotationEnabled || this.bytes < this.maxBytes) return;
    const dir = path.dirname(this.filePath);
    let plan;
    try {
      plan = planLogRotation({ files: this._archiveNames(dir), keep: this.keep, timestampMs: this.now() });
    } catch (err) {
      this._warn(`log rotation planning failed (${(err && err.code) || 'error'}); continuing to append`);
      return;
    }
    try {
      await this.renameFile(this.filePath, path.join(dir, plan.archiveName));
      this.bytes = 0;
    } catch (err) {
      const code = (err && err.code) || 'error';
      if (code === 'ENOENT') {
        // Nothing to archive (the file was already renamed or removed).
        this.bytes = 0;
        return;
      }
      this._warn(`log rotation failed (${code}); continuing to append`);
      return;
    }
    for (const name of plan.remove) {
      try {
        await this.unlinkFile(path.join(dir, name));
      } catch (err) {
        this._warn(`log archive cleanup failed (${(err && err.code) || 'error'})`);
      }
    }
  }

  _write(level, message) {
    const line = `${new Date().toISOString()} ${level} ${message}\n`;
    if (this.failed) return this.queue;
    const written = Buffer.byteLength(line, 'utf8');
    this.queue = this.queue
      .then(() => fsp.appendFile(this.filePath, line, 'utf8'))
      .then(() => {
        this.bytes += written;
        return this._rotateIfNeeded();
      })
      .catch((err) => {
        if (!this.failed) {
          this.failed = true;
          try {
            console.error(`[keypool] warning: cannot append log file (${err && err.code ? err.code : 'error'}); continuing without file log`);
          } catch {
            /* ignore */
          }
        }
      });
    return this.queue;
  }

  info(message) {
    return this._write('INFO', message);
  }

  warn(message) {
    return this._write('WARN', message);
  }

  error(message) {
    return this._write('ERROR', message);
  }

  flush() {
    return this.queue;
  }
}

class UsageStore {
  constructor(filePath, logger) {
    this.filePath = filePath;
    this.logger = logger;
    this.queue = Promise.resolve();
  }

  append(record) {
    const line = `${JSON.stringify(record)}\n`;
    this.queue = this.queue
      .then(() => fsp.appendFile(this.filePath, line, 'utf8'))
      .catch((err) => {
        this.logger.warn(`usage ledger append failed (${err && err.code ? err.code : 'error'})`);
      });
    return this.queue;
  }

  flush() {
    return this.queue;
  }
}

// ---------------------------------------------------------------------------
// Per-key runtime state
// ---------------------------------------------------------------------------

class KeyRuntime {
  constructor(keyConfig, priceByModel) {
    this.id = keyConfig.id;
    this.name = keyConfig.name;
    this.key = keyConfig.key;
    this.keySuffix = keyConfig.keySuffix;
    this.enabled = keyConfig.enabled;
    this.priceByModel = priceByModel;

    // Archive state is persistent (written to keys.json). An archived account is
    // kept for the dashboard/ledger but never selected or health-probed again.
    this.archived = keyConfig.archived === true;
    this.archiveReason = keyConfig.archiveReason ?? null;
    this.archivedAt = keyConfig.archivedAt ?? null;

    this.runtimeDisabled = false;
    this.inFlight = 0;
    this.fails = 0;
    this.consecutiveAuthFailures = 0;
    this.backoffLevel = 0;
    this.cooldownUntil = null;
    this.lastUsedAt = null;

    this.totalRequests = 0;
    this.totalTokens = 0;
    this.totalByModel = new Map(); // model -> { input, output }
    // dateKey -> { requests, totalTokens, costCny, unpricedRequests, byModel,
    // modelCosts }. `modelCosts` is the bounded per-billing-model accumulator
    // ({ costCny, unpricedRequests, records, tokens }) shared by the stacked
    // spending chart and the annual heatmap's per-day model list; it is filled
    // from the same computeCostCny result as costCny, never repriced, and it only
    // keeps each model's total tokens (no prompt/completion/cache split).
    this.daily = new Map();
    // Bounded hour-level aggregates for the spending chart: dateKey ->
    // Map<hour 0-23, { requests, totalTokens, costCny, unpricedRequests,
    // modelCosts }>. Only the gateway's current Shanghai date and the one
    // before it are kept (pruned on insert, clamped to the gateway clock), so
    // neither replaying years of ledger history nor ledger ts ahead of the
    // clock can grow this map unboundedly or evict today's buckets.
    this.hourly = new Map();
    // Set when a future-dated record exceeds the bounded future-hour window;
    // surfaced in usageSpending so the client can mark incomplete hourly/model
    // detail instead of silently showing zero once that date becomes today.
    this.spendingFutureTruncated = false;

    // cumulative cost timeline (sorted by ts), used for calibration queries
    this.costTimes = [];
    this.costDeltas = [];
    this.costUnpricedDeltas = [];
    this.costCum = [];
    this.costUnpricedCum = [];
  }

  isRuntimeEnabled() {
    return this.enabled && !this.runtimeDisabled && !this.archived;
  }

  refreshCooldown(now) {
    if (this.cooldownUntil !== null && this.cooldownUntil <= now) this.cooldownUntil = null;
  }

  state(now) {
    if (!this.isRuntimeEnabled()) return 'disabled';
    this.refreshCooldown(now);
    if (this.cooldownUntil !== null && this.cooldownUntil > now) return 'cooldown';
    return 'healthy';
  }

  dashboardStatus(now) {
    // Archived accounts keep the legacy `disabled` enum so old clients do not
    // break; the plugin distinguishes them via the new `archived` field.
    if (!this.isRuntimeEnabled()) return 'disabled';
    this.refreshCooldown(now);
    if (this.cooldownUntil !== null && this.cooldownUntil > now) return 'cooldown';
    return 'available';
  }

  recordUsage({ tsMs, model, promptTokens, completionTokens, cacheTokens, totalTokens }) {
    // Cache-hit tokens are already included in promptTokens; they are used for
    // pricing but never added to any token total again. The spending/heatmap
    // model accumulators only receive the record's normalized total, so no second
    // per-model prompt/completion/cache bookkeeping is kept.
    const inputTokens = safeNonNegativeInt(promptTokens);
    const outputTokens = safeNonNegativeInt(completionTokens);
    let cachedTokens = safeNonNegativeInt(cacheTokens);
    if (cachedTokens > inputTokens) cachedTokens = inputTokens;
    const recordTokens = safeNonNegativeInt(totalTokens);
    this.totalRequests += 1;
    this.totalTokens += recordTokens;
    const dateKey = shanghaiDateKey(tsMs);
    let day = this.daily.get(dateKey);
    if (!day) {
      day = {
        requests: 0,
        totalTokens: 0,
        costCny: 0,
        unpricedRequests: 0,
        byModel: new Map(),
        modelCosts: createSpendingModelCosts(),
      };
      this.daily.set(dateKey, day);
      // The daily row itself stays for the annual heatmap, and its per-model
      // sub-map now feeds both the 30-day spending window and the annual
      // heatmap tooltip. Prune sub-maps older than the heatmap grid when a new
      // date key appears so replaying years of history cannot grow model
      // identities beyond one calendar window.
      const cutoff = shiftUtcDateKey(shanghaiDateKey(Date.now()), -USAGE_MODEL_DETAIL_DAYS);
      const futureLimit = shiftUtcDateKey(shanghaiDateKey(Date.now()), USAGE_SPENDING_FUTURE_DAYS);
      if (cutoff !== null && futureLimit !== null) {
        for (const [key, existing] of this.daily) {
          if ((key < cutoff || key > futureLimit) && existing.modelCosts) delete existing.modelCosts;
        }
      }
    }
    day.requests += 1;
    day.totalTokens += recordTokens;
    if (model) {
      let total = this.totalByModel.get(model);
      if (!total) {
        total = { input: 0, output: 0, cache: 0 };
        this.totalByModel.set(model, total);
      }
      total.input += inputTokens;
      total.output += outputTokens;
      total.cache += cachedTokens;
      let dailyModel = day.byModel.get(model);
      if (!dailyModel) {
        dailyModel = { input: 0, output: 0, cache: 0 };
        day.byModel.set(model, dailyModel);
      }
      dailyModel.input += inputTokens;
      dailyModel.output += outputTokens;
      dailyModel.cache += cachedTokens;
    }
    const price = model ? this.priceByModel.get(model) : null;
    let deltaCost = 0;
    let deltaUnpriced = 0;
    if (inputTokens > 0 || outputTokens > 0) {
      if (price) {
        deltaCost = computeCostCny(inputTokens, outputTokens, price, cachedTokens, tsMs);
      } else {
        deltaUnpriced = 1;
      }
    } else if (recordTokens > 0) {
      // Only an aggregate `total_tokens` is known: the upstream split between
      // prompt and completion tokens is missing (or both sides are 0), so the
      // record cannot be priced reliably — the two sides have different rates
      // and the cache discount applies to one of them only. Treating it as a
      // complete ¥0.00 would understate spending and keep the account's cost
      // looking fully known. It therefore counts as an unpriced request while
      // its total tokens are still kept (day/hour buckets, per-model rows and
      // the heatmap), so the amount stays explicitly partial instead of
      // pretending to be a fully priced zero.
      deltaUnpriced = 1;
    }
    if (deltaCost > 0 || deltaUnpriced > 0) {
      this._insertCostEvent(tsMs, deltaCost, deltaUnpriced);
    }
    // Spending-chart buckets reuse the exact delta computed above: the daily
    // and hourly cost totals can never diverge from the calibration timeline
    // by more than floating-point addition order (roundCny absorbs the ulp).
    day.costCny += deltaCost;
    day.unpricedRequests += deltaUnpriced;
    if (!day.modelCosts) {
      const todayKey = shanghaiDateKey(Date.now());
      const modelCostCutoff = shiftUtcDateKey(todayKey, -USAGE_MODEL_DETAIL_DAYS);
      const modelCostFutureLimit = shiftUtcDateKey(todayKey, USAGE_SPENDING_FUTURE_DAYS);
      // Retain within the annual heatmap grid plus the bounded future window. A
      // future date that later becomes a past day keeps its model detail; the
      // heatmap tooltip lists the same per-model rows; farther future dates are
      // explicitly flagged by the hourly retention path and their model detail
      // is honestly reported as "not retained" (never fabricated).
      if (modelCostCutoff !== null && modelCostFutureLimit !== null
        && dateKey >= modelCostCutoff && dateKey <= modelCostFutureLimit) {
        day.modelCosts = createSpendingModelCosts();
      }
    }
    if (day.modelCosts) recordSpendingModelCost(day.modelCosts, model, deltaCost, deltaUnpriced, recordTokens);
    this._recordHourlyUsage(tsMs, dateKey, recordTokens, deltaCost, deltaUnpriced, model, recordTokens);
  }

  /**
   * Accumulate one record into the bounded hour-level spending aggregates.
   * The hour key uses the same Asia/Shanghai billing clock as time-of-day
   * pricing. Retention is clamped to the gateway clock, not the newest ledger
   * date: `[yesterday, today + USAGE_SPENDING_FUTURE_DAYS]`. The future window
   * lets a slightly-ahead ledger date become today with its hours and models
   * intact; farther dates set `spendingFutureTruncated` instead of silently
   * disappearing when they later enter the visible range. Late records older
   * than yesterday are skipped (their daily row still feeds the heatmap).
   */
  _recordHourlyUsage(tsMs, dateKey, totalTokens, deltaCost, deltaUnpriced, model, tokens = 0) {
    const todayKey = shanghaiDateKey(Date.now());
    const yesterdayKey = shiftUtcDateKey(todayKey, -1);
    const futureLimitKey = shiftUtcDateKey(todayKey, USAGE_SPENDING_FUTURE_DAYS);
    // Late records older than the retained window cannot be shown by the
    // hourly chart (their daily row still feeds the heatmap); skip them instead
    // of creating a detached map that is immediately pruned.
    if (yesterdayKey === null || dateKey < yesterdayKey) return;
    if (futureLimitKey === null || dateKey > futureLimitKey) {
      // Bounded future window exceeded: flag the payload so the UI can state
      // that the hourly/model detail is incomplete if this date later becomes
      // today. The daily row still keeps the cost for the heatmap/calibration.
      this.spendingFutureTruncated = true;
      return;
    }
    let hours = this.hourly.get(dateKey);
    if (!hours) {
      hours = new Map();
      this.hourly.set(dateKey, hours);
      this._pruneHourly(yesterdayKey, futureLimitKey);
    }
    const hour = pricingLocalHour(tsMs, USAGE_SPENDING_TIME_ZONE);
    let bucket = hours.get(hour);
    if (!bucket) {
      bucket = {
        requests: 0,
        totalTokens: 0,
        costCny: 0,
        unpricedRequests: 0,
        modelCosts: createSpendingModelCosts(),
      };
      hours.set(hour, bucket);
    }
    bucket.requests += 1;
    bucket.totalTokens += totalTokens;
    bucket.costCny += deltaCost;
    bucket.unpricedRequests += deltaUnpriced;
    if (!bucket.modelCosts) bucket.modelCosts = createSpendingModelCosts();
    recordSpendingModelCost(bucket.modelCosts, model, deltaCost, deltaUnpriced, tokens);
  }

  /**
   * Drop hourly date keys outside `[cutoffDateKey, maxDateKey]` (YYYY-MM-DD).
   * `maxDateKey` is optional; without it only the lower bound is applied.
   */
  _pruneHourly(cutoffDateKey, maxDateKey) {
    if (typeof cutoffDateKey !== 'string') return;
    for (const key of this.hourly.keys()) {
      if (key < cutoffDateKey) this.hourly.delete(key);
      else if (typeof maxDateKey === 'string' && key > maxDateKey) this.hourly.delete(key);
    }
  }

  _insertCostEvent(tsMs, deltaCost, deltaUnpriced) {
    const times = this.costTimes;
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= tsMs) lo = mid + 1;
      else hi = mid;
    }
    const index = lo;
    times.splice(index, 0, tsMs);
    this.costDeltas.splice(index, 0, deltaCost);
    this.costUnpricedDeltas.splice(index, 0, deltaUnpriced);
    this.costCum.splice(index, 0, 0);
    this.costUnpricedCum.splice(index, 0, 0);
    let cost = index > 0 ? this.costCum[index - 1] : 0;
    let unpriced = index > 0 ? this.costUnpricedCum[index - 1] : 0;
    for (let i = index; i < times.length; i += 1) {
      cost += this.costDeltas[i];
      unpriced += this.costUnpricedDeltas[i];
      this.costCum[i] = cost;
      this.costUnpricedCum[i] = unpriced;
    }
  }

  /** { costCny, known } for all recorded usage with ts <= tsMs. */
  costUpTo(tsMs) {
    const times = this.costTimes;
    if (times.length === 0) return { costCny: 0, known: true };
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= tsMs) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return { costCny: 0, known: true };
    const index = lo - 1;
    return {
      costCny: this.costCum[index],
      known: this.costUnpricedCum[index] === 0,
    };
  }

  /**
   * { costCny, known } for the whole replayed/live ledger. `known` is false
   * when at least one token-bearing record had no configured model price, so
   * callers must not present a partially priced total as if it were complete.
   */
  currentCost() {
    const length = this.costTimes.length;
    if (length === 0) return { costCny: 0, known: true };
    const index = length - 1;
    return {
      costCny: this.costCum[index],
      known: this.costUnpricedCum[index] === 0,
    };
  }

  todayTotals(dateKey) {
    const day = this.daily.get(dateKey);
    if (!day) return { requests: 0, totalTokens: 0, byModel: new Map() };
    return day;
  }

  usageRows(now) {
    const dateKey = shanghaiDateKey(now);
    const day = this.todayTotals(dateKey);
    const models = [...this.totalByModel.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const rows = [];
    for (const model of models) {
      const total = this.totalByModel.get(model);
      if (total.input === 0 && total.output === 0) continue;
      const today = day.byModel.get(model) || { input: 0, output: 0, cache: 0 };
      rows.push({
        model,
        todayInputTokens: today.input,
        todayOutputTokens: today.output,
        todayCacheTokens: today.cache,
        totalInputTokens: total.input,
        totalOutputTokens: total.output,
        totalCacheTokens: total.cache,
      });
    }
    return rows;
  }
}

// ---------------------------------------------------------------------------
// Gateway
// ---------------------------------------------------------------------------

class Gateway {
  constructor(config, configPath, options = {}) {
    this.config = config;
    this.configPath = configPath;
    this.quiet = options.quiet === true;
    this.configDir = path.dirname(configPath);
    this.logPath = path.join(this.configDir, 'keypool.log');
    this.usagePath = path.join(this.configDir, 'usage.jsonl');
    this.startTime = Date.now();
    this.logger = new Logger(this.logPath);
    this.usageStore = new UsageStore(this.usagePath, this.logger);
    this.keys = new Map();
    // Two partitions, both persisted in `keys[]` order (§1 of the account
    // contract): `activeOrder` is the usable queue (`enabled && !archived`) and
    // `archivedOrder` is the parked partition (disabled or exhausted). Parked
    // accounts stay visible on the dashboard but never participate in selection
    // or health probes.
    this.activeOrder = [];
    this.archivedOrder = [];
    // Usage-only holders for accounts that were deleted from the config (or that
    // only exist in the ledger). They keep the paid-for history in the heatmap,
    // the spending chart and the cumulative cards, but they are never in `keys`,
    // `activeOrder` or `archivedOrder`, so they can never be selected, probed,
    // listed or written back into keys.json again.
    this.retiredUsage = new Map();
    for (const keyConfig of config.keys) {
      this.keys.set(keyConfig.id, new KeyRuntime(keyConfig, config.priceByModel));
      // A disabled or exhausted account starts in the parked partition. Only
      // `enabled && !archived` accounts are usable-queue members; the partition
      // follows the persisted flags, so a disabled account is never selected,
      // probed or sorted as active after a restart.
      if (keyConfig.archived || keyConfig.enabled === false) this.archivedOrder.push(keyConfig.id);
      else this.activeOrder.push(keyConfig.id);
    }
    // All config mutations and writes are serialized through this promise chain.
    this.configQueue = Promise.resolve();
    // View preferences are a separate, non-secret document with its own write
    // queue; they never travel through the config file.
    this.viewPreferencesPath = resolveViewPreferencesPath(configPath);
    this.viewPreferencesQueue = Promise.resolve();
    this.upstreamModule = config.upstreamUrl.protocol === 'https:' ? https : http;
    this.upstreamPort = config.upstreamUrl.port
      ? Number(config.upstreamUrl.port)
      : config.upstreamUrl.protocol === 'https:'
        ? 443
        : 80;
    this.upstreamHostname = config.upstreamUrl.hostname.replace(/^\[|\]$/g, '');
    this.server = null;
    this.sockets = new Set();
    this.activeHandlers = new Set();
    this.activeUpstreamRequests = new Set();
    this.activeProbeRequests = new Set();
    this.shuttingDown = false;
    this.healthTimer = null;
    this.healthRunning = false;
    this.graceTimer = null;
    this.replayedUsers = 0;
    // Manual archives currently awaiting their config write (id -> pending count),
    // plus 402 evidence collected for the same account meanwhile. A failed manual
    // write rolls back, except when that evidence proves the account really is
    // exhausted.
    this.pendingManualArchives = new Map();
    this.autoArchiveDuringManual = new Set();
  }

  // ---- startup ----------------------------------------------------------

  async start() {
    await this.logger.initialize();
    this._replayUsageLedger();
    this._hardenConfigAcl();
    this.server = http.createServer((req, res) => this._trackRequest(req, res));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.server.on('clientError', (err, socket) => {
      try {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      } catch {
        /* ignore */
      }
    });
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server.off('listening', onListening);
        reject(new StartupError(`cannot listen on ${LISTEN_HOST}:${this.config.port} (${(err && err.code) || 'error'})`));
      };
      const onListening = () => {
        this.server.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.config.port, LISTEN_HOST);
    });
    const actualPort = this.server.address().port;
    const enabledKeys = [...this.keys.values()].filter((key) => key.isRuntimeEnabled()).length;
    const parkedKeys = this.archivedOrder.length;
    const banner = [
      `keypool gateway v${VERSION}`,
      `config: ${this.configPath}`,
      `upstream: ${this.config.upstream}`,
      `listening: http://${LISTEN_HOST}:${actualPort}`,
      `keys: ${this.keys.size} configured, ${enabledKeys} enabled${parkedKeys > 0 ? `, ${parkedKeys} parked (disabled or exhausted)` : ''}`,
      `model prices: ${this.config.modelPrices.length > 0 ? this.config.modelPrices.map((price) => price.model).join(', ') : 'none configured (cost estimates unavailable)'}`,
      `time-of-day prices: ${(() => {
        const models = this.config.modelPrices.filter((price) => price.offPeak);
        if (models.length === 0) return 'none configured (flat prices only)';
        return models
          .map(
            (price) =>
              `${price.model} off-peak ${price.offPeak.startHour}:00-${price.offPeak.endHour}:00 ${price.offPeak.timeZone}`,
          )
          .join(', ');
      })()}`,
      `log: ${this.logPath}`,
      `usage ledger: ${this.usagePath}`,
      `health check: ${this.config.healthCheckIntervalMs > 0 ? `every ${this.config.healthCheckIntervalMs}ms` : 'disabled'}`,
    ];
    for (const line of banner) {
      if (!this.quiet) console.log(`[keypool] ${line}`);
      this.logger.info(line);
    }
    if (this.config.healthCheckIntervalMs > 0) {
      this.healthTimer = setInterval(() => {
        this.runHealthCheck().catch((err) => {
          this.logger.warn(`health check cycle failed (${(err && err.code) || 'error'})`);
        });
      }, this.config.healthCheckIntervalMs);
    }
  }

  /**
   * Best-effort "current Windows user only" ACL tightening. Returns a promise
   * that always resolves (never rejects): ACL hardening must not block startup
   * or a config write, but write callers await it so the ACL is applied to the
   * temporary file before it is atomically renamed into place.
   */
  _hardenConfigAcl(targetPath = this.configPath) {
    if (process.platform === 'win32') {
      const user = process.env.USERNAME;
      if (!user) {
        this.logger.warn('config ACL not hardened: USERNAME is unavailable; restrict keys.json permissions manually with icacls');
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        let child;
        try {
          child = spawn('icacls', [targetPath, '/inheritance:r', '/grant:r', `${user}:F`], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } catch {
          this.logger.warn('config ACL not hardened: icacls could not be started; restrict keys.json permissions manually');
          resolve();
          return;
        }
        // The ACL refresh is best effort and must never keep the event loop (or a
        // graceful shutdown) alive on its own; the exit handler still logs.
        try {
          child.unref();
        } catch {
          /* ignore */
        }
        let timer = null;
        let settled = false;
        const settle = (message) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (message) this.logger.warn(message);
          resolve();
        };
        timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          settle('config ACL hardening incomplete: icacls timed out; restrict keys.json permissions manually');
        }, 5000);
        child.on('error', () =>
          settle('config ACL not hardened: icacls is unavailable; restrict keys.json permissions manually'),
        );
        child.on('exit', (code) => {
          if (code === 0) {
            this.logger.info('config file ACL restricted to the current Windows user (best effort, icacls)');
            settle(null);
          } else {
            settle(`config ACL hardening incomplete: icacls exited with code ${code}; restrict keys.json permissions manually`);
          }
        });
      });
    }
    try {
      fs.chmodSync(targetPath, 0o600);
      this.logger.info('config file permissions set to 0600');
    } catch (err) {
      this.logger.warn(`config file permissions could not be tightened (${(err && err.code) || 'error'})`);
    }
    return Promise.resolve();
  }

  /**
   * Usage-only holder for an account that is no longer configured. Deleting an
   * account removes its config entry, but every record in `usage.jsonl` was real
   * spend: the heatmap, the spending chart and the cumulative cards must keep
   * counting it. The holder reuses `KeyRuntime` purely for its aggregates and is
   * stored outside `keys`/`activeOrder`/`archivedOrder`, so it can never be
   * selected, probed, listed or persisted. `name` is the display name recovered
   * from the ledger (never a key), used only by the retired-totals summary.
   */
  _retiredUsageHolder(id, name) {
    let holder = this.retiredUsage.get(id);
    if (!holder) {
      holder = new KeyRuntime(
        {
          id,
          name: typeof name === 'string' && name !== '' ? name : id,
          key: '',
          keySuffix: '****',
          enabled: false,
          archived: false,
        },
        this.config.priceByModel,
      );
      this.retiredUsage.set(id, holder);
    }
    return holder;
  }

  /**
   * Every retired holder that is not shadowed by a live account again (a hand
   * edit that restores the same id must never double count it). Registration
   * order is irrelevant: callers sort or aggregate.
   */
  _retiredUsageList() {
    const holders = [];
    for (const holder of this.retiredUsage.values()) {
      if (this.keys.has(holder.id)) continue;
      holders.push(holder);
    }
    return holders;
  }

  /**
   * Contract `retiredAccounts`: cumulative spend/tokens of deleted accounts so
   * the top "spent so far" cards stay honest. Deliberately excludes `usage[]`,
   * calibration and every routing field — a deleted account has no queue, no
   * status and no balance of its own any more.
   */
  _retiredAccountSummaries() {
    const summaries = [];
    for (const holder of this._retiredUsageList()) {
      const total = holder.currentCost();
      summaries.push({
        id: holder.id,
        name: holder.name,
        totalCostCny: total.known ? roundCny(total.costCny) : null,
        totalTokens: holder.totalTokens,
      });
    }
    summaries.sort((left, right) => (left.id === right.id ? 0 : left.id < right.id ? -1 : 1));
    return summaries;
  }

  _replayUsageLedger() {
    let text;
    try {
      text = fs.readFileSync(this.usagePath, 'utf8');
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        this.logger.warn(`usage ledger is not readable (${err.code || 'error'}); starting with empty aggregates`);
      }
      return;
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    let valid = 0;
    let invalid = 0;
    let retiredLines = 0;
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        invalid += 1;
        continue;
      }
      if (!isPlainObject(record) || typeof record.ts !== 'string' || typeof record.keyId !== 'string') {
        invalid += 1;
        continue;
      }
      const tsMs = Date.parse(record.ts);
      if (!Number.isFinite(tsMs)) {
        invalid += 1;
        continue;
      }
      const key = this.keys.get(record.keyId);
      // A deleted (or ledger-only) account keeps its history: replay it into a
      // retired usage holder instead of dropping the record. This is what makes
      // "delete removes the account, not the money it already spent" true across
      // a gateway restart.
      const account = key || this._retiredUsageHolder(
        record.keyId,
        typeof record.key === 'string' ? record.key : null,
      );
      if (!key) retiredLines += 1;
      const promptTokens = safeNonNegativeInt(record.promptTokens);
      const completionTokens = safeNonNegativeInt(record.completionTokens);
      let cacheTokens = safeNonNegativeInt(record.cacheTokens);
      if (cacheTokens > promptTokens) cacheTokens = promptTokens;
      let totalTokens = safeNonNegativeInt(record.totalTokens);
      if (totalTokens < promptTokens + completionTokens) totalTokens = promptTokens + completionTokens;
      const model = typeof record.model === 'string' && record.model.length > 0 ? record.model : null;
      account.recordUsage({ tsMs, model, promptTokens, completionTokens, cacheTokens, totalTokens });
      // Replay also restores the latest actual attempt time per account, which
      // `/admin/status` exposes. The dashboard's active/preferred markers are
      // queue positions and no longer depend on this history; sorting must never
      // fabricate a usage record. Retired accounts are not listed at all.
      if (key && (key.lastUsedAt === null || tsMs > key.lastUsedAt)) key.lastUsedAt = tsMs;
      valid += 1;
    }
    this.replayedUsers = valid;
    if (valid > 0 || invalid > 0) {
      this.logger.info(`usage ledger replayed: ${valid} valid record(s), ${invalid} invalid line(s) ignored, ${retiredLines} deleted-account line(s) kept in aggregates`);
    }
  }

  // ---- admin routing ----------------------------------------------------

  _trackRequest(req, res) {
    req.on('error', () => {});
    res.on('error', () => {});
    const promise = this.handleRequest(req, res).catch((err) => {
      try {
        this.logger.error(`request handling failed (${(err && err.name) || 'Error'})`);
      } catch {
        /* ignore */
      }
      if (!res.headersSent && !res.writableEnded) {
        this._sendJson(res, 500, errorBody('Internal gateway error', 'server_error', 'INTERNAL_ERROR'));
      } else {
        try {
          res.destroy();
        } catch {
          /* ignore */
        }
      }
    });
    this.activeHandlers.add(promise);
    promise
      .finally(() => {
        this.activeHandlers.delete(promise);
      })
      .catch(() => {});
  }

  async handleRequest(req, res) {
    // Loopback-only browser hardening: reject non-loopback Host headers
    // (DNS rebinding) before touching any route or upstream. Error bodies never
    // echo these values.
    if (req.headers.host !== undefined && !isLoopbackHostHeader(req.headers.host)) {
      req.resume();
      this._sendForbidden(res);
      return;
    }

    let url;
    try {
      url = typeof req.url === 'string' && req.url.startsWith('/') ? new URL(req.url, `http://${LISTEN_HOST}`) : null;
    } catch {
      url = null;
    }
    const pathname = url ? url.pathname : null;

    // Origin policy: loopback HTTP(S) origins are allowed everywhere, while the
    // DSH desktop origin is trusted only for the dashboard GET/OPTIONS boundary,
    // the exact account-management route/method pairs, and the exact
    // view-preference GET/PUT/OPTIONS route. `null`, `file://` and look-alike
    // schemes stay 403.
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!isDashboardReadableOrigin(origin)) {
        req.resume();
        this._sendForbidden(res);
        return;
      }
      if (
        origin === DSH_DESKTOP_ORIGIN &&
        !isDesktopReadOnlyDashboardRequest(req.method, pathname, origin) &&
        !isDesktopAccountManagementRequest(req.method, pathname, origin) &&
        !isDesktopViewPreferencesRequest(req.method, pathname, origin)
      ) {
        req.resume();
        this._sendForbidden(res);
        return;
      }
    }

    if (this.shuttingDown) {
      req.resume();
      this._sendJson(res, 503, errorBody('Gateway is shutting down', 'service_unavailable_error', 'SHUTTING_DOWN'));
      return;
    }
    if (typeof req.url !== 'string' || !req.url.startsWith('/')) {
      this._sendJson(res, 400, errorBody('Invalid request target', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    if (url === null) {
      this._sendJson(res, 400, errorBody('Invalid request target', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }

    if (pathname === '/api/admin/dashboard') {
      req.resume();
      this._handleDashboard(req, res, url);
      return;
    }
    if (pathname === VIEW_PREFERENCES_PATH) {
      await this._handleViewPreferences(req, res);
      return;
    }
    const accountRoute = matchAccountManagementRoute(pathname);
    if (accountRoute) {
      await this._handleAccountManagement(req, res, accountRoute);
      return;
    }
    if (pathname === '/admin/status') {
      req.resume();
      this._handleStatus(req, res);
      return;
    }
    const keyAction = /^\/admin\/keys\/([^/]+)\/(enable|disable)$/.exec(pathname);
    if (keyAction) {
      req.resume();
      this._handleKeyAction(req, res, keyAction[1], keyAction[2]);
      return;
    }
    if (
      pathname === '/admin' ||
      pathname === '/api/admin' ||
      pathname.startsWith('/admin/') ||
      pathname.startsWith('/api/admin/')
    ) {
      req.resume();
      this._sendJson(res, 404, errorBody('Unknown admin endpoint', 'invalid_request_error', 'NOT_FOUND'));
      return;
    }
    await this.handleProxy(req, res);
  }

  _sendForbidden(res) {
    this._sendJson(res, 403, errorBody('Forbidden', 'invalid_request_error', 'FORBIDDEN'));
  }

  _sendJson(res, status, payload, extraHeaders = {}) {
    if (res.headersSent || res.writableEnded) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.length),
      'cache-control': 'no-store',
      ...extraHeaders,
    };
    try {
      res.writeHead(status, headers);
      res.end(body);
    } catch {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  _dashboardCorsHeaders(req, res) {
    // Mirror the route-level trust boundary: loopback HTTP(S) origins plus the
    // exact DSH desktop origin, echoed verbatim (never `*`) and always varied.
    const origin = req.headers.origin;
    if (isDashboardReadableOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
    }
    res.setHeader('Vary', 'Origin');
  }

  /**
   * CORS for the persistent account-management routes and the persisted
   * view-preference route. The same trust boundary as the dashboard applies
   * (loopback origins or the exact desktop origin), and both surfaces carry the
   * `X-KeyPool-Admin` custom header on writes, so that header must be allowed in
   * preflights. The origin gate above only lets the desktop origin reach the
   * paths/methods those routes declare. Never a wildcard.
   */
  _managementCorsHeaders(req, res, allowMethods) {
    const origin = req.headers.origin;
    if (isDashboardReadableOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', allowMethods);
      res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, X-KeyPool-Admin');
    }
    res.setHeader('Vary', 'Origin');
  }

  _handleDashboard(req, res, url) {
    this._dashboardCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET, OPTIONS');
      this._sendJson(res, 405, errorBody('Method not allowed', 'invalid_request_error', 'METHOD_NOT_ALLOWED'));
      return;
    }

    const calibrations = new Map();
    for (const raw of url.searchParams.getAll('calibration')) {
      const comma = raw.indexOf(',');
      if (comma <= 0 || comma === raw.length - 1) {
        this._sendJson(
          res,
          400,
          errorBody('Invalid calibration parameter', 'invalid_request_error', 'INVALID_CALIBRATION'),
        );
        return;
      }
      const id = raw.slice(0, comma);
      const timestampText = raw.slice(comma + 1);
      const tsMs = Date.parse(timestampText);
      if (!Number.isFinite(tsMs)) {
        this._sendJson(
          res,
          400,
          errorBody('Invalid calibration timestamp', 'invalid_request_error', 'INVALID_CALIBRATION'),
        );
        return;
      }
      if (calibrations.has(id)) {
        this._sendJson(
          res,
          400,
          errorBody('Duplicate calibration parameter', 'invalid_request_error', 'INVALID_CALIBRATION'),
        );
        return;
      }
      calibrations.set(id, tsMs);
    }

    const now = Date.now();
    // Both markers are pure queue-position labels: `active` ("使用中") is the
    // first currently selectable account and `preferred` ("优先") is the second.
    // Sorting therefore swaps them immediately, without waiting for a request.
    const markers = this._accountMarkers(now);
    const accounts = [];
    for (const id of this._orderedAccountIds()) {
      const key = this.keys.get(id);
      if (!key) continue;
      const account = {
        id: key.id,
        name: key.name,
        keySuffix: key.keySuffix,
        // Effective runtime usability; archived accounts always report false.
        enabled: key.isRuntimeEnabled(),
        active: markers.active !== null && markers.active.id === key.id,
        preferred: markers.preferred !== null && markers.preferred.id === key.id,
        archived: key.archived === true,
        archiveReason: key.archived ? key.archiveReason : null,
        archivedAt: key.archived ? key.archivedAt : null,
        status: key.dashboardStatus(now),
        concurrency: key.inFlight,
      };
      // Gateway-computed cumulative cost is authoritative: it applies the same
      // busy/off-peak and cache rules as replay and calibration, using each
      // record's own timestamp. The plugin prefers this over recomputing from
      // `modelPrices` and only falls back for older gateways.
      const total = key.currentCost();
      account.totalCostCny = total.known ? roundCny(total.costCny) : null;
      if (calibrations.has(key.id)) {
        const calibration = key.costUpTo(calibrations.get(key.id));
        account.calibrationCostCny = calibration.known ? roundCny(calibration.costCny) : null;
      }
      account.usage = key.usageRows(now);
      accounts.push(account);
    }
    this._sendJson(res, 200, {
      asOf: new Date(now).toISOString(),
      usageHeatmap: this._buildUsageHeatmap(now),
      usageSpending: this._buildUsageSpending(now),
      // Additive v1 field: the four persisted view choices travel with the
      // snapshot they apply to, so the plugin can restore range/by-model/account
      // scope in the very same paint instead of flashing defaults first. An
      // older gateway omits it and the plugin simply keeps its defaults.
      viewPreferences: { version: VIEW_PREFERENCES_VERSION, view: this._viewPreferencesView() },
      // Additive field: cumulative spend/tokens of deleted accounts so the top
      // cards and the charts keep the history instead of silently shrinking.
      // Deleted accounts never appear in `accounts` and are not selectable.
      retiredAccounts: this._retiredAccountSummaries(),
      modelPrices: this.config.modelPrices.map((price) => ({
        model: price.model,
        inputCnyPerMillion: price.inputCnyPerMillion,
        outputCnyPerMillion: price.outputCnyPerMillion,
        cachedInputCnyPerMillion: price.cachedInputCnyPerMillion,
        ...(price.tiers ? { tiers: price.tiers.map((tier) => ({ ...tier })) } : {}),
        ...(price.offPeak ? { offPeak: { ...price.offPeak } } : {}),
      })),
      accounts,
    });
  }

  // ---- view preferences (docs/contracts/view-preferences.md) --------------

  /**
   * The stored view, or the pristine defaults when nothing usable is on disk.
   * A missing file, an unreadable path, invalid JSON, an unsupported version or
   * an out-of-contract field all answer the defaults: an unusable preference
   * document may never break the dashboard or any account operation.
   */
  _viewPreferencesView() {
    const document = readViewPreferencesDocument(this.viewPreferencesPath);
    return document === null ? defaultViewPreferencesView() : document.view;
  }

  /**
   * Atomically replace the preference document: a same-directory temporary file
   * is written (owner-only, like the config) and renamed over the target, so an
   * interrupted write can never leave a half-parsed file behind. The document
   * holds view state only — never an API key, key suffix, account secret, usage
   * record or calibration value.
   */
  async _writeViewPreferencesAtomically(view) {
    const document = { version: VIEW_PREFERENCES_VERSION, view };
    const text = `${JSON.stringify(document, null, 2)}\n`;
    const temporaryPath = path.join(
      path.dirname(this.viewPreferencesPath),
      `.${VIEW_PREFERENCES_FILE_NAME}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`,
    );
    try {
      await fsp.writeFile(temporaryPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await this._renameFileWithRetry(temporaryPath, this.viewPreferencesPath);
    } catch (err) {
      try {
        await fsp.unlink(temporaryPath);
      } catch {
        /* best effort cleanup */
      }
      throw err;
    }
    return document;
  }

  /** Serialize preference writes so two panels can never interleave renames. */
  _persistViewPreferences(view) {
    const run = this.viewPreferencesQueue.then(() => this._writeViewPreferencesAtomically(view));
    this.viewPreferencesQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * `GET`/`PUT /api/admin/view-preferences`. The origin boundary was already
   * enforced by `handleRequest`: loopback origins as for every admin route, plus
   * the exact desktop origin through `isDesktopViewPreferencesRequest`, which
   * only admits this path and these three methods. The write additionally
   * requires the `X-KeyPool-Admin` CSRF header. The bounded JSON body is
   * validated against the strict whitelist before any file is touched, and both
   * the stored and the echoed shape are rebuilt from those five fields only
   * (a pre-v1.1 document without `spendingMetric` is accepted and completed
   * with the `cost` default). Nothing here logs the preference values.
   */
  async _handleViewPreferences(req, res) {
    this._managementCorsHeaders(req, res, 'GET, PUT, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      req.resume();
      this._sendJson(res, 200, { version: VIEW_PREFERENCES_VERSION, view: this._viewPreferencesView() });
      return;
    }
    if (req.method !== 'PUT') {
      res.setHeader('Allow', 'GET, PUT, OPTIONS');
      req.resume();
      this._sendJson(res, 405, errorBody('Method not allowed', 'invalid_request_error', 'METHOD_NOT_ALLOWED'));
      return;
    }
    // CSRF guard: a cross-site simple request cannot set a custom header.
    if (req.headers['x-keypool-admin'] !== '1') {
      req.resume();
      this._sendForbidden(res);
      return;
    }
    let body;
    try {
      body = await readRequestBody(req, VIEW_PREFERENCES_BODY_LIMIT_BYTES);
    } catch (err) {
      if (err instanceof RequestTooLargeError) {
        req.resume();
        this._sendJson(
          res,
          413,
          errorBody('Request body too large', 'invalid_request_error', 'REQUEST_BODY_TOO_LARGE'),
          { connection: 'close' },
        );
        res.once('finish', () => {
          try {
            req.destroy();
          } catch {
            /* ignore */
          }
        });
        return;
      }
      if (err instanceof ClientAbortError) return;
      throw err;
    }
    const contentType = req.headers['content-type'];
    if (typeof contentType !== 'string' || !/json/i.test(contentType)) {
      this._sendJson(res, 400, errorBody('Expected an application/json body', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(body.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      this._sendJson(res, 400, errorBody('Invalid JSON body', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    // Extra top-level fields are refused rather than merged, so a caller can
    // never smuggle unrelated state into this document.
    if (!isPlainObject(parsed) || Object.keys(parsed).some((key) => key !== 'version' && key !== 'view')) {
      this._sendJson(
        res,
        400,
        errorBody('View preferences contain an unknown field', 'invalid_request_error', 'INVALID_VIEW_PREFERENCES'),
      );
      return;
    }
    const document = validateViewPreferencesDocument(parsed);
    if (document === null) {
      this._sendJson(
        res,
        400,
        errorBody('View preferences are not valid', 'invalid_request_error', 'INVALID_VIEW_PREFERENCES'),
      );
      return;
    }
    try {
      await this._persistViewPreferences(document.view);
    } catch {
      // Only the failure class is reported; the document content stays private.
      this._sendJson(
        res,
        500,
        errorBody('View preferences could not be saved', 'server_error', 'VIEW_PREFERENCES_WRITE_FAILED'),
      );
      return;
    }
    this._sendJson(res, 200, document);
  }

  /**
   * Contract `usageHeatmap` for `GET /api/admin/dashboard`. Built from the
   * already-maintained `KeyRuntime.daily` aggregates (live recording and ledger
   * replay) only: it never re-reads the usage ledger and adds no new storage.
   * `endDate` is this request's Asia/Shanghai natural day, matching the same
   * `shanghaiDateKey` clock as today's summary. `costSupported` signals that
   * every day row carries `costCny`/`unpricedRequests`; `modelBreakdownSupported`
   * additionally signals that every day row carries the bounded `models` array
   * (`costCny` + total `tokens` per billing model, from the same single pricing
   * pass). An older gateway omits both flags so the plugin never fabricates a
   * zero cost or a zero model row it cannot know.
   */
  _buildUsageHeatmap(now) {
    const endDate = shanghaiDateKey(now);
    const range = usageHeatmapDateRange(endDate) || { startDate: endDate, endDate, gridEndDate: endDate };
    const accounts = [];
    for (const id of this._orderedAccountIds()) {
      const key = this.keys.get(id);
      if (!key) continue;
      accounts.push({ accountId: id, daily: key.daily });
    }
    // Deleted accounts keep contributing: their rows stay in the annual window
    // so "all accounts" totals and the daily tooltip never lose real spend.
    for (const holder of this._retiredUsageList()) {
      accounts.push({ accountId: holder.id, daily: holder.daily });
    }
    return {
      timeZone: USAGE_HEATMAP_TIME_ZONE,
      startDate: range.startDate,
      endDate: range.endDate,
      gridEndDate: range.gridEndDate,
      costSupported: true,
      modelBreakdownSupported: true,
      days: collectUsageHeatmapDays(accounts, range.startDate, range.endDate),
    };
  }

  /**
   * Contract `usageSpending` for `GET /api/admin/dashboard`. Built only from
   * the already-maintained `KeyRuntime.daily`/`hourly` aggregates (live
   * recording and ledger replay); it never re-reads the usage ledger.
   * `endDate`/`currentHour` use the same Asia/Shanghai clock as the heatmap
   * and time-of-day pricing, so the client never needs the browser clock.
   */
  _buildUsageSpending(now) {
    const endDate = shanghaiDateKey(now);
    const range = usageSpendingDateRange(endDate) || { startDate: endDate, endDate };
    const currentHour = pricingLocalHour(now, USAGE_SPENDING_TIME_ZONE);
    const futureLimit = shiftUtcDateKey(endDate, USAGE_SPENDING_FUTURE_DAYS);
    const yesterday = shiftUtcDateKey(endDate, -1);
    const accounts = [];
    for (const id of this._orderedAccountIds()) {
      const key = this.keys.get(id);
      if (!key) continue;
      // Keep yesterday for a quiet gateway, today, and the bounded future
      // window so a slightly-ahead ledger date survives until it becomes
      // today/yesterday. Farther dates were flagged at insertion time.
      if (yesterday !== null && futureLimit !== null) key._pruneHourly(yesterday, futureLimit);
      accounts.push({
        accountId: id,
        daily: key.daily,
        hourly: key.hourly,
        futureTruncated: key.spendingFutureTruncated === true,
      });
    }
    // Same rule as the heatmap: deleted accounts still own their historical
    // spend, so they must not vanish from the consumption chart.
    for (const holder of this._retiredUsageList()) {
      if (yesterday !== null && futureLimit !== null) holder._pruneHourly(yesterday, futureLimit);
      accounts.push({
        accountId: holder.id,
        daily: holder.daily,
        hourly: holder.hourly,
        futureTruncated: holder.spendingFutureTruncated === true,
      });
    }
    const hours = collectUsageSpendingHours(accounts, endDate).filter((row) => row.hour <= currentHour);
    const collectedDays = collectUsageSpendingDays(accounts, range.startDate, endDate);
    // Today's daily row is rebuilt from the *same* visible hourly buckets that
    // produce `hours[]` (and with the same bounded top-K accumulator), never by
    // subtracting a separately capped future aggregate. This guarantees the
    // day total, model sum and overflow are reconcilable even when a model is
    // retained by one structure but not the other.
    const visibleToday = new Map(collectUsageSpendingToday(accounts, endDate, currentHour)
      .map((row) => [row.accountId, row]));
    const days = [];
    const addedToday = new Set();
    for (const row of collectedDays) {
      if (row.date !== endDate) {
        days.push(row);
        continue;
      }
      const visible = visibleToday.get(row.accountId);
      if (visible) {
        days.push(visible);
        addedToday.add(row.accountId);
      }
    }
    for (const [accountId, row] of visibleToday) {
      if (!addedToday.has(accountId)) days.push(row);
    }
    days.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.accountId === b.accountId) return 0;
      return a.accountId < b.accountId ? -1 : 1;
    });
    return {
      timeZone: USAGE_SPENDING_TIME_ZONE,
      endDate,
      currentHour,
      startDate: range.startDate,
      // Capability flag for the stacked "by model" mode. Every row of a gateway
      // that advertises it carries the bounded `models` array and
      // `modelOverflow` aggregate; an older gateway omits both and the plugin
      // keeps the monochrome total with an honest disabled explanation.
      modelBreakdownSupported: true,
      // Capability flag for the per-model spending detail (amount + total
      // tokens). A gateway that advertises it puts `tokens` on every
      // `models[]` entry (not on `modelOverflow`, whose token remainder is
      // derived from the bucket total client-side); older gateways omit both
      // the flag and the field and keep the cost-only model breakdown.
      modelTokenBreakdownSupported: true,
      // A future-dated record beyond the retained window is explicitly marked;
      // the client shows a notice instead of pretending the hourly/model view
      // is complete when that date later becomes today.
      futureTruncated: accounts.some((account) => account.futureTruncated === true),
      days,
      hours,
    };
  }

  _handleStatus(req, res) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      this._sendJson(res, 405, errorBody('Method not allowed', 'invalid_request_error', 'METHOD_NOT_ALLOWED'));
      return;
    }
    const now = Date.now();
    const dateKey = shanghaiDateKey(now);
    const keys = [];
    for (const id of this._orderedAccountIds()) {
      const key = this.keys.get(id);
      if (!key) continue;
      key.refreshCooldown(now);
      const day = key.todayTotals(dateKey);
      keys.push({
        id: key.id,
        name: key.name,
        keySuffix: key.keySuffix,
        state: key.state(now),
        enabled: key.isRuntimeEnabled(),
        inFlight: key.inFlight,
        fails: key.fails,
        consecutiveAuthFailures: key.consecutiveAuthFailures,
        backoffLevel: key.backoffLevel,
        cooldownUntil: toIsoOrNull(key.cooldownUntil),
        lastUsedAt: toIsoOrNull(key.lastUsedAt),
        today: { requests: day.requests, totalTokens: day.totalTokens },
        total: { requests: key.totalRequests, totalTokens: key.totalTokens },
      });
    }
    this._sendJson(res, 200, {
      version: VERSION,
      uptimeSec: Math.floor((now - this.startTime) / 1000),
      keys,
    });
  }

  _handleKeyAction(req, res, encodedName, action) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      this._sendJson(res, 405, errorBody('Method not allowed', 'invalid_request_error', 'METHOD_NOT_ALLOWED'));
      return;
    }
    // CSRF guard: cross-site simple POSTs cannot set this custom header.
    if (req.headers['x-keypool-admin'] !== '1') {
      req.resume();
      this._sendForbidden(res);
      return;
    }
    let name;
    try {
      name = decodeURIComponent(encodedName);
    } catch {
      this._sendJson(res, 400, errorBody('Invalid account name encoding', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    let key = null;
    for (const candidate of this.keys.values()) {
      if (candidate.name === name) {
        key = candidate;
        break;
      }
    }
    if (!key) {
      this._sendJson(res, 404, errorBody('Unknown account', 'invalid_request_error', 'UNKNOWN_KEY'));
      return;
    }
    if (action === 'disable') {
      key.runtimeDisabled = true;
      this.logger.info(`account disabled at runtime: key=${key.id} suffix=${key.keySuffix}`);
    } else if (key.archived) {
      // The legacy endpoint has no restore semantics; an archived account stays
      // unusable, so reporting `ok: true` with `disabled` would be contradictory.
      this._sendJson(
        res,
        409,
        errorBody('Archived account must be restored instead', 'invalid_request_error', 'ARCHIVED_ACCOUNT'),
      );
      return;
    } else {
      // Runtime enable overrides `enabled: false` from the config in memory
      // only; the config file is never rewritten and a restart restores it.
      // Partition bookkeeping stays consistent: a config-disabled account is
      // parked, so a runtime enable has to move it into the usable queue.
      const wasInParked = !key.isRuntimeEnabled();
      key.enabled = true;
      key.runtimeDisabled = false;
      key.cooldownUntil = null;
      key.backoffLevel = 0;
      key.consecutiveAuthFailures = 0;
      if (wasInParked) this._moveToOrderTail(key.id, 'active');
      this.logger.info(`account enabled at runtime: key=${key.id} suffix=${key.keySuffix}`);
    }
    this._sendJson(res, 200, {
      ok: true,
      name: key.name,
      state: key.state(Date.now()),
    });
  }

  // ---- persistent account management ------------------------------------

  /**
   * Dispatch one of the contract's persistent account-management routes. The
   * origin was already validated by `handleRequest`; here we only enforce route
   * method, the CSRF header and the 64 KiB JSON body before touching state.
   */
  async _handleAccountManagement(req, res, route) {
    this._managementCorsHeaders(req, res, route.allow);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!route.methods.includes(req.method)) {
      res.setHeader('Allow', route.allow);
      req.resume();
      this._sendJson(res, 405, errorBody('Method not allowed', 'invalid_request_error', 'METHOD_NOT_ALLOWED'));
      return;
    }
    // CSRF guard: every actual management write must carry this custom header.
    // Cross-site simple requests cannot set it, and the preflight above does not
    // require its value (browsers do not send custom headers on preflight).
    if (req.headers['x-keypool-admin'] !== '1') {
      req.resume();
      this._sendForbidden(res);
      return;
    }
    let body;
    try {
      body = await readRequestBody(req, ADMIN_BODY_LIMIT_BYTES);
    } catch (err) {
      if (err instanceof RequestTooLargeError) {
        req.resume();
        this._sendJson(
          res,
          413,
          errorBody('Request body too large', 'invalid_request_error', 'REQUEST_BODY_TOO_LARGE'),
          { connection: 'close' },
        );
        res.once('finish', () => {
          try {
            req.destroy();
          } catch {
            /* ignore */
          }
        });
        return;
      }
      if (err instanceof ClientAbortError) return;
      throw err;
    }
    let parsed = null;
    if (body.length > 0) {
      // The contract requires JSON management bodies with a JSON content type.
      const contentType = req.headers['content-type'];
      if (typeof contentType !== 'string' || !/json/i.test(contentType)) {
        this._sendJson(res, 400, errorBody('Expected an application/json body', 'invalid_request_error', 'INVALID_REQUEST'));
        return;
      }
      try {
        parsed = JSON.parse(body.toString('utf8').replace(/^\uFEFF/, ''));
      } catch {
        this._sendJson(res, 400, errorBody('Invalid JSON body', 'invalid_request_error', 'INVALID_REQUEST'));
        return;
      }
    }
    if (route.kind === 'create') {
      await this._handleCreateAccount(res, parsed);
      return;
    }
    if (route.kind === 'order') {
      await this._handleReorderAccounts(res, parsed);
      return;
    }
    if (route.kind === 'archivedOrder') {
      await this._handleReorderArchivedAccounts(res, parsed);
      return;
    }
    let id;
    try {
      id = decodeURIComponent(route.encodedId);
    } catch {
      this._sendJson(res, 400, errorBody('Invalid account id encoding', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    if (route.kind === 'restore') {
      await this._handleRestoreAccount(res, id, parsed);
      return;
    }
    if (route.kind === 'archive') {
      await this._handleArchiveAccount(res, id, parsed);
      return;
    }
    if (req.method === 'DELETE') {
      await this._handleDeleteAccount(res, id, parsed);
      return;
    }
    await this._handlePatchAccount(res, id, parsed);
  }

  /** Public account shape returned by the management endpoints (never the key). */
  _publicAccount(key) {
    // The management responses keep the pre-existing meaning of `active` ("would
    // the next attempt select this account?"), which is now also exactly the
    // dashboard's `active` marker: the first selectable account. The contract
    // freezes this response shape without a `preferred` field.
    const active = this._firstEligible(Date.now());
    return {
      id: key.id,
      name: key.name,
      keySuffix: key.keySuffix,
      enabled: key.isRuntimeEnabled(),
      active: active !== null && active.id === key.id,
      archived: key.archived === true,
      archiveReason: key.archived ? key.archiveReason : null,
      archivedAt: key.archived ? key.archivedAt : null,
    };
  }

  _respondAccountOperationError(err, res) {
    if (err instanceof AccountOperationError) {
      this._sendJson(res, err.status, errorBody(err.message, 'invalid_request_error', err.code));
      return;
    }
    if (err instanceof ConfigWriteError) {
      this._sendJson(
        res,
        500,
        errorBody('Configuration could not be saved', 'server_error', 'CONFIG_WRITE_FAILED'),
      );
      return;
    }
    throw err;
  }

  /**
   * Run a config mutation inside the serialized queue: mutate memory, write the
   * whole account array atomically, and roll memory back if the write fails so a
   * failed save can never be reported as success.
   *
   * `mutate()` returns `{ value, rollback?, skipPersist? }`; throwing
   * `AccountOperationError` rejects the request without writing anything.
   */
  _runConfigMutation(mutate) {
    const run = this.configQueue.then(async () => {
      const outcome = mutate();
      if (outcome && outcome.skipPersist === true) return outcome.value;
      try {
        await this._writeConfigAtomically();
        return outcome ? outcome.value : undefined;
      } catch (err) {
        try {
          if (outcome && typeof outcome.rollback === 'function') outcome.rollback();
        } catch {
          /* ignore rollback failures */
        }
        try {
          this.logger.error(
            `config save failed (${(err && err.code) || 'error'}); account operation rolled back in memory`,
          );
        } catch {
          /* ignore */
        }
        throw new ConfigWriteError(err);
      }
    });
    this.configQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async _handleCreateAccount(res, parsed) {
    const input = parseCreateAccountInput(parsed);
    if (input === null) {
      this._sendJson(res, 400, errorBody('Invalid account payload', 'invalid_request_error', 'INVALID_ACCOUNT'));
      return;
    }
    let account;
    try {
      account = await this._runConfigMutation(() => {
        for (const existing of this.keys.values()) {
          if (existing.name === input.name) {
            throw new AccountOperationError(409, 'Account name already exists', 'DUPLICATE_ACCOUNT_NAME');
          }
          if (existing.key === input.key) {
            throw new AccountOperationError(409, 'Account key already exists', 'DUPLICATE_ACCOUNT_KEY');
          }
        }
        let id;
        do {
          id = `account-${crypto.randomBytes(8).toString('hex')}`;
        } while (this.keys.has(id));
        const runtime = new KeyRuntime(
          {
            id,
            name: input.name,
            key: input.key,
            keySuffix: keySuffixFor(input.key),
            enabled: true,
            archived: false,
            archiveReason: null,
            archivedAt: null,
          },
          this.config.priceByModel,
        );
        this.keys.set(id, runtime);
        this.activeOrder.push(id);
        this.logger.info(`account created: key=${id} suffix=${runtime.keySuffix}`);
        return {
          value: runtime,
          rollback: () => {
            // A brand-new account can only be archived if a request already
            // reached it while the write was pending; clean both partitions.
            this.activeOrder = this.activeOrder.filter((candidate) => candidate !== id);
            this.archivedOrder = this.archivedOrder.filter((candidate) => candidate !== id);
            this.keys.delete(id);
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    }
    this._sendJson(res, 201, { ok: true, account: this._publicAccount(account) });
  }

  /**
   * `PATCH /api/admin/accounts/:id` — the one write surface for an existing
   * account's settings: persistent enable/disable, display name, and the API key
   * itself. Any subset of `enabled`/`name`/`key` is accepted (at least one), so
   * "rename only" and "re-key only" are first-class. A key is only ever written:
   * the response carries `keySuffix`, never the key, and the request body is
   * never logged. Changing the key makes the account "unverified": its cooldown,
   * backoff, consecutive auth failures and runtime-disable flag are cleared so
   * the existing health-probe state machine evaluates the new key from scratch,
   * while usage history, calibration and the queue position stay untouched.
   *
   * Enable/disable is a *partition* move (contract §1/§4.2): disabling removes the
   * account from the usable queue and appends it to the parked partition with
   * `archived` still false, while enabling a disabled account returns it to the
   * tail of the usable queue and bumps it out of the parked partition. Only
   * `name`/`key` edits leave both partitions untouched.
   */
  async _handlePatchAccount(res, id, parsed) {
    const input = parseEditAccountInput(parsed);
    if (input === null) {
      this._sendJson(res, 400, errorBody('Invalid account payload', 'invalid_request_error', 'INVALID_ACCOUNT'));
      return;
    }
    let account;
    try {
      account = await this._runConfigMutation(() => {
        const current = this.keys.get(id);
        if (!current) throw new AccountOperationError(404, 'Unknown account', 'UNKNOWN_ACCOUNT');
        const snapshot = {
          name: current.name,
          key: current.key,
          keySuffix: current.keySuffix,
          enabled: current.enabled,
          runtimeDisabled: current.runtimeDisabled,
          cooldownUntil: current.cooldownUntil,
          backoffLevel: current.backoffLevel,
          consecutiveAuthFailures: current.consecutiveAuthFailures,
        };
        // Partition positions are rolled back with the flags so a failed write
        // can never leave the account in a different partition than its state.
        const positions = this._partitionPositions(current.id);
        const wantsArchiveEnableConflict = input.enabled === true && current.archived;
        if (wantsArchiveEnableConflict) {
          throw new AccountOperationError(409, 'Archived account must be restored instead', 'ARCHIVED_ACCOUNT');
        }
        // Uniqueness is checked against *other* accounts only: renaming an
        // account to its own name (or re-sending its own key) stays legal.
        if (input.name !== undefined && input.name !== current.name) {
          for (const other of this.keys.values()) {
            if (other.id !== current.id && other.name === input.name) {
              throw new AccountOperationError(409, 'Account name already exists', 'DUPLICATE_ACCOUNT_NAME');
            }
          }
          current.name = input.name;
        }
        if (input.key !== undefined && input.key !== current.key) {
          for (const other of this.keys.values()) {
            if (other.id !== current.id && other.key === input.key) {
              throw new AccountOperationError(409, 'Account key already exists', 'DUPLICATE_ACCOUNT_KEY');
            }
          }
          current.key = input.key;
          current.keySuffix = keySuffixFor(input.key);
          // A brand-new key is unverified: the same reset `enable` performs, so
          // the existing probe semantics decide the account's fate next round.
          current.runtimeDisabled = false;
          current.cooldownUntil = null;
          current.backoffLevel = 0;
          current.consecutiveAuthFailures = 0;
        }
        if (input.enabled !== undefined) {
          if (input.enabled) {
            const wasUsable = current.isRuntimeEnabled();
            current.enabled = true;
            current.runtimeDisabled = false;
            current.cooldownUntil = null;
            current.backoffLevel = 0;
            current.consecutiveAuthFailures = 0;
            // "启用" (including clearing a runtime disable) returns the account to
            // the tail of the usable queue and out of the parked partition.
            if (!wasUsable) this._moveToOrderTail(current.id, 'active');
          } else if (!current.archived) {
            // Disable blocks new selections but never aborts in-flight requests.
            // It also leaves the usable queue for the end of the parked partition
            // while `archived` stays false and the archive fields stay null.
            // An archived account is already out of the queue, so disabling it is
            // an idempotent no-op that must not rewrite the config file.
            const wasUsable = current.isRuntimeEnabled();
            current.enabled = false;
            if (wasUsable) this._moveToOrderTail(current.id, 'parked');
          }
        }
        const changed = current.name !== snapshot.name
          || current.key !== snapshot.key
          || current.enabled !== snapshot.enabled
          || current.runtimeDisabled !== snapshot.runtimeDisabled
          || current.cooldownUntil !== snapshot.cooldownUntil
          || current.backoffLevel !== snapshot.backoffLevel
          || current.consecutiveAuthFailures !== snapshot.consecutiveAuthFailures;
        if (!changed) {
          // Idempotent no-op (for example disabling an archived account): answer
          // with the public view and do not rewrite the config file. The partition
          // is untouched as well, so a no-op never reorders an account.
          return { value: current, skipPersist: true };
        }
        this.logger.info(
          `account updated (persisted): key=${current.id} suffix=${current.keySuffix}`
            + `${current.key !== snapshot.key ? ' rekeyed' : ''}`
            + `${current.name !== snapshot.name ? ' renamed' : ''}`
            + `${current.enabled !== snapshot.enabled ? (current.enabled ? ' enabled' : ' disabled') : ''}`,
        );
        return {
          value: current,
          rollback: () => {
            Object.assign(current, snapshot);
            // Restore both the flags and the partition memberships/positions; a
            // concurrent 402 archive is never rolled back, so an account that is
            // archived now stays in the parked partition.
            this._restorePartitionPositions(current, positions);
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    }
    this._sendJson(res, 200, { ok: true, account: this._publicAccount(account) });
  }

  /**
   * `DELETE /api/admin/accounts/:id` — permanent removal from the config, for
   * active and archived accounts alike. The runtime moves to the retired-usage
   * map instead of being discarded, so `usage.jsonl` history keeps feeding the
   * heatmap, the spending chart and the cumulative cards (contract §3.1); it is
   * gone from the queue, the archive page, `/admin/status` and every selector.
   * The config write must succeed before success is reported, and a failed write
   * restores the account, its partition and its exact queue position.
   */
  async _handleDeleteAccount(res, id, parsed) {
    if (parsed !== null && (!isPlainObject(parsed) || Object.keys(parsed).length !== 0)) {
      this._sendJson(res, 400, errorBody('Delete expects an empty JSON object', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    let removed;
    try {
      removed = await this._runConfigMutation(() => {
        const current = this.keys.get(id);
        if (!current) throw new AccountOperationError(404, 'Unknown account', 'UNKNOWN_ACCOUNT');
        const publicView = { id: current.id, name: current.name, keySuffix: current.keySuffix };
        const activeIndex = this.activeOrder.indexOf(id);
        const archivedIndex = this.archivedOrder.indexOf(id);
        this.keys.delete(id);
        if (activeIndex >= 0) this.activeOrder.splice(activeIndex, 1);
        if (archivedIndex >= 0) this.archivedOrder.splice(archivedIndex, 1);
        this.retiredUsage.set(id, current);
        this.pendingManualArchives.delete(id);
        this.autoArchiveDuringManual.delete(id);
        this.logger.info(
          `account deleted (persisted): key=${id} suffix=${publicView.keySuffix}; usage history kept in aggregates`,
        );
        return {
          value: publicView,
          rollback: () => {
            this.retiredUsage.delete(id);
            this.keys.set(id, current);
            // Restore the account into the partition its (unchanged) flags belong
            // to: usable queue for `enabled && !archived`, parked otherwise.
            if (current.isRuntimeEnabled()) {
              this.activeOrder.splice(Math.min(activeIndex >= 0 ? activeIndex : this.activeOrder.length, this.activeOrder.length), 0, id);
            } else {
              this.archivedOrder.splice(Math.min(archivedIndex >= 0 ? archivedIndex : this.archivedOrder.length, this.archivedOrder.length), 0, id);
            }
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    }
    this._sendJson(res, 200, { ok: true, account: removed });
  }

  async _handleReorderAccounts(res, parsed) {
    if (!isPlainObject(parsed) || Object.keys(parsed).length !== 1 || !Array.isArray(parsed.ids)) {
      this._sendJson(res, 400, errorBody('Invalid account order', 'invalid_request_error', 'INVALID_ORDER'));
      return;
    }
    const requestedIds = parsed.ids;
    if (requestedIds.some((id) => typeof id !== 'string')) {
      this._sendJson(res, 400, errorBody('Invalid account order', 'invalid_request_error', 'INVALID_ORDER'));
      return;
    }
    try {
      await this._runConfigMutation(() => {
        const expected = this._activeAccountIds();
        const expectedSet = new Set(expected);
        const seen = new Set();
        if (requestedIds.length !== expected.length) {
          throw new AccountOperationError(400, 'Account order must contain every usable account once', 'INVALID_ORDER');
        }
        for (const id of requestedIds) {
          if (!expectedSet.has(id) || seen.has(id)) {
            throw new AccountOperationError(
              400,
              'Account order must contain every usable account once',
              'INVALID_ORDER',
            );
          }
          seen.add(id);
        }
        const previousOrder = this.activeOrder.slice();
        this.activeOrder = requestedIds.slice();
        this.logger.info(`account priority order saved: ${this.activeOrder.join(',')}`);
        return {
          rollback: () => {
            // A 402 archive (or a disable) can run while this write is pending, so
            // the snapshot alone is stale: rebuild the usable queue from it while
            // keeping every account that is not usable any more out (automatic
            // archives and partition moves are never rolled back), and never emit
            // an id twice.
            const restored = [];
            const seen = new Set();
            const consider = (candidate) => {
              const key = this.keys.get(candidate);
              if (!key || !key.isRuntimeEnabled() || seen.has(candidate)) return;
              seen.add(candidate);
              restored.push(candidate);
            };
            for (const candidate of previousOrder) consider(candidate);
            for (const candidate of this.activeOrder) consider(candidate);
            this.activeOrder = restored;
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    }
    // Report the live active order after the write: an automatic archive that
    // interleaved with the write may legitimately have removed an id meanwhile.
    this._sendJson(res, 200, { ok: true, ids: this._activeAccountIds() });
  }

  /**
   * Archived-partition ordering: `PUT /api/admin/accounts/archived-order`
   * (docs/contracts/account-management.md §4.8).
   *
   * Mirrors `_handleReorderAccounts` exactly — full-set validation, serialized
   * config mutation, atomic write, rollback on failure — but only rewrites the
   * relative order of archived accounts; the active partition keeps its order.
   */
  async _handleReorderArchivedAccounts(res, parsed) {
    if (!isPlainObject(parsed) || Object.keys(parsed).length !== 1 || !Array.isArray(parsed.ids)) {
      this._sendJson(res, 400, errorBody('Invalid archived account order', 'invalid_request_error', 'INVALID_ORDER'));
      return;
    }
    const requestedIds = parsed.ids;
    if (requestedIds.some((id) => typeof id !== 'string')) {
      this._sendJson(res, 400, errorBody('Invalid archived account order', 'invalid_request_error', 'INVALID_ORDER'));
      return;
    }
    try {
      await this._runConfigMutation(() => {
        const expected = this._parkedAccountIds();
        const expectedSet = new Set(expected);
        const seen = new Set();
        if (requestedIds.length !== expected.length) {
          throw new AccountOperationError(
            400,
            'Archived order must contain every parked account once',
            'INVALID_ORDER',
          );
        }
        for (const id of requestedIds) {
          if (!expectedSet.has(id) || seen.has(id)) {
            throw new AccountOperationError(
              400,
              'Archived order must contain every parked account once',
              'INVALID_ORDER',
            );
          }
          seen.add(id);
        }
        const previousOrder = this.archivedOrder.slice();
        this.archivedOrder = requestedIds.slice();
        this.logger.info(`archived account order saved: ${this.archivedOrder.join(',')}`);
        return {
          rollback: () => {
            // An automatic 402 archive (or a restore/disable) can run while this
            // write is pending, so the snapshot alone is stale: rebuild the parked
            // partition from it while keeping every account that is parked now
            // (real archive/partition changes are never rolled back) and never
            // emit a duplicate id.
            const restored = [];
            const seenRestored = new Set();
            const consider = (candidate) => {
              const key = this.keys.get(candidate);
              if (!key || key.isRuntimeEnabled() || seenRestored.has(candidate)) return;
              seenRestored.add(candidate);
              restored.push(candidate);
            };
            for (const candidate of previousOrder) consider(candidate);
            for (const candidate of this.archivedOrder) consider(candidate);
            this.archivedOrder = restored;
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    }
    this._sendJson(res, 200, { ok: true, ids: this._parkedAccountIds() });
  }

  async _handleRestoreAccount(res, id, parsed) {
    if (parsed !== null && (!isPlainObject(parsed) || Object.keys(parsed).length !== 0)) {
      this._sendJson(res, 400, errorBody('Restore expects an empty JSON object', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    let account;
    try {
      account = await this._runConfigMutation(() => {
        const current = this.keys.get(id);
        if (!current) throw new AccountOperationError(404, 'Unknown account', 'UNKNOWN_ACCOUNT');
        if (!current.archived) {
          // Idempotent: never move an already-active account to the head.
          return { value: current, skipPersist: true };
        }
        const snapshot = {
          enabled: current.enabled,
          runtimeDisabled: current.runtimeDisabled,
          cooldownUntil: current.cooldownUntil,
          backoffLevel: current.backoffLevel,
          consecutiveAuthFailures: current.consecutiveAuthFailures,
          archived: current.archived,
          archiveReason: current.archiveReason,
          archivedAt: current.archivedAt,
          archivedIndex: this.archivedOrder.indexOf(id),
          activeIndex: this.activeOrder.indexOf(id),
        };
        // Restore always returns the account to the tail of the usable queue and
        // removes it from the parked partition (contract §1/§4.4).
        this._moveToOrderTail(id, 'active');
        current.archived = false;
        current.archiveReason = null;
        current.archivedAt = null;
        current.enabled = true;
        current.runtimeDisabled = false;
        current.cooldownUntil = null;
        current.backoffLevel = 0;
        current.consecutiveAuthFailures = 0;
        this.logger.info(`account restored to the pool tail: key=${current.id} suffix=${current.keySuffix}`);
        return {
          value: current,
          rollback: () => {
            Object.assign(current, {
              enabled: snapshot.enabled,
              runtimeDisabled: snapshot.runtimeDisabled,
              cooldownUntil: snapshot.cooldownUntil,
              backoffLevel: snapshot.backoffLevel,
              consecutiveAuthFailures: snapshot.consecutiveAuthFailures,
              archived: snapshot.archived,
              archiveReason: snapshot.archiveReason,
              archivedAt: snapshot.archivedAt,
            });
            // A 402 from an older in-flight request can re-archive this same
            // account while the restore write is pending; dedupe its archived
            // entry before restoring the snapshot position so it is listed once.
            // Other accounts' automatic archives stay untouched (their entries
            // are only filtered/kept, never moved).
            this.activeOrder = this.activeOrder.filter((candidate) => candidate !== id);
            const remaining = this.archivedOrder.filter((candidate) => candidate !== id);
            const insertIndex =
              snapshot.archivedIndex >= 0
                ? Math.min(snapshot.archivedIndex, remaining.length)
                : remaining.length;
            remaining.splice(insertIndex, 0, id);
            this.archivedOrder = remaining;
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    }
    this._sendJson(res, 200, { ok: true, account: this._publicAccount(account) });
  }

  /**
   * Manual "balance exhausted" confirmation: `POST /api/admin/accounts/:id/archive`.
   *
   * Reuses the automatic-402 runtime archive transition, but unlike the automatic
   * path it must wait for the config write: only a persisted archive may report
   * `ok:true`. A failed write rolls the in-memory state back (including the
   * priority position) and returns `CONFIG_WRITE_FAILED`, so a manual archive is
   * never left "memory only". An already-archived account answers idempotently
   * without moving again or touching `archivedAt`. In-flight attempts are never
   * aborted; automatic 402 archives that interleave the pending write stay
   * archived because the rollback only restores this one account.
   */
  async _handleArchiveAccount(res, id, parsed) {
    if (parsed !== null && (!isPlainObject(parsed) || Object.keys(parsed).length !== 0)) {
      this._sendJson(res, 400, errorBody('Archive expects an empty JSON object', 'invalid_request_error', 'INVALID_REQUEST'));
      return;
    }
    let account;
    this.pendingManualArchives.set(id, (this.pendingManualArchives.get(id) ?? 0) + 1);
    try {
      account = await this._runConfigMutation(() => {
        const current = this.keys.get(id);
        if (!current) throw new AccountOperationError(404, 'Unknown account', 'UNKNOWN_ACCOUNT');
        if (current.archived) {
          // Idempotent: keep the original archive time and skip the rewrite.
          return { value: current, skipPersist: true };
        }
        const snapshot = this._applyArchiveState(current, ACCOUNT_ARCHIVE_REASON);
        this.logger.warn(
          `account archived manually: key=${current.id} suffix=${current.keySuffix} reason=${ACCOUNT_ARCHIVE_REASON}; excluded from selection and health probes`,
        );
        return {
          value: current,
          rollback: () => {
            if (this.autoArchiveDuringManual.has(current.id)) {
              // A 402 independently proved this account is exhausted while the
              // manual write was pending. Never resurrect it: keep the archive
              // and persist it through the automatic-archive queue instead.
              this.logger.warn(
                `manual archive write failed but a concurrent 402 confirmed exhaustion; archive kept: key=${current.id} suffix=${current.keySuffix}`,
              );
              this._persistArchiveInBackground('config save failed after a concurrent 402 confirmed a manual archive');
              return;
            }
            this._rollbackArchiveState(current, snapshot);
          },
        };
      });
    } catch (err) {
      this._respondAccountOperationError(err, res);
      return;
    } finally {
      const remaining = (this.pendingManualArchives.get(id) ?? 1) - 1;
      if (remaining > 0) this.pendingManualArchives.set(id, remaining);
      else this.pendingManualArchives.delete(id);
      this.autoArchiveDuringManual.delete(id);
    }
    this._sendJson(res, 200, { ok: true, account: this._publicAccount(account) });
  }

  /**
   * Usable-queue ids (`enabled && !archived`, and not runtime-disabled), emitted
   * at most once. This is the defensive truth boundary: even if a rollback raced
   * an automatic archive or a partition move and left a stale id in
   * `activeOrder`, a parked account is never reported or persisted as usable.
   */
  _activeAccountIds() {
    const ids = [];
    const seen = new Set();
    for (const id of this.activeOrder) {
      const key = this.keys.get(id);
      if (!key || !key.isRuntimeEnabled() || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    // Defensive: a usable account missing from the order must still appear once.
    for (const key of this.keys.values()) {
      if (!key.isRuntimeEnabled() || seen.has(key.id)) continue;
      seen.add(key.id);
      ids.push(key.id);
    }
    return ids;
  }

  /**
   * Parked-partition ids (disabled or exhausted) in their persisted/display order
   * (contract §1/§4.8). Disabled (`archived === false && enabled === false`) and
   * exhausted (`archived === true`) rows share one order. Mirrors
   * `_activeAccountIds`: ids that became usable again (enabled/restored or
   * deleted) are skipped, a duplicated id is emitted once, and a parked account
   * that is somehow missing from `archivedOrder` still appears once at the end.
   */
  _parkedAccountIds() {
    const ids = [];
    const seen = new Set();
    for (const id of this.archivedOrder) {
      const key = this.keys.get(id);
      if (!key || key.isRuntimeEnabled() || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    for (const key of this.keys.values()) {
      if (key.isRuntimeEnabled() || seen.has(key.id)) continue;
      seen.add(key.id);
      ids.push(key.id);
    }
    return ids;
  }

  /**
   * Persisted/dashboard order: usable accounts in priority order followed by the
   * parked partition, with every id emitted exactly once. A parked account always
   * lands in the parked partition, so a rollback can never persist a duplicate id
   * or resurrect a disabled/archived account as usable.
   */
  _orderedAccountIds() {
    const active = this._activeAccountIds();
    const seen = new Set(active);
    const ids = [...active];
    for (const id of this._parkedAccountIds()) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }

  /**
   * Where the account currently sits inside both partitions. Manual partition
   * moves (disable/enable) snapshot this so a failed config write can restore the
   * exact position instead of reshuffling the partition.
   */
  _partitionPositions(id) {
    return {
      activeIndex: this.activeOrder.indexOf(id),
      archivedIndex: this.archivedOrder.indexOf(id),
    };
  }

  /**
   * Move an account to the tail of one partition, removing every other occurrence
   * first so an id can never be listed twice (§1: both partitions and the
   * persisted `keys[]` order always change in the same transaction).
   */
  _moveToOrderTail(id, partition) {
    this.activeOrder = this.activeOrder.filter((candidate) => candidate !== id);
    this.archivedOrder = this.archivedOrder.filter((candidate) => candidate !== id);
    if (partition === 'parked') this.archivedOrder.push(id);
    else this.activeOrder.push(id);
  }

  /**
   * Undo `_moveToOrderTail` after a failed config write: put the account back into
   * the partition its restored flags belong to, at its snapshot position (or the
   * tail when the snapshot had none). A concurrent 402 archive is never rolled
   * back, so an account that is archived right now stays parked.
   */
  _restorePartitionPositions(key, positions) {
    const id = key.id;
    this.activeOrder = this.activeOrder.filter((candidate) => candidate !== id);
    this.archivedOrder = this.archivedOrder.filter((candidate) => candidate !== id);
    if (!key.isRuntimeEnabled()) {
      const index = positions.archivedIndex >= 0 ? positions.archivedIndex : this.archivedOrder.length;
      this.archivedOrder.splice(Math.min(index, this.archivedOrder.length), 0, id);
      return;
    }
    const index = positions.activeIndex >= 0 ? positions.activeIndex : this.activeOrder.length;
    this.activeOrder.splice(Math.min(index, this.activeOrder.length), 0, id);
  }

  _serializeAccount(key) {
    return {
      id: key.id,
      name: key.name,
      key: key.key,
      enabled: key.enabled,
      archived: key.archived === true,
      archiveReason: key.archived ? ACCOUNT_ARCHIVE_REASON : null,
      archivedAt: key.archived ? key.archivedAt : null,
    };
  }

  _serializedKeys() {
    const keys = [];
    for (const id of this._orderedAccountIds()) {
      const key = this.keys.get(id);
      if (key) keys.push(this._serializeAccount(key));
    }
    return keys;
  }

  /** Full JSON object written back to KEYPOOL_CONFIG, preserving other config semantics. */
  _buildConfigFileObject() {
    const raw = this.config.rawConfig;
    let base = null;
    if (isPlainObject(raw)) {
      try {
        base = JSON.parse(JSON.stringify(raw));
      } catch {
        base = null;
      }
    }
    if (!isPlainObject(base)) {
      base = {
        upstream: this.config.upstream,
        port: this.config.port,
        healthCheckIntervalMs: this.config.healthCheckIntervalMs,
        maxAttempts: this.config.maxAttempts,
        requestBodyLimitBytes: this.config.requestBodyLimitBytes,
        connectTimeoutMs: this.config.connectTimeoutMs,
        responseHeaderTimeoutMs: this.config.responseHeaderTimeoutMs,
        idleTimeoutMs: this.config.idleTimeoutMs,
        cooldownBaseMs: this.config.cooldownBaseMs,
        cooldownMaxMs: this.config.cooldownMaxMs,
        modelPrices: this.config.modelPrices.map((price) => ({
          model: price.model,
          inputCnyPerMillion: price.inputCnyPerMillion,
          outputCnyPerMillion: price.outputCnyPerMillion,
          cachedInputCnyPerMillion: price.cachedInputCnyPerMillion,
          ...(price.tiers ? { tiers: price.tiers.map((tier) => ({ ...tier })) } : {}),
          ...(price.offPeak ? { offPeak: { ...price.offPeak } } : {}),
        })),
      };
    }
    base.keys = this._serializedKeys();
    return base;
  }

  /**
   * Serialized atomic config replacement: write a same-directory temporary file
   * (UTF-8, no BOM, no key material in its name) and rename it over the config.
   * The temporary file is removed on failure so a partial config never becomes
   * the live one.
   */
  async _writeConfigAtomically() {
    const configObject = this._buildConfigFileObject();
    const text = `${JSON.stringify(configObject, null, 2)}\n`;
    const temporaryPath = path.join(
      path.dirname(this.configPath),
      `.${path.basename(this.configPath)}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`,
    );
    try {
      await fsp.writeFile(temporaryPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      // Tighten the temporary file's ACL before it becomes the live config; the
      // rename preserves the restricted ACL. Awaiting it also avoids racing the
      // next atomic replacement against an icacls handle on the target file.
      await this._hardenConfigAcl(temporaryPath);
      await this._renameConfigWithRetry(temporaryPath);
    } catch (err) {
      try {
        await fsp.unlink(temporaryPath);
      } catch {
        /* best effort cleanup */
      }
      throw err;
    }
    this.config.rawConfig = configObject;
  }

  /**
   * Rename a fully written temporary file over a live file. Windows can briefly
   * report a sharing violation while another process (for example the
   * best-effort icacls refresh, a virus scanner or an editor) has the target
   * open, so transient errors are retried a few times before failing the write.
   */
  async _renameFileWithRetry(temporaryPath, targetPath) {
    await renameFileWithRetry(temporaryPath, targetPath);
  }

  /**
   * Rename a fully written temporary file over the live config. Windows can
   * briefly report a sharing violation while another process (for example the
   * best-effort icacls refresh, a virus scanner or an editor) has the target
   * open, so transient errors are retried a few times before failing the write.
   */
  async _renameConfigWithRetry(temporaryPath) {
    await this._renameFileWithRetry(temporaryPath, this.configPath);
  }

  /** Persist the current account state without a manual mutation (402 archives). */
  _persistConfigAfterAutoArchive() {
    const run = this.configQueue.then(() => this._writeConfigAtomically());
    this.configQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Synchronous runtime half of archiving, shared by the automatic 402 archive
   * and the manual `POST /api/admin/accounts/:id/archive` endpoint: remove every
   * active occurrence immediately (so no new attempt can select the account while
   * a serialized config write is pending), append it to the archived partition
   * once, and clear the runtime retry state. In-flight attempts are untouched.
   *
   * Returns a rollback snapshot, or `null` when the account is already archived.
   */
  _applyArchiveState(key, reason = ACCOUNT_ARCHIVE_REASON, archivedAt = new Date().toISOString()) {
    if (!key || key.archived) return null;
    const snapshot = {
      activeOrder: this.activeOrder.slice(),
      archivedIndex: this.archivedOrder.indexOf(key.id),
      enabled: key.enabled,
      runtimeDisabled: key.runtimeDisabled,
      cooldownUntil: key.cooldownUntil,
      backoffLevel: key.backoffLevel,
      consecutiveAuthFailures: key.consecutiveAuthFailures,
      archiveReason: key.archiveReason,
      archivedAt: key.archivedAt,
    };
    // New archives always land at the end of the parked partition, even when the
    // account was already parked as "disabled" (§4.5/§4.8); an already-exhausted
    // account never reaches this branch (`key.archived` returns null above), so a
    // repeated archive can never move it.
    this._moveToOrderTail(key.id, 'parked');
    key.archived = true;
    key.archiveReason = reason;
    key.archivedAt = archivedAt;
    key.runtimeDisabled = false;
    key.cooldownUntil = null;
    key.backoffLevel = 0;
    key.consecutiveAuthFailures = 0;
    return snapshot;
  }

  /**
   * Undo a *manual* archive whose config write failed. Automatic 402 archives
   * that happened while the write was pending must never be rolled back, so the
   * active partition is rebuilt from the pre-archive snapshot while excluding
   * every account whose key is now archived, and the archived partition is
   * restored without duplicating ids. Automatic archives may have removed other
   * ids from `activeOrder` meanwhile; those stay archived.
   */
  _rollbackArchiveState(key, snapshot) {
    Object.assign(key, {
      archived: false,
      archiveReason: snapshot.archiveReason,
      archivedAt: snapshot.archivedAt,
      enabled: snapshot.enabled,
      runtimeDisabled: snapshot.runtimeDisabled,
      cooldownUntil: snapshot.cooldownUntil,
      backoffLevel: snapshot.backoffLevel,
      consecutiveAuthFailures: snapshot.consecutiveAuthFailures,
    });
    const remaining = this.archivedOrder.filter((candidate) => candidate !== key.id);
    const insertIndex = snapshot.archivedIndex >= 0 ? Math.min(snapshot.archivedIndex, remaining.length) : -1;
    if (insertIndex >= 0) remaining.splice(insertIndex, 0, key.id);
    this.archivedOrder = remaining;
    const restored = [];
    const seen = new Set();
    const consider = (candidate) => {
      const current = this.keys.get(candidate);
      if (!current || !current.isRuntimeEnabled() || seen.has(candidate)) return;
      seen.add(candidate);
      restored.push(candidate);
    };
    for (const candidate of snapshot.activeOrder) consider(candidate);
    for (const candidate of this.activeOrder) consider(candidate);
    this.activeOrder = restored;
  }

  /** Persist the archived state in the serialized queue; failure only logs safely. */
  _persistArchiveInBackground(errorPrefix) {
    this._persistConfigAfterAutoArchive().catch((err) => {
      try {
        this.logger.error(`${errorPrefix} (${(err && err.code) || 'error'}); archived state kept in memory`);
      } catch {
        /* ignore */
      }
    });
  }

  /**
   * Automatic archive (business response or health probe returned 402). Blocks
   * selection synchronously, then persists on the serialized queue. A failed
   * write keeps the archived state in memory (contract: automatic archives never
   * depend on the write succeeding) and is only reported in the safe log.
   *
   * A 402 that proves exhaustion while a *manual* archive of the same account is
   * waiting for its config write is remembered as independent evidence: if that
   * manual write fails, its rollback must not resurrect the account (see
   * `_handleArchiveAccount`).
   */
  _archiveAccount(key, reason = ACCOUNT_ARCHIVE_REASON) {
    if (!key) return false;
    const manualArchivePending = (this.pendingManualArchives.get(key.id) ?? 0) > 0;
    if (manualArchivePending) this.autoArchiveDuringManual.add(key.id);
    if (key.archived) {
      // The manual transition already applied the archive (or an earlier archive
      // exists); an automatic persist is unnecessary/duplicated.
      if (manualArchivePending) {
        this.logger.warn(
          `402 confirmed an account whose manual archive is pending: key=${key.id} suffix=${key.keySuffix}; archive kept`,
        );
      }
      return false;
    }
    const snapshot = this._applyArchiveState(key, reason);
    if (snapshot === null) return false;
    this.logger.warn(
      `account archived: key=${key.id} suffix=${key.keySuffix} reason=${reason}; excluded from selection and health probes`,
    );
    this._persistArchiveInBackground('config save failed after automatic archive');
    return true;
  }

  // ---- key selection & state machine ------------------------------------

  /**
   * First account in configured priority order that can take a business
   * attempt right now: non-archived, runtime-enabled, not cooling down and not
   * already attempted by this request. Concurrency deliberately does not skip
   * ahead to the next account (the contract replaced least-inFlight/LRU).
   */
  _firstEligible(now, excludeIds = null) {
    for (const id of this.activeOrder) {
      const key = this.keys.get(id);
      if (!key || key.archived) continue;
      if (!key.isRuntimeEnabled()) continue;
      key.refreshCooldown(now);
      if (key.cooldownUntil !== null && key.cooldownUntil > now) continue;
      if (excludeIds !== null && excludeIds.has(id)) continue;
      return key;
    }
    return null;
  }

  _selectKey(excludeIds, now) {
    return this._firstEligible(now, excludeIds);
  }

  /**
   * Dashboard/management account markers (see contract section 3).
   *
   * Both markers are pure queue-position labels over the currently selectable
   * accounts. Eligibility is exactly the routing rule (non-archived,
   * runtime-enabled, not cooling down):
   *
   * 1. `active` ("使用中") is the first selectable account — the one the next
   *    business attempt would pick;
   * 2. `preferred` ("优先") is the second selectable account;
   * 3. with exactly one selectable account only `active` is set;
   * 4. with no selectable account both markers are null.
   *
   * `lastUsedAt`, the usage ledger replay and in-flight business attempts have no
   * influence: sorting swaps the labels immediately, without waiting for a real
   * request, and an old "recently used" account cannot reappear as active.
   * Manual enable/disable, sorting and archiving never abort requests already
   * running; they only change which accounts are selectable.
   */
  _accountMarkers(now) {
    const active = this._firstEligible(now);
    if (active === null) return { active: null, preferred: null };
    const preferred = this._firstEligible(now, new Set([active.id]));
    return { active, preferred };
  }

  _applyCooldown(key) {
    key.backoffLevel = Math.min(key.backoffLevel + 1, 30);
    let delay = this.config.cooldownBaseMs;
    for (let level = 1; level < key.backoffLevel; level += 1) {
      delay = Math.min(delay * 2, this.config.cooldownMaxMs);
    }
    delay = Math.min(delay, this.config.cooldownMaxMs);
    key.cooldownUntil = Date.now() + delay;
    this.logger.warn(
      `key=${key.id} suffix=${key.keySuffix} cooling for ${delay}ms (backoffLevel=${key.backoffLevel})`,
    );
  }

  _applyAuthStrike(key) {
    key.consecutiveAuthFailures += 1;
    if (key.consecutiveAuthFailures >= 3 && !key.runtimeDisabled) {
      key.runtimeDisabled = true;
      key.cooldownUntil = null;
      key.backoffLevel = 0;
      this.logger.warn(
        `key=${key.id} suffix=${key.keySuffix} disabled after ${key.consecutiveAuthFailures} consecutive auth failures`,
      );
    }
  }

  _applyRetryState(key, result) {
    if (result.type !== 'retryable-http') return; // 5xx / network / timeout: no cooldown
    const status = result.status;
    if (status === 402) {
      // Balance exhausted: archive this account immediately instead of waiting
      // for three auth failures. `_archiveAccount` blocks selection first and
      // then persists the account array serially.
      this._archiveAccount(key, ACCOUNT_ARCHIVE_REASON);
      return;
    }
    if (status === 401) {
      this._applyAuthStrike(key);
      if (!key.runtimeDisabled) this._applyCooldown(key);
    } else if (status === 403 || status === 429) {
      this._applyCooldown(key);
    }
  }

  _markSuccess(key) {
    const changed = key.backoffLevel !== 0 || key.consecutiveAuthFailures !== 0 || key.cooldownUntil !== null;
    key.backoffLevel = 0;
    key.consecutiveAuthFailures = 0;
    key.cooldownUntil = null;
    if (changed) {
      this.logger.info(`key=${key.id} suffix=${key.keySuffix} recovered after success`);
    }
  }

  // ---- proxy request pipeline -------------------------------------------

  async handleProxy(req, res) {
    let body;
    try {
      body = await readRequestBody(req, this.config.requestBodyLimitBytes);
    } catch (err) {
      if (err instanceof RequestTooLargeError) {
        req.resume();
        this._sendJson(
          res,
          413,
          errorBody('Request body too large', 'invalid_request_error', 'REQUEST_BODY_TOO_LARGE'),
          { connection: 'close' },
        );
        res.once('finish', () => {
          try {
            req.destroy();
          } catch {
            /* ignore */
          }
        });
        return;
      }
      if (err instanceof ClientAbortError) return;
      throw err;
    }

    const ctx = {
      req,
      res,
      body,
      requestId: crypto.randomUUID(),
      model: extractRequestModel(body, req.headers),
      attempts: 0,
      usedKeyIds: new Set(),
      clientGone: false,
      currentUpstream: null,
      responseStarted: false,
    };
    res.on('close', () => {
      if (!res.writableEnded) {
        ctx.clientGone = true;
        const upstream = ctx.currentUpstream;
        if (upstream) {
          try {
            upstream.destroy(new ClientAbortError());
          } catch {
            /* ignore */
          }
        }
      }
    });

    let lastFailure = null;
    while (ctx.attempts < this.config.maxAttempts && !ctx.clientGone) {
      const key = this._selectKey(ctx.usedKeyIds, Date.now());
      if (!key) break;
      ctx.attempts += 1;
      ctx.usedKeyIds.add(key.id);
      key.inFlight += 1;
      key.lastUsedAt = Date.now();
      this.logger.info(
        `attempt ${ctx.attempts}/${this.config.maxAttempts} request=${ctx.requestId} key=${key.id} suffix=${key.keySuffix}`,
      );
      let result;
      try {
        result = await this._performAttempt(ctx, key);
      } catch {
        result = { type: 'network', latencyMs: 0 };
      } finally {
        key.inFlight = Math.max(0, key.inFlight - 1);
        ctx.currentUpstream = null;
      }

      if (result.type === 'client-aborted') {
        if (result.status !== null && result.status !== undefined) {
          this._recordUsage(ctx, key, {
            status: result.status,
            usage: result.usage || null,
            model: result.model || null,
            outcome: 'aborted',
            attempt: ctx.attempts,
            latencyMs: result.latencyMs,
          });
        }
        this.logger.info(
          `attempt aborted by client request=${ctx.requestId} key=${key.id} suffix=${key.keySuffix} status=${result.status ?? 'none'}`,
        );
        return;
      }

      if (result.type === 'final') {
        this._recordUsage(ctx, key, {
          status: result.status,
          usage: result.usage || null,
          model: result.model || null,
          outcome: result.outcome === 'success' ? 'success' : result.outcome === 'aborted' ? 'aborted' : 'error',
          attempt: ctx.attempts,
          latencyMs: result.latencyMs,
        });
        if (result.outcome === 'success') this._markSuccess(key);
        else if (result.outcome === 'error' && result.committedFailure) key.fails += 1;
        this.logger.info(
          `attempt complete request=${ctx.requestId} key=${key.id} suffix=${key.keySuffix} status=${result.status} outcome=${result.outcome} latencyMs=${result.latencyMs}`,
        );
        return;
      }

      // Failure before any bytes were committed to the client.
      key.fails += 1;
      this._applyRetryState(key, result);
      if (result.type === 'retryable-http') {
        this._recordUsage(ctx, key, {
          status: result.status,
          usage: result.usage || null,
          model: result.model || null,
          outcome: 'error',
          attempt: ctx.attempts,
          latencyMs: result.latencyMs,
        });
      } else if (result.status !== null && result.status !== undefined) {
        // Headers arrived but the body / stream failed before we committed:
        // the upstream HTTP response still exists, so it gets exactly one row.
        this._recordUsage(ctx, key, {
          status: result.status,
          usage: result.usage || null,
          model: result.model || null,
          outcome: 'error',
          attempt: ctx.attempts,
          latencyMs: result.latencyMs,
        });
      }
      this.logger.warn(
        `attempt failed request=${ctx.requestId} key=${key.id} suffix=${key.keySuffix} kind=${result.type} status=${result.status ?? 'none'} latencyMs=${result.latencyMs}`,
      );
      lastFailure = { result };
      if (ctx.clientGone) return;
    }

    if (ctx.clientGone) return;

    if (!lastFailure) {
      this.logger.warn(`no available key request=${ctx.requestId}`);
      this._sendJson(
        res,
        503,
        errorBody('No available API key', 'service_unavailable_error', 'NO_AVAILABLE_KEY'),
      );
      return;
    }

    const failure = lastFailure.result;
    if (failure.type === 'retryable-http') {
      this._forwardBufferedResponse(res, failure.status, failure.headers, failure.body);
      return;
    }
    if (failure.type === 'timeout') {
      this._sendJson(res, 504, errorBody('Upstream timeout', 'api_error', 'GATEWAY_TIMEOUT'));
      return;
    }
    this._sendJson(res, 502, errorBody('Upstream network error', 'api_error', 'BAD_GATEWAY'));
  }

  _forwardBufferedResponse(res, status, upstreamHeaders, body) {
    if (res.headersSent || res.writableEnded) {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
      return;
    }
    const headers = filterEndToEndHeaders(upstreamHeaders);
    headers['content-length'] = String(body.length);
    try {
      res.writeHead(status, headers);
      res.end(body);
    } catch {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  _recordUsage(ctx, key, { status, usage, model, outcome, attempt, latencyMs }) {
    const normalized = usage || { promptTokens: 0, completionTokens: 0, cacheTokens: 0, totalTokens: 0 };
    const tsMs = Date.now();
    // Cache-hit tokens are already included in promptTokens; they are recorded
    // separately for pricing but are never added to the token totals again.
    let cacheTokens = safeNonNegativeInt(normalized.cacheTokens);
    if (cacheTokens > normalized.promptTokens) cacheTokens = normalized.promptTokens;
    const record = {
      ts: new Date(tsMs).toISOString(),
      requestId: ctx.requestId,
      attempt,
      keyId: key.id,
      key: key.name,
      keySuffix: key.keySuffix,
      // Pricing prefers the upstream response model (aliases/routing may map the
      // request model); fall back to the request model only when absent.
      model: model || ctx.model || null,
      status,
      promptTokens: normalized.promptTokens,
      completionTokens: normalized.completionTokens,
      cacheTokens,
      totalTokens: normalized.totalTokens,
      latencyMs: Number.isFinite(latencyMs) ? latencyMs : 0,
      outcome,
    };
    this.usageStore.append(record);
    key.recordUsage({
      tsMs,
      model: record.model,
      promptTokens: record.promptTokens,
      completionTokens: record.completionTokens,
      cacheTokens: record.cacheTokens,
      totalTokens: record.totalTokens,
    });
  }

  _isRetryableStatus(status) {
    if (!Number.isInteger(status)) return false;
    if (status === 401 || status === 402 || status === 403 || status === 429) return true;
    return status >= 500 && status <= 599;
  }

  _extractAttemptUsage(attempt) {
    if (attempt.usageResult) return attempt.usageResult;
    let usage = null;
    let model = null;
    if (attempt.sseParser) {
      const parsed = attempt.sseParser.end();
      usage = normalizeUsage(parsed.usage);
      model = parsed.model;
    } else if (attempt.isJson && !attempt.jsonOverflow) {
      const parsed = parseJsonUsageBuffer(Buffer.concat(attempt.jsonChunks));
      usage = parsed.usage;
      model = parsed.model;
    }
    attempt.usageResult = { usage, model };
    return attempt.usageResult;
  }

  _collectAttemptChunk(attempt, chunk) {
    if (attempt.sseParser) {
      attempt.sseParser.push(chunk);
      return;
    }
    if (!attempt.isJson) return;
    if (attempt.jsonOverflow) return;
    attempt.jsonBytes += chunk.length;
    if (attempt.jsonBytes > this.config.requestBodyLimitBytes) {
      attempt.jsonOverflow = true;
      attempt.jsonChunks = [];
      return;
    }
    attempt.jsonChunks.push(chunk);
  }

  _buildUpstreamHeaders(reqHeaders, key, body) {
    const connectionTokens = headerTokens(reqHeaders.connection);
    const headers = {};
    for (const [name, value] of Object.entries(reqHeaders)) {
      const lower = name.toLowerCase();
      if (lower === 'host' || lower === 'authorization' || lower === 'content-length' || lower === 'expect') {
        continue;
      }
      if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) continue;
      headers[lower] = value;
    }
    headers.host = this.config.upstreamUrl.host;
    headers.authorization = `Bearer ${key.key}`;
    headers['accept-encoding'] = 'identity';
    const hadBodyHeaders =
      reqHeaders['content-length'] !== undefined || reqHeaders['transfer-encoding'] !== undefined;
    if ((body && body.length > 0) || hadBodyHeaders) {
      headers['content-length'] = String(body ? body.length : 0);
    }
    return headers;
  }

  _performAttempt(ctx, key) {
    return new Promise((resolve) => {
      const cfg = this.config;
      const attempt = {
        startMs: Date.now(),
        settled: false,
        status: null,
        committed: false,
        timeoutKind: null,
        upstreamReq: null,
        upstreamRes: null,
        connectTimer: null,
        headerTimer: null,
        idleTimer: null,
        sseParser: null,
        jsonChunks: [],
        jsonBytes: 0,
        jsonOverflow: false,
        isSse: false,
        isJson: false,
        usageResult: null,
        latencyMs: 0,
      };

      const clearTimer = (name) => {
        if (attempt[name]) {
          clearTimeout(attempt[name]);
          attempt[name] = null;
        }
      };
      const clearAllTimers = () => {
        clearTimer('connectTimer');
        clearTimer('headerTimer');
        clearTimer('idleTimer');
      };
      const settle = (result) => {
        if (attempt.settled) return;
        attempt.settled = true;
        clearAllTimers();
        if (attempt.upstreamReq) {
          this.activeUpstreamRequests.delete(attempt.upstreamReq);
          if (ctx.currentUpstream === attempt.upstreamReq) ctx.currentUpstream = null;
        }
        result.latencyMs = Math.max(0, Date.now() - attempt.startMs);
        resolve(result);
      };
      const settleClientAbort = () => {
        const extracted = this._extractAttemptUsage(attempt);
        settle({
          type: 'client-aborted',
          status: attempt.status,
          usage: extracted.usage,
          model: extracted.model,
        });
      };

      const upReq = this.upstreamModule.request({
        hostname: this.upstreamHostname,
        port: this.upstreamPort,
        method: ctx.req.method,
        path: ctx.req.url,
        headers: this._buildUpstreamHeaders(ctx.req.headers, key, ctx.body),
      });
      attempt.upstreamReq = upReq;
      ctx.currentUpstream = upReq;
      this.activeUpstreamRequests.add(upReq);

      const armIdleTimer = () => {
        clearTimer('idleTimer');
        attempt.idleTimer = setTimeout(() => {
          if (attempt.settled) return;
          attempt.timeoutKind = 'idle';
          if (attempt.committed) {
            const extracted = this._extractAttemptUsage(attempt);
            settle({
              type: 'final',
              status: attempt.status,
              outcome: 'error',
              usage: extracted.usage,
              model: extracted.model,
              committedFailure: true,
            });
            try {
              attempt.upstreamRes?.destroy();
            } catch {
              /* ignore */
            }
            if (!ctx.res.writableEnded) {
              try {
                ctx.res.destroy();
              } catch {
                /* ignore */
              }
            }
          } else {
            try {
              attempt.upstreamRes?.destroy();
            } catch {
              /* ignore */
            }
            try {
              upReq.destroy(new Error('idle timeout'));
            } catch {
              /* ignore */
            }
            settle({ type: 'timeout', reason: 'idle', status: attempt.status });
          }
        }, cfg.idleTimeoutMs);
      };

      const failAfterResponseError = () => {
        if (attempt.settled) return;
        if (ctx.clientGone) {
          settleClientAbort();
          return;
        }
        if (attempt.timeoutKind) {
          settle({ type: 'timeout', reason: attempt.timeoutKind, status: attempt.status });
          return;
        }
        if (attempt.committed) {
          if (!ctx.res.writableEnded) {
            try {
              ctx.res.destroy();
            } catch {
              /* ignore */
            }
          }
          const extracted = this._extractAttemptUsage(attempt);
          settle({
            type: 'final',
            status: attempt.status,
            outcome: 'error',
            usage: extracted.usage,
            model: extracted.model,
            committedFailure: true,
          });
          return;
        }
        settle({ type: 'network', status: attempt.status });
      };

      attempt.connectTimer = setTimeout(() => {
        if (attempt.settled) return;
        attempt.timeoutKind = 'connect';
        try {
          upReq.destroy(new Error('connect timeout'));
        } catch {
          /* ignore */
        }
      }, cfg.connectTimeoutMs);

      upReq.once('socket', (socket) => {
        const onConnected = () => {
          clearTimer('connectTimer');
        };
        if (!socket.connecting) onConnected();
        else {
          socket.once('connect', onConnected);
          socket.once('secureConnect', onConnected);
          socket.once('error', onConnected);
        }
      });
      upReq.once('finish', () => {
        // An early upstream response may arrive before the request finishes
        // flushing; never arm a header timer after headers were received.
        if (attempt.settled || attempt.headerTimer || attempt.upstreamRes) return;
        attempt.headerTimer = setTimeout(() => {
          if (attempt.settled) return;
          attempt.timeoutKind = 'header';
          try {
            upReq.destroy(new Error('response header timeout'));
          } catch {
            /* ignore */
          }
        }, cfg.responseHeaderTimeoutMs);
      });
      upReq.on('error', (err) => {
        if (attempt.settled) return;
        clearAllTimers();
        if (ctx.clientGone) {
          settleClientAbort();
          return;
        }
        if (attempt.timeoutKind) {
          settle({ type: 'timeout', reason: attempt.timeoutKind, status: attempt.status });
          return;
        }
        if (attempt.committed) {
          if (!ctx.res.writableEnded) {
            try {
              ctx.res.destroy();
            } catch {
              /* ignore */
            }
          }
          const extracted = this._extractAttemptUsage(attempt);
          settle({
            type: 'final',
            status: attempt.status,
            outcome: 'error',
            usage: extracted.usage,
            model: extracted.model,
            committedFailure: true,
          });
          return;
        }
        settle({ type: 'network', status: attempt.status });
      });

      upReq.on('response', (upRes) => {
        attempt.upstreamRes = upRes;
        attempt.status = upRes.statusCode || 0;
        clearTimer('connectTimer');
        clearTimer('headerTimer');
        if (attempt.settled) {
          try {
            upRes.destroy();
          } catch {
            /* ignore */
          }
          return;
        }
        if (ctx.clientGone) {
          try {
            upRes.destroy();
          } catch {
            /* ignore */
          }
          settleClientAbort();
          return;
        }
        armIdleTimer();

        const status = attempt.status;
        if (this._isRetryableStatus(status)) {
          const chunks = [];
          let bytes = 0;
          const onData = (chunk) => {
            if (attempt.settled) return;
            armIdleTimer();
            bytes += chunk.length;
            if (bytes > MAX_RETRYABLE_RESPONSE_BYTES) {
              try {
                upRes.destroy();
              } catch {
                /* ignore */
              }
              settle({ type: 'network', status });
              return;
            }
            chunks.push(chunk);
          };
          const onEnd = () => {
            if (attempt.settled) return;
            clearTimer('idleTimer');
            const parsed = parseJsonUsageBuffer(Buffer.concat(chunks));
            settle({
              type: 'retryable-http',
              status,
              headers: upRes.headers,
              body: Buffer.concat(chunks),
              usage: parsed.usage,
              model: parsed.model,
            });
          };
          upRes.on('data', onData);
          upRes.on('end', onEnd);
          upRes.on('error', failAfterResponseError);
          upRes.on('aborted', failAfterResponseError);
          upRes.on('close', () => {
            if (!attempt.settled && upRes.complete === false) failAfterResponseError();
          });
          return;
        }

        // Non-retryable response: forward bytes unchanged, committing on the
        // first body chunk (or at end for empty bodies).
        const contentType = String(upRes.headers['content-type'] || '');
        attempt.isSse = /text\/event-stream/i.test(contentType);
        attempt.isJson = /json/i.test(contentType);
        if (attempt.isSse) attempt.sseParser = new SSEUsageParser();
        const noBody =
          ctx.req.method === 'HEAD' ||
          status === 204 ||
          status === 304 ||
          (status >= 100 && status < 200);
        const downstreamHeaders = filterEndToEndHeaders(upRes.headers);
        const commit = () => {
          if (attempt.committed || ctx.res.headersSent) {
            attempt.committed = true;
            return;
          }
          attempt.committed = true;
          try {
            ctx.res.writeHead(status, downstreamHeaders);
          } catch {
            ctx.clientGone = true;
            try {
              ctx.res.destroy();
            } catch {
              /* ignore */
            }
          }
        };
        const safeEnd = () => {
          if (ctx.res.writableEnded) return;
          try {
            ctx.res.end();
          } catch {
            /* client already gone */
          }
        };
        const outcome = status >= 200 && status < 300 ? 'success' : 'neutral';
        const finishFinal = () => {
          const extracted = this._extractAttemptUsage(attempt);
          settle({
            type: 'final',
            status,
            outcome,
            usage: extracted.usage,
            model: extracted.model,
          });
        };

        if (noBody) {
          commit();
          safeEnd();
          finishFinal();
          return;
        }

        const onData = (chunk) => {
          if (attempt.settled) return;
          armIdleTimer();
          commit();
          this._collectAttemptChunk(attempt, chunk);
          let wrote = true;
          try {
            wrote = ctx.res.write(chunk);
          } catch {
            wrote = false;
          }
          if (!wrote) {
            upRes.pause();
            ctx.res.once('drain', () => {
              if (!attempt.settled) upRes.resume();
            });
          }
        };
        const onEnd = () => {
          if (attempt.settled) return;
          clearTimer('idleTimer');
          commit();
          safeEnd();
          finishFinal();
        };
        upRes.on('data', onData);
        upRes.on('end', onEnd);
        upRes.on('error', failAfterResponseError);
        upRes.on('aborted', failAfterResponseError);
        upRes.on('close', () => {
          if (!attempt.settled && upRes.complete === false) failAfterResponseError();
        });
      });

      if (ctx.body && ctx.body.length > 0) upReq.end(ctx.body);
      else upReq.end();
    });
  }

  // ---- health checks ----------------------------------------------------

  async runHealthCheck() {
    if (this.healthRunning || this.shuttingDown) return;
    this.healthRunning = true;
    try {
      // Snapshot the active priority list: an account archived by a 402 during
      // this cycle disappears from `activeOrder` and is never probed again.
      for (const id of [...this.activeOrder]) {
        if (this.shuttingDown) break;
        const key = this.keys.get(id);
        if (!key || key.archived) continue;
        if (!key.isRuntimeEnabled()) continue; // disabled keys are never probed
        await this._probeKey(key);
      }
    } finally {
      this.healthRunning = false;
    }
  }

  async _probeKey(key) {
    const started = Date.now();
    const result = await new Promise((resolve) => {
      if (this.shuttingDown) {
        resolve({ skipped: true });
        return;
      }
      const payload = Buffer.from(JSON.stringify(HEALTH_PROBE_BODY), 'utf8');
      const probeReq = this.upstreamModule.request({
        hostname: this.upstreamHostname,
        port: this.upstreamPort,
        method: 'POST',
        path: HEALTH_PROBE_PATH,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'accept-encoding': 'identity',
          authorization: `Bearer ${key.key}`,
          'content-length': String(payload.length),
          'user-agent': `keypool-health/${VERSION}`,
        },
      });
      this.activeProbeRequests.add(probeReq);
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeProbeRequests.delete(probeReq);
        resolve(value);
      };
      const timer = setTimeout(() => {
        try {
          probeReq.destroy(new Error('health probe timeout'));
        } catch {
          /* ignore */
        }
        finish({ error: true, code: 'probe-timeout' });
      }, HEALTH_PROBE_TIMEOUT_MS);
      probeReq.on('response', (probeRes) => {
        const status = probeRes.statusCode || 0;
        probeRes.resume();
        probeRes.on('end', () => finish({ status }));
        probeRes.on('error', () => finish({ status, error: true }));
      });
      probeReq.on('error', (err) => finish({ error: true, code: (err && err.code) || 'network-error' }));
      probeReq.end(payload);
    });
    if (result.skipped || this.shuttingDown) return; // shutdown-aborted probe: keep state untouched
    if (key.archived) return; // archived by a 402 while this probe was in flight
    const latency = Date.now() - started;
    const status = result.status;
    if (Number.isInteger(status) && status >= 200 && status < 300) {
      if (key.cooldownUntil !== null || key.backoffLevel !== 0 || key.consecutiveAuthFailures !== 0) {
        key.cooldownUntil = null;
        key.backoffLevel = 0;
        key.consecutiveAuthFailures = 0;
        this.logger.info(`health probe ok key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency}; runtime state reset`);
      } else {
        this.logger.info(`health probe ok key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency}`);
      }
      return;
    }
    if (Number.isInteger(status) && status === 402) {
      // Health probes treat 402 as exhausted balance exactly like business
      // responses: archive immediately, no cooldown/auth-strike counter.
      this._archiveAccount(key, ACCOUNT_ARCHIVE_REASON);
      this.logger.warn(
        `health probe payment required key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency}; account archived`,
      );
      return;
    }
    if (Number.isInteger(status) && status === 401) {
      this._applyAuthStrike(key);
      if (!key.runtimeDisabled) this._applyCooldown(key);
      this.logger.warn(
        `health probe auth failure key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency} consecutiveAuthFailures=${key.consecutiveAuthFailures}`,
      );
      return;
    }
    if (Number.isInteger(status) && (status === 403 || status === 429)) {
      this._applyCooldown(key);
      this.logger.warn(`health probe forbidden/limited key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency}; cooling`);
      return;
    }
    if (Number.isInteger(status) && status >= 500 && status <= 599) {
      this._applyCooldown(key);
      this.logger.warn(`health probe server error key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency}; cooling`);
      return;
    }
    if (Number.isInteger(status)) {
      // Other 3xx/4xx: configuration or model problem, log only (no state change).
      this.logger.warn(
        `health probe ignored non-fatal response key=${key.id} suffix=${key.keySuffix} status=${status} latencyMs=${latency}`,
      );
      return;
    }
    if (result.error) {
      this._applyCooldown(key);
      this.logger.warn(
        `health probe failed key=${key.id} suffix=${key.keySuffix} error=${result.code || 'network'} latencyMs=${latency}; cooling`,
      );
      return;
    }
    this.logger.warn(
      `health probe ignored unexpected outcome key=${key.id} suffix=${key.keySuffix} latencyMs=${latency}`,
    );
  }

  // ---- shutdown ---------------------------------------------------------

  async shutdown(signal, options = {}) {
    const exitProcess = options.exitProcess !== false;
    if (this.shuttingDown) {
      this.logger.warn(`second ${signal} received; exiting immediately`);
      if (exitProcess) process.exit(1);
      return;
    }
    this.shuttingDown = true;
    this.logger.info(`received ${signal}; stopping new requests and health checks (grace ${SHUTDOWN_GRACE_MS}ms)`);
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    for (const probeReq of this.activeProbeRequests) {
      try {
        probeReq.destroy(new Error('gateway shutting down'));
      } catch {
        /* ignore */
      }
    }
    this.activeProbeRequests.clear();
    const closed = new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        this.server.close(() => done());
        if (typeof this.server.closeIdleConnections === 'function') this.server.closeIdleConnections();
      } catch {
        done();
      }
      this.graceTimer = setTimeout(() => {
        this.logger.warn('shutdown grace period elapsed; destroying remaining connections');
        for (const socket of this.sockets) {
          try {
            socket.destroy();
          } catch {
            /* ignore */
          }
        }
        done();
      }, SHUTDOWN_GRACE_MS);
    });
    await closed;
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    const waitDeadline = Date.now() + 2000;
    while (this.activeHandlers.size > 0 && Date.now() < waitDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await Promise.allSettled([this.usageStore.flush(), this.logger.flush(), this.configQueue]);
    this.logger.info('shutdown complete');
    await this.logger.flush();
    if (exitProcess) process.exit(0);
  }
}

// ---------------------------------------------------------------------------
// Request body reading / small utilities
// ---------------------------------------------------------------------------

function readRequestBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limitBytes) {
      reject(new RequestTooLargeError());
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        fail(new RequestTooLargeError());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = () => fail(new ClientAbortError());
    const onAborted = () => fail(new ClientAbortError());
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

function extractRequestModel(body, headers) {
  if (!body || body.length === 0 || body.length > 1024 * 1024) return null;
  const contentType = String((headers && headers['content-type']) || '').toLowerCase();
  const looksJson = contentType.includes('json') || body[0] === 0x7b;
  if (!looksJson) return null;
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    if (isPlainObject(parsed) && typeof parsed.model === 'string' && parsed.model.length > 0 && parsed.model.length <= 200) {
      return parsed.model;
    }
  } catch {
    /* not JSON: no model */
  }
  return null;
}

function errorBody(message, type, code) {
  return { error: { message, type, code } };
}

function isMainModule() {
  const argvPath = process.argv[1];
  if (typeof argvPath !== 'string' || argvPath.length === 0) return false;
  const a = path.resolve(argvPath);
  const b = path.resolve(SELF_PATH);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function main() {
  const configPath = resolveConfigPath();
  let config;
  try {
    config = loadConfig(configPath);
  } catch (err) {
    const message = err instanceof ConfigError ? err.message : 'cannot load configuration';
    console.error(`[keypool] fatal: ${message}`);
    process.exitCode = 1;
    return;
  }
  const gateway = new Gateway(config, configPath);
  try {
    await gateway.start();
  } catch (err) {
    const message = err instanceof StartupError ? err.message : 'startup failed';
    console.error(`[keypool] fatal: ${message}`);
    try {
      await gateway.logger.flush();
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
    return;
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
    try {
      process.on(signal, () => {
        gateway.shutdown(signal).catch((err) => {
          try {
            console.error(`[keypool] fatal: shutdown failed (${(err && err.name) || 'Error'})`);
          } catch {
            /* ignore */
          }
          process.exit(1);
        });
      });
    } catch {
      /* signal not supported on this platform */
    }
  }
}

if (isMainModule()) {
  main().catch(() => {
    // Never echo raw error messages here: they could quote config values.
    try {
      console.error('[keypool] fatal: unexpected startup error');
    } catch {
      /* ignore */
    }
    process.exit(1);
  });
}

export { Gateway, DSH_DESKTOP_ORIGIN, READ_ONLY_DASHBOARD_PATH, Logger };
