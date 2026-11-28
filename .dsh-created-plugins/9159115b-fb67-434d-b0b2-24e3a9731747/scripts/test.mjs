import assert from 'node:assert/strict'
import { readFileSync, readdirSync, lstatSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import vm from 'node:vm'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')
const core = vm.runInNewContext(read('src/core.js') + '\n;createKeypoolCore()', { URL })
function deepEqual(actual, expected) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)))
}

// ---------------------------------------------------------------------------
// Core: fixed placeholders, dynamic dashboard normalization, pricing
// ---------------------------------------------------------------------------
const legacyIds = core.ACCOUNT_DEFINITIONS.map(account => account.id)
deepEqual(legacyIds, ['account-a', 'account-b', 'account-c'])
deepEqual(core.ACCOUNT_DEFINITIONS.map(account => account.name), ['账号A', '账号B', '账号C'])
deepEqual(core.ACCOUNT_DEFINITIONS.map(account => account.initialCouponCny), [300, 300, 300])
assert.equal(core.DEFAULT_INITIAL_COUPON_CNY, 300)
assert.equal(core.ENDPOINT, 'http://127.0.0.1:8788/api/admin/dashboard')
deepEqual(core.createUnknownAccounts().map(account => account.status), ['unknown', 'unknown', 'unknown'])

// A dashboard account with every field the extended contract adds.
function account(overrides) {
  return {
    id: 'account-a',
    name: '账号A',
    keySuffix: '1234',
    enabled: true,
    active: false,
    preferred: false,
    archived: false,
    archiveReason: null,
    archivedAt: null,
    status: 'available',
    concurrency: 0,
    usage: [],
    ...overrides,
  }
}
function basePayload() {
  return {
    asOf: '2026-11-19T10:00:00.000Z',
    modelPrices: [{ model: 'model-a', inputCnyPerMillion: 1, outputCnyPerMillion: 2 }],
    accounts: [
      account({
        id: 'account-a',
        name: '账号A',
        keySuffix: '1234',
        active: true,
        preferred: true,
        concurrency: 0,
        calibrationCostCny: 3,
        usage: [{
          model: 'model-a',
          todayInputTokens: 1000,
          todayOutputTokens: 500,
          totalInputTokens: 2_000_000,
          totalOutputTokens: 1_000_000,
        }],
      }),
      account({ id: 'account-b', name: '账号B', keySuffix: '5678', status: 'cooldown', concurrency: 1 }),
      account({ id: 'account-c', name: '账号C', keySuffix: '9012', status: 'disabled', enabled: false, concurrency: 2 }),
    ],
  }
}
function archivedAccount(overrides) {
  return account({
    id: 'account-9f3c',
    name: '已用尽',
    keySuffix: '9f3c',
    status: 'disabled',
    enabled: false,
    archived: true,
    archiveReason: 'exhausted',
    archivedAt: '2026-11-19T09:00:00.000Z',
    usage: [{ model: 'model-a', todayInputTokens: 0, todayOutputTokens: 0, totalInputTokens: 1_000_000, totalOutputTokens: 0 }],
    ...overrides,
  })
}
function uiPayload() {
  const payload = basePayload()
  payload.accounts.push(account({ id: 'account-1a2b', name: '新同学', keySuffix: '1a2b' }))
  payload.accounts.push(archivedAccount())
  return payload
}
function reorderedUiPayload() {
  const payload = uiPayload()
  const byId = new Map(payload.accounts.map(entry => [entry.id, entry]))
  payload.accounts = ['account-b', 'account-c', 'account-a', 'account-1a2b', 'account-9f3c']
    .map(id => byId.get(id))
  return payload
}
// The same dynamic payload with every account usable. Drag/sorting regressions
// keep their fixed four-row geometry on this fixture; the parked-partition
// behaviour is covered by the dedicated partition tests further down.
function allUsableUiPayload() {
  const payload = uiPayload()
  const target = payload.accounts.find(entry => entry.id === 'account-c')
  target.enabled = true
  target.status = 'available'
  return payload
}
// All three legacy accounts selectable, in the given queue order, carrying the
// gateway's queue-position markers (first = active, second = preferred).
function uiQueuePayload(ids) {
  const payload = basePayload()
  const definitions = {
    'account-a': ['账号A', '0001'],
    'account-b': ['账号B', '0002'],
    'account-c': ['账号C', '0003'],
  }
  payload.accounts = ids.map((id, index) => account({
    id,
    name: definitions[id][0],
    keySuffix: definitions[id][1],
    active: index === 0,
    preferred: index === 1,
  }))
  payload.accounts.push(archivedAccount())
  return payload
}
function restoredPayload() {
  const payload = uiPayload()
  const index = payload.accounts.findIndex(entry => entry.id === 'account-9f3c')
  const restored = {
    ...payload.accounts[index],
    archived: false,
    archiveReason: null,
    archivedAt: null,
    enabled: true,
    status: 'available',
  }
  payload.accounts.splice(index, 1)
  payload.accounts.push(restored)
  return payload
}
// The gateway's active/preferred flags are queue positions. This fixture keeps
// the legacy shape (both on one account) to prove the UI still collapses it to a
// single 使用中 marker; current gateways send them on different rows.
function preferredDifferencePayload() {
  const payload = basePayload()
  payload.accounts[0].preferred = false
  payload.accounts[1] = account({
    id: 'account-b', name: '账号B', keySuffix: '5678',
    status: 'available', enabled: true, active: false, preferred: true,
  })
  return payload
}
// Manual "mark exhausted" response: the same account, now archived.
function archivedAccountAPayload() {
  const payload = uiPayload()
  const index = payload.accounts.findIndex(entry => entry.id === 'account-a')
  const target = payload.accounts[index]
  payload.accounts.splice(index, 1)
  payload.accounts.push({
    ...target,
    archived: true,
    archiveReason: 'exhausted',
    archivedAt: '2026-11-19T09:30:00.000Z',
    enabled: false,
    status: 'disabled',
    active: false,
    preferred: false,
  })
  return payload
}

const initial = core.normalizeDashboard(basePayload(), {})
assert.equal(initial.accounts.length, 3)
deepEqual(initial.accounts.map(entry => entry.id), ['account-a', 'account-b', 'account-c'])
assert.equal(initial.accounts[0].todayTokens, 1500)
assert.equal(initial.accounts[0].totalTokens, 3_000_000)
assert.equal(initial.accounts[0].totalCostCny, 4)
assert.equal(initial.accounts[0].estimatedBalanceCny, 296)
assert.equal(initial.accounts[0].keySuffix, '1234')
assert.equal(initial.accounts[0].active, true)
assert.equal(initial.accounts[0].preferred, true)
assert.equal(initial.accounts[1].preferred, false)
assert.equal(initial.accounts[0].archived, false)
assert.equal(initial.accounts[0].archiveReason, null)
assert.equal(initial.accounts[0].archivedAt, null)
deepEqual(initial.accounts.map(entry => entry.status), ['available', 'cooldown', 'disabled'])
// The queue view and the top summary cover the usable partition only: the
// config-disabled 账号C is parked and excluded from the totals.
deepEqual(core.summarize(initial.accounts), {
  availableCount: 1,
  concurrency: 1,
  todayTokens: 1500,
  totalTokens: 3_000_000,
  estimatedBalanceCny: 596,
})
deepEqual(core.partitionAccounts(initial.accounts).usable.map(entry => entry.id), ['account-a', 'account-b'])
deepEqual(core.partitionAccounts(initial.accounts).parked.map(entry => entry.id), ['account-c'])

// Dynamic ids and gateway order are authoritative.
{
  const payload = basePayload()
  payload.accounts.push(account({ id: 'account-1a2b', name: '新同学', keySuffix: '1a2b' }))
  const dynamic = core.normalizeDashboard(payload, {})
  deepEqual(dynamic.accounts.map(entry => entry.id), [
    'account-a', 'account-b', 'account-c', 'account-1a2b',
  ])
  assert.equal(dynamic.accounts[3].name, '新同学')
  assert.equal(dynamic.accounts[3].keySuffix, '1a2b')
  assert.equal(dynamic.accounts[3].initialCouponCny, 300)
  assert.equal(dynamic.accounts[3].estimatedBalanceCny, 300)
  assert.equal(dynamic.accounts[3].archived, false)
  assert.equal(dynamic.accounts[3].active, false)
}
// Archived accounts stay in the array but are excluded from main aggregates.
{
  const payload = basePayload()
  payload.accounts[1] = archivedAccount({ id: 'account-b', name: '账号B', keySuffix: '5678' })
  const withArchive = core.normalizeDashboard(payload, {})
  const archived = withArchive.accounts[1]
  assert.equal(archived.archived, true)
  assert.equal(archived.archiveReason, 'exhausted')
  assert.equal(archived.archivedAt, '2026-11-19T09:00:00.000Z')
  assert.equal(archived.status, 'disabled')
  deepEqual(core.summarize(withArchive.accounts), {
    availableCount: 1,
    concurrency: 0,
    todayTokens: 1500,
    totalTokens: 3_000_000,
    estimatedBalanceCny: 296,
  })
  assert.ok(!core.activeAccountIds(withArchive.accounts).includes('account-b'))
}
// Archive metadata is strictly validated.
for (const mutate of [
  entry => { entry.archived = true },
  entry => { entry.archived = true; entry.archiveReason = 'quota'; entry.archivedAt = '2026-11-19T09:00:00.000Z' },
  entry => { entry.archived = true; entry.archiveReason = 'exhausted' },
  entry => { entry.archived = true; entry.archiveReason = 'exhausted'; entry.archivedAt = 'not-a-time' },
  entry => {
    entry.archived = true
    entry.archiveReason = 'exhausted'
    entry.archivedAt = '2026-11-19T09:00:00.000Z'
    entry.active = true
  },
  entry => {
    entry.archived = true
    entry.archiveReason = 'exhausted'
    entry.archivedAt = '2026-11-19T09:00:00.000Z'
    entry.preferred = true
  },
]) {
  const payload = basePayload()
  mutate(payload.accounts[1])
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
// A leaked full key can never masquerade as a short masked suffix.
{
  const payload = basePayload()
  payload.accounts[0].keySuffix = 'sk-live-SECRET-1234'
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
// Only one account may be active per response.
{
  const payload = basePayload()
  payload.accounts[1].active = true
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
// --- active (queue head) vs preferred (second selectable account) ---
{
  // A legacy response may set both flags on the same account; normalization
  // keeps both so the UI can collapse them into a single 使用中 marker.
  const same = core.normalizeDashboard(basePayload(), {})
  assert.equal(same.accounts[0].active, true)
  assert.equal(same.accounts[0].preferred, true)
  deepEqual(same.accounts.filter(entry => entry.active).map(entry => entry.id), ['account-a'])
  deepEqual(same.accounts.filter(entry => entry.preferred).map(entry => entry.id), ['account-a'])
}
{
  // Current gateways put the queue head on one row and the second selectable
  // account on another; both flags are preserved verbatim.
  const split = core.normalizeDashboard(preferredDifferencePayload(), {})
  deepEqual(split.accounts.filter(entry => entry.active).map(entry => entry.id), ['account-a'])
  deepEqual(split.accounts.filter(entry => entry.preferred).map(entry => entry.id), ['account-b'])
}
{
  // A gateway that explicitly sends preferred:false stays authoritative: no
  // local guess is invented when the field is present.
  const payload = basePayload()
  payload.accounts[0].active = false
  payload.accounts[0].preferred = false
  const none = core.normalizeDashboard(payload, {})
  assert.equal(none.accounts.filter(entry => entry.active).length, 0)
  assert.equal(none.accounts.filter(entry => entry.preferred).length, 0)
}
{
  // Old gateway with explicit active but no preferred: derive preferred locally
  // as the next selectable account after the active one.
  const payload = basePayload()
  payload.accounts[0].status = 'cooldown'
  payload.accounts[1].status = 'available'
  for (const entry of payload.accounts) delete entry.preferred
  const legacy = core.normalizeDashboard(payload, {})
  assert.equal(legacy.accounts[0].active, true)
  deepEqual(legacy.accounts.filter(entry => entry.preferred).map(entry => entry.id), ['account-b'])
}
{
  // No selectable account: both flags remain false, never a fabricated pick.
  const payload = basePayload()
  payload.accounts = payload.accounts.map(entry => ({
    ...entry,
    archived: true,
    archiveReason: 'exhausted',
    archivedAt: '2026-11-19T09:00:00.000Z',
    enabled: false,
    status: 'disabled',
    active: false,
    preferred: false,
  }))
  const empty = core.normalizeDashboard(payload, {})
  assert.equal(empty.accounts.filter(entry => entry.active || entry.preferred).length, 0)
}
// preferred is strictly a boolean and at most one account may own it.
for (const mutate of [
  payload => { payload.accounts[1].preferred = true }, // two preferred
  payload => { payload.accounts[0].preferred = 'true' },
  payload => { payload.accounts[0].preferred = 1 },
  payload => { payload.accounts[0].preferred = null },
]) {
  const payload = basePayload()
  mutate(payload)
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
// Old gateways without the extension fields still normalize (rolling upgrade):
// active is the first selectable account and preferred the second.
{
  const payload = basePayload()
  payload.accounts[1].status = 'available'
  for (const entry of payload.accounts) {
    for (const field of ['name', 'keySuffix', 'enabled', 'active', 'preferred', 'archived', 'archiveReason', 'archivedAt']) {
      delete entry[field]
    }
  }
  const legacy = core.normalizeDashboard(payload, {})
  assert.equal(legacy.accounts[0].name, '账号A')
  assert.equal(legacy.accounts[0].keySuffix, '')
  assert.equal(legacy.accounts[0].active, true)
  assert.equal(legacy.accounts[0].preferred, false)
  assert.equal(legacy.accounts[1].active, false)
  assert.equal(legacy.accounts[1].preferred, true)
  assert.equal(legacy.accounts[0].archived, false)
  assert.equal(legacy.accounts[1].enabled, true)
  assert.equal(legacy.accounts[2].enabled, false)
  assert.equal(legacy.accounts[2].preferred, false)
}
{
  // Only one selectable account: active is set, preferred stays false.
  const payload = basePayload()
  for (const entry of payload.accounts) {
    for (const field of ['name', 'keySuffix', 'enabled', 'active', 'preferred', 'archived', 'archiveReason', 'archivedAt']) {
      delete entry[field]
    }
  }
  const legacy = core.normalizeDashboard(payload, {})
  assert.equal(legacy.accounts[0].active, true)
  assert.equal(legacy.accounts.filter(entry => entry.preferred).length, 0)
}
// A connected response is used verbatim: no phantom placeholders for missing ids.
{
  const payload = basePayload()
  payload.accounts.splice(1, 1)
  const missing = core.normalizeDashboard(payload, {})
  deepEqual(missing.accounts.map(entry => entry.id), ['account-a', 'account-c'])
  assert.equal(core.summarize(missing.accounts).availableCount, 1)
}

// --- cache-hit discounted pricing (contract docs/contracts/keypool.md) ---
// Cache tokens are already included in input tokens: they price at the cached
// rate instead of the plain rate and never inflate token totals. Missing cache
// fields mean 0 and a missing cached price falls back to the plain input price.
const OMIT = Symbol('omit-field')
function cacheFixture({ cachedPrice = 0.04, todayCache = 200, totalCache = 1_000_000 } = {}) {
  const payload = basePayload()
  payload.modelPrices = [{
    model: 'model-a', inputCnyPerMillion: 1, outputCnyPerMillion: 2,
    ...(cachedPrice === OMIT ? {} : { cachedInputCnyPerMillion: cachedPrice }),
  }]
  const usage = payload.accounts[0].usage[0]
  if (todayCache !== OMIT) usage.todayCacheTokens = todayCache
  if (totalCache !== OMIT) usage.totalCacheTokens = totalCache
  return payload
}
const calibrations = {
  'account-a': { balance: 250, calibratedAt: '2026-11-19T08:00:00.000Z' },
}
{
  // Partial hit: (2M-1M)*1 + 1M*0.04 + 1M*2 = 3.04; anchor 3 stays consistent.
  const partial = core.normalizeDashboard(cacheFixture(), calibrations)
  assert.equal(partial.accounts[0].totalCostCny, 3.04)
  assert.equal(partial.accounts[0].estimatedBalanceCny, 249.96)
  assert.equal(partial.accounts[0].estimateIssue, null)
  // Token totals must not double-count cache hits.
  assert.equal(partial.accounts[0].todayTokens, 1500)
  assert.equal(partial.accounts[0].totalTokens, 3_000_000)
  assert.equal(core.summarize(partial.accounts).totalTokens, 3_000_000)
  assert.equal(core.summarize(partial.accounts).estimatedBalanceCny, 549.96)
}
{
  // Full hit: all input priced at the cached rate: 2M*0.04 + 1M*2 = 2.08.
  const full = core.normalizeDashboard(cacheFixture({ todayCache: 1000, totalCache: 2_000_000 }), {})
  assert.equal(full.accounts[0].totalCostCny, 2.08)
  assert.equal(full.accounts[0].estimatedBalanceCny, 297.92)
  assert.equal(full.accounts[0].totalTokens, 3_000_000)
}
{
  // Explicit zero cache equals the legacy cost exactly.
  const zero = core.normalizeDashboard(cacheFixture({ todayCache: 0, totalCache: 0 }), {})
  assert.equal(zero.accounts[0].totalCostCny, 4)
  assert.equal(zero.accounts[0].estimatedBalanceCny, 296)
}
{
  // Missing cached price falls back to the plain input price even when cache
  // hits are reported (legacy config): cost stays identical to no discount.
  const fallback = core.normalizeDashboard(cacheFixture({ cachedPrice: OMIT }), {})
  assert.equal(fallback.accounts[0].totalCostCny, 4)
  assert.equal(fallback.accounts[0].estimatedBalanceCny, 296)
  assert.equal(fallback.accounts[0].totalTokens, 3_000_000)
}
{
  // Missing cache fields on a priced-with-cache model mean zero cache hits.
  const noFields = core.normalizeDashboard(cacheFixture({ todayCache: OMIT, totalCache: OMIT }), {})
  assert.equal(noFields.accounts[0].totalCostCny, 4)
  assert.equal(noFields.accounts[0].todayTokens, 1500)
  assert.equal(noFields.accounts[0].totalTokens, 3_000_000)
}
{
  // Old responses without any cache fields keep working.
  const legacy = core.normalizeDashboard(basePayload(), calibrations)
  assert.equal(legacy.accounts[0].totalCostCny, 4)
  assert.equal(legacy.accounts[0].estimatedBalanceCny, 249)
}
{
  // A zero cached price is legal and prices cache hits as free.
  const free = core.normalizeDashboard(cacheFixture({ cachedPrice: 0 }), {})
  assert.equal(free.accounts[0].totalCostCny, 3)
}
{
  // Calibration consistency uses the discounted current cost: an anchor above
  // it is rejected instead of inventing a balance.
  const payload = cacheFixture()
  payload.accounts[0].calibrationCostCny = 3.5
  const bad = core.normalizeDashboard(payload, calibrations)
  assert.equal(bad.accounts[0].estimateIssue, 'inconsistentCalibration')
  assert.equal(bad.accounts[0].estimatedBalanceCny, null)
}
{
  // Multiple models aggregate independently, each with its own cache discount.
  const payload = cacheFixture()
  payload.modelPrices.push({ model: 'model-b', inputCnyPerMillion: 3, outputCnyPerMillion: 6 })
  payload.accounts[0].usage.push({
    model: 'model-b',
    todayInputTokens: 100, todayOutputTokens: 50, todayCacheTokens: 100,
    totalInputTokens: 1_000_000, totalOutputTokens: 500_000, totalCacheTokens: 500_000,
  })
  const mixed = core.normalizeDashboard(payload, {})
  // model-a 3.04 + model-b ((1M-0.5M)*3 + 0.5M*3 + 0.5M*6) = 6 → 9.04;
  // model-b has no cached price, so its cache hits fall back to the input rate.
  assert.equal(mixed.accounts[0].totalCostCny, 9.04)
  assert.equal(mixed.accounts[0].todayTokens, 1650)
  assert.equal(mixed.accounts[0].totalTokens, 4_500_000)
}
// Invalid cache values must be rejected, never silently clamped or counted.
for (const mutate of [
  usage => { usage.totalCacheTokens = -1 },
  usage => { usage.todayCacheTokens = -1 },
  usage => { usage.totalCacheTokens = 1.5 },
  usage => { usage.todayCacheTokens = Number.NaN },
  usage => { usage.totalCacheTokens = Number.MAX_SAFE_INTEGER + 2 },
  usage => { usage.totalCacheTokens = '100' },
  usage => { usage.todayCacheTokens = null },
  usage => { usage.totalCacheTokens = 2_000_001 }, // cache > total input
  usage => { usage.todayCacheTokens = 1001 }, // cache > today input
  usage => { usage.todayCacheTokens = 1_500_000 }, // cache today > cache total
]) {
  const payload = cacheFixture()
  mutate(payload.accounts[0].usage[0])
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
// Invalid cached prices are rejected just like the other prices.
for (const badPrice of [-0.01, Number.NaN, Infinity, '0.04', null]) {
  const payload = cacheFixture()
  payload.modelPrices[0].cachedInputCnyPerMillion = badPrice
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}

// --- gateway-published cumulative cost (time-of-day prices) ---
{
  const payload = basePayload()
  payload.accounts[0].totalCostCny = 7.5
  const withGatewayCost = core.normalizeDashboard(payload, {})
  assert.equal(withGatewayCost.accounts[0].totalCostCny, 7.5)
  assert.equal(withGatewayCost.accounts[0].estimatedBalanceCny, 292.5)
  assert.equal(withGatewayCost.accounts[0].estimateIssue, null)
}
{
  // Gateway cost wins even when the local price table cannot price a model.
  const payload = basePayload()
  payload.modelPrices = []
  payload.accounts[0].totalCostCny = 7.5
  const gatewayOnly = core.normalizeDashboard(payload, {})
  assert.equal(gatewayOnly.accounts[0].totalCostCny, 7.5)
  assert.equal(gatewayOnly.accounts[0].estimatedBalanceCny, 292.5)
  assert.equal(gatewayOnly.accounts[0].estimateIssue, null)
}
{
  // A calibrated account subtracts only the usage after the anchor.
  const payload = basePayload()
  payload.accounts[0].totalCostCny = 7.5
  const calibratedGatewayCost = core.normalizeDashboard(payload, calibrations)
  assert.equal(calibratedGatewayCost.accounts[0].estimatedBalanceCny, 245.5) // 250 - (7.5 - 3)
}
{
  // totalCostCny: null means unpriced usage; never invent a balance.
  const payload = cacheFixture()
  payload.accounts[0].totalCostCny = null
  const unpriced = core.normalizeDashboard(payload, calibrations)
  assert.equal(unpriced.accounts[0].totalCostCny, null)
  assert.equal(unpriced.accounts[0].estimateIssue, 'missingPrice')
  assert.equal(unpriced.accounts[0].estimatedBalanceCny, null)
  // An existing calibration anchor (with its calibration cost) still never
  // fabricates a balance from an unknown cumulative cost.
  payload.accounts[0].calibrationCostCny = 3
  const anchored = core.normalizeDashboard(payload, calibrations)
  assert.equal(anchored.accounts[0].estimatedBalanceCny, null,
    'a null total cost never anchors a balance, even with calibrationCostCny')
  assert.equal(anchored.accounts[0].estimateIssue, 'missingPrice')
}
{
  // An anchor above the gateway-published total is still inconsistent.
  const payload = basePayload()
  payload.accounts[0].totalCostCny = 2
  payload.accounts[0].calibrationCostCny = 3
  const inconsistent = core.normalizeDashboard(payload, calibrations)
  assert.equal(inconsistent.accounts[0].estimateIssue, 'inconsistentCalibration')
}
{
  // Missing totalCostCny keeps the legacy local computation.
  const legacy = core.normalizeDashboard(cacheFixture(), calibrations)
  assert.equal(legacy.accounts[0].totalCostCny, 3.04)
  assert.equal(legacy.accounts[0].estimatedBalanceCny, 249.96)
}
for (const badCost of [-0.01, Number.NaN, Infinity, '7.5', -Infinity]) {
  const payload = basePayload()
  payload.accounts[0].totalCostCny = badCost
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}

// Invalid status/token/usage data is rejected.
{
  const payload = basePayload()
  payload.accounts[0].status = 'exhausted'
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
{
  const payload = basePayload()
  payload.accounts[0].usage[0].totalInputTokens = 10
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}
{
  const payload = basePayload()
  payload.accounts[1].id = 'account-a'
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
}

// --- calibrations work for any dynamic id ---
const dynamicCalibrations = {
  'account-1a2b': { balance: 50, calibratedAt: '2026-11-19T08:30:00.000Z' },
  'account-a': { balance: 250, calibratedAt: '2026-11-19T08:00:00.000Z' },
}
deepEqual(Object.keys(core.normalizeCalibrations({ version: 1, records: dynamicCalibrations })).sort(),
  ['account-1a2b', 'account-a'])
const stored = core.serializeCalibrations(dynamicCalibrations)
deepEqual(core.parseCalibrations(stored), dynamicCalibrations)
deepEqual(core.parseCalibrations('{broken'), {})
{
  const payload = uiPayload()
  const withCalibrations = core.normalizeDashboard(payload, dynamicCalibrations)
  assert.equal(withCalibrations.accounts[3].id, 'account-1a2b')
  assert.equal(withCalibrations.accounts[3].estimateIssue, 'missingCalibrationCost')
}
{
  // Unknown but well-formed dynamic ids survive storage; anything outside the
  // gateway's lowercase-slug rule is dropped so it can never reach a URL.
  const parsed = core.parseCalibrations(JSON.stringify({
    version: 1,
    records: {
      'account-future': { balance: 20, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'account-a': { balance: -1, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'Bad_ID': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'a b': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'x,evil': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      '-abc': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      '9abc': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'a--b': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'a\u0000b': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'constructor': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
      '': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
    },
  }))
  deepEqual(parsed, {
    'account-future': { balance: 20, calibratedAt: '2026-11-19T08:00:00.000Z' },
    // A negative balance is a legal calibration (the platform can be in debt);
    // only out-of-range values are dropped.
    'account-a': { balance: -1, calibratedAt: '2026-11-19T08:00:00.000Z' },
    // A legal slug that happens to name an Object member is stored as an own
    // property (the slug rule, not a blocklist, is what keeps keys safe).
    'constructor': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' },
  })
}
{
  // A real JSON `__proto__` injection (an own enumerable key) is dropped by the
  // slug rule and can never reach the dashboard URL.
  const injectedJson = '{"version":1,"records":{"__proto__":{"balance":9,'
    + '"calibratedAt":"2026-11-19T08:00:00.000Z"}}}'
  deepEqual(core.parseCalibrations(injectedJson), {})
  const injectedUrl = new URL(core.buildDashboardUrl(core.parseCalibrations(injectedJson)))
  assert.equal(injectedUrl.searchParams.getAll('calibration').length, 0)
}
{
  // A corrupted/injected localStorage record must never produce an illegal
  // dashboard URL; only legal lowercase-slug ids are sent.
  const hostile = core.parseCalibrations(JSON.stringify({
    version: 1,
    records: {
      'bad id': { balance: 1, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'x,2026-01-01': { balance: 1, calibratedAt: '2026-11-19T08:00:00.000Z' },
      'ok-account': { balance: 2, calibratedAt: '2026-11-19T08:00:00.000Z' },
    },
  }))
  deepEqual(Object.keys(hostile), ['ok-account'])
  assert.deepEqual(new URL(core.buildDashboardUrl(hostile)).searchParams.getAll('calibration'), [
    'ok-account,2026-11-19T08:00:00.000Z',
  ])
  // Defensive: even a caller that bypasses parsing cannot smuggle bad ids in.
  const directRecords = {
    'bad id': { balance: 1, calibratedAt: '2026-11-19T08:00:00.000Z' },
    'x,2026-01-01': { balance: 1, calibratedAt: '2026-11-19T08:00:00.000Z' },
    'ok-account': { balance: 2, calibratedAt: '2026-11-19T08:00:00.000Z' },
  }
  Object.defineProperty(directRecords, '__proto__', {
    value: { balance: 1, calibratedAt: '2026-11-19T08:00:00.000Z' },
    enumerable: true,
  })
  const direct = new URL(core.buildDashboardUrl(directRecords))
  assert.deepEqual(direct.searchParams.getAll('calibration'), [
    'ok-account,2026-11-19T08:00:00.000Z',
  ])
  assert.ok(!direct.toString().includes('bad%20id'))
  assert.ok(!direct.toString().includes('x%2C'))
  assert.ok(!direct.toString().includes('__proto__'))
}
{
  // Dashboard account ids follow the same lowercase-slug rule as validateConfig.
  const payload = basePayload()
  payload.accounts[0].id = 'Bad_ID'
  assert.throws(() => core.normalizeDashboard(payload, {}), core.DashboardDataError)
  const spaced = basePayload()
  spaced.accounts[0].id = 'a b'
  assert.throws(() => core.normalizeDashboard(spaced, {}), core.DashboardDataError)
}
{
  const url = new URL(core.buildDashboardUrl(dynamicCalibrations))
  assert.equal(url.origin, 'http://127.0.0.1:8788')
  assert.equal(url.pathname, '/api/admin/dashboard')
  deepEqual(url.searchParams.getAll('calibration'), [
    'account-1a2b,2026-11-19T08:30:00.000Z',
    'account-a,2026-11-19T08:00:00.000Z',
  ])
  assert.equal(new URL(core.buildDashboardUrl({})).searchParams.getAll('calibration').length, 0)
}
const created = core.createCalibration('12.34', '2026-11-19T08:30', new Date('2026-11-19T09:00:00'))
assert.equal(created.balance, 12.34)
assert.equal(created.calibratedAt, new Date('2026-11-19T08:30').toISOString())
// Negative calibrations are legal (contract §6): a platform balance can already
// be below zero, and the input value is kept verbatim.
assert.equal(core.createCalibration('-1', '2026-11-19T08:30', new Date('2026-11-19T09:00:00')).balance, -1)
assert.equal(core.createCalibration(-0, '2026-11-19T08:30', new Date('2026-11-19T09:00:00')).balance, -0)
assert.equal(core.createCalibration(-0.01, '2026-11-19T08:30', new Date('2026-11-19T09:00:00')).balance, -0.01)
assert.throws(() => core.createCalibration('1', '2027-01-01T00:00', new Date('2026-01-01')), /futureTime/)
// The ±1,000,000 boundary is inclusive in both directions.
assert.equal(core.isCalibrationBalance(1_000_000), true)
assert.equal(core.isCalibrationBalance(-1_000_000), true)
assert.equal(core.isCalibrationBalance(1_000_000.01), false)
assert.equal(core.isCalibrationBalance(-1_000_000.01), false)
for (const rejected of [NaN, Infinity, -Infinity, '1', null, undefined, true, {}, 1e9, -1e9]) {
  assert.equal(core.isCalibrationBalance(rejected), false, String(rejected))
}
// The form always passes text; numeric overflow/NaN still fails the range check.
// (An empty string is rejected by the in-place editor before it reaches the core.)
for (const text of ['NaN', 'Infinity', '-Infinity', '1000000.5', '-1000000.5']) {
  assert.throws(() => core.createCalibration(text, '2026-11-19T08:30', new Date('2026-11-19T09:00:00')), /invalidBalance/, text)
}

// --- active-order helpers ---
{
  const accounts = core.normalizeDashboard(uiPayload(), {}).accounts
  // The order collection is the usable queue only: the config-disabled 账号C and
  // the exhausted row are parked (contract §4.3).
  deepEqual(core.activeAccountIds(accounts), ['account-a', 'account-b', 'account-1a2b'])
  deepEqual(core.activeAccountIds(core.applyActiveOrder(accounts, ['account-1a2b', 'account-a', 'account-b'])),
    ['account-1a2b', 'account-a', 'account-b'])
  // A parked id in the payload is ignored instead of joining the usable prefix.
  const reordered = core.applyActiveOrder(accounts, ['account-1a2b', 'account-c', 'account-a', 'account-b'])
  deepEqual(reordered.map(entry => entry.id),
    ['account-1a2b', 'account-a', 'account-b', 'account-c', 'account-9f3c'])
  assert.equal(reordered[reordered.length - 1].id, 'account-9f3c')
  assert.equal(reordered[reordered.length - 1].archived, true)
}
{
  // Optimistic reorder helper: first selectable account = active, second =
  // preferred, and every ineligible account loses both stale markers. A single
  // selectable account has no preferred.
  const make = (id, overrides = {}) => ({
    id, archived: false, enabled: true, status: 'available', active: false, preferred: false, ...overrides,
  })
  const flags = accounts => accounts.map(({ id, active, preferred }) => [id, active, preferred])
  const mixed = [
    make('head'),
    make('second'),
    make('cooling', { status: 'cooldown' }),
    make('disabled', { enabled: false, status: 'disabled' }),
    make('archived', { archived: true, status: 'available' }),
  ]
  deepEqual(flags(core.applyQueueMarkers(mixed)), [
    ['head', true, false],
    ['second', false, true],
    ['cooling', false, false],
    ['disabled', false, false],
    ['archived', false, false],
  ])
  deepEqual(flags(core.applyQueueMarkers([make('only')])), [['only', true, false]])
  deepEqual(flags(core.applyQueueMarkers([])), [])
  // Stale markers from the previous gateway order are always replaced.
  const stale = [make('new-head'), make('new-second'), make('old-active', { active: true, preferred: true })]
  deepEqual(flags(core.applyQueueMarkers(stale)), [
    ['new-head', true, false],
    ['new-second', false, true],
    ['old-active', false, false],
  ])
}
{
  const ids = ['account-a', 'account-b', 'account-c']
  deepEqual(core.moveAccountBy(ids, 'account-a', 1), ['account-b', 'account-a', 'account-c'])
  deepEqual(core.moveAccountBy(ids, 'account-c', -1), ['account-a', 'account-c', 'account-b'])
  assert.equal(core.moveAccountBy(ids, 'account-a', -1), null)
  assert.equal(core.moveAccountBy(ids, 'account-c', 1), null)
  assert.equal(core.moveAccountBy(ids, 'unknown', 1), null)
  deepEqual(core.reorderAccounts(ids, 'account-a', 'account-c', 'after'),
    ['account-b', 'account-c', 'account-a'])
  deepEqual(core.reorderAccounts(ids, 'account-c', 'account-a', 'before'),
    ['account-c', 'account-a', 'account-b'])
  assert.equal(core.reorderAccounts(ids, 'account-a', 'account-a', 'before'), null)
  assert.ok(core.sameIds(ids, ids.slice()))
  assert.ok(!core.sameIds(ids, ids.slice().reverse()))
}

// --- admin request builders ---
{
  const built = core.buildCreateAccountRequest('  新同学  ', '  sk-test-key-9999  ')
  assert.equal(built.url, 'http://127.0.0.1:8788/api/admin/accounts')
  assert.equal(built.options.method, 'POST')
  assert.equal(built.options.credentials, 'omit')
  assert.equal(built.options.mode, 'cors')
  deepEqual(built.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  deepEqual(JSON.parse(built.options.body), { name: '新同学', key: 'sk-test-key-9999' })
  assert.ok(!built.url.includes('sk-test-key-9999'), 'the key must never travel in a URL')
  assert.throws(() => core.buildCreateAccountRequest('', 'sk-x'), /invalidAccountName/)
  assert.throws(() => core.buildCreateAccountRequest('a\u0000b', 'sk-x'), /invalidAccountName/)
  assert.throws(() => core.buildCreateAccountRequest('name', ''), /invalidAccountKey/)
  assert.throws(() => core.buildCreateAccountRequest('name', 'a'.repeat(4097)), /invalidAccountKey/)
}
{
  const built = core.buildToggleAccountRequest('account-1a2b', false)
  assert.equal(built.url, 'http://127.0.0.1:8788/api/admin/accounts/account-1a2b')
  assert.equal(built.options.method, 'PATCH')
  assert.equal(built.options.headers['X-KeyPool-Admin'], '1')
  deepEqual(JSON.parse(built.options.body), { enabled: false })
  // Ids must be gateway lowercase slugs; path encoding can never carry an
  // injected id, space, comma or control character.
  for (const invalidId of ['', 'a b', 'UPPER', 'a_b', 'x,evil', '-abc', '9abc', 'a--b', 'a\u0000b', 1]) {
    assert.throws(() => core.buildToggleAccountRequest(invalidId, true), /invalidAccountId/)
    assert.throws(() => core.buildRestoreAccountRequest(invalidId), /invalidAccountId/)
  }
  assert.throws(() => core.buildToggleAccountRequest('account-1a2b', 'false'), /invalidEnabled/)
}
{
  const built = core.buildOrderRequest(['account-b', 'account-a', 'account-1a2b'])
  assert.equal(built.url, 'http://127.0.0.1:8788/api/admin/accounts/order')
  assert.equal(built.options.method, 'PUT')
  deepEqual(JSON.parse(built.options.body), { ids: ['account-b', 'account-a', 'account-1a2b'] })
  deepEqual(JSON.parse(core.buildOrderRequest([]).options.body), { ids: [] })
  assert.throws(() => core.buildOrderRequest(['a', 'a']), /invalidOrder/)
  assert.throws(() => core.buildOrderRequest([1]), /invalidAccountId/)
  assert.throws(() => core.buildOrderRequest(['Bad_ID']), /invalidAccountId/)
  assert.throws(() => core.buildOrderRequest('a'), /invalidOrder/)
}
{
  const built = core.buildRestoreAccountRequest('account-9f3c')
  assert.equal(built.url, 'http://127.0.0.1:8788/api/admin/accounts/account-9f3c/restore')
  assert.equal(built.options.method, 'POST')
  assert.equal(built.options.body, '{}')
  deepEqual(built.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  assert.throws(() => core.buildRestoreAccountRequest(''), /invalidAccountId/)
}
{
  // Manual "mark exhausted" request: empty JSON object, POST, CSRF admin header,
  // omit credentials, and never the legacy runtime-only route or a DELETE.
  const built = core.buildArchiveAccountRequest('account-9f3c')
  assert.equal(built.url, 'http://127.0.0.1:8788/api/admin/accounts/account-9f3c/archive')
  assert.equal(built.options.method, 'POST')
  assert.equal(built.options.body, '{}')
  assert.equal(built.options.credentials, 'omit')
  assert.equal(built.options.mode, 'cors')
  deepEqual(built.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  const dynamic = core.buildArchiveAccountRequest('account-1a2b')
  assert.equal(dynamic.url, 'http://127.0.0.1:8788/api/admin/accounts/account-1a2b/archive')
  for (const invalidId of ['', 'a b', 'UPPER', 'a_b', 'x,evil', '-abc', '9abc', 'a--b', 'a\u0000b', 1]) {
    assert.throws(() => core.buildArchiveAccountRequest(invalidId), /invalidAccountId/)
  }
}

{
  // Editing: only the fields the user changed travel, each validated exactly like
  // account creation. The key is written, never read back.
  const renamed = core.buildEditAccountRequest('account-9f3c', { name: '  新名字  ' })
  assert.equal(renamed.url, 'http://127.0.0.1:8788/api/admin/accounts/account-9f3c')
  assert.equal(renamed.options.method, 'PATCH')
  deepEqual(JSON.parse(renamed.options.body), { name: '新名字' })
  deepEqual(renamed.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  assert.equal(renamed.options.credentials, 'omit')
  const rekeyed = core.buildEditAccountRequest('account-9f3c', { key: '  sk-test-new-key  ' })
  assert.equal(rekeyed.options.method, 'PATCH')
  deepEqual(JSON.parse(rekeyed.options.body), { key: 'sk-test-new-key' })
  const both = core.buildEditAccountRequest('account-a', { name: '账号A', key: 'sk-test-both' })
  deepEqual(JSON.parse(both.options.body), { name: '账号A', key: 'sk-test-both' })
  assert.ok(!both.url.includes('sk-test-both'), 'the API key must not travel in the URL')
  for (const invalid of [{}, { enabled: true }, { enabled: false }, { name: '', key: 'x' }]) {
    assert.throws(() => core.buildEditAccountRequest('account-9f3c', invalid), /invalidAccount(Edit|Name)/)
  }
  assert.throws(() => core.buildEditAccountRequest('account-9f3c', { key: '   ' }), /invalidAccountKey/)
  assert.throws(() => core.buildEditAccountRequest('account-9f3c', { name: '\u0000bad' }), /invalidAccountName/)
  assert.throws(() => core.buildEditAccountRequest('UPPER', { name: 'x' }), /invalidAccountId/)
  assert.throws(() => core.buildEditAccountRequest('account-9f3c', null), /invalidAccountEdit/)
}
{
  // Deleting: DELETE on the account path, CSRF header, no body, no key material.
  const built = core.buildDeleteAccountRequest('account-9f3c')
  assert.equal(built.url, 'http://127.0.0.1:8788/api/admin/accounts/account-9f3c')
  assert.equal(built.options.method, 'DELETE')
  assert.equal(built.options.body, undefined)
  assert.equal(built.options.credentials, 'omit')
  deepEqual(built.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  for (const invalidId of ['', 'a b', 'UPPER', '-abc', 1]) {
    assert.throws(() => core.buildDeleteAccountRequest(invalidId), /invalidAccountId/)
  }
}

// ---------------------------------------------------------------------------
// Deleted-account totals (`retiredAccounts`): totals only, never selectable
// ---------------------------------------------------------------------------
{
  const payload = uiPayload()
  payload.retiredAccounts = [
    { id: 'account-deleted', name: '已删除账号', totalCostCny: 1.25, totalTokens: 500 },
  ]
  const model = core.normalizeDashboard(payload, {})
  deepEqual(model.retiredAccounts, [
    { id: 'account-deleted', name: '已删除账号', totalCostCny: 1.25, totalTokens: 500 },
  ])
  // Deleted accounts are not queue members: no row, no marker, no archive entry.
  assert.ok(!model.accounts.some(entry => entry.id === 'account-deleted'))
  // The cumulative cards still count the money that was really spent.
  const withRetired = core.summarizeGlobal(model.accounts, model.retiredAccounts)
  const withoutRetired = core.summarizeGlobal(model.accounts, [])
  assert.equal(withRetired.accountCount, withoutRetired.accountCount, 'deleted accounts never join the queue count')
  assert.equal(withRetired.totalTokens, withoutRetired.totalTokens + 500)
  assert.equal(withRetired.totalCostCny, withoutRetired.totalCostCny + 1.25)
  // A deleted account with an unknown price makes the spend total unknown rather
  // than silently dropping its history.
  const unpriced = core.normalizeDashboard({
    ...payload,
    retiredAccounts: [{ id: 'account-deleted', name: '已删除账号', totalCostCny: null, totalTokens: 10 }],
  }, {})
  assert.equal(core.summarizeGlobal(unpriced.accounts, unpriced.retiredAccounts).totalCostCny, null)
  // Historical rows of a deleted account stay valid for both charts.
  const withHistory = uiPayload()
  withHistory.retiredAccounts = [{ id: 'account-deleted', name: '已删除账号', totalCostCny: 0.5, totalTokens: 7 }]
  // Minimal valid heatmap: cost capability only, so the retired row needs no
  // per-model breakdown here (the chart-model tests cover that separately).
  withHistory.usageHeatmap = {
    timeZone: 'Asia/Shanghai',
    startDate: '2025-11-16',
    endDate: '2026-11-19',
    gridEndDate: '2026-11-21',
    costSupported: true,
    modelBreakdownSupported: false,
    days: [{
      date: '2026-11-19', accountId: 'account-deleted', tokens: 7, requests: 1,
      costCny: 0.5, unpricedRequests: 0,
    }],
  }
  const normalized = core.normalizeDashboard(withHistory, {})
  const allAccounts = core.buildHeatmapModel(normalized.heatmap, normalized.accounts, 'all')
  assert.equal(allAccounts.totals.tokens, 7, 'a deleted account row still counts in the all-account total')
  // A row id that is neither live nor retired stays contract-breaking data.
  const unknownRow = uiPayload()
  unknownRow.usageHeatmap = {
    ...withHistory.usageHeatmap,
    days: [{ ...withHistory.usageHeatmap.days[0], accountId: 'account-nobody' }],
  }
  assert.throws(() => core.normalizeDashboard(unknownRow, {}), core.DashboardDataError)
  // Rejections: retired ids must be unique, valid and must not shadow live ones.
  const badCases = [
    'not-an-array',
    [{ id: 'UPPER', totalTokens: 1 }],
    [{ id: 'account-deleted', totalTokens: 1 }, { id: 'account-deleted', totalTokens: 2 }],
    [{ id: 'account-a', totalTokens: 1 }],
    [{ id: 'account-deleted', totalTokens: -1 }],
    [{ id: 'account-deleted', totalCostCny: -1, totalTokens: 1 }],
    [{ id: 'account-deleted', totalCostCny: 1, totalTokens: 1.5 }],
  ]
  for (const retiredAccounts of badCases) {
    assert.throws(
      () => core.normalizeDashboard({ ...uiPayload(), retiredAccounts }, {}),
      core.DashboardDataError,
      'invalid retiredAccounts must be rejected: ' + JSON.stringify(retiredAccounts),
    )
  }
  // Absent field stays compatible with older gateways.
  assert.equal(core.normalizeDashboard(uiPayload(), {}).retiredAccounts.length, 0)
}
const marker = '/*__KEYPOOL_CORE__*/'
const composedArtifact = '/* Generated by scripts/build.mjs. Edit src/client.js and src/core.js instead. */\n'
  + read('src/client.js').replace(marker, () => read('src/core.js'))
const artifact = read('client.js')
assert.equal(artifact, composedArtifact, 'generated client.js is stale; run scripts/build.mjs')
assert.ok(!composedArtifact.includes("require('@deepseek-ai/"))
assert.ok(!composedArtifact.includes('setInterval('))
assert.ok(!composedArtifact.includes('document.body'))
// The plugin writes through the new account endpoints only, never the legacy
// runtime-only /admin/keys routes.
assert.ok(!composedArtifact.includes('/admin/keys'))
assert.ok(composedArtifact.includes("'X-KeyPool-Admin': '1'"))
assert.ok(composedArtifact.includes("credentials: 'omit'"))
// Manual exhaustion goes through the reversible archive endpoint, never a delete.
assert.ok(composedArtifact.includes("'/archive'"))
assert.ok(composedArtifact.includes('buildArchiveAccountRequest'))
assert.ok(composedArtifact.includes("'account.archive'"))
assert.ok(composedArtifact.includes("t('account.preferred')"))
// The add form's key input defaults to a password field.
assert.ok(composedArtifact.includes("type: showKey ? 'text' : 'password'"))
// Editing reuses the add form (name + password key) and never prefills the key.
assert.ok(composedArtifact.includes('buildEditAccountRequest'))
assert.ok(composedArtifact.includes("'account.edit'"))
assert.ok(composedArtifact.includes("t('edit.keyKeep')"))
// Deleting is an explicit, confirm-first operation: the menu offers it, but the
// first click only swaps the menu for a confirm/cancel pair and issues nothing.
assert.ok(composedArtifact.includes('buildDeleteAccountRequest'))
assert.ok(composedArtifact.includes("'account.delete'"))
assert.ok(composedArtifact.includes("'account.deleteConfirm'"))
assert.ok(composedArtifact.includes("'account.deleteCancel'"))
assert.match(composedArtifact, /key: 'delete'[\s\S]{0,400}confirmDelete: true/)
assert.match(composedArtifact, /key: 'delete-confirm'[\s\S]{0,300}deleteAccount\(menuAccount\)/)
assert.ok(!composedArtifact.includes('/admin/keys'), 'delete must never use a legacy route')
assert.ok(!composedArtifact.includes('余额用尽') || composedArtifact.includes('account.archived'))

// Rows are explicit grids with their own alignment areas, never a flex row that
// lets number widths push an actions column around.
assert.match(composedArtifact, /\.qwh-pool-account\{[^}]*display:grid/)
assert.match(composedArtifact, /\.qwh-pool-account\{[^}]*grid-template-areas:/)
assert.match(composedArtifact, /\.qwh-pool-account-archived\{[^}]*grid-template-areas:/)
// Chart tooltips (heatmap day tip + spending tip) paint an OPAQUE surface: an
// opaque base colour plus a solid card-fill layer, so a translucent menu token
// can never show the chart through the text; the token numbers use the
// secondary label colour instead of the fainter caption colour.
const tipBlockOf = (name) => {
  const selector = '.qwh-pool-' + name + '{'
  const from = composedArtifact.indexOf(selector)
  assert.ok(from >= 0, 'tooltip rule must exist: ' + name)
  return composedArtifact.slice(from, composedArtifact.indexOf('}', from))
}
for (const tip of ['heatmap-tip', 'spending-tip']) {
  const tipCss = tipBlockOf(tip)
  assert.ok(tipCss.includes('background-color:var(--dsw-alias-bg-base)'), 'opaque base colour: ' + tip)
  assert.ok(tipCss.includes('background-image:linear-gradient(var(--dsw-alias-card-fill),var(--dsw-alias-card-fill))'), 'solid card layer: ' + tip)
  assert.ok(!tipCss.includes('rgba(') && !tipCss.includes('hsla('), 'no alpha colour: ' + tip)
  assert.ok(!tipCss.includes('opacity:'), 'no transparency: ' + tip)
  assert.ok(!tipCss.includes('backdrop-filter'), 'no backdrop blur: ' + tip)
}
assert.ok(composedArtifact.includes('.qwh-pool-spending-tip-detail{display:block;padding:0 0 0 13px;color:var(--dsw-alias-label-secondary)'), 'tooltip token rows use the secondary label colour')
assert.ok(!composedArtifact.includes('.qwh-pool-spending-tip-detail{display:block;padding:0 0 0 13px;color:var(--dsw-alias-label-caption)'), 'the faint caption colour must be gone from tooltip details')
assert.ok(composedArtifact.includes('.qwh-pool-heatmap-tip-label{color:var(--dsw-alias-label-secondary)'))
assert.ok(composedArtifact.includes('.qwh-pool-spending-tip-label{color:var(--dsw-alias-label-secondary)'))
assert.match(composedArtifact, /\.qwh-pool-account-stats\{[^}]*display:grid/)
assert.match(composedArtifact, /\.qwh-pool-balance-value\{[^}]*font-variant-numeric:tabular-nums/)
assert.match(composedArtifact, /\.qwh-pool-handle\{[^}]*cursor:grab/)
// The header refresh control has a fixed footprint so label changes cannot move
// its neighbours, and the summary uses the planned emphasis grid.
assert.match(composedArtifact, /\.qwh-pool-refresh\{[^}]*width:120px/)
assert.match(composedArtifact, /\.qwh-pool-summary\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
assert.match(composedArtifact, /\.qwh-pool-bigcard-value\{[^}]*font-size:32px/)
assert.match(composedArtifact, /\.qwh-pool-bigcard\{[^}]*border-radius:var\(--dsw-radius-lg,var\(--dsw-radius-md\)\)/)
// In-place calibration: same balance slot, viewport-safe fixed context menu.
assert.match(composedArtifact, /\.qwh-pool-balance-input\{[^}]*text-align:right/)
assert.match(composedArtifact, /\.qwh-pool-menu\{[^}]*position:fixed/)
assert.match(composedArtifact, /\.qwh-pool-toolbar\{[^}]*justify-content:space-between/)
// Responsive account row: the desktop six-column row is ~952px wide inside the
// panel, so the two-line fallback must start before a 1024-1160 viewport with
// the DSH sidebar expanded runs out of room. The balance label may wrap so the
// English "Estimated balance" + "Estimate" tag cannot bleed into the stats.
assert.ok(!composedArtifact.includes('@media(max-width:1023px)'),
  'the old 1023px row breakpoint is too late for a 1024-1160 panel')
assert.match(composedArtifact, /@media\(max-width:1160px\)\{\.qwh-pool-account\{[^}]*grid-template-areas:/)
assert.match(composedArtifact, /\.qwh-pool-balance-label\{[^}]*flex-wrap:wrap/)
assert.doesNotMatch(composedArtifact, /\.qwh-pool-balance-label\{[^}]*white-space:nowrap/)
// The menu is a DSH surface with the prominent elevation token, not a literal
// shadow; it keeps the token border and no hard-coded color.
assert.match(composedArtifact, /\.qwh-pool-menu\{[^}]*background:var\(--dsw-specific-menu\)/)
assert.match(composedArtifact, /\.qwh-pool-menu\{[^}]*box-shadow:var\(--dsw-elevation-prominent\)/)
assert.match(composedArtifact, /\.qwh-pool-menu\{[^}]*border:0\.5px solid var\(--dsw-alias-border-l2\)/)
assert.ok(!composedArtifact.includes('rgba(0,0,0,.18)'))
// Theme-driven mono font for keys and no forced color-scheme on text inputs.
assert.match(composedArtifact, /\.qwh-pool-key\{[^}]*font-family:var\(--dsw-font-mono,/)
assert.ok(!composedArtifact.includes('color-scheme:light dark'))
// The in-place balance input keeps the number's footprint and hides the native
// number spinners that would otherwise squeeze the digits.
assert.match(composedArtifact, /\.qwh-pool-balance-input\{[^}]*height:26px/)
assert.match(composedArtifact, /\.qwh-pool-balance-input\{[^}]*line-height:26px/)
assert.match(composedArtifact, /\.qwh-pool-balance-input\{[^}]*appearance:textfield/)
assert.match(composedArtifact, /\.qwh-pool-balance-input::-webkit-outer-spin-button/)
assert.match(composedArtifact, /\.qwh-pool-balance-input::-webkit-inner-spin-button/)
assert.match(composedArtifact, /\.qwh-pool-notice-error\{[^}]*state-error-primary/)
// Queue/status pills all share one identical compact fixed-size box (never
// only the active pill), with centred content and a smaller in-pill dot. The
// root cause fixed here: content-sized pills made "使用中"/"In use" wider than
// "优先"/"Preferred", shifting the second pill and making the third row's lone
// pill misaligned. The compact 56px target keeps the Chinese pills close to
// their original width instead of enlarging every label to the longest English.
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*box-sizing:border-box/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*width:56px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*min-width:56px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*height:20px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*justify-content:center/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*padding:0 2px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*gap:3px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*flex:none/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*font-size:10px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*line-height:16px/)
assert.match(composedArtifact, /\.qwh-pool-status\{[^}]*overflow:hidden/)
assert.doesNotMatch(composedArtifact, /\.qwh-pool-status\{[^}]*font-size:1[12]px/,
  'status pills must not keep the old larger font')
assert.doesNotMatch(composedArtifact, /\.qwh-pool-status\{[^}]*width:71px/,
  'the rejected 71px equal-width scheme must be gone')
assert.match(composedArtifact, /\.qwh-pool-status \.qwh-pool-dot\{[^}]*width:5px;height:5px/)
// No state modifier may reintroduce a content-sized/individual width: every
// active/preferred/available/cooldown/disabled/archived pill stays identical.
assert.doesNotMatch(composedArtifact,
  /\.qwh-pool-status-(active|preferred|available|cooldown|disabled|archived)\{[^}]*width:/,
  'no status variant may override the shared fixed width')
assert.match(composedArtifact, /\.qwh-pool-account-state\{[^}]*flex-wrap:nowrap/)
assert.match(composedArtifact, /\.qwh-pool-account-state\{[^}]*gap:6px/)
assert.doesNotMatch(composedArtifact, /qwh-pool-account-state\{[^}]*flex-wrap:wrap/,
  'two pills must never wrap the state cell onto a second line')
// The fixed 56px pills plus the fixed 6px state gap use 118px of the unchanged
// 148px state track. The tripod stays: first pill starts at 0 on every row, the
// second pill starts at 56+6=62, and the leftover 30px is trailing blank space
// so the first column and the stats column do not move. Tracks/row width and
// the 1160px breakpoint therefore stay exactly as before.
assert.ok(composedArtifact.includes('56+6=62px'),
  'the fixed pill width and state gap must document the second-pill offset')
assert.ok(composedArtifact.includes('56+6+56=118'),
  'the fixed pill pair must be documented inside the unchanged 148px track')
assert.doesNotMatch(composedArtifact, /71\+6\+71=148px/,
  'the rejected 71px/77px scheme must not remain in comments')
assert.match(composedArtifact, /\.qwh-pool-account\{[^}]*grid-template-columns:20px 24px minmax\(140px,1\.5fr\) minmax\(148px,1fr\) minmax\(380px,1\.25fr\) minmax\(118px,\.8fr\)/)
// Archived rows share the queue row's six tracks so they can carry the same
// drag handle (contract §6/§4.8); the priority cell stays empty for them.
assert.match(composedArtifact, /\.qwh-pool-account-archived\{[^}]*grid-template-columns:20px 24px minmax\(140px,1\.5fr\) minmax\(148px,1fr\) minmax\(380px,1\.25fr\) minmax\(118px,\.8fr\)/)
assert.doesNotMatch(composedArtifact, /\.qwh-pool-account\{[^}]*minmax\(128px,1fr\)/,
  'the state track stays at the retained 148px, never the old 128px')
assert.ok(composedArtifact.includes('20+24+140+148+380+118=830px'),
  'the row-width comment must document the current tracks')
assert.ok(composedArtifact.includes('row content itself is 952px wide'),
  'the 952px row minimum and its breakpoint rationale must stay accurate')
// Token totals never break mid-number: the three stat columns reserve enough
// width for a 15-16 character thousands-separated value, the value itself is
// nowrap, and the identity column absorbs the pressure through name ellipsis.
assert.match(composedArtifact, /\.qwh-pool-account-stats\{[^}]*grid-template-columns:repeat\(3,minmax\(116px,1fr\)\)/)
assert.match(composedArtifact, /\.qwh-pool-account-stat strong\{[^}]*white-space:nowrap/)
assert.match(composedArtifact, /\.qwh-pool-account-stat strong\{[^}]*text-overflow:ellipsis/)
assert.doesNotMatch(composedArtifact, /\.qwh-pool-account-stat strong\{[^}]*overflow-wrap:anywhere/,
  'a token total must never be allowed to break inside the number')
assert.match(composedArtifact, /\.qwh-pool-account-name\{[^}]*white-space:nowrap/)
assert.match(composedArtifact, /\.qwh-pool-account-name\{[^}]*text-overflow:ellipsis/)
assert.match(composedArtifact, /@media\(max-width:1160px\)\{\.qwh-pool-account\{[^}]*grid-template-areas:/)
// Operation feedback: one lightweight, click-through toast inside the page,
// with DSH theme tokens and an opacity fade before removal.
assert.match(composedArtifact, /\.qwh-pool-page\{[^}]*position:relative/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*position:absolute/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*z-index:1200/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*pointer-events:none/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*background:var\(--dsw-specific-menu\)/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*box-shadow:var\(--dsw-elevation-prominent\)/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*border:0\.5px solid var\(--dsw-alias-border-l2\)/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*max-width:/)
assert.match(composedArtifact, /\.qwh-pool-toast\{[^}]*transition:opacity 240ms/)
assert.match(composedArtifact, /\.qwh-pool-toast-leaving\{opacity:0\}/)
assert.match(composedArtifact, /@media\(prefers-reduced-motion:reduce\)\{\.qwh-pool-toast\{transition:none\}\}/)
// Pointer drag: the source row keeps its slot hidden, the floating copy is a
// fixed, click-through duplicate with no scale (width stays identical), and the
// handle owns touch gestures without native HTML5 drag.
assert.match(composedArtifact, /\.qwh-pool-account-dragging\{opacity:0;pointer-events:none\}/)
assert.match(composedArtifact, /\.qwh-pool-drag-float\{[^}]*position:fixed/)
assert.match(composedArtifact, /\.qwh-pool-drag-float\{[^}]*z-index:1100/)
assert.match(composedArtifact, /\.qwh-pool-drag-float\{[^}]*pointer-events:none/)
assert.match(composedArtifact, /\.qwh-pool-drag-float\{[^}]*box-sizing:border-box/)
assert.doesNotMatch(composedArtifact, /\.qwh-pool-drag-float[^}]*scale\(/)
assert.match(composedArtifact, /\.qwh-pool-drag-float>\.qwh-pool-account\{[^}]*width:100%;height:100%/)
assert.match(composedArtifact, /\.qwh-pool-handle\{[^}]*touch-action:none/)
assert.match(composedArtifact, /\.qwh-pool-handle\{[^}]*user-select:none/)
assert.match(composedArtifact, /\.qwh-pool-page-dragging,\s*\.qwh-pool-page-dragging \*\{cursor:grabbing!important\}/)
assert.ok(!composedArtifact.includes('qwh-pool-account-drop-before'))
assert.ok(!composedArtifact.includes('qwh-pool-account-drop-after'))
assert.ok(composedArtifact.includes('DRAG_THRESHOLD = 4'))
assert.ok(composedArtifact.includes('DRAG_RETURN_MS = 170'))
// The old row/page operation notices are gone; only the connection notice stays.
assert.ok(!composedArtifact.includes('qwh-pool-account .qwh-pool-feedback'))
assert.ok(!composedArtifact.includes('pageNotice'))
assert.ok(composedArtifact.includes("TOAST_VISIBLE_MS = 2000"))
assert.ok(composedArtifact.includes("TOAST_FADE_MS = 240"))
// Add-account form: the cancel/add button row must not stick to the inputs. It
// stays right-aligned and wraps, with a 16px top gap (the same distance from a
// local validation error, whose own 6px top margin does not stack), 10px
// between buttons, and the show/hide key button never compressed.
assert.match(composedArtifact,
  /\.qwh-pool-form-actions\{[^}]*display:flex[^}]*flex-wrap:wrap[^}]*justify-content:flex-end[^}]*gap:10px[^}]*margin-top:16px/)
assert.match(composedArtifact, /\.qwh-pool-input-wrap \.qwh-pool-button\{[^}]*flex:none/)
assert.doesNotMatch(composedArtifact, /\.qwh-pool-form-actions\{[^}]*gap:8px/)
assert.match(composedArtifact,
  /@media\(max-width:900px\)\{[^@]*\.qwh-pool-add-fields\{grid-template-columns:1fr\}/,
  'the add form must keep its single-column 900px fallback')

// Removed UI must not come back: no arrow reorder buttons, no always-visible
// management action row, no card-attached calibration form.
for (const dead of [
  'ArrowUpIcon', 'ArrowDownIcon', 'account.moveUp', 'account.moveDown',
  'qwh-pool-account-actions', 'qwh-pool-icon-button-small', 'CalibrationForm',
  'qwh-pool-calibration-form', "'form.title'", "'form.save'", "'form.cancel'", "'form.balance'",
  "'account.toggle'", "'admin.saving'",
  'saved-calibration', 'savedCalibration', 'estimateNotice', 'fromCoupon', 'fromCalibration',
  'initialCoupon\'', 'realUnknown', 'estimateUnavailable', 'dataAsOf', 'fetchedAt',
  'qwh-pool-subtitle', 'qwh-pool-coupon', 'qwh-pool-timestamps', 'subtitle:',
]) {
  assert.ok(!composedArtifact.includes(dead), `removed UI must not reference ${dead}`)
}
assert.ok(!composedArtifact.includes('平台校准值'))
assert.ok(!composedArtifact.includes('platform calibration'))

let definition
const loaderContext = {
  URL,
  window: {
    __ModuleLoader__: {
      load(value) { definition = value },
    },
  },
}
vm.runInNewContext(composedArtifact, loaderContext, { filename: 'client.js (composed from src)' })
assert.equal(definition.id, core.PACKAGE_NAME)
const plugin = definition.factory(request => {
  assert.equal(request, 'react')
  return { createElement: (...args) => args }
})
deepEqual(plugin.inject, ['slots', 'locale', 'layout'])

const registrations = []
const injected = {}
const selections = []
let activePanelId = 'other-panel'
const pluginCtx = {
  effect(callback) { return callback() },
  locale: {
    register() { return () => {} },
    bind() { return key => key },
  },
  slots: {
    inject(owner, callback) {
      const result = callback()
      if (result && typeof result.next === 'function') {
        const resources = []
        let step = result.next()
        while (!step.done) {
          resources.push(step.value)
          step = result.next()
        }
        injected[owner] = resources
      } else {
        injected[owner] = [result]
      }
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
  layout: {
    panelInfo: { getSnapshot: () => ({ activePanelId }) },
    selectPanel(id) { selections.push(id) },
  },
}
plugin.apply(pluginCtx)
const mainRegistration = registrations.find(entry => entry.options.name === 'main')
const sidebar = registrations.find(entry => entry.options.name === 'sidebar.panellist')
assert.ok(mainRegistration)
assert.ok(sidebar)
assert.equal(mainRegistration.options.key, core.PACKAGE_NAME + ':dashboard')
assert.equal(sidebar.options.id, mainRegistration.options.key)
assert.equal(sidebar.options.label(), 'panelTitle')
assert.equal(typeof mainRegistration.component, 'function')
assert.equal(typeof sidebar.component, 'function')
assert.equal(injected.main.length, 2)
activePanelId = mainRegistration.options.key
injected.main[1]()
deepEqual(selections, [null])
activePanelId = 'another-plugin-panel'
injected.main[1]()
deepEqual(selections, [null], 'cleanup must not reset another plugin panel')

const manifest = JSON.parse(read('package.json'))
assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
const patch = JSON.parse(read('cordis.patch.yml'))
assert.ok(patch.every(operation => Object.keys(operation).length === 1 && Array.isArray(operation.insert)))
for (const operation of patch) {
  for (const row of operation.insert) {
    assert.ok(row.id.startsWith(core.PACKAGE_NAME + ':'))
    assert.equal(row.name, core.PACKAGE_NAME)
  }
}
const hostModule = await import(manifest.name)
assert.equal(typeof hostModule.apply, 'function')
for (const subpath of ['/client', '/icon', '/locale/zh.json', '/locale/en.json']) {
  const resolved = fileURLToPath(import.meta.resolve(manifest.name + subpath))
  assert.equal(lstatSync(resolved).isFile(), true, `Export ${subpath} must resolve to a file`)
}
assert.ok(statSync(join(root, 'icon.svg')).size <= 256 * 1024)
function assertPortable(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    assert.equal(lstatSync(path).isSymbolicLink(), false, `Package must not contain symlinks: ${path}`)
    if (entry.isDirectory()) assertPortable(path)
  }
}
assertPortable(root)

// ---------------------------------------------------------------------------
// Mini React hook runtime for driving the real dashboard component
// ---------------------------------------------------------------------------
let activeHost = null
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: initial => activeHost.useState(initial),
  useRef: initial => activeHost.useRef(initial),
  useCallback: (fn, deps) => activeHost.useCallback(fn, deps),
  useEffect: (fn, deps) => activeHost.useEffect(fn, deps),
  // The mini host runs layout effects after commit just like passive effects;
  // the real renderer guarantees they run before paint.
  useLayoutEffect: (fn, deps) => activeHost.useEffect(fn, deps),
}
const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
function createHookHost() {
  const hooks = []
  let cursor = 0
  let pendingEffects = []
  let rootFn = null
  let rendering = false
  let dirty = false
  const host = {
    tree: null,
    // Observable render count for performance regressions: pointer movement
    // inside one day must not add renders.
    renderCount: 0,
    useState(initial) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
      const hook = hooks[index]
      return [hook.value, next => {
        const value = typeof next === 'function' ? next(hook.value) : next
        if (Object.is(value, hook.value)) return
        hook.value = value
        host.rerender()
      }]
    },
    useRef(initial) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { current: initial }
      return hooks[index]
    },
    useCallback(fn, deps) {
      const index = cursor++
      const previous = hooks[index]
      if (previous && sameDeps(previous.deps, deps)) return previous.fn
      hooks[index] = { fn, deps }
      return fn
    },
    useEffect(fn, deps) {
      const index = cursor++
      const previous = hooks[index]
      if (previous && sameDeps(previous.deps, deps)) return
      const slot = { deps, cleanup: previous ? previous.cleanup : undefined }
      hooks[index] = slot
      pendingEffects.push(() => {
        if (typeof slot.cleanup === 'function') slot.cleanup()
        slot.cleanup = fn()
      })
    },
    rerender() {
      if (rootFn === null) return
      if (rendering) { dirty = true; return }
      rendering = true
      const previousHost = activeHost
      activeHost = host
      try {
        do {
          dirty = false
          cursor = 0
          pendingEffects = []
          host.tree = rootFn()
          host.renderCount += 1
          const effects = pendingEffects
          pendingEffects = []
          for (const effect of effects) effect()
        } while (dirty)
      } finally {
        activeHost = previousHost
        rendering = false
      }
    },
    mount(fn) { rootFn = fn; host.rerender() },
    unmount() {
      for (const hook of hooks) if (hook && typeof hook.cleanup === 'function') hook.cleanup()
    },
  }
  return host
}
function renderIsolated(fn, props) {
  const previousHost = activeHost
  activeHost = createHookHost()
  try { return fn(props) } finally { activeHost = previousHost }
}
const flush = () => new Promise(resolve => setImmediate(resolve))
const okResponse = payload => ({ ok: true, status: 200, json: async () => payload })
const createdResponse = payload => ({ ok: true, status: 201, json: async () => payload })
const errorResponse = (status, code) => ({
  ok: false,
  status,
  json: async () => ({ error: { message: 'safe message', type: 'invalid_request_error', code } }),
})

// A tiny cleanable DOM event registry stands in for document/window so the menu
// listeners can be asserted and never leak between tests.
function createEventRegistry() {
  const listeners = new Map()
  const registry = {
    listeners,
    addEventListener(type, handler) {
      let set = listeners.get(type)
      if (set === undefined) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(handler)
    },
    removeEventListener(type, handler) {
      const set = listeners.get(type)
      if (set === undefined) return
      set.delete(handler)
      if (set.size === 0) listeners.delete(type)
    },
    dispatch(type, event) {
      const set = listeners.get(type)
      if (set === undefined) return 0
      for (const handler of [...set]) handler(event)
      return set.size
    },
    count(type) {
      if (type !== undefined) return listeners.get(type) === undefined ? 0 : listeners.get(type).size
      let total = 0
      for (const set of listeners.values()) total += set.size
      return total
    },
  }
  return registry
}

function createUiHarness({ storedCalibrations, viewport, onClose, failStorage } = {}) {
  const calls = []
  const closes = []
  const timers = new Map()
  const storage = new Map()
  const documentEvents = createEventRegistry()
  const windowEvents = createEventRegistry()
  // Count Intl.NumberFormat constructions in this isolated renderer context: a
  // shared formatter must be created once, not once per rendered cell.
  const intlCounts = { numberFormat: 0 }
  let nextTimerId = 1
  let definition
  const windowObject = {
    __ModuleLoader__: { load(value) { definition = value } },
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => {
        if (failStorage === true) throw new Error('storage write blocked')
        storage.set(key, String(value))
      },
    },
    innerWidth: viewport && typeof viewport.width === 'number' ? viewport.width : 1280,
    innerHeight: viewport && typeof viewport.height === 'number' ? viewport.height : 800,
    addEventListener: (type, handler) => windowEvents.addEventListener(type, handler),
    removeEventListener: (type, handler) => windowEvents.removeEventListener(type, handler),
  }
  const context = {
    URL,
    Intl: {
      NumberFormat: class CountingNumberFormat extends Intl.NumberFormat {
        constructor(...args) {
          super(...args)
          intlCounts.numberFormat += 1
        }
      },
    },
    setTimeout(fn, ms) { const id = nextTimerId++; timers.set(id, { fn, ms }); return id },
    clearTimeout(id) { timers.delete(id) },
    fetch(url, options) {
      return new Promise((resolve, reject) => { calls.push({ url, options, resolve, reject }) })
    },
    AbortController: class {
      constructor() { this.signal = { aborted: false } }
      abort() { this.signal.aborted = true }
    },
    window: windowObject,
    document: documentEvents,
  }
  if (storedCalibrations) storage.set(core.STORAGE_KEY, core.serializeCalibrations(storedCalibrations))
  vm.runInNewContext(composedArtifact, context, { filename: 'client.js (composed from src)' })
  const factory = definition.factory(request => {
    assert.equal(request, 'react')
    return reactStub
  })
  const dictionaries = {}
  const registrations = []
  factory.apply({
    effect(callback) { return callback() },
    locale: {
      register(ns, dictionary) { dictionaries[ns] = dictionary; return () => {} },
      bind() { return key => key },
    },
    slots: {
      inject(owner, callback) {
        const result = callback()
        if (result && typeof result.next === 'function') {
          let step = result.next()
          while (!step.done) step = result.next()
        }
      },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
      selectPanel() {},
    },
  })
  const dashboard = registrations.find(entry => entry.options.name === 'main').component
  const host = createHookHost()
  // The real renderer commits DOM refs; this harness renders only the Dashboard
  // component, so it commits the two direct page-root children the drag code
  // observes: the stable page root (pointer-capture target) and the floating
  // copy. Row/article refs are registered explicitly by drag tests through
  // their `ref` prop.
  let floatNode = null
  let floatRef = null
  let pageNode = null
  let pageRef = null
  let listNode = null
  let listRef = null
  const layoutDom = {
    top: 100,
    height: 64,
    gap: 8,
    left: 20,
    width: 900,
    rowCount: 0,
    scroller: null,
  }
  const createPageNode = () => ({
    style: {},
    captured: null,
    captures: [],
    releases: [],
    setPointerCapture(pointerId) {
      this.captured = pointerId
      this.captures.push(pointerId)
    },
    releasePointerCapture(pointerId) {
      this.releases.push(pointerId)
      if (this.captured === pointerId) this.captured = null
    },
    hasPointerCapture(pointerId) {
      return this.captured === pointerId
    },
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 1280, height: 800, bottom: 800 }),
    focus() {},
    scrollIntoView() {},
  })
  const createListNode = () => ({
    style: {},
    closest(selector) {
      return selector === '.qwh-pool-scroll' ? layoutDom.scroller : null
    },
    getBoundingClientRect() {
      const count = layoutDom.rowCount
      const height = count <= 0 ? 0 : count * layoutDom.height + (count - 1) * layoutDom.gap
      return {
        top: layoutDom.top,
        left: layoutDom.left,
        width: layoutDom.width,
        height,
        bottom: layoutDom.top + height,
      }
    },
  })
  const findVNodeByClass = className => {
    for (const node of walk(host.tree)) {
      if (node !== null && node !== undefined && node.props
        && typeof node.props.className === 'string'
        && node.props.className.split(' ').includes(className)) {
        return node
      }
    }
    return null
  }
  const commitDragRoots = () => {
    const pageVNode = findVNodeByClass('qwh-pool-page')
    if (pageVNode !== null && typeof pageVNode.props.ref === 'function') {
      if (pageNode === null) pageNode = createPageNode()
      pageRef = pageVNode.props.ref
      pageVNode.props.ref(pageNode)
    }
    const listVNode = findVNodeByClass('qwh-pool-accounts')
    if (listVNode !== null && typeof listVNode.props.ref === 'function') {
      if (listNode === null) listNode = createListNode()
      listRef = listVNode.props.ref
      listVNode.props.ref(listNode)
    }
    const floatVNode = findVNodeByClass('qwh-pool-drag-float')
    if (floatVNode !== null && typeof floatVNode.props.ref === 'function') {
      if (floatRef !== floatVNode.props.ref || floatNode === null) {
        if (floatRef !== null && floatNode !== null) floatRef(null)
        floatNode = {
          style: {},
          getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0, bottom: 0 }),
        }
        floatRef = floatVNode.props.ref
      }
      floatVNode.props.ref(floatNode)
      return
    }
    if (floatRef !== null) {
      floatRef(null)
      floatRef = null
      floatNode = null
    }
  }
  const mount = host.mount
  host.mount = fn => {
    mount(fn)
    commitDragRoots()
  }
  const rerender = host.rerender
  host.rerender = () => {
    rerender()
    commitDragRoots()
  }
  const unmount = host.unmount
  host.unmount = () => {
    unmount()
    if (floatRef !== null) floatRef(null)
    if (pageRef !== null) pageRef(null)
    if (listRef !== null) listRef(null)
    floatRef = null
    floatNode = null
    pageRef = null
    pageNode = null
    listRef = null
    listNode = null
  }
  host.mount(() => dashboard({
    t: key => key,
    onClose: () => {
      closes.push('close')
      if (typeof onClose === 'function') onClose()
    },
  }))
  return {
    calls, closes, timers, storage, dictionaries, host, documentEvents, windowEvents, intlCounts,
    window: windowObject,
    floatNode: () => floatNode,
    pageNode: () => pageNode,
    layoutDom,
  }
}

// --- tree helpers ---
function* walk(node) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const child of node) yield* walk(child); return }
  yield node
  for (const child of node.children) yield* walk(child)
}
function textOf(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object') return (node.children || []).map(textOf).join('')
  return ''
}
const nodesOf = host => [...walk(host.tree)]
const rowNodes = host => nodesOf(host).filter(node => typeof node.type === 'function'
  && node.props.account && node.props.floating !== true)
const rowFor = (host, id) => rowNodes(host).find(node => node.props.account.id === id)
const rowIds = host => rowNodes(host).map(node => node.props.account.id)
// The drag source is the handle span only, never the whole article row.
const rowTree = (host, id) => {
  const row = rowFor(host, id)
  assert.ok(row, 'row must exist: ' + id)
  return renderIsolated(row.type, row.props)
}
const dragHandleOf = (host, id) => {
  const handle = [...walk(rowTree(host, id))].find(node => typeof node.props.className === 'string'
    && node.props.className.startsWith('qwh-pool-handle'))
  assert.ok(handle, 'drag handle must exist: ' + id)
  return handle
}

// ---------------------------------------------------------------------------
// Pointer-drag test helpers
// ---------------------------------------------------------------------------
// The dashboard renders AccountRow as a component node, so the mini renderer
// does not commit the article ref automatically. Drag tests call the article's
// ref prop with a fake row node; getBoundingClientRect follows the current row
// order, which makes the stable DOM and absolute preview transforms observable
// without a browser.
function createFakeRowNode(id, rectFor) {
  const style = {}
  const transformWrites = []
  let transform = ''
  Object.defineProperty(style, 'transform', {
    enumerable: true,
    get: () => transform,
    set: value => {
      transform = value
      transformWrites.push(value)
    },
  })
  const node = {
    style,
    styleTransformWrites: transformWrites,
    captured: null,
    get offsetTop() {
      return rectFor(id).top
    },
    get offsetHeight() {
      return rectFor(id).height
    },
    getAttribute(name) {
      return name === 'data-qwh-account-id' ? id : null
    },
    getBoundingClientRect: () => rectFor(id),
    closest(selector) {
      return selector === '[data-qwh-account-id]' ? node : null
    },
    focus() {},
    scrollIntoView() {},
    setPointerCapture(pointerId) { node.captured = pointerId },
    releasePointerCapture(pointerId) { if (node.captured === pointerId) node.captured = null },
    hasPointerCapture(pointerId) { return node.captured === pointerId },
  }
  return node
}
function installRowLayout(ui, options = {}) {
  const layout = ui.layoutDom
  layout.top = typeof options.top === 'number' ? options.top : 100
  layout.height = typeof options.height === 'number' ? options.height : 64
  layout.gap = typeof options.gap === 'number' ? options.gap : 8
  layout.left = typeof options.left === 'number' ? options.left : 20
  layout.width = typeof options.width === 'number' ? options.width : 900
  const nodes = new Map()
  const currentIds = () => rowIds(ui.host)
  layout.rowCount = currentIds().length
  const rectFor = id => {
    const index = currentIds().indexOf(id)
    const rowTop = layout.top + Math.max(0, index) * (layout.height + layout.gap)
    return {
      top: rowTop,
      left: layout.left,
      width: layout.width,
      height: layout.height,
      bottom: rowTop + layout.height,
    }
  }
  const nodeFor = id => {
    if (!nodes.has(id)) nodes.set(id, createFakeRowNode(id, rectFor))
    return nodes.get(id)
  }
  const register = () => {
    layout.rowCount = currentIds().length
    for (const id of currentIds()) {
      const article = rowTree(ui.host, id)
      if (typeof article.props.ref === 'function') article.props.ref(nodeFor(id))
    }
  }
  register()
  ui.rowDom = { rectFor, nodeFor, register, nodes }
  return ui.rowDom
}
function fakeHandleNode() {
  return {
    captured: null,
    setPointerCapture(pointerId) { this.captured = pointerId },
    releasePointerCapture(pointerId) { if (this.captured === pointerId) this.captured = null },
    hasPointerCapture(pointerId) { return this.captured === pointerId },
  }
}
function dragPointerEvent(overrides = {}) {
  const event = {
    pointerId: 1,
    button: 0,
    buttons: 1,
    isPrimary: true,
    clientX: 30,
    clientY: 110,
    target: null,
    currentTarget: null,
    preventDefault() { event.defaultPrevented = true },
    defaultPrevented: false,
  }
  return Object.assign(event, overrides)
}
function beginPointerDrag(ui, id, options = {}) {
  const handle = fakeHandleNode()
  const handleNode = dragHandleOf(ui.host, id)
  assert.equal(typeof handleNode.props.onPointerDown, 'function', 'handle must be a pointer drag source')
  const event = dragPointerEvent({
    ...options,
    currentTarget: handle,
    clientX: options.clientX === undefined ? 30 : options.clientX,
    clientY: options.clientY === undefined ? 110 : options.clientY,
  })
  handleNode.props.onPointerDown(event)
  return { handle, event }
}
function movePointerDrag(ui, x, y, overrides = {}) {
  ui.documentEvents.dispatch('pointermove', dragPointerEvent({
    ...overrides,
    clientX: x,
    clientY: y,
  }))
}
function endPointerDrag(ui, overrides = {}) {
  ui.documentEvents.dispatch('pointerup', dragPointerEvent({
    ...overrides,
    button: 0,
    buttons: 0,
  }))
}
const dragRowNode = (ui, id) => ui.rowDom.nodeFor(id)
const buttonByText = (host, text) => nodesOf(host).find(node => node.type === 'button'
  && Array.isArray(node.children) && node.children.includes(text))
// The top summary is two global big cards (balance left, spend right); their
// value/sub/hint lines are plain nodes inside the card section.
const bigCardsOf = host => classNodes(host, 'qwh-pool-bigcard')
const bigCardOf = (host, kind) => classNodes(host, 'qwh-pool-bigcard-' + kind)[0]
const bigCardLineOf = (host, kind, className) => {
  const card = bigCardOf(host, kind)
  assert.ok(card, 'big card must exist: ' + kind)
  return [...walk(card)].find(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes(className))
}
const bigCardValueOf = (host, kind) => {
  const value = bigCardLineOf(host, kind, 'qwh-pool-bigcard-value')
  assert.ok(value, 'big card value must exist: ' + kind)
  return textOf(value)
}
const bigCardSubOf = (host, kind) => {
  const sub = bigCardLineOf(host, kind, 'qwh-pool-bigcard-sub')
  assert.ok(sub, 'big card sub line must exist: ' + kind)
  return textOf(sub)
}
const bigCardHintOf = (host, kind) => {
  const hint = bigCardLineOf(host, kind, 'qwh-pool-metric-hint')
  return hint === undefined ? null : textOf(hint)
}
const classNodes = (host, className) => nodesOf(host).filter(node => typeof node.props.className === 'string'
  && node.props.className.split(' ').includes(className))
const phaseOf = host => {
  const prefix = 'qwh-pool-dot qwh-pool-dot-'
  const dot = nodesOf(host).find(node => typeof node.props.className === 'string'
    && node.props.className.startsWith(prefix))
  return dot.props.className.slice(prefix.length)
}
const connectionAlert = host => nodesOf(host).find(node => node.props.role === 'alert'
  && typeof node.props.className === 'string' && node.props.className.includes('qwh-pool-notice'))
// Operation feedback is a single replaceable toast inside the page.
const toastNodeOf = host => nodesOf(host).find(node => typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-toast'))
const assertToast = (host, textKey, kind) => {
  const toast = toastNodeOf(host)
  assert.ok(toast, 'a toast must be visible: ' + textKey)
  assert.equal(textOf(toast), textKey, 'toast text')
  assert.equal(toast.props.role, kind === 'error' ? 'alert' : 'status', 'toast role')
  assert.equal(toast.props['aria-live'], kind === 'error' ? 'assertive' : 'polite', 'toast aria-live')
  assert.equal(toast.props['aria-atomic'], 'true', 'toast aria-atomic')
  assert.match(toast.props.className, new RegExp('qwh-pool-toast-' + kind))
  return toast
}
// Toast timers are the only 2000ms/2240ms setTimeout entries in the harness.
const toastTimers = ui => [...ui.timers.entries()]
  .filter(([, timer]) => timer.ms === 2000 || timer.ms === 2240)
// A real one-shot timeout leaves the timer map before it runs, so drop the entry
// first and then invoke the callback. This keeps unmount leak checks honest.
const fireTimer = (ui, ms) => {
  const entry = [...ui.timers.entries()].find(([, timer]) => timer.ms === ms)
  assert.ok(entry, `a ${ms}ms timer must be pending`)
  const [id, timer] = entry
  ui.timers.delete(id)
  timer.fn()
  return id
}
const balanceValuesOf = card => [...walk(renderIsolated(card.type, card.props))]
  .filter(node => node.props.className === 'qwh-pool-balance-value')
const balanceInputOf = (host, id) => [...walk(rowTree(host, id))]
  .find(node => node.type === 'input' && node.props.className === 'qwh-pool-balance-input')
const rowButtonsOf = (host, id) => [...walk(rowTree(host, id))].filter(node => node.type === 'button')
const balanceHintOf = card => {
  const hint = [...walk(renderIsolated(card.type, card.props))]
    .find(node => node.props.className === 'qwh-pool-balance-hint')
  return hint ? hint.children[0] : null
}
const assertSingleEstimate = (card, expectedValue) => {
  const values = balanceValuesOf(card)
  assert.equal(values.length, 1, 'each account row must show exactly one estimate number')
  if (expectedValue !== undefined) assert.equal(values[0].children[0], expectedValue)
}
const menuNodeOf = host => nodesOf(host).find(node => node.props.role === 'menu')
const menuItemsOf = menu => [...walk(menu)].filter(node => node.type === 'button'
  && node.props.role === 'menuitem')
const menuItemByText = (menu, text) => menuItemsOf(menu).find(node => Array.isArray(node.children)
  && node.children.includes(text))
function openRowMenu(host, id, options = {}) {
  const row = rowFor(host, id)
  assert.ok(row, 'row must exist: ' + id)
  const event = {
    clientX: typeof options.x === 'number' ? options.x : 240,
    clientY: typeof options.y === 'number' ? options.y : 160,
    target: options.target === undefined ? null : options.target,
    preventDefault() { event.defaultPrevented = true },
    defaultPrevented: false,
  }
  // Invoke the rendered article handler exactly like the browser would.
  renderIsolated(row.type, row.props).props.onContextMenu(event)
  const menu = menuNodeOf(host)
  assert.equal(event.defaultPrevented, true, 'the custom menu must own the right-click')
  assert.ok(menu, 'right-click must open the account menu: ' + id)
  return { menu, event }
}
function clickMenuItem(host, id, text, options) {
  const { menu, event } = openRowMenu(host, id, options)
  const item = menuItemByText(menu, text)
  assert.ok(item, 'menu item must exist: ' + text)
  item.props.onClick()
  return { item, event }
}
function openCalibrationEditor(host, id) {
  clickMenuItem(host, id, 'account.calibrate')
  const input = balanceInputOf(host, id)
  assert.ok(input, 'clicking calibrate must open the in-place balance editor: ' + id)
  return input
}
function changeBalance(host, id, value) {
  const input = balanceInputOf(host, id)
  assert.ok(input, 'balance editor must exist: ' + id)
  input.props.onChange({ target: { value } })
  const next = balanceInputOf(host, id)
  assert.ok(next, 'balance editor must stay mounted after a change')
  return next
}
const commitWithEnter = (host, id) => {
  const input = balanceInputOf(host, id)
  assert.ok(input)
  let prevented = false
  input.props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true } })
  assert.equal(prevented, true, 'Enter must be consumed by the in-place editor')
}
const commitWithBlur = (host, id) => {
  const input = balanceInputOf(host, id)
  assert.ok(input)
  input.props.onBlur()
}
const storedCalibration = (ui, id) => core.parseCalibrations(ui.storage.get(core.STORAGE_KEY))[id]
const assertNoRuntimeLeft = ui => {
  assert.equal(ui.timers.size, 0, 'no request timers may survive')
  assert.equal(ui.documentEvents.count(), 0, 'no document listeners may survive')
  assert.equal(ui.windowEvents.count(), 0, 'no window listeners may survive')
}
const assertMenuClosed = host => assert.equal(menuNodeOf(host), undefined, 'menu must be closed')
const SECRET_KEY = 'sk-live-SECRET-do-not-leak-1234'

// ---------------------------------------------------------------------------
// Dictionaries
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  const dictionaries = ui.dictionaries.qianwenKeypool
  assert.ok(dictionaries && dictionaries.zh && dictionaries.en)
  deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
  for (const dictionary of [dictionaries.zh, dictionaries.en]) {
    assert.ok(dictionary['summary.availableUnknown'].length > 0)
    assert.match(dictionary['account.missingPrice'], /keys\.json/)
    assert.match(dictionary['account.missingPrice'], /modelPrices/)
    for (const required of [
      'view.accounts', 'view.archived', 'add.open', 'add.name', 'add.key', 'add.submit',
      'account.active', 'account.preferred', 'account.archived', 'account.archive',
      'account.enable', 'account.disable', 'account.actions',
      'account.restore', 'account.calibrate', 'account.dragHandle',
      'order.saved', 'order.saveFailed', 'archive.saved', 'archive.failed',
      'admin.failed', 'form.clear', 'form.invalidBalance', 'form.saved', 'form.cleared',
      'admin.duplicateName', 'admin.duplicateKey', 'admin.invalidAccount',
      'admin.unknownAccount', 'admin.archivedAccount', 'admin.invalidOrder',
      'admin.forbidden', 'admin.configWriteFailed', 'add.invalidName', 'add.invalidKey',
    ]) {
      assert.ok(typeof dictionary[required] === 'string' && dictionary[required].length > 0,
        `dictionary key missing: ${required}`)
    }
    // The arrow reorder and card-form keys are gone in both languages.
    for (const removed of [
      'account.moveUp', 'account.moveDown', 'account.toggle', 'admin.saving',
      'form.title', 'form.save', 'form.cancel', 'form.balance',
      'subtitle', 'estimateNotice', 'summary.estimateUnavailable',
      'account.initialCoupon', 'account.realUnknown', 'account.fromCoupon',
      'account.fromCalibration', 'account.savedCalibration', 'dataAsOf', 'fetchedAt',
      'account.calibrationAt', 'form.time', 'account.negativeEstimate',
    ]) {
      assert.equal(dictionary[removed], undefined, `dictionary must drop ${removed}`)
    }
    assert.doesNotMatch(dictionary['form.saved'], /平台校准值|platform calibration|上方显示|shown above/)
    assert.doesNotMatch(dictionary['form.cleared'], /平台校准值|platform calibration|上方|above/)
    assert.ok(dictionary['form.invalidTime'].length > 0)
    assert.ok(dictionary['form.futureTime'].length > 0)
    assert.ok(dictionary['form.storageError'].length > 0)
  }
  assert.equal(dictionaries.zh['account.active'], '使用中')
  assert.equal(dictionaries.zh['account.preferred'], '优先')
  assert.equal(dictionaries.zh['account.archive'], '标记用尽')
  assert.match(dictionaries.zh['archive.saved'], /已归档/)
  // The archived partition tab and its empty state use the archived wording;
  // the row badge keeps describing the archive reason (contract §6).
  assert.equal(dictionaries.zh['view.archived'], '已归档')
  assert.equal(dictionaries.en['view.archived'], 'Archived')
  assert.equal(dictionaries.zh['archived.empty'], '没有已归档的账号。')
  assert.equal(dictionaries.en['archived.empty'], 'No archived accounts.')
  assert.equal(dictionaries.zh['account.archived'], '余额用尽')
  assert.equal(dictionaries.en['account.archived'], 'Empty')
  assert.match(dictionaries.en['account.active'], /in use/i)
  assert.match(dictionaries.en['account.preferred'], /preferred/i)
  assert.match(dictionaries.en['account.archive'], /exhaust/i)
  // Every pill must fit the shared compact fixed box: 56px = 44px text budget
  // + 4px padding + 5px dot + 3px gap. Lock the known English copy exactly
  // (no regex-only pass) and keep the Chinese labels that fit that budget.
  // Measured at 10px: Available ~40px, Preferred ~41px, Cooling ~34px,
  // Disabled ~38px, Empty ~28px, In use ~26px; Chinese 余额用尽 ~40px.
  assert.equal(dictionaries.en['status.available'], 'Available')
  assert.equal(dictionaries.en['status.cooldown'], 'Cooling')
  assert.equal(dictionaries.en['status.disabled'], 'Disabled')
  assert.equal(dictionaries.en['account.active'], 'In use')
  assert.equal(dictionaries.en['account.preferred'], 'Preferred')
  assert.equal(dictionaries.en['account.archived'], 'Empty')
  // The over-budget long copies must not come back: "Cooldown" (~45-49px) and
  // "Exhausted"/"Balance exhausted" would be clipped or grow the pill, and the
  // overflow guard must never be the reason known copy fits.
  assert.notEqual(dictionaries.en['status.cooldown'], 'Cooldown')
  assert.notEqual(dictionaries.en['account.archived'], 'Exhausted')
  assert.notEqual(dictionaries.en['account.archived'], 'Balance exhausted')
  assert.equal(dictionaries.zh['status.cooldown'], '冷却')
  assert.equal(dictionaries.zh['account.archived'], '余额用尽')
  assert.equal(dictionaries.zh['account.active'], '使用中')
  assert.equal(dictionaries.zh['account.preferred'], '优先')
  for (const dictionary of [dictionaries.zh, dictionaries.en]) {
    for (const label of ['account.active', 'account.preferred', 'account.archived']) {
      assert.ok(!dictionary[label].includes('  '), `status label must stay single-line: ${label}`)
    }
    for (const status of ['available', 'cooldown', 'disabled']) {
      assert.ok(!dictionary['status.' + status].includes('  '))
    }
  }
  assert.match(dictionaries.zh['summary.availableUnknown'], /缺失/)
  assert.equal(dictionaries.zh['form.saved'], '校准已保存，当前估算余额已更新')
  assert.equal(dictionaries.zh['form.cleared'], '校准已清除，当前估算余额已更新')
  assert.match(dictionaries.en['form.saved'], /saved/i)
  assert.match(dictionaries.en['form.saved'], /estimated balance has been updated/i)
  ui.host.unmount()
}

// ---------------------------------------------------------------------------
// UI: header, summary emphasis and toolbar layout
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  assert.equal(phaseOf(ui.host), 'loading')
  assert.equal(ui.calls.length, 1)
  assert.equal(ui.calls[0].options.method, 'GET')
  assert.equal(ui.calls[0].options.credentials, 'omit')
  deepEqual(ui.calls[0].options.headers, { Accept: 'application/json' })
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')

  // Header: title and connection share the left stack; right-side controls are
  // fixed-footprint buttons.
  const headingMain = classNodes(ui.host, 'qwh-pool-heading-main')[0]
  assert.ok(headingMain)
  const headingMainTree = [...walk(headingMain)]
  assert.ok(headingMainTree.some(node => node.type === 'h1'))
  assert.ok(headingMainTree.some(node => node.props.className === 'qwh-pool-connection'))
  const refreshButton = buttonByText(ui.host, 'refresh')
  assert.ok(refreshButton)
  assert.match(refreshButton.props.className, /qwh-pool-refresh/)
  const backButton = nodesOf(ui.host).find(node => node.type === 'button'
    && node.props.className === 'qwh-pool-icon-button')
  assert.ok(backButton)
  assert.equal(backButton.props['aria-label'], 'back')

  // Two global big cards: estimated balance left (with the estimate tag and the
  // available/total sub line), cumulative spend right (with cumulative tokens).
  // No recharge button, no balance warning, no extra duplicate balance card.
  const cards = bigCardsOf(ui.host)
  assert.equal(cards.length, 2, 'the top summary is exactly two global cards')
  assert.equal(bigCardValueOf(ui.host, 'balance'), '¥896.00')
  assert.ok(bigCardSubOf(ui.host, 'balance').includes('2 / 3'), 'the parked account is not counted')
  assert.ok([...walk(bigCardOf(ui.host, 'balance'))].some(node => node.props.className === 'qwh-pool-tag'
    && textOf(node) === 'summary.estimateTag'))
  assert.equal(bigCardValueOf(ui.host, 'cost'), '¥5.00', 'spend includes archived history')
  assert.ok(bigCardSubOf(ui.host, 'cost').includes(new Intl.NumberFormat().format(4_000_000)))
  assert.equal(bigCardHintOf(ui.host, 'balance'), null)
  assert.equal(bigCardHintOf(ui.host, 'cost'), null)
  const summaryTree = [...walk(classNodes(ui.host, 'qwh-pool-summary')[0])]
  assert.ok(!summaryTree.some(node => node.type === 'button'), 'the global cards carry no buttons')
  assert.ok(!summaryTree.some(node => typeof node.props.className === 'string'
    && /warning|alert|recharge|topup/.test(node.props.className)), 'no balance warning affordance')
  assert.ok(!textOf(classNodes(ui.host, 'qwh-pool-summary')[0]).includes('去充值'))
  // Toolbar: tabs left, add account right.
  const toolbar = classNodes(ui.host, 'qwh-pool-toolbar')[0]
  assert.ok(toolbar)
  const toolbarTree = [...walk(toolbar)]
  assert.ok(toolbarTree.some(node => node.props.className === 'qwh-pool-tabs'))
  assert.ok(toolbarTree.some(node => node.type === 'button' && node.children.includes('add.open')))
  assert.equal(classNodes(ui.host, 'qwh-pool-tabs')[0].props.role, 'tablist')
  // The add form only belongs to the account view.
  buttonByText(ui.host, 'view.archived').props.onClick()
  assert.equal(buttonByText(ui.host, 'add.open'), undefined)
  assert.equal(ui.calls.length, 1, 'switching views must not refetch')
  buttonByText(ui.host, 'view.accounts').props.onClick()
  buttonByText(ui.host, 'add.open').props.onClick()
  assert.ok(nodesOf(ui.host).some(node => typeof node.type === 'function' && node.type.name === 'AddAccountForm'))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: dynamic rows, no arrow buttons, no always-visible management actions
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  // Gateway order, dynamic account included; the parked accounts (disabled 账号C and\n  // the exhausted row) live on the archived view only.
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-1a2b'])
  assert.equal(rowFor(ui.host, 'account-9f3c'), undefined)
  assert.equal(rowFor(ui.host, 'account-a').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-a').props.account.preferred, true)
  // Only the active account carries the 使用中 marker.
  const activeRowTree = rowTree(ui.host, 'account-a')
  // The row article is not a drag source; only the handle is. The handle uses
  // Pointer Events and never the native HTML5 draggable/drag image.
  assert.equal(activeRowTree.props.draggable, undefined)
  assert.equal(activeRowTree.props.onDragStart, undefined)
  assert.equal(activeRowTree.props.onDragOver, undefined)
  assert.equal(activeRowTree.props.onDrop, undefined)
  const activeHandle = dragHandleOf(ui.host, 'account-a')
  assert.equal(activeHandle.props.draggable, undefined)
  assert.equal(activeHandle.props.onDragStart, undefined)
  assert.equal(typeof activeHandle.props.onPointerDown, 'function')
  assert.equal(activeHandle.props.onLostPointerCapture, undefined,
    'capture must not live on the handle that React reorders')
  const pageRootVNode = classNodes(ui.host, 'qwh-pool-page')[0]
  assert.ok(pageRootVNode, 'the stable page root must exist')
  assert.equal(typeof pageRootVNode.props.ref, 'function')
  assert.equal(typeof pageRootVNode.props.onLostPointerCapture, 'function',
    'lost capture is observed on the stable page root')
  const pointerDragSources = [...walk(activeRowTree)]
    .filter(node => typeof node.props.onPointerDown === 'function')
  assert.equal(pointerDragSources.length, 1, 'exactly one pointer drag source per row')
  assert.ok(typeof pointerDragSources[0].props.className === 'string'
    && pointerDragSources[0].props.className.startsWith('qwh-pool-handle'))
  assert.ok([...walk(activeRowTree)].some(node => node.props.className === 'qwh-pool-priority'
    && node.children[0] === '1'))
  assert.ok([...walk(activeRowTree)].some(node => typeof node.type === 'function'
    && node.type.name === 'ActivePill'))
  // Legacy fixture sets both flags on one account: only 使用中 is rendered.
  assert.ok(![...walk(activeRowTree)].some(node => typeof node.type === 'function'
    && node.type.name === 'PreferredPill'))
  // No always-visible management buttons, no up/down arrows: only the row
  // itself is an interactive context-menu target.
  assert.equal(rowButtonsOf(ui.host, 'account-a').length, 0,
    'management actions must live in the right-click menu')
  assert.equal(activeRowTree.props.tabIndex, 0)
  assert.equal(activeRowTree.props['aria-haspopup'], 'menu')
  assert.equal(typeof activeRowTree.props.onContextMenu, 'function')
  assert.equal(typeof activeRowTree.props.onKeyDown, 'function')
  assert.ok(!nodesOf(ui.host).some(node => typeof node.props['aria-label'] === 'string'
    && /account\.move(Up|Down)/.test(node.props['aria-label'])))
  assert.ok(![...walk(activeRowTree)].some(node => typeof node.props.className === 'string'
    && node.props.className.includes('qwh-pool-account-actions')))
  const idleRow = rowFor(ui.host, 'account-b')
  const idleRows = [...walk(renderIsolated(idleRow.type, idleRow.props))]
  assert.ok(!idleRows.some(node => typeof node.type === 'function' && node.type.name === 'ActivePill'))
  assert.ok(!idleRows.some(node => typeof node.type === 'function' && node.type.name === 'PreferredPill'))
  // Key suffix is displayed; the add-only full key never appears anywhere.
  const dynamicRow = rowFor(ui.host, 'account-1a2b')
  assert.ok(textOf(renderIsolated(dynamicRow.type, dynamicRow.props)).includes('…1a2b'))
  assert.ok(!textOf(ui.host.tree).includes(SECRET_KEY))
  // Summary only counts the usable queue: 2 available out of 3 queue rows.
  assert.ok(bigCardSubOf(ui.host, 'balance').includes('2 / 3'))
  // Switch to the balance-exhausted view; rows there are also menu-driven.
  buttonByText(ui.host, 'view.archived').props.onClick()
  deepEqual(rowIds(ui.host), ['account-c', 'account-9f3c'])
  const archivedRow = rowFor(ui.host, 'account-9f3c')
  assert.equal(archivedRow.props.account.archived, true)
  assert.equal(archivedRow.props.account.estimatedBalanceCny, 299)
  const archivedTree = [...walk(renderIsolated(archivedRow.type, archivedRow.props))]
  assert.ok(archivedTree.some(node => typeof node.type === 'function' && node.type.name === 'ArchivedPill'))
  assert.equal(archivedTree.filter(node => node.type === 'button').length, 0)
  // Archived rows now carry the same drag handle so their own order can be
  // changed (contract §6/§4.8), but a row still exposes no action buttons.
  assert.ok(archivedTree.some(node => typeof node.props.className === 'string'
    && node.props.className.includes('qwh-pool-handle')))
  assert.equal(archivedRow.props.canReorder, true)
  assert.ok(!nodesOf(ui.host).some(node => node.type === 'button' && /删除|delete|remove/i.test(textOf(node))))
  buttonByText(ui.host, 'view.accounts').props.onClick()
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-1a2b'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: queue-position 使用中 (head) and 优先 (second) on separate rows
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(preferredDifferencePayload()))
  await flush()
  assert.equal(rowFor(ui.host, 'account-a').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-a').props.account.preferred, false)
  assert.equal(rowFor(ui.host, 'account-b').props.account.active, false)
  assert.equal(rowFor(ui.host, 'account-b').props.account.preferred, true)
  const activeTree = [...walk(rowTree(ui.host, 'account-a'))]
  const preferredTree = [...walk(rowTree(ui.host, 'account-b'))]
  assert.ok(activeTree.some(node => typeof node.type === 'function' && node.type.name === 'ActivePill'))
  assert.ok(!activeTree.some(node => typeof node.type === 'function' && node.type.name === 'PreferredPill'))
  assert.ok(preferredTree.some(node => typeof node.type === 'function' && node.type.name === 'PreferredPill'))
  assert.ok(!preferredTree.some(node => typeof node.type === 'function' && node.type.name === 'ActivePill'))
  // Exactly one 使用中 pill and one 优先 pill across the whole queue.
  const expandedRows = rowIds(ui.host).map(id => [...walk(rowTree(ui.host, id))])
  const countPill = name => expandedRows.filter(tree => tree.some(node => typeof node.type === 'function'
    && node.type.name === name)).length
  assert.equal(countPill('ActivePill'), 1)
  assert.equal(countPill('PreferredPill'), 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: right-click menu opens for the correct account and executes the original
// enable/disable, archive, restore and calibration paths
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  const { menu, event } = openRowMenu(ui.host, 'account-a')
  assert.equal(event.defaultPrevented, true, 'the custom menu must own the right-click')
  assert.equal(menu.props.role, 'menu')
  assert.equal(menu.props['aria-label'], 'account.actions')
  const labels = menuItemsOf(menu).map(item => item.children[0])
  // Edit and delete join the existing menu at the tail; delete is last and is
  // always a danger item, never the reversible "mark exhausted" one.
  deepEqual(labels, ['account.disable', 'account.archive', 'account.edit', 'account.calibrate', 'account.delete'])
  assert.ok(menuItemByText(menu, 'account.delete').props.className.includes('qwh-pool-menu-item-danger'))
  // The menu is anchored to the article, never rendered inside the scrolling
  // list where an overflow container could clip it.
  assert.ok(ui.host.tree.children.some(child => child && child.props && child.props.role === 'menu'))
  const scrollNode = classNodes(ui.host, 'qwh-pool-scroll')[0]
  assert.ok(![...walk(scrollNode)].some(node => node.props.role === 'menu'))
  // Enable/disable still goes through the same PATCH endpoint.
  const toggleItem = menuItemByText(menu, 'account.disable')
  toggleItem.props.onClick()
  assertMenuClosed(ui.host)
  assert.equal(ui.calls.length, 2)
  const call = ui.calls[1]
  assert.equal(call.options.method, 'PATCH')
  assert.equal(call.url, 'http://127.0.0.1:8788/api/admin/accounts/account-a')
  assert.equal(call.options.credentials, 'omit')
  deepEqual(call.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  deepEqual(JSON.parse(call.options.body), { enabled: false })
  // While the write is in flight every menu item is disabled and a duplicate
  // click cannot issue a second request.
  const busyMenu = openRowMenu(ui.host, 'account-b').menu
  assert.ok(menuItemsOf(busyMenu).every(item => item.props.disabled === true))
  const duplicateToggle = menuItemByText(busyMenu, 'account.disable')
  duplicateToggle.props.onClick()
  assert.equal(ui.calls.length, 2, 'saving must block duplicate menu writes')
  call.resolve(okResponse({ ok: true, account: { id: 'account-a', name: '账号A', keySuffix: '1234', enabled: false } }))
  await flush()
  assert.equal(ui.calls.length, 3, 'successful write reloads the dashboard')
  assertToast(ui.host, 'account.disabledSaved', 'success')
  const disabledPayload = uiPayload()
  // Disabling parks the account: it leaves the queue and joins the parked tail
  // (contract §1/§4.2), where its menu offers 启用 instead of 停用/标记用尽.
  const disabledA = {
    ...disabledPayload.accounts[0], enabled: false, status: 'disabled', active: false, preferred: false,
  }
  disabledPayload.accounts = [...disabledPayload.accounts.slice(1), disabledA]
  ui.calls[2].resolve(okResponse(disabledPayload))
  await flush()
  assert.equal(rowFor(ui.host, 'account-a'), undefined, 'a disabled account is not a queue row')
  buttonByText(ui.host, 'view.archived').props.onClick()
  assert.equal(rowFor(ui.host, 'account-a').props.account.enabled, false)
  const reopen = openRowMenu(ui.host, 'account-a').menu
  deepEqual(menuItemsOf(reopen).map(item => item.children[0]),
    ['account.enable', 'account.edit', 'account.calibrate', 'account.delete'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A failed toggle reports the code-specific error and never fakes success.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  clickMenuItem(ui.host, 'account-a', 'account.disable')
  ui.calls[1].resolve(errorResponse(500, 'CONFIG_WRITE_FAILED'))
  await flush()
  assert.equal(ui.calls.length, 2, 'a failed write does not reload')
  assertToast(ui.host, 'admin.configWriteFailed', 'error')
  assert.equal(rowFor(ui.host, 'account-a').props.account.enabled, true)
  const reopen = openRowMenu(ui.host, 'account-a').menu
  assert.ok(menuItemByText(reopen, 'account.disable'))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // The menu acts on the account that was right-clicked, not on the first row.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  const { menu } = openRowMenu(ui.host, 'account-b')
  menuItemByText(menu, 'account.disable').props.onClick()
  assert.equal(ui.calls.length, 2)
  assert.equal(ui.calls[1].url, 'http://127.0.0.1:8788/api/admin/accounts/account-b')
  deepEqual(JSON.parse(ui.calls[1].options.body), { enabled: false })
  ui.calls[1].resolve(okResponse({ ok: true, account: { id: 'account-b', enabled: false } }))
  await flush()
  assertToast(ui.host, 'account.disabledSaved', 'success')
  ui.calls[2].resolve(okResponse(uiPayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: menu close paths, keyboard opening/navigation, viewport clamping
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness({ viewport: { width: 1280, height: 800 } })
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  // Outside mousedown closes the menu.
  openRowMenu(ui.host, 'account-a')
  assert.equal(ui.documentEvents.count('mousedown'), 1)
  assert.equal(ui.windowEvents.count('keydown'), 1)
  assert.equal(ui.documentEvents.count('scroll'), 1, 'scroll listener only while open')
  assert.equal(ui.windowEvents.count('resize'), 1, 'resize listener only while open')
  ui.documentEvents.dispatch('mousedown', { target: null })
  assertMenuClosed(ui.host)
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.windowEvents.count(), 0)
  // Page scroll dismisses the fixed menu and removes every listener.
  openRowMenu(ui.host, 'account-a')
  assert.equal(ui.documentEvents.count('scroll'), 1)
  ui.documentEvents.dispatch('scroll', {})
  assertMenuClosed(ui.host)
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.windowEvents.count(), 0)
  // Window resize dismisses it as well.
  openRowMenu(ui.host, 'account-a')
  assert.equal(ui.windowEvents.count('resize'), 1)
  ui.windowEvents.dispatch('resize', {})
  assertMenuClosed(ui.host)
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.windowEvents.count(), 0)
  // A mousedown inside the menu does not close it before the click lands.
  openRowMenu(ui.host, 'account-a')
  ui.documentEvents.dispatch('mousedown', {
    target: { closest: selector => (selector === '.qwh-pool-menu' ? { nodeType: 1 } : null) },
  })
  assert.ok(menuNodeOf(ui.host), 'inside-menu mousedown must not close the menu')
  // Escape via the window listener closes it.
  ui.windowEvents.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assertMenuClosed(ui.host)
  // Escape and arrow navigation also work on the focused menu itself.
  const menu = openRowMenu(ui.host, 'account-a').menu
  menu.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
  assert.equal(menuNodeOf(ui.host).props['aria-activedescendant'], 'qwh-menu-account-a-1')
  menuNodeOf(ui.host).props.onKeyDown({ key: 'End', preventDefault() {} })
  // Five items now (disable/archive/edit/calibrate/delete): End lands on the last.
  assert.equal(menuNodeOf(ui.host).props['aria-activedescendant'], 'qwh-menu-account-a-4')
  menuNodeOf(ui.host).props.onKeyDown({ key: 'Home', preventDefault() {} })
  assert.equal(menuNodeOf(ui.host).props['aria-activedescendant'], 'qwh-menu-account-a-0')
  menuNodeOf(ui.host).props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
  assert.equal(menuNodeOf(ui.host).props['aria-activedescendant'], 'qwh-menu-account-a-4')
  menuNodeOf(ui.host).props.onKeyDown({ key: 'Escape', preventDefault() {} })
  assertMenuClosed(ui.host)
  // Keyboard opening via the ContextMenu key and Shift+F10.
  const row = rowFor(ui.host, 'account-a')
  const article = renderIsolated(row.type, row.props)
  let prevented = false
  article.props.onKeyDown({
    key: 'ContextMenu',
    shiftKey: false,
    preventDefault() { prevented = true },
    currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 60, width: 300 }) },
  })
  assert.equal(prevented, true)
  assert.ok(menuNodeOf(ui.host))
  menuNodeOf(ui.host).props.onKeyDown({ key: 'Escape', preventDefault() {} })
  assertMenuClosed(ui.host)
  article.props.onKeyDown({
    key: 'F10',
    shiftKey: true,
    preventDefault() {},
    currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 60, width: 300 }) },
  })
  assert.ok(menuNodeOf(ui.host))
  menuNodeOf(ui.host).props.onKeyDown({ key: 'Escape', preventDefault() {} })
  // The menu is clamped inside the viewport.
  const clamped = openRowMenu(ui.host, 'account-a', { x: 5000, y: 5000 }).menu
  const left = Number.parseFloat(clamped.props.style.left)
  const top = Number.parseFloat(clamped.props.style.top)
  assert.ok(left <= 1280 - 200 - 8, 'menu must stay inside the viewport horizontally')
  assert.ok(top <= 800, 'menu must stay inside the viewport vertically')
  assert.ok(left >= 8 && top >= 8)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Enter/Space on the focused card open the same menu, keyboard dismissal and
  // menu actions return focus to the card, and outside pointer closure does not
  // steal focus. Enter/Space inside an input stays native.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  const focusCalls = []
  const row = rowFor(ui.host, 'account-a')
  const article = renderIsolated(row.type, row.props)
  // React passes the DOM node to the row ref; simulate that registration.
  article.props.ref({ focus() { focusCalls.push('account-a') } })
  let prevented = false
  article.props.onKeyDown({
    key: 'Enter',
    preventDefault() { prevented = true },
    currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 60, width: 300 }) },
  })
  assert.equal(prevented, true, 'Enter on the focused card must be consumed')
  assert.ok(menuNodeOf(ui.host), 'Enter must open the account menu')
  menuNodeOf(ui.host).props.onKeyDown({ key: 'Escape', preventDefault() {} })
  assertMenuClosed(ui.host)
  deepEqual(focusCalls, ['account-a'], 'Escape must return focus to the trigger card')
  // Space opens the same menu.
  article.props.onKeyDown({
    key: ' ',
    preventDefault() {},
    currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 60, width: 300 }) },
  })
  assert.ok(menuNodeOf(ui.host), 'Space must open the account menu')
  // Executing a menu action closes the menu and refocuses the trigger card.
  menuItemByText(menuNodeOf(ui.host), 'account.calibrate').props.onClick()
  assertMenuClosed(ui.host)
  deepEqual(focusCalls, ['account-a', 'account-a'], 'menu actions refocus the card')
  // Cancel the now-open in-place editor so the next check starts clean.
  balanceInputOf(ui.host, 'account-a').props.onKeyDown({ key: 'Escape', preventDefault() {} })
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  // Outside mousedown closes without pulling focus back to the row.
  article.props.onKeyDown({
    key: 'ContextMenu',
    shiftKey: false,
    preventDefault() {},
    currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 60, width: 300 }) },
  })
  assert.ok(menuNodeOf(ui.host))
  ui.documentEvents.dispatch('mousedown', { target: null })
  assertMenuClosed(ui.host)
  assert.equal(focusCalls.length, 2, 'outside pointer closure must not steal focus')
  // Enter in the in-place input still belongs to the input, never the row.
  let inputPrevented = false
  article.props.onKeyDown({
    key: 'Enter',
    target: { tagName: 'INPUT' },
    preventDefault() { inputPrevented = true },
  })
  assert.equal(inputPrevented, false)
  assertMenuClosed(ui.host)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Unmount while the menu is open must remove its document/window listeners.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  openRowMenu(ui.host, 'account-a')
  assert.equal(ui.documentEvents.count('mousedown'), 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: in-place calibration save paths (Enter, blur, other actions)
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  const input = openCalibrationEditor(ui.host, 'account-a')
  // Initial value is the displayed estimate, two decimals, in the same slot.
  assert.equal(input.props.type, 'number')
  assert.equal(input.props.value, '296.00')
  assert.equal(input.props.autoFocus, true)
  // The input accepts negative balances inside the documented range (§6).
  assert.equal(input.props.min, '-1000000')
  assert.equal(input.props.max, '1000000')
  // No card-bottom form and no save/cancel controls exist.
  assert.ok(!nodesOf(ui.host).some(node => typeof node.type === 'function'
    && node.type.name === 'CalibrationForm'))
  assert.ok(!nodesOf(ui.host).some(node => node.type === 'form'))
  assert.equal(rowButtonsOf(ui.host, 'account-a').length, 0)
  // Change + Enter saves exactly once, using the save moment.
  changeBalance(ui.host, 'account-a', '120')
  const before = Date.now()
  commitWithEnter(ui.host, 'account-a')
  const after = Date.now()
  assert.equal(ui.calls.length, 2, 'Enter must issue exactly one calibration save')
  const record = storedCalibration(ui, 'account-a')
  assert.ok(record)
  assert.equal(record.balance, 120)
  const savedAt = Date.parse(record.calibratedAt)
  assert.ok(savedAt >= before - 1000 && savedAt <= after + 1000,
    'calibratedAt must be the save moment')
  assert.equal(new URL(ui.calls[1].url).searchParams.getAll('calibration')[0],
    'account-a,' + record.calibratedAt)
  // A trailing blur of the now-closed editor must not save again.
  input.props.onBlur()
  assert.equal(ui.calls.length, 2, 'Enter + blur must not save twice')
  assertToast(ui.host, 'form.saved', 'success')
  // The edit slot is gone and the old number is still shown until the gateway
  // response recomputes it from calibrationCostCny.
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥296.00')
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(rowFor(ui.host, 'account-a').props.account.estimatedBalanceCny, 119)
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥119.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Blur alone saves the current number exactly once.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '130')
  const before = Date.now()
  commitWithBlur(ui.host, 'account-a')
  const after = Date.now()
  assert.equal(ui.calls.length, 2)
  const record = storedCalibration(ui, 'account-a')
  assert.equal(record.balance, 130)
  const savedAt = Date.parse(record.calibratedAt)
  assert.ok(savedAt >= before - 1000 && savedAt <= after + 1000)
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥129.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Clicking another action (refresh) flushes the edit once and does not add a
  // second dashboard read on top of the save-triggered reload.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '140')
  const before = Date.now()
  buttonByText(ui.host, 'refresh').props.onClick()
  const after = Date.now()
  assert.equal(ui.calls.length, 2, 'refresh while editing must save once, not twice')
  const record = storedCalibration(ui, 'account-a')
  assert.equal(record.balance, 140)
  const savedAt = Date.parse(record.calibratedAt)
  assert.ok(savedAt >= before - 1000 && savedAt <= after + 1000,
    'an action-triggered save also uses the current moment')
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(ui.calls.length, 2, 'flushing the edit already reloads the dashboard')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Right-clicking another account also flushes the edit exactly once.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '150')
  const { menu } = openRowMenu(ui.host, 'account-b')
  assert.equal(ui.calls.length, 2)
  assert.equal(storedCalibration(ui, 'account-a').balance, 150)
  assert.equal(menu.props.role, 'menu')
  assert.ok(menuItemByText(menu, 'account.disable'))
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Switching view flushes the edit exactly once and no form lingers.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '160')
  buttonByText(ui.host, 'view.archived').props.onClick()
  assert.equal(ui.calls.length, 2)
  assert.equal(storedCalibration(ui, 'account-a').balance, 160)
  deepEqual(rowIds(ui.host), ['account-c', 'account-9f3c'])
  ui.calls[1].resolve(okResponse(uiPayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
const backControl = host => {
  const button = nodesOf(host).find(node => node.type === 'button'
    && node.props.className === 'qwh-pool-icon-button')
  assert.ok(button, 'the back/close control must exist')
  return button
}
{
  // Closing the panel while editing is "another action": flush once, record the
  // close, persist to localStorage, and issue exactly one dashboard read.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '140')
  const before = Date.now()
  backControl(ui.host).props.onClick()
  const after = Date.now()
  assert.equal(ui.closes.length, 1, 'the back control must call onClose once')
  assert.equal(ui.calls.length, 2, 'closing must save once and read the dashboard once')
  const record = storedCalibration(ui, 'account-a')
  assert.equal(record.balance, 140)
  const savedAt = Date.parse(record.calibratedAt)
  assert.ok(savedAt >= before - 1000 && savedAt <= after + 1000,
    'the close-triggered save uses the current moment')
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // An invalid draft cannot be saved: closing still leaves, drops the editor and
  // reports the invalid value on the row instead of silently losing it.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', 'abc')
  backControl(ui.host).props.onClick()
  assert.equal(ui.closes.length, 1)
  assert.equal(ui.calls.length, 1, 'an invalid draft must not issue a dashboard read')
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  assertToast(ui.host, 'form.invalidBalance', 'error')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Re-clicking the already-selected tab is still another action: it flushes a
  // pending in-place edit before returning instead of relying on blur order.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '145')
  buttonByText(ui.host, 'view.accounts').props.onClick()
  assert.equal(ui.calls.length, 2, 're-clicking the selected tab must flush the edit once')
  assert.equal(storedCalibration(ui, 'account-a').balance, 145)
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
// ---------------------------------------------------------------------------
// UI: negative calibrations are legal; out-of-range and malformed values are not
// ---------------------------------------------------------------------------
{
  // A negative balance inside ±1,000,000 saves exactly like a positive one and
  // the estimate follows it (contract §6).
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '-5')
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 2, 'a negative calibration saves and reloads')
  const negativeRecord = storedCalibration(ui, 'account-a')
  assert.equal(negativeRecord.balance, -5)
  assert.equal(new URL(ui.calls[1].url).searchParams.getAll('calibration')[0],
    'account-a,' + negativeRecord.calibratedAt)
  const negativePayload = basePayload()
  negativePayload.accounts[0].calibrationCostCny = 3
  ui.calls[1].resolve(okResponse(negativePayload))
  await flush()
  // estimate = -5 - (4 - 3) = -6, shown as the number itself (no extra caption).
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '-¥6.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '-1000001')
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 1, 'an out-of-range negative must not save or reload')
  assert.equal(storedCalibration(ui, 'account-a'), undefined)
  assert.equal(balanceInputOf(ui.host, 'account-a').props.value, '-1000001')
  const alert = [...walk(rowTree(ui.host, 'account-a'))].find(node => node.props.role === 'alert'
    && typeof node.props.className === 'string' && node.props.className.includes('qwh-pool-balance-error'))
  assert.ok(alert)
  deepEqual(alert.children, ['form.invalidBalance'])
  for (const invalid of ['1000001', '-1000001.5', 'Infinity', 'NaN', 'abc', '']) {
    changeBalance(ui.host, 'account-a', invalid)
    commitWithEnter(ui.host, 'account-a')
    assert.equal(ui.calls.length, 1, `"${invalid}" must not save`)
    assert.equal(storedCalibration(ui, 'account-a'), undefined)
  }
  // Starting another action with an invalid draft drops it and reports why.
  buttonByText(ui.host, 'refresh').props.onClick()
  assert.equal(ui.calls.length, 2, 'an invalid draft is discarded and the refresh proceeds')
  assert.equal(balanceInputOf(ui.host, 'account-a'), undefined)
  assertToast(ui.host, 'form.invalidBalance', 'error')
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(storedCalibration(ui, 'account-a'), undefined)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Missing price: fall back to the saved calibration balance, otherwise empty.
  const stored = { 'account-a': { balance: 250, calibratedAt: '2026-11-19T08:00:00.000Z' } }
  const ui = createUiHarness({ storedCalibrations: stored })
  ui.calls[0].resolve(okResponse({ ...basePayload(), modelPrices: [] }))
  await flush()
  assert.equal(rowFor(ui.host, 'account-a').props.account.estimatedBalanceCny, null)
  assert.equal(openCalibrationEditor(ui.host, 'account-a').props.value, '250')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse({ ...basePayload(), modelPrices: [] }))
  await flush()
  assert.equal(openCalibrationEditor(ui.host, 'account-a').props.value, '')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Inputs keep the native browser context menu so pasting stays possible.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  const row = rowFor(ui.host, 'account-a')
  const article = renderIsolated(row.type, row.props)
  let prevented = false
  article.props.onContextMenu({
    target: { tagName: 'INPUT' },
    preventDefault() { prevented = true },
    clientX: 10,
    clientY: 10,
  })
  assert.equal(prevented, false, 'the in-place input keeps the native context menu')
  assertMenuClosed(ui.host)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: clear an existing calibration through the menu
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness({
    storedCalibrations: { 'account-a': { balance: 250, calibratedAt: '2026-11-19T08:00:00.000Z' } },
  })
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  const { menu } = openRowMenu(ui.host, 'account-a')
  deepEqual(menuItemsOf(menu).map(item => item.children[0]),
    ['account.disable', 'account.archive', 'account.edit', 'account.calibrate', 'form.clear', 'account.delete'])
  const clearItem = menuItemByText(menu, 'form.clear')
  assert.equal(clearItem.props.className, 'qwh-pool-menu-item qwh-pool-menu-item-danger')
  clearItem.props.onClick()
  assertMenuClosed(ui.host)
  assert.equal(ui.calls.length, 2)
  assert.equal(storedCalibration(ui, 'account-a'), undefined)
  assert.equal(new URL(ui.calls[1].url).searchParams.getAll('calibration').length, 0)
  assertToast(ui.host, 'form.cleared', 'success')
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥296.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Archived accounts support restore, in-place calibration and clear.
  const stored = { 'account-9f3c': { balance: 60, calibratedAt: '2026-11-19T08:00:00.000Z' } }
  const ui = createUiHarness({ storedCalibrations: stored })
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  buttonByText(ui.host, 'view.archived').props.onClick()
  const { menu } = openRowMenu(ui.host, 'account-9f3c')
  deepEqual(menuItemsOf(menu).map(item => item.children[0]),
    ['account.restore', 'account.edit', 'account.calibrate', 'form.clear', 'account.delete'])
  // Restore uses the same POST endpoint as before.
  menuItemByText(menu, 'account.restore').props.onClick()
  assert.equal(ui.calls.length, 2)
  const call = ui.calls[1]
  assert.equal(call.options.method, 'POST')
  assert.equal(call.url, 'http://127.0.0.1:8788/api/admin/accounts/account-9f3c/restore')
  assert.equal(call.options.body, '{}')
  call.resolve(okResponse({ ok: true, account: { id: 'account-9f3c' } }))
  await flush()
  // Restore success is page-level, exactly like archive: the restored row
  // immediately leaves the archive view, so the toast lives inside the page.
  assertToast(ui.host, 'restore.saved', 'success')
  ui.calls[2].resolve(okResponse(restoredPayload()))
  await flush()
  assert.equal(rowFor(ui.host, 'account-9f3c'), undefined)
  // Only the parked (disabled) row is left on the archived view.
  deepEqual(rowIds(ui.host), ['account-c'])
  // The toast must still be visible after the refresh finished, i.e. once the
  // restored row is gone from the current archive view.
  assertToast(ui.host, 'restore.saved', 'success')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Archived restore failure is reported with the toast, not a row notice.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  buttonByText(ui.host, 'view.archived').props.onClick()
  clickMenuItem(ui.host, 'account-9f3c', 'account.restore')
  ui.calls[1].resolve(errorResponse(409, 'ARCHIVED_ACCOUNT'))
  await flush()
  assertToast(ui.host, 'admin.archivedAccount', 'error')
  assert.equal(ui.calls.length, 2)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: manual "mark exhausted" through the menu is still reversible
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  const { menu } = openRowMenu(ui.host, 'account-a')
  const archiveItem = menuItemByText(menu, 'account.archive')
  archiveItem.props.onClick()
  assertMenuClosed(ui.host)
  assert.equal(ui.calls.length, 2)
  const call = ui.calls[1]
  assert.equal(call.options.method, 'POST')
  assert.equal(call.url, 'http://127.0.0.1:8788/api/admin/accounts/account-a/archive')
  assert.equal(call.options.body, '{}')
  assert.equal(call.options.credentials, 'omit')
  assert.equal(call.options.mode, 'cors')
  deepEqual(call.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  // Busy state: every menu write is disabled while the archive is in flight.
  const busyMenu = openRowMenu(ui.host, 'account-a').menu
  assert.ok(menuItemsOf(busyMenu).every(item => item.props.disabled === true))
  archiveItem.props.onClick()
  assert.equal(ui.calls.length, 2, 'saving must block duplicate archive writes')
  call.resolve(okResponse({
    ok: true,
    account: { id: 'account-a', archived: true, archiveReason: 'exhausted' },
  }))
  await flush()
  assert.equal(ui.calls.length, 3, 'successful archive reloads the dashboard')
  assertToast(ui.host, 'archive.saved', 'success')
  ui.calls[2].resolve(okResponse(archivedAccountAPayload()))
  await flush()
  deepEqual(rowIds(ui.host), ['account-b', 'account-1a2b'])
  // The success toast survives the refresh that moves the row away.
  assertToast(ui.host, 'archive.saved', 'success')
  buttonByText(ui.host, 'view.archived').props.onClick()
  deepEqual(rowIds(ui.host), ['account-c', 'account-9f3c', 'account-a'])
  const archivedTree = [...walk(rowTree(ui.host, 'account-a'))]
  assert.ok(archivedTree.some(node => typeof node.type === 'function' && node.type.name === 'ArchivedPill'))
  // The operation is reversible: restore is offered, mark-exhausted and delete
  // are not.
  const archivedMenu = openRowMenu(ui.host, 'account-a').menu
  deepEqual(menuItemsOf(archivedMenu).map(item => item.children[0]),
    ['account.restore', 'account.edit', 'account.calibrate', 'account.delete'])
  // Deleting a permanently archived account is possible (contract §4.7), but it
  // stays a confirm-first menu action, never an always-visible row button.
  assert.ok(menuItemByText(archivedMenu, 'account.delete'))
  assert.ok(!archivedTree.some(node => node.type === 'button' && /删除|delete|remove/i.test(textOf(node))))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A failed archive keeps the current queue and reports the error, then allows
  // a retry; a network failure maps to the archive-specific message.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  clickMenuItem(ui.host, 'account-a', 'account.archive')
  ui.calls[1].resolve(errorResponse(500, 'CONFIG_WRITE_FAILED'))
  await flush()
  assert.equal(ui.calls.length, 2, 'a failed archive must not reload')
  assertToast(ui.host, 'admin.configWriteFailed', 'error')
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-1a2b'])
  clickMenuItem(ui.host, 'account-a', 'account.archive')
  assert.equal(ui.calls.length, 3)
  ui.calls[2].reject(new Error('gateway offline'))
  await flush()
  assertToast(ui.host, 'archive.failed', 'error')
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-1a2b'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: in-place calibration on the archived view (arbitrary id, save moment)
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  buttonByText(ui.host, 'view.archived').props.onClick()
  const input = openCalibrationEditor(ui.host, 'account-9f3c')
  assert.equal(input.props.value, '299.00')
  changeBalance(ui.host, 'account-9f3c', '42')
  commitWithEnter(ui.host, 'account-9f3c')
  assert.equal(ui.calls.length, 2)
  const calibrationParam = new URL(ui.calls[1].url).searchParams.getAll('calibration')[0]
  assert.ok(calibrationParam.startsWith('account-9f3c,'))
  const payload = uiPayload()
  const archived = payload.accounts.find(entry => entry.id === 'account-9f3c')
  archived.calibrationCostCny = 0
  ui.calls[1].resolve(okResponse(payload))
  await flush()
  assert.equal(rowFor(ui.host, 'account-9f3c').props.account.estimatedBalanceCny, 41)
  assertSingleEstimate(rowFor(ui.host, 'account-9f3c'), '¥41.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: add-account form (password key, duplicate prevention, clearing, no leak)
// ---------------------------------------------------------------------------
function mountAddForm(ui) {
  const addNode = nodesOf(ui.host).find(node => typeof node.type === 'function'
    && node.type.name === 'AddAccountForm')
  assert.ok(addNode, 'the add form must be open')
  const addHost = createHookHost()
  addHost.mount(() => addNode.type(addNode.props))
  return addHost
}
const addFormInputs = addHost => [...walk(addHost.tree)].filter(node => node.type === 'input')
const addFormSubmit = addHost => [...walk(addHost.tree)].find(node => node.type === 'form').props.onSubmit
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  buttonByText(ui.host, 'add.open').props.onClick()
  const addHost = mountAddForm(ui)
  let inputs = addFormInputs(addHost)
  assert.equal(inputs.length, 2)
  assert.equal(inputs[0].props.type, 'text')
  assert.equal(inputs[1].props.type, 'password', 'the API key field must default to password')
  // Show/hide toggle changes only the input type.
  buttonByText(addHost, 'add.showKey').props.onClick()
  inputs = addFormInputs(addHost)
  assert.equal(inputs[1].props.type, 'text')
  buttonByText(addHost, 'add.hideKey').props.onClick()
  assert.equal(addFormInputs(addHost)[1].props.type, 'password')
  // Fill in trimmed values.
  addFormInputs(addHost)[0].props.onChange({ target: { value: '  新同学  ' } })
  addFormInputs(addHost)[1].props.onChange({ target: { value: '  ' + SECRET_KEY + '  ' } })
  // Double submit must produce exactly one POST.
  addFormSubmit(addHost)({ preventDefault() {} })
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, 2, 'rapid double submit must not duplicate the POST')
  const call = ui.calls[1]
  assert.equal(call.options.method, 'POST')
  assert.equal(call.url, 'http://127.0.0.1:8788/api/admin/accounts')
  assert.equal(call.options.credentials, 'omit')
  deepEqual(call.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  deepEqual(JSON.parse(call.options.body), { name: '新同学', key: SECRET_KEY })
  assert.ok(!call.url.includes(SECRET_KEY), 'the API key must not travel in the URL')
  // While saving the submit button is disabled.
  const submitButton = [...walk(addHost.tree)].find(node => node.type === 'button'
    && Array.isArray(node.children) && node.children.includes('add.saving'))
  assert.ok(submitButton)
  assert.equal(submitButton.props.disabled, true)
  call.resolve(createdResponse({
    ok: true,
    account: {
      id: 'account-new', name: '新同学', keySuffix: '1234', enabled: true,
      active: false, archived: false, archiveReason: null, archivedAt: null,
    },
  }))
  await flush()
  // Successful add clears both inputs and reports the server result with the
  // page toast instead of an in-form success paragraph.
  inputs = addFormInputs(addHost)
  assert.equal(inputs[0].props.value, '')
  assert.equal(inputs[1].props.value, '')
  assert.ok(!textOf(addHost.tree).includes(SECRET_KEY))
  assert.ok(!textOf(addHost.tree).includes('add.success'),
    'the add form keeps no local success state')
  assertToast(ui.host, 'add.success', 'success')
  assert.ok(![...ui.storage.values()].some(value => value.includes(SECRET_KEY)),
    'the API key must never be persisted to localStorage')
  assert.equal(ui.calls.length, 3, 'successful add reloads the dashboard')
  const nextPayload = uiPayload()
  nextPayload.accounts.push(account({ id: 'account-new', name: '新同学', keySuffix: '1234' }))
  ui.calls[2].resolve(okResponse(nextPayload))
  await flush()
  assert.ok(rowIds(ui.host).includes('account-new'))
  addHost.unmount()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Duplicate-key failure keeps the typed values for correction and reports the
  // mapped message with the page toast without echoing the key. The server
  // result must not also appear as a local form error.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  buttonByText(ui.host, 'add.open').props.onClick()
  const addHost = mountAddForm(ui)
  addFormInputs(addHost)[0].props.onChange({ target: { value: '新同学' } })
  addFormInputs(addHost)[1].props.onChange({ target: { value: SECRET_KEY } })
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  ui.calls[1].resolve(errorResponse(409, 'DUPLICATE_ACCOUNT_KEY'))
  await flush()
  assert.equal(ui.calls.length, 2)
  assertToast(ui.host, 'admin.duplicateKey', 'error')
  assert.ok(![...walk(addHost.tree)].some(node => node.props.role === 'alert'),
    'a server failure must not be duplicated inline in the form')
  assert.ok(!textOf(addHost.tree).includes(SECRET_KEY), 'feedback must not echo the key')
  assert.ok(!textOf(ui.host.tree).includes(SECRET_KEY), 'the toast must not echo the key')
  assert.equal(addFormInputs(addHost)[1].props.value, SECRET_KEY)
  addHost.unmount()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: add-account local validation stays inline, network failure uses the toast
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  buttonByText(ui.host, 'add.open').props.onClick()
  const addHost = mountAddForm(ui)
  // Empty name/key are local format errors: inline, no request, no toast.
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, 1, 'a local format error must not POST')
  assert.equal(toastNodeOf(ui.host), undefined, 'local validation is not an operation result')
  let alert = [...walk(addHost.tree)].find(node => node.props.role === 'alert')
  assert.ok(alert)
  deepEqual(alert.children, ['add.invalidName'])
  addFormInputs(addHost)[0].props.onChange({ target: { value: '新同学' } })
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, 1, 'a missing key must not POST')
  alert = [...walk(addHost.tree)].find(node => node.props.role === 'alert')
  deepEqual(alert.children, ['add.invalidKey'])
  // A server/network failure of the same form is a toast, not an inline error.
  addFormInputs(addHost)[1].props.onChange({ target: { value: SECRET_KEY } })
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, 2)
  ui.calls[1].reject(new Error('gateway offline'))
  await flush()
  assertToast(ui.host, 'admin.failed', 'error')
  assert.ok(![...walk(addHost.tree)].some(node => node.props.role === 'alert'),
    'network failure must only be reported by the parent toast')
  assert.equal(addFormInputs(addHost)[1].props.value, SECRET_KEY)
  addHost.unmount()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: pointer drag follows the pointer, previews the order and writes once
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui, { top: 100, height: 64, gap: 8 })

  // A handle click below the drag threshold never becomes a drag and never
  // writes: no floating card, no preview, no request.
  const clickGesture = beginPointerDrag(ui, 'account-a', { clientX: 30, clientY: 110 })
  assert.equal(ui.pageNode().captured, 1, 'the stable page root captures on pointerdown')
  assert.deepEqual(ui.pageNode().captures, [1])
  assert.equal(clickGesture.handle.captured, null, 'the handle never owns pointer capture')
  movePointerDrag(ui, 31, 111)
  assert.equal(ui.floatNode(), null, 'below the threshold there is no floating card')
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c', 'account-1a2b'])
  endPointerDrag(ui)
  assert.equal(ui.calls.length, 1, 'a handle click must not save')
  assert.equal(ui.documentEvents.count(), 0, 'candidate listeners must be removed')
  assert.equal(ui.timers.size, 0, 'a handle click must leave no timer')
  assert.equal(ui.pageNode().captured, null, 'a click releases the stable-root capture')
  assert.deepEqual(ui.pageNode().releases, [1])

  // After the threshold the floating copy is an exact-width duplicate and
  // follows every pointer move without any server write.
  beginPointerDrag(ui, 'account-a', { clientX: 30, clientY: 110 })
  movePointerDrag(ui, 32, 130)
  assert.equal(ui.pageNode().captured, 1, 'capture stays on the stable root')
  assert.deepEqual(ui.pageNode().captures, [1, 1])
  assert.equal(ui.pageNode().releases.length, 1, 'threshold crossing does not release capture')
  const float = ui.floatNode()
  assert.ok(float, 'the floating card must exist after the threshold')
  const floatTree = nodesOf(ui.host).find(node => node.props.className === 'qwh-pool-drag-float')
  assert.ok(floatTree, 'the floating card must be a real node in the page tree')
  assert.equal(floatTree.props.style.width, '900px', 'the floating card keeps the row width')
  assert.equal(floatTree.props.style.height, '64px', 'the floating card keeps the row height')
  assert.equal(floatTree.props['aria-hidden'], true, 'the floating copy stays out of the a11y tree')
  const floatRow = [...walk(floatTree)].find(node => typeof node.type === 'function'
    && node.props.floating === true)
  assert.ok(floatRow, 'the floating copy must render the real AccountRow')
  assert.equal(floatRow.props.account.id, 'account-a')
  const floatText = textOf(renderIsolated(floatRow.type, floatRow.props))
  assert.ok(floatText.includes('账号A'), 'the floating copy keeps the name')
  assert.ok(floatText.includes('…1234'), 'the floating copy keeps the key suffix')
  assert.ok(![...walk(renderIsolated(floatRow.type, floatRow.props))].some(node => node.type === 'input'),
    'the floating copy contains no interactive editor')
  const draggingRowTree = rowTree(ui.host, 'account-a')
  assert.match(draggingRowTree.props.className, /qwh-pool-account-dragging/)
  assert.equal(draggingRowTree.props['aria-hidden'], true,
    'the transparent source row leaves the accessibility tree')
  assert.equal(draggingRowTree.props.tabIndex, -1,
    'the transparent source row leaves the tab order')
  assert.equal(float.style.transform, 'translate3d(22px,120px,0)',
    'the float starts at pointer minus the grab offset')
  movePointerDrag(ui, 210, 240)
  assert.equal(float.style.transform, 'translate3d(200px,230px,0)',
    'the float follows the pointer on every move')
  assert.equal(ui.calls.length, 1, 'following the pointer never writes')

  const stableOrder = ['account-a', 'account-b', 'account-c', 'account-1a2b']
  const renderCountAtStart = ui.host.renderCount
  // Crossing a sibling midpoint previews the new order visually: the real DOM
  // key order stays untouched, no dashboard render happens, and each row gets
  // an absolute translateY target with a short CSS transition.
  movePointerDrag(ui, 210, 300)
  deepEqual(rowIds(ui.host), stableOrder, 'preview must not reorder the real DOM')
  assert.equal(ui.host.renderCount, renderCountAtStart, 'crossing a midpoint must not re-render the dashboard')
  assert.equal(ui.calls.length, 1, 'preview only: drop is the single write point')
  assert.equal(ui.pageNode().captured, 1,
    'previewing must not release the stable-root capture')
  assert.equal(ui.pageNode().releases.length, 1, 'no implicit capture release during preview')
  assert.match(dragRowNode(ui, 'account-b').style.transition, /transform 150ms cubic-bezier/,
    'rows slide through CSS transform')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-c').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,144px,0)',
    'the transparent source row also moves to its preview slot')
  assert.equal(dragRowNode(ui, 'account-1a2b').style.transform, '')
  assert.equal(dragRowNode(ui, 'account-b').style.opacity, undefined,
    'siblings must not fade')
  assert.equal(dragRowNode(ui, 'account-c').style.opacity, undefined)

  // Cross another midpoint: the preview retargets the same absolute transforms
  // without touching the DOM order or rendering the dashboard.
  movePointerDrag(ui, 210, 376)
  deepEqual(rowIds(ui.host), stableOrder, 'a second crossing still keeps the real DOM stable')
  assert.equal(ui.host.renderCount, renderCountAtStart, 'a second crossing renders nothing')
  assert.equal(ui.calls.length, 1)
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-c').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-1a2b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,216px,0)')

  // Reverse mid-flight and cross forward again: transforms are absolute
  // targets, so nothing accumulates and the final preview is the same.
  movePointerDrag(ui, 210, 180)
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,72px,0)',
    'the reverse crossing retargets absolutely instead of adding deltas')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-c').style.transform, '')
  assert.equal(dragRowNode(ui, 'account-1a2b').style.transform, '')
  movePointerDrag(ui, 210, 376)
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,216px,0)')
  assert.equal(dragRowNode(ui, 'account-1a2b').style.transform, 'translate3d(0,-72px,0)')

  // Drop animates the float to the target slot, then commits the real order
  // once. Before the landing timer the DOM is still stable.
  endPointerDrag(ui)
  assert.equal(float.style.transform, 'translate3d(20px,316px,0)',
    'drop returns the float to the target slot before saving')
  assert.match(float.style.transition, /transform 170ms/)
  assert.equal(ui.calls.length, 1, 'drop waits for the short return animation')
  deepEqual(rowIds(ui.host), stableOrder, 'the DOM order changes only at commit, not on pointerup')
  // The browser implicitly releases capture after pointerup. That lost event
  // arrives while the gesture is `returning` and must not cancel the landing or
  // the single save that follows it.
  classNodes(ui.host, 'qwh-pool-page')[0].props.onLostPointerCapture({ pointerId: 1 })
  assert.equal(ui.calls.length, 1, 'implicit post-drop capture release must not cancel')
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 2, 'drop performs exactly one order write')
  const call = ui.calls[1]
  assert.equal(call.options.method, 'PUT')
  assert.equal(call.url, 'http://127.0.0.1:8788/api/admin/accounts/order')
  assert.equal(call.options.credentials, 'omit')
  deepEqual(call.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  deepEqual(JSON.parse(call.options.body), {
    ids: ['account-b', 'account-c', 'account-1a2b', 'account-a'],
  })
  assert.equal(ui.floatNode(), null, 'the floating node is removed after landing')
  assert.equal(ui.documentEvents.count(), 0, 'drop removes every drag listener')
  assert.equal(ui.pageNode().captured, null, 'landing cleanup releases the stable-root capture')
  assert.deepEqual(ui.pageNode().releases, [1, 1])
  assert.equal(dragRowNode(ui, 'account-b').style.transition, '',
    'the commit clears preview transforms before paint')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '')
  // The optimistic order is visible, but writes are disabled while saving.
  deepEqual(rowIds(ui.host), ['account-b', 'account-c', 'account-1a2b', 'account-a'])
  assert.equal(rowFor(ui.host, 'account-b').props.canReorder, false)
  assert.equal(dragHandleOf(ui.host, 'account-b').props.onPointerDown, undefined)

  call.resolve(okResponse({
    ok: true,
    ids: ['account-b', 'account-c', 'account-1a2b', 'account-a'],
  }))
  await flush()
  assert.equal(ui.calls.length, 3)
  assertToast(ui.host, 'order.saved', 'success')
  const orderedPayload = allUsableUiPayload()
  const byId = new Map(orderedPayload.accounts.map(entry => [entry.id, entry]))
  orderedPayload.accounts = ['account-b', 'account-c', 'account-1a2b', 'account-a', 'account-9f3c']
    .map(id => byId.get(id))
  ui.calls[2].resolve(okResponse(orderedPayload))
  await flush()
  deepEqual(rowIds(ui.host), ['account-b', 'account-c', 'account-1a2b', 'account-a'])

  // A second drag can start immediately after the save completes: no stale
  // floating node, placeholder class or listener survives the first gesture.
  beginPointerDrag(ui, 'account-a', { clientX: 30, clientY: 320 })
  movePointerDrag(ui, 32, 340)
  const secondFloat = ui.floatNode()
  assert.ok(secondFloat)
  assert.notEqual(secondFloat, float, 'each drag owns a fresh floating card')
  assert.equal(secondFloat.style.transform, 'translate3d(22px,336px,0)')
  movePointerDrag(ui, 200, 120)
  deepEqual(rowIds(ui.host), ['account-b', 'account-c', 'account-1a2b', 'account-a'],
    'the second drag also keeps the real DOM stable while previewing')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,72px,0)')
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,-216px,0)')
  endPointerDrag(ui)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 4, 'the second drag writes once')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '',
    'the second commit clears its preview transform')
  deepEqual(JSON.parse(ui.calls[3].options.body), {
    ids: ['account-a', 'account-b', 'account-c', 'account-1a2b'],
  })
  ui.calls[3].resolve(okResponse({ ok: true, ids: ['account-a', 'account-b', 'account-c', 'account-1a2b'] }))
  await flush()
  assert.equal(ui.calls.length, 5)
  ui.calls[4].resolve(okResponse(allUsableUiPayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Previewing below and then returning above the original slot must end with
  // zero transforms and no write when dropped.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  movePointerDrag(ui, 210, 300)
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,144px,0)')
  movePointerDrag(ui, 210, 110)
  assert.equal(dragRowNode(ui, 'account-a').style.transform, '',
    'returning to the original slot resets the absolute transform')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '')
  assert.equal(ui.calls.length, 1)
  endPointerDrag(ui)
  assert.match(ui.floatNode().style.transition, /transform 170ms/)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 1, 'an unchanged order must not be written')
  assert.equal(ui.floatNode(), null)
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c', 'account-1a2b'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Failure drops the optimistic order, reloads the server order, and reports.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  const targetRect = ui.rowDom.rectFor('account-1a2b')
  movePointerDrag(ui, 210, targetRect.top + targetRect.height - 4)
  endPointerDrag(ui)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 2)
  ui.calls[1].reject(new Error('gateway offline'))
  await flush()
  assert.equal(ui.calls.length, 3, 'order failure reloads the server order')
  assertToast(ui.host, 'order.saveFailed', 'error')
  // The optimistic order is already dropped while the recovery read is pending.
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c', 'account-1a2b'])
  ui.calls[2].resolve(okResponse(allUsableUiPayload()))
  await flush()
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c', 'account-1a2b'])
  // The failure toast survives the recovery read (only its own timers remove it).
  assertToast(ui.host, 'order.saveFailed', 'error')
  assert.equal(rowFor(ui.host, 'account-a').props.notice, undefined)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: Escape / pointercancel / lost capture / unmount clean every drag artifact
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  const serverOrder = ['account-a', 'account-b', 'account-c', 'account-1a2b']

  // Escape during a preview cancels: no save, DOM order never moved, no
  // leftover transforms/listeners.
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  movePointerDrag(ui, 210, 300)
  deepEqual(rowIds(ui.host), serverOrder, 'the preview keeps the real DOM order stable')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)',
    'the preview must have applied a visual transform before Escape')
  assert.ok(ui.floatNode())
  let prevented = false
  ui.documentEvents.dispatch('keydown', { key: 'Escape', preventDefault() { prevented = true } })
  assert.equal(prevented, true, 'Escape must be consumed by the drag')
  assert.equal(ui.floatNode(), null, 'Escape removes the floating card')
  deepEqual(rowIds(ui.host), serverOrder, 'Escape keeps the server order')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '', 'Escape clears preview transforms')
  assert.equal(dragRowNode(ui, 'account-a').style.transform, '')
  assert.equal(ui.calls.length, 1, 'a cancelled drag never writes')
  assert.equal(ui.documentEvents.count(), 0, 'Escape removes every drag listener')
  assert.equal(ui.timers.size, 0, 'Escape clears preview and return timers')
  assert.doesNotMatch(rowTree(ui.host, 'account-a').props.className, /qwh-pool-account-dragging/)

  // pointercancel is the same clean cancel.
  beginPointerDrag(ui, 'account-b')
  movePointerDrag(ui, 32, 180)
  assert.ok(ui.floatNode())
  ui.documentEvents.dispatch('pointercancel', {})
  assert.equal(ui.floatNode(), null)
  assert.equal(ui.calls.length, 1)
  assert.equal(ui.documentEvents.count(), 0)

  // A genuine loss of the stable-root capture (the root is detached or the
  // browser takes capture away) still cancels without saving.
  beginPointerDrag(ui, 'account-b')
  movePointerDrag(ui, 32, 180)
  assert.ok(ui.floatNode())
  classNodes(ui.host, 'qwh-pool-page')[0].props.onLostPointerCapture({ pointerId: 1 })
  assert.equal(ui.floatNode(), null)
  assert.equal(ui.calls.length, 1)
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.pageNode().captured, null, 'a real root loss still cleans up')

  // A new drag immediately after the cancels is still fully functional and
  // writes exactly once.
  beginPointerDrag(ui, 'account-b')
  movePointerDrag(ui, 32, 180)
  movePointerDrag(ui, 210, 110)
  endPointerDrag(ui)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 2)
  deepEqual(JSON.parse(ui.calls[1].options.body), {
    ids: ['account-b', 'account-a', 'account-c', 'account-1a2b'],
  })
  ui.calls[1].resolve(okResponse({ ok: true, ids: ['account-b', 'account-a', 'account-c', 'account-1a2b'] }))
  await flush()
  assert.equal(ui.calls.length, 3)
  ui.calls[2].resolve(okResponse(allUsableUiPayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Releasing outside the window without a pointerup (buttons === 0) and
  // window blur must not leave a ghost drag. A pending click is dropped; an
  // active drag finishes at its last preview.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  beginPointerDrag(ui, 'account-a')
  assert.equal(ui.pageNode().captured, 1)
  movePointerDrag(ui, 32, 130, { buttons: 0 })
  assert.equal(ui.floatNode(), null, 'a pending press released outside never floats')
  assert.equal(ui.calls.length, 1, 'a pending release outside never writes')
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.windowEvents.count(), 0)
  assert.equal(ui.pageNode().captured, null)
  // Window blur during an active drag cancels without saving.
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  assert.ok(ui.floatNode())
  ui.windowEvents.dispatch('blur', {})
  assert.equal(ui.floatNode(), null, 'window blur removes the float')
  assert.equal(ui.calls.length, 1, 'window blur cancels without saving')
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.windowEvents.count(), 0)
  assert.equal(ui.pageNode().captured, null)
  // An active drag whose button is reported up outside the window drops once
  // at the last preview instead of continuing as a ghost.
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  movePointerDrag(ui, 210, 300)
  assert.equal(ui.calls.length, 1)
  movePointerDrag(ui, 210, 310, { buttons: 0 })
  assert.ok(ui.floatNode(), 'the active drag starts its landing animation')
  assert.equal(ui.calls.length, 1, 'the write still waits for the landing animation')
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 2, 'an outside release still saves exactly once')
  deepEqual(JSON.parse(ui.calls[1].options.body), {
    ids: ['account-b', 'account-c', 'account-a', 'account-1a2b'],
  })
  ui.calls[1].resolve(okResponse({ ok: true, ids: ['account-b', 'account-c', 'account-a', 'account-1a2b'] }))
  await flush()
  assert.equal(ui.calls.length, 3)
  ui.calls[2].resolve(okResponse(allUsableUiPayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Unmounting in the middle of a drag removes listeners and timers.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  assert.ok(ui.floatNode())
  assert.ok(ui.documentEvents.count() > 0)
  ui.host.unmount()
  assert.equal(ui.floatNode(), null, 'unmount removes the floating card')
  assertNoRuntimeLeft(ui)
}
{
  // Bounded edge scrolling: holding the pointer near the list's top edge
  // scrolls one small step per frame, and cancellation stops the loop.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  const scroller = {
    scrollTop: 200,
    getBoundingClientRect: () => ({ top: 100, left: 0, width: 900, height: 500, bottom: 600 }),
  }
  ui.layoutDom.scroller = scroller
  const pendingFrames = new Map()
  const cancelledFrames = []
  let nextFrameId = 1
  ui.window.requestAnimationFrame = fn => {
    const id = nextFrameId++
    pendingFrames.set(id, fn)
    return id
  }
  ui.window.cancelAnimationFrame = id => {
    cancelledFrames.push(id)
    pendingFrames.delete(id)
  }
  const runOneFrame = () => {
    const entry = pendingFrames.entries().next().value
    assert.ok(entry, 'an edge-scroll frame must be scheduled')
    pendingFrames.delete(entry[0])
    entry[1]()
  }
  beginPointerDrag(ui, 'account-a', { clientY: 110 })
  movePointerDrag(ui, 32, 130)
  assert.ok(ui.floatNode())
  assert.equal(pendingFrames.size, 1, 'the top edge starts one bounded rAF loop')
  runOneFrame()
  assert.equal(scroller.scrollTop, 188, 'one frame scrolls a small fixed step')
  assert.equal(pendingFrames.size, 1, 'the loop continues while the pointer stays at the edge')
  ui.documentEvents.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assert.equal(ui.floatNode(), null)
  assert.equal(pendingFrames.size, 0, 'cancel stops the edge-scroll loop')
  assert.ok(cancelledFrames.length > 0, 'the pending frame is explicitly cancelled')
  assert.equal(ui.documentEvents.count(), 0)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Production rAF path: the visual preview targets are applied in the next
  // animation frame (before paint), and multiple midpoint crossings inside one
  // frame are coalesced into a single set of transforms. The real DOM order is
  // stable throughout.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  const serverOrder = ['account-a', 'account-b', 'account-c', 'account-1a2b']
  const frames = new Map()
  const cancelledFrames = []
  let nextFrameId = 1
  ui.window.requestAnimationFrame = fn => {
    const id = nextFrameId++
    frames.set(id, fn)
    return id
  }
  ui.window.cancelAnimationFrame = id => {
    cancelledFrames.push(id)
    frames.delete(id)
  }
  const runOneFrame = () => {
    const entry = frames.entries().next().value
    assert.ok(entry, 'a preview frame must be scheduled')
    frames.delete(entry[0])
    entry[1]()
  }
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  const renderCountAtStart = ui.host.renderCount
  assert.equal(frames.size, 0, 'no frame is scheduled before an order preview')
  movePointerDrag(ui, 210, 300)
  assert.equal(frames.size, 1, 'the first crossing schedules one preview frame')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '',
    'transforms are not applied until the frame runs')
  movePointerDrag(ui, 210, 376)
  assert.equal(frames.size, 1, 'a second crossing inside the same frame is coalesced')
  deepEqual(rowIds(ui.host), serverOrder, 'the real DOM stays stable before the frame runs')
  assert.equal(ui.host.renderCount, renderCountAtStart, 'midpoint crossings do not render the dashboard')
  runOneFrame()
  assert.equal(frames.size, 0)
  assert.equal(cancelledFrames.length, 0, 'no pending frame is cancelled mid-gesture')
  assert.match(dragRowNode(ui, 'account-b').style.transition, /transform 150ms cubic-bezier/)
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-c').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-1a2b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,216px,0)',
    'the coalesced frame applies the latest preview target')
  assert.equal(ui.pageNode().captured, 1, 'the rAF path does not disturb capture')
  endPointerDrag(ui)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 2)
  deepEqual(JSON.parse(ui.calls[1].options.body), {
    ids: ['account-b', 'account-c', 'account-1a2b', 'account-a'],
  })
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '',
    'the drop commit clears the preview transform in the layout effect')
  deepEqual(rowIds(ui.host), ['account-b', 'account-c', 'account-1a2b', 'account-a'])
  ui.calls[1].resolve(okResponse({ ok: true, ids: ['account-b', 'account-c', 'account-1a2b', 'account-a'] }))
  await flush()
  assert.equal(ui.calls.length, 3)
  ui.calls[2].resolve(okResponse(allUsableUiPayload()))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
  assert.equal(frames.size, 0, 'no production rAF callback survives unmount')
}
{
  // prefers-reduced-motion skips the transform transitions but still previews
  // and commits the order in exactly one write.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allUsableUiPayload()))
  await flush()
  installRowLayout(ui)
  ui.window.matchMedia = () => ({ matches: true })
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  const targetRect = ui.rowDom.rectFor('account-1a2b')
  movePointerDrag(ui, 210, targetRect.top + targetRect.height - 4)
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c', 'account-1a2b'],
    'reduced motion still keeps the real DOM stable during preview')
  assert.equal(dragRowNode(ui, 'account-b').style.transition, 'none',
    'reduced motion must not animate the sibling rows')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)',
    'reduced motion applies the preview position without a transition')
  assert.equal(dragRowNode(ui, 'account-a').style.transform, 'translate3d(0,216px,0)')
  endPointerDrag(ui)
  assert.equal(ui.floatNode(), null, 'reduced motion removes the float immediately')
  assert.equal(ui.calls.length, 2, 'reduced motion still saves the previewed order')
  assert.equal(ui.calls[1].options.method, 'PUT')
  deepEqual(JSON.parse(ui.calls[1].options.body), {
    ids: ['account-b', 'account-c', 'account-1a2b', 'account-a'],
  })
  assert.equal(dragRowNode(ui, 'account-b').style.transform, '',
    'the reduced-motion commit still clears preview transforms')
  ui.calls[1].resolve(okResponse({ ok: true, ids: ['account-b', 'account-c', 'account-1a2b', 'account-a'] }))
  await flush()
  assert.equal(ui.calls.length, 3)
  ui.calls[2].resolve(okResponse(allUsableUiPayload()))
  await flush()
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c', 'account-1a2b'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: optimistic reorder moves 使用中 / 优先 before the dashboard refresh lands
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiQueuePayload(['account-b', 'account-a', 'account-c'])))
  await flush()
  installRowLayout(ui)
  assert.equal(rowFor(ui.host, 'account-b').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-a').props.account.preferred, true)

  // Drag 账号C before 账号B → [account-c, account-b, account-a].
  beginPointerDrag(ui, 'account-c', { clientY: 260 })
  movePointerDrag(ui, 32, 272)
  movePointerDrag(ui, 210, 120)
  deepEqual(rowIds(ui.host), ['account-b', 'account-a', 'account-c'],
    'the preview keeps the real DOM stable before the drop')
  assert.equal(dragRowNode(ui, 'account-c').style.transform, 'translate3d(0,-144px,0)')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,72px,0)')
  assert.equal(ui.calls.length, 1, 'the preview issues no write')
  endPointerDrag(ui)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 2)
  deepEqual(JSON.parse(ui.calls[1].options.body), { ids: ['account-c', 'account-b', 'account-a'] })
  ui.calls[1].resolve(okResponse({ ok: true, ids: ['account-c', 'account-b', 'account-a'] }))
  await flush()
  // The follow-up dashboard read is still pending: the optimistic state must
  // already show the new queue positions and move the active row highlight.
  assert.equal(ui.calls.length, 3)
  assert.equal(ui.calls[2].options.method, 'GET')
  deepEqual(rowIds(ui.host), ['account-c', 'account-b', 'account-a'])
  assert.equal(rowFor(ui.host, 'account-c').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-c').props.account.preferred, false)
  assert.equal(rowFor(ui.host, 'account-b').props.account.active, false)
  assert.equal(rowFor(ui.host, 'account-b').props.account.preferred, true)
  assert.equal(rowFor(ui.host, 'account-a').props.account.active, false)
  assert.equal(rowFor(ui.host, 'account-a').props.account.preferred, false)
  assert.match(rowTree(ui.host, 'account-c').props.className, /qwh-pool-account-active/)
  assert.doesNotMatch(rowTree(ui.host, 'account-b').props.className, /qwh-pool-account-active/)
  assert.ok([...walk(rowTree(ui.host, 'account-c'))].some(node => typeof node.type === 'function'
    && node.type.name === 'ActivePill'))
  assert.ok([...walk(rowTree(ui.host, 'account-b'))].some(node => typeof node.type === 'function'
    && node.type.name === 'PreferredPill'))

  // The refresh confirms the same authoritative positions.
  ui.calls[2].resolve(okResponse(uiQueuePayload(['account-c', 'account-b', 'account-a'])))
  await flush()
  assert.equal(rowFor(ui.host, 'account-c').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-b').props.account.preferred, true)

  // Reverse swap: drag 账号B before 账号C → [account-b, account-c, account-a].
  beginPointerDrag(ui, 'account-b', { clientY: 180 })
  movePointerDrag(ui, 32, 192)
  movePointerDrag(ui, 210, 110)
  deepEqual(rowIds(ui.host), ['account-c', 'account-b', 'account-a'],
    'the reverse preview also keeps the real DOM stable')
  assert.equal(dragRowNode(ui, 'account-b').style.transform, 'translate3d(0,-72px,0)')
  assert.equal(dragRowNode(ui, 'account-c').style.transform, 'translate3d(0,72px,0)')
  assert.equal(ui.calls.length, 3)
  endPointerDrag(ui)
  fireTimer(ui, 200)
  assert.equal(ui.calls.length, 4)
  deepEqual(JSON.parse(ui.calls[3].options.body), { ids: ['account-b', 'account-c', 'account-a'] })
  ui.calls[3].resolve(okResponse({ ok: true, ids: ['account-b', 'account-c', 'account-a'] }))
  await flush()
  assert.equal(ui.calls.length, 5)
  deepEqual(rowIds(ui.host), ['account-b', 'account-c', 'account-a'])
  assert.equal(rowFor(ui.host, 'account-b').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-b').props.account.preferred, false)
  assert.equal(rowFor(ui.host, 'account-c').props.account.active, false)
  assert.equal(rowFor(ui.host, 'account-c').props.account.preferred, true)
  assert.match(rowTree(ui.host, 'account-b').props.className, /qwh-pool-account-active/)
  assert.doesNotMatch(rowTree(ui.host, 'account-c').props.className, /qwh-pool-account-active/)
  ui.calls[4].resolve(okResponse(uiQueuePayload(['account-b', 'account-c', 'account-a'])))
  await flush()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: Alt+Arrow keyboard ordering (no visible buttons) saves the full order and
// reuses the drag optimistic draft, respecting boundaries/busy/view
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiQueuePayload(['account-a', 'account-b', 'account-c'])))
  await flush()
  const articleOf = id => renderIsolated(rowFor(ui.host, id).type, rowFor(ui.host, id).props)
  const altArrow = (id, key) => {
    let prevented = false
    articleOf(id).props.onKeyDown({ key, altKey: true, shiftKey: false, preventDefault() { prevented = true } })
    assert.equal(prevented, true, 'Alt+Arrow must be consumed by the row')
  }
  // Moving the second row up submits the complete active order.
  altArrow('account-b', 'ArrowUp')
  assert.equal(ui.calls.length, 2)
  assert.equal(ui.calls[1].options.method, 'PUT')
  assert.equal(ui.calls[1].url, 'http://127.0.0.1:8788/api/admin/accounts/order')
  deepEqual(JSON.parse(ui.calls[1].options.body), {
    ids: ['account-b', 'account-a', 'account-c'],
  })
  // The optimistic draft reorders rows before the refresh lands, like a drag.
  deepEqual(rowIds(ui.host), ['account-b', 'account-a', 'account-c'])
  assert.equal(dragHandleOf(ui.host, 'account-b').props.onPointerDown, undefined)
  // While saving, further keyboard moves are ignored.
  altArrow('account-c', 'ArrowUp')
  assert.equal(ui.calls.length, 2, 'busy saves must block keyboard reorders')
  // The write succeeds; the optimistic queue markers move before the reload.
  ui.calls[1].resolve(okResponse({ ok: true, ids: ['account-b', 'account-a', 'account-c'] }))
  await flush()
  assert.equal(ui.calls.length, 3)
  assertToast(ui.host, 'order.saved', 'success')
  assert.equal(rowFor(ui.host, 'account-b').props.account.active, true)
  assert.equal(rowFor(ui.host, 'account-a').props.account.preferred, true)
  assert.equal(rowFor(ui.host, 'account-b').props.account.preferred, false)
  assert.match(rowTree(ui.host, 'account-b').props.className, /qwh-pool-account-active/)
  ui.calls[2].resolve(okResponse(uiQueuePayload(['account-b', 'account-a', 'account-c'])))
  await flush()
  // Boundary: the first row cannot move up.
  altArrow('account-b', 'ArrowUp')
  assert.equal(ui.calls.length, 3, 'out-of-bounds keyboard moves issue no write')
  // Plain arrows are not a reorder gesture.
  articleOf('account-b').props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
  assert.equal(ui.calls.length, 3)
  // Archived view: no keyboard reordering is offered.
  buttonByText(ui.host, 'view.archived').props.onClick()
  articleOf('account-9f3c').props.onKeyDown({ key: 'ArrowDown', altKey: true, preventDefault() {} })
  assert.equal(ui.calls.length, 3)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: zero active accounts (everything archived) stays usable
// ---------------------------------------------------------------------------
{
  const allArchived = basePayload()
  allArchived.accounts = allArchived.accounts.map(entry => ({
    ...entry,
    archived: true,
    archiveReason: 'exhausted',
    archivedAt: '2026-11-19T09:00:00.000Z',
    enabled: false,
    status: 'disabled',
    active: false,
    preferred: false,
  }))
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(allArchived))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  deepEqual(rowIds(ui.host), [])
  // No active/preferred pill survives when there is no selectable account.
  assert.ok(!nodesOf(ui.host).some(node => typeof node.type === 'function'
    && (node.type.name === 'ActivePill' || node.type.name === 'PreferredPill')))
  assert.ok(nodesOf(ui.host).some(node => Array.isArray(node.children)
    && node.children.includes('accounts.empty')))
  assert.ok(bigCardSubOf(ui.host, 'balance').includes('0 / 0'))
  buttonByText(ui.host, 'view.archived').props.onClick()
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: pricing, calibration and diagnostics regressions (base three accounts)
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 2)
  assertToast(ui.host, 'form.saved', 'success')
  const calibrationParams = new URL(ui.calls[1].url).searchParams.getAll('calibration')
  assert.equal(calibrationParams.length, 1)
  assert.ok(calibrationParams[0].startsWith('account-a,'))
  assert.equal(storedCalibration(ui, 'account-a').balance, 120)
  assertSingleEstimate(rowFor(ui.host, 'account-a'))
  assertSingleEstimate(rowFor(ui.host, 'account-b'))
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assertToast(ui.host, 'form.saved', 'success')
  assert.ok(bigCardSubOf(ui.host, 'balance').includes('1 / 2'))
  assert.equal(bigCardHintOf(ui.host, 'balance'), null)
  assert.equal(rowFor(ui.host, 'account-a').props.account.estimatedBalanceCny, 119)
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥119.00')
  assert.equal(balanceHintOf(rowFor(ui.host, 'account-a')), null)
  // Clearing through the menu restores the coupon assumption.
  const clearMenu = openRowMenu(ui.host, 'account-a').menu
  menuItemByText(clearMenu, 'form.clear').props.onClick()
  assert.equal(ui.calls.length, 3)
  assert.equal(new URL(ui.calls[2].url).searchParams.getAll('calibration').length, 0)
  ui.calls[2].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(rowFor(ui.host, 'account-a').props.account.estimatedBalanceCny, 296)
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥296.00')
  assertToast(ui.host, 'form.cleared', 'success')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Failed reads keep the calibration toast and show the accurate page alert.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  ui.calls[1].reject(new Error('gateway offline'))
  await flush()
  assert.equal(phaseOf(ui.host), 'disconnected')
  assertToast(ui.host, 'form.saved', 'success')
  deepEqual(connectionAlert(ui.host).children, ['disconnectedNotice'])
  assert.equal(balanceHintOf(rowFor(ui.host, 'account-a')), 'account.estimateDisconnected')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  ui.calls[1].resolve(okResponse({ asOf: 'not-a-timestamp' }))
  await flush()
  assert.equal(phaseOf(ui.host), 'invalid')
  assertToast(ui.host, 'form.saved', 'success')
  deepEqual(connectionAlert(ui.host).children, ['invalidNotice'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A stale in-flight response never overwrites the newest request.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '130')
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 3)
  assert.equal(ui.calls[1].options.signal.aborted, true)
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assertToast(ui.host, 'form.saved', 'success')
  ui.calls[2].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assertToast(ui.host, 'form.saved', 'success')
  assert.equal(storedCalibration(ui, 'account-a').balance, 130)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A failed read followed by a manual refresh recovers to ready.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  ui.calls[1].reject(new Error('gateway offline'))
  await flush()
  assert.equal(phaseOf(ui.host), 'disconnected')
  const refreshButton = buttonByText(ui.host, 'refresh')
  assert.ok(refreshButton)
  refreshButton.props.onClick()
  assert.equal(ui.calls.length, 3)
  ui.calls[2].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assertToast(ui.host, 'form.saved', 'success')
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥119.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Unmount aborts the request and late responses change nothing.
  const ui = createUiHarness()
  ui.host.unmount()
  assert.equal(ui.calls[0].options.signal.aborted, true)
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'loading')
  assertNoRuntimeLeft(ui)
}
{
  // Disconnected state falls back to the three fixed unknown placeholders. The
  // gateway-dependent writes stay disabled, while the purely local calibrate /
  // clear actions remain available and can save even without a live gateway.
  const ui = createUiHarness({
    storedCalibrations: { 'account-b': { balance: 55, calibratedAt: '2026-11-19T08:00:00.000Z' } },
  })
  ui.calls[0].reject(new Error('offline'))
  await flush()
  assert.equal(phaseOf(ui.host), 'disconnected')
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-c'])
  assert.equal(rowFor(ui.host, 'account-a').props.account.status, 'unknown')
  assert.equal(rowFor(ui.host, 'account-a').props.canReorder, false)
  const disconnectedTree = rowTree(ui.host, 'account-a')
  assert.equal(disconnectedTree.props.draggable, undefined)
  const disabledHandle = dragHandleOf(ui.host, 'account-a')
  assert.equal(disabledHandle.props.onPointerDown, undefined)
  assert.ok(disabledHandle.props.className.includes('qwh-pool-handle-disabled'))
  assert.ok(bigCardSubOf(ui.host, 'balance').includes('—'))
  assert.equal(bigCardHintOf(ui.host, 'balance'), null)
  assert.equal(bigCardValueOf(ui.host, 'balance'), '—', 'no fabricated balance while disconnected')
  assert.equal(bigCardValueOf(ui.host, 'cost'), '—', 'no fabricated spend while disconnected')
  const disconnectedMenu = openRowMenu(ui.host, 'account-a').menu
  assert.equal(menuItemByText(disconnectedMenu, 'account.enable').props.disabled, true)
  assert.equal(menuItemByText(disconnectedMenu, 'account.archive').props.disabled, true)
  assert.equal(menuItemByText(disconnectedMenu, 'account.calibrate').props.disabled, false,
    'local calibration stays usable while disconnected')
  // Saving a calibration is a local operation: it persists and reloads without
  // needing a connected, writable gateway.
  menuItemByText(disconnectedMenu, 'account.calibrate').props.onClick()
  assertMenuClosed(ui.host)
  assert.equal(balanceInputOf(ui.host, 'account-a').props.value, '')
  changeBalance(ui.host, 'account-a', '88.5')
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 2)
  assert.equal(storedCalibration(ui, 'account-a').balance, 88.5)
  assert.equal(new URL(ui.calls[1].url).searchParams.getAll('calibration').length, 2)
  assertToast(ui.host, 'form.saved', 'success')
  // Clearing an existing calibration is local too.
  const localMenu = openRowMenu(ui.host, 'account-b').menu
  assert.equal(menuItemByText(localMenu, 'account.calibrate').props.disabled, false)
  assert.equal(menuItemByText(localMenu, 'form.clear').props.disabled, false)
  menuNodeOf(ui.host).props.onKeyDown({ key: 'Escape', preventDefault() {} })
  assertMenuClosed(ui.host)
  // Archived view is empty while disconnected.
  buttonByText(ui.host, 'view.archived').props.onClick()
  deepEqual(rowIds(ui.host), [])
  assert.ok(nodesOf(ui.host).some(node => Array.isArray(node.children) && node.children.includes('archived.empty')))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A negative estimate is shown as the number itself only: no caption under
  // the row, and the estimate badge pair stays untouched.
  const heavy = basePayload()
  heavy.accounts[0].usage = [{
    model: 'model-a', todayInputTokens: 1000, todayOutputTokens: 500,
    totalInputTokens: 400_000_000, totalOutputTokens: 1_000_000,
  }]
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heavy))
  await flush()
  const card = rowFor(ui.host, 'account-a')
  assert.equal(card.props.account.estimatedBalanceCny, -102)
  assert.equal(balanceHintOf(card), null, 'a negative estimate must not add a caption')
  assertSingleEstimate(card, '-¥102.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness({
    storedCalibrations: { 'account-a': { balance: 10, calibratedAt: '2026-11-19T08:00:00.000Z' } },
  })
  assert.equal(new URL(ui.calls[0].url).searchParams.getAll('calibration').length, 1)
  const heavy = basePayload()
  heavy.accounts[0].usage = [{
    model: 'model-a', todayInputTokens: 1000, todayOutputTokens: 500,
    totalInputTokens: 400_000_000, totalOutputTokens: 1_000_000,
  }]
  ui.calls[0].resolve(okResponse(heavy))
  await flush()
  const card = rowFor(ui.host, 'account-a')
  assert.ok(card.props.account.estimatedBalanceCny < 0)
  assert.equal(balanceHintOf(card), null, 'a calibrated negative balance shows no caption either')
  assertSingleEstimate(card)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  assert.equal(balanceHintOf(rowFor(ui.host, 'account-a')), null)
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '¥296.00')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse({ ...basePayload(), modelPrices: [] }))
  await flush()
  assert.equal(balanceHintOf(rowFor(ui.host, 'account-a')), 'account.missingPrice')
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '—')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Stored calibrations drive requests internally but never render a saved
  // calibration block, on first paint or after going offline.
  const ui = createUiHarness({
    storedCalibrations: { 'account-a': { balance: 250, calibratedAt: '2026-11-19T08:00:00.000Z' } },
  })
  assert.equal(new URL(ui.calls[0].url).searchParams.getAll('calibration').length, 1)
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '—')
  assert.equal(balanceHintOf(rowFor(ui.host, 'account-a')), 'account.estimateDisconnected')
  ui.calls[0].reject(new Error('offline'))
  await flush()
  assert.equal(phaseOf(ui.host), 'disconnected')
  assertSingleEstimate(rowFor(ui.host, 'account-a'), '—')
  deepEqual(connectionAlert(ui.host).children, ['disconnectedNotice'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: Active/Preferred/Status/Archived pills are identical fixed-size boxes
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiQueuePayload(['account-a', 'account-b', 'account-c'])))
  await flush()
  const pillTypes = new Set(['StatusPill', 'ActivePill', 'PreferredPill', 'ArchivedPill'])
  const pillNodes = list => list.filter(node => typeof node.type === 'function'
    && pillTypes.has(node.type.name))
  // The width/height/centring live in the one shared `.qwh-pool-status` rule;
  // no pill may add an inline size, a variant class width or a second wrapper.
  const assertFixedPill = node => {
    const span = renderIsolated(node.type, node.props)
    assert.match(span.props.className, /^qwh-pool-status qwh-pool-status-[a-z]+$/,
      'every status pill shares exactly the one fixed-size base class plus its modifier')
    assert.equal(span.props.style, undefined, 'no pill may carry inline sizing')
    assert.equal(span.props.width, undefined)
    assert.equal(span.props.height, undefined)
    assert.equal(span.type, 'span', 'every pill renders the same element type')
    // Identical children structure: one compact dot plus the translated label.
    assert.equal(span.children.length, 2, 'each pill is exactly a dot plus its label')
    const dot = span.children[0]
    assert.equal(dot.props.className, 'qwh-pool-dot')
    assert.equal(dot.props['aria-hidden'], true)
    assert.equal(dot.props.style, undefined)
    assert.equal(typeof span.children[1], 'string')
  }
  // 使用中 + 可用 on one row must share a single nowrap state cell. The state
  // gap is a fixed 6px, so with the shared 56px compact width the second pill
  // starts at 56+6=62px on every row, no matter which label comes first.
  const activeTree = [...walk(rowTree(ui.host, 'account-a'))]
  const stateCell = activeTree.find(node => node.props.className === 'qwh-pool-account-state')
  assert.ok(stateCell, 'the state cell must exist')
  const statePills = pillNodes([...walk(stateCell)])
  assert.equal(statePills.length, 2, '使用中 + 可用 both render in the same state cell')
  for (const pill of statePills) assertFixedPill(pill)
  // Every row uses the same fixed pill base classes.
  const allPills = rowIds(ui.host).flatMap(id => pillNodes([...walk(rowTree(ui.host, id))]))
  assert.equal(allPills.length, 5, '使用中 + 优先 + 3 status pills')
  for (const pill of allPills) assertFixedPill(pill)
  // The same base class tokens are used by all four pill components.
  const variants = new Set(allPills.map(pill => {
    const span = renderIsolated(pill.type, pill.props)
    return span.props.className.split(' ')[1]
  }))
  deepEqual([...variants].sort(), [
    'qwh-pool-status-active', 'qwh-pool-status-available', 'qwh-pool-status-preferred',
  ])
  // Archived rows use the same fixed pill too (and its English label is short
  // enough for the 56px box; see the dictionary checks).
  buttonByText(ui.host, 'view.archived').props.onClick()
  const archivedPills = pillNodes([...walk(rowTree(ui.host, 'account-9f3c'))])
  assert.equal(archivedPills.length, 1)
  assert.equal(archivedPills[0].type.name, 'ArchivedPill')
  assertFixedPill(archivedPills[0])
  const archivedSpan = renderIsolated(archivedPills[0].type, archivedPills[0].props)
  assert.equal(archivedSpan.props.className, 'qwh-pool-status qwh-pool-status-archived')
  assert.equal(archivedSpan.children[1], 'account.archived')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: toast lifecycle (2000ms visible, 240ms fade, refresh-proof, timer cleanup)
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  const toast = assertToast(ui.host, 'form.saved', 'success')
  assert.equal(toast.type, 'div', 'the toast is a plain non-modal element')
  assert.doesNotMatch(toast.props.className, /qwh-pool-toast-leaving/)
  assert.equal([...walk(toast)].filter(node => node.type === 'button').length, 0,
    'the toast has no buttons')
  assert.equal(toast.props.onClick, undefined)
  // Exposed inside the page and rendered above the menu layer.
  assert.ok(classNodes(ui.host, 'qwh-pool-page')[0])
  assert.ok(nodesOf(ui.host).includes(toast), 'the toast lives inside the page tree')
  // Exactly the two lifecycle timers are pending.
  deepEqual(toastTimers(ui).map(([, timer]) => timer.ms).sort((a, b) => a - b), [2000, 2240])
  // A dashboard refresh before the deadline must not clear the toast.
  ui.calls[1].resolve(okResponse(basePayload()))
  await flush()
  assertToast(ui.host, 'form.saved', 'success')
  deepEqual(toastTimers(ui).map(([, timer]) => timer.ms).sort((a, b) => a - b), [2000, 2240])
  // At 2000ms it only goes through the opacity fade; it is still mounted.
  fireTimer(ui, 2000)
  const leaving = assertToast(ui.host, 'form.saved', 'success')
  assert.match(leaving.props.className, /qwh-pool-toast-leaving/)
  assert.equal(toastTimers(ui).length, 1, 'only the removal timer remains while fading')
  assert.equal(toastTimers(ui)[0][1].ms, 2240)
  // At 2240ms it is removed and no toast timer is left.
  fireTimer(ui, 2240)
  assert.equal(toastNodeOf(ui.host), undefined, 'the toast must be removed after the fade')
  assert.equal(toastTimers(ui).length, 0)
  // Nothing else was left behind by the toast.
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A newer toast replaces the old one, clears the old timers and restarts both
  // timers even when the message text is identical.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  const save = async balance => {
    openCalibrationEditor(ui.host, 'account-a')
    changeBalance(ui.host, 'account-a', balance)
    commitWithEnter(ui.host, 'account-a')
    await flush()
    const call = ui.calls[ui.calls.length - 1]
    call.resolve(okResponse(basePayload()))
    await flush()
  }
  await save('120')
  const firstToastTimers = toastTimers(ui).map(([id]) => id)
  assert.equal(firstToastTimers.length, 2)
  await save('130')
  assertToast(ui.host, 'form.saved', 'success')
  assert.equal(toastTimers(ui).length, 2, 'the replacement owns exactly one timer pair')
  for (const id of firstToastTimers) {
    assert.ok(!ui.timers.has(id), 'the previous toast timers must be cleared')
  }
  // The old timers cannot remove the replacement toast; only its own do.
  fireTimer(ui, 2000)
  assert.match(assertToast(ui.host, 'form.saved', 'success').props.className, /leaving/)
  fireTimer(ui, 2240)
  assert.equal(toastNodeOf(ui.host), undefined)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Unmounting with a live toast clears both lifecycle timers.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  clickMenuItem(ui.host, 'account-b', 'account.disable')
  ui.calls[1].resolve(errorResponse(500, 'CONFIG_WRITE_FAILED'))
  await flush()
  assertToast(ui.host, 'admin.configWriteFailed', 'error')
  assert.equal(toastTimers(ui).length, 2)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A failed local clear (storage write blocked) reports with the error toast
  // and keeps the stored calibration.
  const ui = createUiHarness({
    storedCalibrations: { 'account-a': { balance: 250, calibratedAt: '2026-11-19T08:00:00.000Z' } },
    failStorage: true,
  })
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  const menu = openRowMenu(ui.host, 'account-a').menu
  menuItemByText(menu, 'form.clear').props.onClick()
  await flush()
  assertToast(ui.host, 'form.storageError', 'error')
  assert.equal(ui.calls.length, 1, 'a failed local clear must not reload')
  assert.ok(ui.storage.get(core.STORAGE_KEY).includes('250'),
    'the existing calibration must be retained when the write fails')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A calibration save whose localStorage write fails is an operation result:
  // keep the editor open with the draft, clear the inline error and report the
  // failure with the error toast (only parse failures stay inline).
  const ui = createUiHarness({ failStorage: true })
  ui.calls[0].resolve(okResponse(basePayload()))
  await flush()
  openCalibrationEditor(ui.host, 'account-a')
  changeBalance(ui.host, 'account-a', '120')
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 1, 'a failed save must not reload the dashboard')
  const input = balanceInputOf(ui.host, 'account-a')
  assert.ok(input, 'the editor must stay open so the draft can be retried')
  assert.equal(input.props.value, '120', 'the typed draft must be preserved')
  assert.equal(input.props['aria-invalid'], undefined,
    'a save failure is not a field validation error')
  const inlineError = [...walk(rowTree(ui.host, 'account-a'))]
    .find(node => typeof node.props.className === 'string'
      && node.props.className.includes('qwh-pool-balance-error'))
  assert.equal(inlineError, undefined, 'no inline storage error may linger')
  assertToast(ui.host, 'form.storageError', 'error')
  assert.equal(storedCalibration(ui, 'account-a'), undefined)
  // A retry with the retained draft fails the same way and still does not GET.
  commitWithEnter(ui.host, 'account-a')
  assert.equal(ui.calls.length, 1, 'retrying a failed save must not add a read')
  assert.equal(balanceInputOf(ui.host, 'account-a').props.value, '120')
  assertToast(ui.host, 'form.storageError', 'error')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// Annual tokens heatmap: normalization compatibility/strict validation and the
// pure 53x7 grid model (docs/contracts/usage-heatmap.md v1)
// ---------------------------------------------------------------------------
const HEATMAP_DAY_MS = 86400000
function isoDateOf(time) {
  const date = new Date(time)
  const pad = value => String(value).padStart(2, '0')
  return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate())
}
// Independent reconstruction of the contract grid: the Sunday of endDate's week
// minus 52 whole weeks through the Saturday of endDate's week (371 cells).
function heatmapRangeOf(endDate) {
  const endTime = Date.parse(endDate + 'T00:00:00.000Z')
  const weekday = new Date(endTime).getUTCDay()
  const startTime = endTime - (52 * 7 + weekday) * HEATMAP_DAY_MS
  return {
    startDate: isoDateOf(startTime),
    endDate,
    gridEndDate: isoDateOf(startTime + 370 * HEATMAP_DAY_MS),
  }
}
function heatmapRow(date, accountId, tokens, requests) {
  return { date, accountId, tokens, requests }
}
// The cost extension is opt-in through the gateway capability flag; a row with
// costs is only legal when costSupported is true.
function heatmapCostRow(date, accountId, tokens, requests, costCny, unpricedRequests) {
  return { date, accountId, tokens, requests, costCny, unpricedRequests }
}
function heatmapFixture({ endDate = '2026-11-19', days = [], payload, costSupported } = {}) {
  const base = payload === undefined ? uiPayload() : payload
  const usageHeatmap = { timeZone: 'Asia/Shanghai', ...heatmapRangeOf(endDate), days }
  if (costSupported !== undefined) usageHeatmap.costSupported = costSupported
  return {
    ...base,
    usageHeatmap,
  }
}
function heatmapModelOf({ endDate = '2026-11-19', days = [], accountId, costSupported } = {}) {
  const data = core.normalizeDashboard(heatmapFixture({ endDate, days, costSupported }), {})
  return core.buildHeatmapModel(data.heatmap, data.accounts, accountId)
}
function heatmapCostModelOf({ endDate = '2026-11-19', days = [], accountId } = {}) {
  return heatmapModelOf({ endDate, days, accountId, costSupported: true })
}
function heatmapUiDays() {
  return [
    heatmapRow('2026-11-13', 'account-b', 1500, 4),
    heatmapRow('2026-11-14', 'account-a', 2000, 2),
    heatmapRow('2026-11-15', 'account-1a2b', 250, 0),
    heatmapRow('2026-11-15', 'account-a', 500, 3),
    heatmapRow('2026-11-16', 'account-9f3c', 700, 1),
    heatmapRow('2026-11-17', 'account-a', 300, 2),
    heatmapRow('2026-11-18', 'account-b', 0, 2),
    heatmapRow('2026-11-19', 'account-a', 900, 5),
  ]
}
function heatmapUiPayload() {
  return heatmapFixture({ endDate: '2026-11-19', days: heatmapUiDays() })
}
// A cost-capable gateway: the same accounts with daily money and one partially
// unpriced day; 2026-11-18/2026-11-19 remain real zero/known days.
function heatmapCostUiDays() {
  return [
    heatmapCostRow('2026-11-15', 'account-a', 500, 3, 1.25, 1),
    heatmapCostRow('2026-11-15', 'account-b', 0, 2, 0, 0),
    heatmapCostRow('2026-11-16', 'account-9f3c', 700, 1, 0.5, 0),
    heatmapCostRow('2026-11-19', 'account-a', 900, 5, 2, 0),
  ]
}
function heatmapCostUiPayload() {
  return heatmapFixture({
    endDate: '2026-11-19',
    days: heatmapCostUiDays(),
    costSupported: true,
  })
}
// A long account list (all + 15 accounts) for the popup scroll/cap regressions.
function heatmapManyAccountsPayload() {
  const base = basePayload()
  for (let index = 1; index <= 12; index++) {
    base.accounts.push(account({
      id: 'account-x' + index, name: '账号' + index, keySuffix: 'x' + index,
    }))
  }
  return heatmapFixture({ payload: base })
}
// Per-day per-model detail (contract v2): the gateway's single pricing pass
// produces the day totals and the bounded model list, so a valid fixture derives
// the day totals from its rows unless the test overrides them (to model records
// that could not be attributed to a retained model).
function heatmapModelRow(model, costCny, tokens, unpricedRequests = 0) {
  return { model, costCny, unpricedRequests, tokens }
}
function heatmapModelDay(date, accountId, models, overrides = {}) {
  return {
    date,
    accountId,
    models,
    tokens: overrides.tokens === undefined
      ? models.reduce((total, row) => total + row.tokens, 0) : overrides.tokens,
    requests: overrides.requests === undefined ? models.length : overrides.requests,
    costCny: overrides.costCny === undefined
      ? models.reduce((total, row) => total + row.costCny, 0) : overrides.costCny,
    unpricedRequests: overrides.unpricedRequests === undefined
      ? models.reduce((total, row) => total + row.unpricedRequests, 0) : overrides.unpricedRequests,
  }
}
function heatmapModelFixture(days, { endDate = '2026-11-19', payload } = {}) {
  const fixture = heatmapFixture({ endDate, days, payload, costSupported: true })
  fixture.usageHeatmap.modelBreakdownSupported = true
  return fixture
}
// UI fixture for the per-day model list: one fully attributed day (one model
// with an unpriced record), one day whose spend could not be attributed to a
// model at all, and one day with thirteen models (the twelve-model cap + other).
function heatmapModelUiThirteen() {
  return Array.from({ length: 13 }, (_, index) => heatmapModelRow(
    'model-' + String(index + 1).padStart(2, '0'), 13 - index, 1000 * (13 - index)))
}
// The same thirteen models with one unpriced record: the day itself is partially
// unpriced, so its tooltip grows the extra "includes unpriced usage" note line
// on top of the two-line-per-model list (32 rows / 575.5px before clamping,
// with 18px primary rows, 16px Token details and the shared section chrome).
function heatmapModelUiThirteenUnpriced() {
  const rows = heatmapModelUiThirteen()
  rows[rows.length - 1] = heatmapModelRow('model-13', 1, 1000, 1)
  return rows
}
function heatmapModelUiPayload() {
  return heatmapModelFixture([
    heatmapModelDay('2026-11-16', 'account-a', heatmapModelUiThirteenUnpriced(), { requests: 20 }),
    heatmapModelDay('2026-11-17', 'account-a', [heatmapModelRow('qwen-max', 2, 600),
      heatmapModelRow('qwen-plus', 1, 300, 1)]),
    heatmapModelDay('2026-11-18', 'account-a', [], { tokens: 40, requests: 2, costCny: 0.4 }),
    heatmapModelDay('2026-11-19', 'account-a', heatmapModelUiThirteen(), { requests: 20 }),
  ])
}
// Each model occupies two direct tooltip lines: name + spending amount first,
// then total tokens in its own block. Pairing the actual DOM nodes (rather than
// only checking their text) prevents Tokens from being squeezed back onto the
// spending line while keeping the assertions readable.
function heatmapTipModelRowTexts(tip) {
  const lines = (Array.isArray(tip.children) ? tip.children : [tip.children]).flat(3)
    .filter(node => node !== null && typeof node === 'object')
    .filter(node => typeof node.props.className === 'string'
      && node.props.className.split(' ').some(className => className === 'qwh-pool-heatmap-tip-model-row'
        || className === 'qwh-pool-spending-tip-detail'))
  assert.equal(lines.length % 2, 0, 'every model must have a spending line and a separate Tokens line')
  const rows = []
  for (let index = 0; index < lines.length; index += 2) {
    const spendingLine = lines[index]
    const tokensLine = lines[index + 1]
    assert.ok(spendingLine.props.className.split(' ').includes('qwh-pool-heatmap-tip-model-row'),
      'the first line contains the model name and spending amount')
    assert.ok(tokensLine.props.className.split(' ').includes('qwh-pool-spending-tip-detail'),
      'the second line contains only Tokens')
    const spendingText = (spendingLine.children || [])
      .filter(child => child !== null && typeof child === 'object')
      .map(child => textOf(child))
    assert.equal(spendingText.length, 2, 'Tokens must not be a third child of the spending line')
    rows.push([...spendingText, textOf(tokensLine)])
  }
  return rows
}
const HM = value => new Intl.NumberFormat().format(value)
// Heatmap tooltip model rows with their shared color swatch: name, CSS color and
// whether the color carries the future dark-theme border class (no current
// override needs it after kimi became mid-grey).
const heatmapTipModelSwatchesOf = host => {
  const tip = heatmapTipOf(host)
  assert.ok(tip, 'the heatmap tooltip must exist to read its model swatches')
  return [...walk(tip)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-heatmap-tip-model-row'))
    .map(row => {
      const nodes = [...walk(row)]
      const swatch = nodes.find(node => typeof node.props.className === 'string'
        && node.props.className.split(' ').includes('qwh-pool-spending-tip-model-swatch'))
      return {
        name: textOf(nodes.find(node => typeof node.props.className === 'string'
          && node.props.className.split(' ').includes('qwh-pool-heatmap-tip-model-text'))),
        color: swatch === undefined ? null : swatch.props.style.background,
        ink: swatch !== undefined && swatch.props.className.split(' ')
          .includes('qwh-pool-spending-tip-model-swatch-ink'),
      }
    })
}

{
  // The contract fixture dates: 2026-11-19 is a Thursday, so the grid starts on
  // Sunday 2025-11-16 and the future tail is 11-20/11-21.
  assert.equal(heatmapRangeOf('2026-11-19').startDate, '2025-11-16')
  assert.equal(heatmapRangeOf('2026-11-19').gridEndDate, '2026-11-21')
  // Old gateways predate the field: heatmap is null and the existing dashboard
  // summary is unchanged, so an old install keeps working after the upgrade.
  const legacy = core.normalizeDashboard(uiPayload(), {})
  assert.equal(legacy.heatmap, null)
  assert.equal(legacy.accounts.length, 5)
  deepEqual(core.summarize(legacy.accounts), {
    availableCount: 2,
    concurrency: 1,
    todayTokens: 1500,
    totalTokens: 3_000_000,
    estimatedBalanceCny: 896,
  })
  assert.equal(core.HEATMAP_TIME_ZONE, 'Asia/Shanghai')
  assert.equal(core.HEATMAP_WEEKS, 53)
  assert.equal(core.HEATMAP_DAYS, 371)
}
{
  // A legal field is normalized verbatim (dates, sorting and account lookups).
  const payload = heatmapFixture({
    days: [
      heatmapRow('2026-11-15', 'account-a', 1000, 12),
      heatmapRow('2026-11-15', 'account-b', 0, 3),
      heatmapRow('2026-11-19', 'account-9f3c', 250, 2),
    ],
  })
  const data = core.normalizeDashboard(payload, {})
  deepEqual(data.heatmap, { ...payload.usageHeatmap, costSupported: false, modelBreakdownSupported: false })
  assert.equal(data.heatmap.days.length, 3)
  assert.equal(data.heatmap.days[0].accountId, 'account-a')
}
{
  // New gateway capability: costSupported true requires costCny and
  // unpricedRequests on every row, and those values are preserved verbatim
  // (they are the gateway's own priced aggregate, not a client repricing).
  const payload = heatmapFixture({
    costSupported: true,
    days: [
      heatmapCostRow('2026-11-15', 'account-a', 1000, 12, 1.25, 1),
      heatmapCostRow('2026-11-15', 'account-b', 0, 3, 0, 0),
      heatmapCostRow('2026-11-19', 'account-9f3c', 250, 2, 0.5, 0),
    ],
  })
  const data = core.normalizeDashboard(payload, {})
  deepEqual(data.heatmap, { ...payload.usageHeatmap, modelBreakdownSupported: false })
  assert.equal(data.heatmap.costSupported, true)
  const all = core.buildHeatmapModel(data.heatmap, data.accounts, 'all')
  assert.equal(all.costSupported, true)
  const allDay = all.cells.find(cell => cell.date === '2026-11-15')
  assert.equal(allDay.tokens, 1000, 'zero-token rows still aggregate tokens')
  assert.equal(allDay.costCny, 1.25)
  assert.equal(allDay.unpricedRequests, 1)
  deepEqual(all.totals, {
    tokens: 1250, requests: 17, costCny: 1.75, unpricedRequests: 1, costKnown: false,
  })
  // Single-account scopes only sum their own rows; archived history keeps its
  // own money and never borrows another account's cost.
  const accountA = core.buildHeatmapModel(data.heatmap, data.accounts, 'account-a')
  deepEqual(accountA.totals, {
    tokens: 1000, requests: 12, costCny: 1.25, unpricedRequests: 1, costKnown: false,
  })
  assert.equal(accountA.cells.find(cell => cell.date === '2026-11-19').costCny, 0)
  const archived = core.buildHeatmapModel(data.heatmap, data.accounts, 'account-9f3c')
  deepEqual(archived.totals, {
    tokens: 250, requests: 2, costCny: 0.5, unpricedRequests: 0, costKnown: true,
  })
  // A zero-usage day under a cost-capable gateway still has a real 0 cost; a
  // future cell never carries cost and is excluded from the totals.
  const zeroDay = all.cells.find(cell => cell.date === '2026-11-13')
  assert.equal(zeroDay.tokens, 0)
  assert.equal(zeroDay.requests, 0)
  assert.equal(zeroDay.costCny, 0)
  const future = all.cells.find(cell => cell.future)
  assert.equal(future.costCny, 0)
  assert.equal(future.unpricedRequests, 0)
  // Old gateway (no capability flag, no row cost fields): costs stay unsupported
  // and the model never fabricates money.
  const old = core.normalizeDashboard(heatmapFixture({ days: [] }), {})
  const oldModel = core.buildHeatmapModel(old.heatmap, old.accounts, 'all')
  assert.equal(oldModel.costSupported, false)
  assert.ok(oldModel.cells.every(cell => cell.costCny === 0 && cell.unpricedRequests === 0))
  deepEqual(oldModel.totals, {
    tokens: 0, requests: 0, costCny: 0, unpricedRequests: 0, costKnown: true,
  })
  // If an old/partial gateway sends row costs without advertising the flag,
  // they are ignored instead of being half-trusted.
  const unflagged = core.normalizeDashboard(heatmapFixture({
    days: [heatmapCostRow('2026-11-19', 'account-a', 10, 1, 9.5, 2)],
  }), {})
  assert.equal(unflagged.heatmap.costSupported, false)
  deepEqual(unflagged.heatmap.days, [{ date: '2026-11-19', accountId: 'account-a', tokens: 10, requests: 1 }])
}
{
  // Malformed cost payloads invalidate the dashboard instead of rendering a
  // partial/zero amount. The capability flag itself must be a boolean.
  const invalidCostPayloads = [
    ['costSupported string', () => { const p = heatmapFixture(); p.usageHeatmap.costSupported = 'true'; return p }],
    ['costSupported null', () => { const p = heatmapFixture(); p.usageHeatmap.costSupported = null; return p }],
    ['missing costCny', () => heatmapFixture({
      costSupported: true,
      days: [{ date: '2026-11-19', accountId: 'account-a', tokens: 1, requests: 1, unpricedRequests: 0 }],
    })],
    ['negative costCny', () => heatmapFixture({
      costSupported: true,
      days: [heatmapCostRow('2026-11-19', 'account-a', 1, 1, -0.01, 0)],
    })],
    ['NaN costCny', () => heatmapFixture({
      costSupported: true,
      days: [heatmapCostRow('2026-11-19', 'account-a', 1, 1, Number.NaN, 0)],
    })],
    ['string costCny', () => heatmapFixture({
      costSupported: true,
      days: [heatmapCostRow('2026-11-19', 'account-a', 1, 1, '1.5', 0)],
    })],
    ['missing unpricedRequests', () => heatmapFixture({
      costSupported: true,
      days: [{ date: '2026-11-19', accountId: 'account-a', tokens: 1, requests: 1, costCny: 1 }],
    })],
    ['negative unpricedRequests', () => heatmapFixture({
      costSupported: true,
      days: [heatmapCostRow('2026-11-19', 'account-a', 1, 1, 1, -1)],
    })],
    ['fractional unpricedRequests', () => heatmapFixture({
      costSupported: true,
      days: [heatmapCostRow('2026-11-19', 'account-a', 1, 1, 1, 0.5)],
    })],
  ]
  for (const [label, build] of invalidCostPayloads) {
    assert.throws(() => core.normalizeDashboard(build(), {}), core.DashboardDataError, label)
  }
}
{
  // Per-day per-model detail (`usageHeatmap.modelBreakdownSupported`): a
  // capability flag that is strictly validated, a row shape that keeps only
  // spending + total tokens, gateway ordering, and the invariant that the listed
  // models never claim more money or tokens than the day row recorded.
  const payload = heatmapModelFixture([
    heatmapModelDay('2026-11-15', 'account-b', [heatmapModelRow('model-b', 2, 600),
      heatmapModelRow('model-a', 0.5, 100, 1)], { requests: 3, costCny: 2.5 }),
    heatmapModelDay('2026-11-19', 'account-9f3c', [heatmapModelRow('model-a', 1, 100)]),
  ])
  const data = core.normalizeDashboard(payload, {})
  assert.equal(data.heatmap.modelBreakdownSupported, true)
  assert.equal(data.heatmap.costSupported, true)
  deepEqual(data.heatmap.days[0].models, [
    { model: 'model-b', costCny: 2, unpricedRequests: 0, tokens: 600 },
    { model: 'model-a', costCny: 0.5, unpricedRequests: 1, tokens: 100 },
  ])
  // The normalized day row keeps the same base fields plus the model array.
  deepEqual(Object.keys(data.heatmap.days[0]).sort(),
    ['accountId', 'costCny', 'date', 'models', 'requests', 'tokens', 'unpricedRequests'])
  // A day whose records could not be attributed keeps an empty list, which is
  // "no detail retained", never "this day spent nothing".
  const unattributed = core.normalizeDashboard(heatmapModelFixture([
    heatmapModelDay('2026-11-19', 'account-a', [], { tokens: 40, requests: 1, costCny: 0.4 }),
  ]), {})
  deepEqual(unattributed.heatmap.days[0].models, [])
  assert.equal(unattributed.heatmap.days[0].costCny, 0.4)

  const mutateModel = fn => {
    const bad = heatmapModelFixture([
      heatmapModelDay('2026-11-19', 'account-a', [heatmapModelRow('model-a', 1, 10)]),
    ])
    fn(bad.usageHeatmap)
    assert.throws(() => core.normalizeDashboard(bad, {}), core.DashboardDataError)
  }
  mutateModel(raw => { raw.modelBreakdownSupported = 'yes' })
  mutateModel(raw => { raw.modelBreakdownSupported = 1 })
  mutateModel(raw => { raw.days[0].models = null })
  mutateModel(raw => { raw.days[0].models = {} })
  mutateModel(raw => { raw.days[0].models[0] = { costCny: 1, tokens: 10 } })
  mutateModel(raw => { raw.days[0].models[0].model = '' })
  mutateModel(raw => { raw.days[0].models[0].model = 'x'.repeat(core.HEATMAP_MODEL_NAME_MAX + 1) })
  mutateModel(raw => { raw.days[0].models[0].costCny = -1 })
  mutateModel(raw => { raw.days[0].models[0].tokens = -1 })
  mutateModel(raw => { delete raw.days[0].models[0].tokens })
  mutateModel(raw => { raw.days[0].models[0].unpricedRequests = -1 })
  mutateModel(raw => { raw.days[0].tokens = 5 }) // listed tokens exceed the day
  mutateModel(raw => { raw.days[0].costCny = 0.5 }) // listed money exceeds the day
  mutateModel(raw => {
    raw.days[0].models = [heatmapModelRow('model-a', 1, 10), heatmapModelRow('model-a', 1, 10)]
    raw.days[0].tokens = 20
    raw.days[0].costCny = 2
  })
  mutateModel(raw => {
    raw.days[0].models = [heatmapModelRow('model-a', 0.5, 10), heatmapModelRow('model-b', 1, 10)]
  })
  mutateModel(raw => {
    raw.days[0].models = [heatmapModelRow('model-zero', 0, 10)]
  })
  mutateModel(raw => {
    raw.days[0].models = Array.from({ length: core.HEATMAP_MODEL_LIMIT + 1 },
      (_, index) => heatmapModelRow('model-' + index, 1, 1))
    raw.days[0].tokens = core.HEATMAP_MODEL_LIMIT + 1
    raw.days[0].costCny = core.HEATMAP_MODEL_LIMIT + 1
  })
  // A row without its model array is an intermediate gateway: the whole
  // payload's model capability is disabled instead of showing some days only.
  const partial = heatmapModelFixture([
    heatmapModelDay('2026-11-18', 'account-a', [heatmapModelRow('model-a', 1, 10)]),
    heatmapModelDay('2026-11-19', 'account-a', [heatmapModelRow('model-a', 1, 10)]),
  ])
  delete partial.usageHeatmap.days[0].models
  const downgraded = core.normalizeDashboard(partial, {})
  assert.equal(downgraded.heatmap.modelBreakdownSupported, false)
  assert.equal('models' in downgraded.heatmap.days[1], false,
    'a partial payload is not half-trusted')
  // Without the cost capability a model row's money is meaningless, so the
  // capability stays off even if the flag and arrays are present.
  const noCost = heatmapFixture({
    days: [{ ...heatmapModelDay('2026-11-19', 'account-a', [heatmapModelRow('model-a', 1, 10)]) }],
  })
  noCost.usageHeatmap.modelBreakdownSupported = true
  const noCostData = core.normalizeDashboard(noCost, {})
  assert.equal(noCostData.heatmap.costSupported, false)
  assert.equal(noCostData.heatmap.modelBreakdownSupported, false)
  assert.equal('models' in noCostData.heatmap.days[0], false)
}
{
  // Per-day model aggregation in the client model: accounts merge per calendar
  // day, the twelve-model cap keeps the largest known spend, and "other" is the
  // exact remainder of the day totals so listed rows + other never lose money or
  // tokens; single/archived scopes never borrow another account's rows.
  const models = Array.from({ length: core.HEATMAP_MODEL_TOP + 2 }, (_, index) => heatmapModelRow(
    'model-' + String(index).padStart(2, '0'),
    (core.HEATMAP_MODEL_TOP + 2 - index) * 1,
    100 + index,
  ))
  const days = [
    heatmapModelDay('2026-11-18', 'account-a', [heatmapModelRow('model-00', 1, 100)]),
    heatmapModelDay('2026-11-19', 'account-9f3c', [], { tokens: 30, requests: 1, costCny: 0.3 }),
    // model-b has a known price for part of its usage and one unpriced record:
    // it must keep its row (money + tokens + the unpriced count), never show 0.
    heatmapModelDay('2026-11-19', 'account-a', models.slice(0, core.HEATMAP_MODEL_TOP + 1),
      { requests: 13, tokens: 5000 }),
    heatmapModelDay('2026-11-19', 'account-b', [heatmapModelRow('model-b', 200, 60, 2),
      heatmapModelRow('model-00', 3, 700)]),
  ]
  const data = core.normalizeDashboard(heatmapModelFixture(days), {})
  const all = core.buildHeatmapModel(data.heatmap, data.accounts, 'all')
  assert.equal(all.modelBreakdownSupported, true)
  const day = all.cells.find(cell => cell.date === '2026-11-19')
  assert.equal(day.models.length, core.HEATMAP_MODEL_TOP, 'twelve models plus other')
  // model-b has the largest known spend of the day and leads the list. Without a
  // spending payload there is no shared slot map, so the row carries the
  // deterministic name-based color index.
  deepEqual(day.models[0], {
    model: 'model-b',
    costCny: 200,
    unpricedRequests: 2,
    tokens: 60,
    colorIndex: core.spendingModelColorIndex('model-b'),
  })
  // model-00 appears in two accounts of the same day and is one merged row
  // (14 in one account + 3 in the other), with both accounts' tokens.
  deepEqual(day.models[1], {
    model: 'model-00',
    costCny: 17,
    unpricedRequests: 0,
    tokens: 800,
    colorIndex: core.spendingModelColorIndex('model-00'),
  })
  const listedCost = day.models.reduce((total, row) => total + row.costCny, 0)
  const listedTokens = day.models.reduce((total, row) => total + row.tokens, 0)
  assert.equal(day.otherCostCny, Math.max(0, day.costCny - listedCost),
    'other is the exact remainder of the day cost')
  assert.equal(day.otherTokens, Math.max(0, day.tokens - listedTokens),
    'other is the exact remainder of the day tokens')
  assert.ok(day.otherCostCny > 0 && day.otherTokens > 0,
    'the capped models leave a real remainder instead of dropping it')
  assert.ok(Math.abs(listedCost + day.otherCostCny - day.costCny) < 1e-9,
    'listed model money plus other adds back up to the day spend')
  assert.equal(listedTokens + day.otherTokens, day.tokens)
  assert.equal(day.otherModelCount, 2,
    'the two capped models are counted as other; the unattributed account row has no model name')
  assert.equal(day.otherUnpricedRequests, 0,
    'the unpriced record belongs to a listed model, so other has no unpriced remainder')
  // Every completed day that has no data at all carries zeroed model fields.
  const empty = all.cells.find(cell => cell.date === '2026-11-10')
  deepEqual(empty.models, [])
  assert.equal(empty.otherCostCny, 0)
  assert.equal(empty.otherTokens, 0)
  // Future cells never carry a model list.
  const future = all.cells.find(cell => cell.future)
  assert.equal('models' in future, false)
  // Single-account scopes only aggregate their own rows.
  const accountA = core.buildHeatmapModel(data.heatmap, data.accounts, 'account-a')
  const accountADay = accountA.cells.find(cell => cell.date === '2026-11-19')
  assert.equal(accountADay.models.find(row => row.model === 'model-00').costCny,
    models[0].costCny, 'a single account never borrows another account model money')
  assert.equal(accountADay.models.some(row => row.model === 'model-b'), false)
  const archived = core.buildHeatmapModel(data.heatmap, data.accounts, 'account-9f3c')
  const archivedDay = archived.cells.find(cell => cell.date === '2026-11-19')
  deepEqual(archivedDay.models, [])
  assert.equal(archivedDay.otherCostCny, 0.3)
  assert.equal(archivedDay.otherTokens, 30)
  // Without the capability the cells keep the exact old shape.
  const legacy = core.normalizeDashboard(heatmapFixture({ costSupported: true, days: heatmapCostUiDays() }), {})
  const legacyAll = core.buildHeatmapModel(legacy.heatmap, legacy.accounts, 'all')
  assert.equal(legacyAll.modelBreakdownSupported, false)
  assert.ok(legacyAll.cells.every(cell => !('models' in cell) && !('otherCostCny' in cell)))
}
{
  // Any malformed field rejects the whole dashboard as invalid data instead of
  // being rendered as zero usage. Missing (`undefined`) is the only exception.
  const invalidPayloads = [
    ['usageHeatmap null', () => ({ ...uiPayload(), usageHeatmap: null })],
    ['wrong time zone', () => { const p = heatmapFixture(); p.usageHeatmap.timeZone = 'UTC'; return p }],
    ['missing time zone', () => { const p = heatmapFixture(); delete p.usageHeatmap.timeZone; return p }],
    ['bad start date syntax', () => { const p = heatmapFixture(); p.usageHeatmap.startDate = '2025-11-16T00:00:00'; return p }],
    ['impossible start date', () => { const p = heatmapFixture(); p.usageHeatmap.startDate = '2025-02-30'; return p }],
    ['start date not Sunday', () => { const p = heatmapFixture(); p.usageHeatmap.startDate = '2025-11-17'; return p }],
    ['grid too long', () => { const p = heatmapFixture(); p.usageHeatmap.gridEndDate = '2026-11-22'; return p }],
    ['end after grid', () => { const p = heatmapFixture(); p.usageHeatmap.endDate = '2026-11-22'; return p }],
    ['end before final week', () => { const p = heatmapFixture(); p.usageHeatmap.endDate = '2025-11-20'; return p }],
    ['days not array', () => { const p = heatmapFixture(); p.usageHeatmap.days = {}; return p }],
    ['day not object', () => { const p = heatmapFixture(); p.usageHeatmap.days = ['x']; return p }],
    ['day missing date', () => heatmapFixture({ days: [{ accountId: 'account-a', tokens: 1, requests: 1 }] })],
    ['day malformed date', () => heatmapFixture({ days: [heatmapRow('2026.11.19', 'account-a', 1, 1)] })],
    ['day in the future', () => heatmapFixture({ days: [heatmapRow('2026-11-20', 'account-a', 1, 1)] })],
    ['day before start', () => heatmapFixture({ days: [heatmapRow('2025-11-15', 'account-a', 1, 1)] })],
    ['unknown account id', () => heatmapFixture({ days: [heatmapRow('2026-11-19', 'unknown-account', 1, 1)] })],
    ['invalid account id', () => heatmapFixture({ days: [heatmapRow('2026-11-19', 'Bad_ID', 1, 1)] })],
    ['negative tokens', () => heatmapFixture({ days: [heatmapRow('2026-11-19', 'account-a', -1, 1)] })],
    ['fractional tokens', () => heatmapFixture({ days: [heatmapRow('2026-11-19', 'account-a', 1.5, 1)] })],
    ['string tokens', () => heatmapFixture({ days: [heatmapRow('2026-11-19', 'account-a', '1', 1)] })],
    ['unsafe tokens', () => heatmapFixture({
      days: [heatmapRow('2026-11-19', 'account-a', Number.MAX_SAFE_INTEGER + 2, 1)],
    })],
    ['negative requests', () => heatmapFixture({ days: [heatmapRow('2026-11-19', 'account-a', 1, -1)] })],
    ['missing requests', () => heatmapFixture({
      days: [{ date: '2026-11-19', accountId: 'account-a', tokens: 1 }],
    })],
    ['duplicate row', () => heatmapFixture({
      days: [heatmapRow('2026-11-19', 'account-a', 1, 1), heatmapRow('2026-11-19', 'account-a', 2, 2)],
    })],
    ['unsorted dates', () => heatmapFixture({
      days: [heatmapRow('2026-11-19', 'account-a', 1, 1), heatmapRow('2026-11-18', 'account-a', 2, 2)],
    })],
    ['unsorted accounts', () => heatmapFixture({
      days: [heatmapRow('2026-11-19', 'account-b', 2, 2), heatmapRow('2026-11-19', 'account-a', 1, 1)],
    })],
  ]
  for (const [label, build] of invalidPayloads) {
    assert.throws(() => core.normalizeDashboard(build(), {}), core.DashboardDataError, label)
  }
}
{
  // 53 weeks x 7 days, Sunday first, contiguous UTC date keys.
  const model = heatmapModelOf()
  assert.equal(model.cells.length, 371)
  assert.equal(model.weeks.length, 53)
  assert.ok(model.weeks.every(week => week.length === 7))
  assert.equal(model.cells[0].date, '2025-11-16')
  assert.equal(model.cells[0].weekday, 0)
  assert.equal(model.cells[0].future, false)
  assert.equal(model.cells[370].date, '2026-11-21')
  assert.equal(model.cells[370].weekday, 6)
  assert.equal(model.cells.filter(cell => cell.weekday === 0).length, 53)
  for (let index = 1; index < model.cells.length; index++) {
    assert.equal(model.cells[index].date, core.addIsoDays(model.cells[index - 1].date, 1))
    assert.equal(model.cells[index].index, index)
    assert.equal(model.cells[index].weekIndex, Math.floor(index / 7))
    assert.equal(model.cells[index].weekday, index % 7)
  }
  assert.equal(model.startDate, '2025-11-16')
  assert.equal(model.endDate, '2026-11-19')
  assert.equal(model.gridEndDate, '2026-11-21')
  assert.equal(model.focusDate, '2026-11-19')
  deepEqual(model.weekdayRows.map(row => row.labelKey), [
    null, 'heatmap.weekday.mon', null, 'heatmap.weekday.wed', null, 'heatmap.weekday.fri', null,
  ])
  // Month bands cover all 53 columns without gaps; only 10px labels are drawn
  // inside each band (CSS clips overflow so labels can never overlap).
  assert.ok(model.monthSegments.length >= 12)
  let nextWeek = 0
  for (const segment of model.monthSegments) {
    assert.equal(segment.weekIndex, nextWeek)
    assert.ok(segment.span >= 1)
    assert.ok(segment.month >= 1 && segment.month <= 12)
    nextWeek += segment.span
  }
  assert.equal(nextWeek, 53)
  // No usage rows: empty grid with zero totals, never a fabricated level.
  assert.equal(model.totals.tokens, 0)
  assert.equal(model.totals.requests, 0)
  assert.equal(model.maxTokens, 0)
  assert.ok(model.cells.every(cell => cell.level === 0))
}
{
  // Future cells keep the grid shape but are never counted or colored; the
  // Saturday boundary case has no future tail at all.
  const model = heatmapModelOf({ endDate: '2026-11-15' })
  assert.equal(model.endDate, '2026-11-15')
  assert.equal(model.gridEndDate, '2026-11-21')
  const future = model.cells.filter(cell => cell.future)
  deepEqual(future.map(cell => cell.date), [
    '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21',
  ])
  assert.ok(future.every(cell => cell.tokens === 0 && cell.requests === 0 && cell.level === 0))
  assert.equal(model.focusDate, '2026-11-15')
  assert.equal(model.cells.filter(cell => !cell.future).length, 365)
  const saturday = heatmapModelOf({ endDate: '2026-11-21' })
  assert.equal(saturday.cells.filter(cell => cell.future).length, 0)
  assert.equal(saturday.focusDate, '2026-11-21')
  assert.equal(saturday.gridEndDate, '2026-11-21')
}
{
  // Leap day (2028-02-29) is a real UTC date and lands inside February's band.
  assert.notEqual(core.parseIsoDateKey('2028-02-29'), null)
  assert.equal(core.parseIsoDateKey('2027-02-29'), null)
  assert.equal(core.parseIsoDateKey('2026-02-30'), null)
  assert.equal(core.addIsoDays('2028-02-28', 1), '2028-02-29')
  assert.equal(core.addIsoDays('2028-02-29', 1), '2028-03-01')
  const model = heatmapModelOf({
    endDate: '2028-03-01',
    days: [heatmapRow('2028-02-29', 'account-a', 42, 1)],
  })
  const leap = model.cells.find(cell => cell.date === '2028-02-29')
  assert.ok(leap, 'the leap day must be a grid cell')
  assert.equal(leap.tokens, 42)
  assert.equal(leap.requests, 1)
  const leapIndex = model.cells.findIndex(cell => cell.date === '2028-02-29')
  const leapWeek = Math.floor(leapIndex / 7)
  assert.ok(model.monthSegments.some(segment => leapWeek >= segment.weekIndex
    && leapWeek < segment.weekIndex + segment.span), 'the leap week belongs to one month band')
  assert.equal(model.monthSegments.reduce((total, segment) => total + segment.span, 0), 53)
}
{
  // All-account totals aggregate each date once; single and archived accounts
  // keep their own history and recompute the quarter bands from their maximum.
  const days = [
    heatmapRow('2026-11-15', 'account-a', 1000, 2),
    heatmapRow('2026-11-15', 'account-b', 0, 3),
    heatmapRow('2026-11-16', 'account-a', 250, 0),
    heatmapRow('2026-11-17', 'account-1a2b', 500, 5),
    heatmapRow('2026-11-18', 'account-9f3c', 750, 1),
  ]
  const all = heatmapModelOf({ days })
  assert.equal(all.selectedAccountId, 'all')
  deepEqual(all.totals, { tokens: 2500, requests: 11, costCny: 0, unpricedRequests: 0, costKnown: true })
  const dateCell = date => all.cells.find(cell => cell.date === date)
  assert.equal(dateCell('2026-11-15').tokens, 1000)
  assert.equal(dateCell('2026-11-15').requests, 5)
  assert.equal(all.maxTokens, 1000)
  assert.equal(dateCell('2026-11-15').level, 4)
  assert.equal(dateCell('2026-11-16').level, 1) // exactly 25%
  assert.equal(dateCell('2026-11-17').level, 2) // exactly 50%
  assert.equal(dateCell('2026-11-18').level, 3) // exactly 75%
  const accountA = heatmapModelOf({ days, accountId: 'account-a' })
  assert.equal(accountA.selectedAccountId, 'account-a')
  deepEqual(accountA.totals, { tokens: 1250, requests: 2, costCny: 0, unpricedRequests: 0, costKnown: true })
  const archived = heatmapModelOf({ days, accountId: 'account-9f3c' })
  assert.equal(archived.selectedAccountId, 'account-9f3c')
  deepEqual(archived.totals, { tokens: 750, requests: 1, costCny: 0, unpricedRequests: 0, costKnown: true })
  assert.equal(archived.maxTokens, 750)
  assert.equal(archived.cells.find(cell => cell.date === '2026-11-18').level, 4)
  assert.notEqual(accountA.maxTokens, archived.maxTokens, 'switching accounts recomputes the bands')
  // A missing selection falls back to the all-account total.
  const unknown = heatmapModelOf({ days, accountId: 'not-an-account' })
  assert.equal(unknown.selectedAccountId, 'all')
  deepEqual(unknown.totals, { tokens: 2500, requests: 11, costCny: 0, unpricedRequests: 0, costKnown: true })
  // Zero-token days with requests survive and never get a level color.
  const accountB = heatmapModelOf({ days, accountId: 'account-b' })
  deepEqual(accountB.totals, { tokens: 0, requests: 3, costCny: 0, unpricedRequests: 0, costKnown: true })
  assert.equal(accountB.cells.find(cell => cell.date === '2026-11-15').tokens, 0)
  assert.equal(accountB.cells.find(cell => cell.date === '2026-11-15').requests, 3)
  assert.equal(accountB.maxTokens, 0)
  assert.ok(accountB.cells.every(cell => cell.level === 0))
}
{
  // Exact 25/50/75% boundaries and a zero maximum.
  const days = [
    heatmapRow('2026-11-13', 'account-a', 751, 0),
    heatmapRow('2026-11-14', 'account-a', 251, 0),
    heatmapRow('2026-11-15', 'account-a', 1, 0),
    heatmapRow('2026-11-15', 'account-b', 0, 4),
    heatmapRow('2026-11-16', 'account-a', 100, 0),
    heatmapRow('2026-11-17', 'account-a', 250, 0),
    heatmapRow('2026-11-18', 'account-a', 500, 0),
    heatmapRow('2026-11-19', 'account-a', 1000, 0),
  ]
  const model = heatmapModelOf({ days })
  const levelOf = date => model.cells.find(cell => cell.date === date).level
  assert.equal(model.maxTokens, 1000)
  assert.equal(levelOf('2026-11-13'), 4)
  assert.equal(levelOf('2026-11-14'), 2)
  assert.equal(levelOf('2026-11-15'), 1)
  assert.equal(levelOf('2026-11-16'), 1)
  assert.equal(levelOf('2026-11-17'), 1)
  assert.equal(levelOf('2026-11-18'), 2)
  assert.equal(levelOf('2026-11-19'), 4)
  assert.equal(core.heatmapLevel(0, 1000), 0)
  assert.equal(core.heatmapLevel(1, 0), 0)
  assert.equal(core.heatmapLevel(250, 1000), 1)
  assert.equal(core.heatmapLevel(251, 1000), 2)
  assert.equal(core.heatmapLevel(500, 1000), 2)
  assert.equal(core.heatmapLevel(501, 1000), 3)
  assert.equal(core.heatmapLevel(750, 1000), 3)
  assert.equal(core.heatmapLevel(751, 1000), 4)
  assert.equal(core.heatmapLevel(1000, 1000), 4)
  const accountB = heatmapModelOf({ days, accountId: 'account-b' })
  assert.equal(accountB.maxTokens, 0)
  assert.ok(accountB.cells.every(cell => cell.level === 0))
}
assert.equal(core.buildHeatmapModel(null, [], 'all'), null)
assert.equal(core.buildHeatmapModel(undefined, [], 'all'), null)

// ---------------------------------------------------------------------------
// UI: annual heatmap card layout, selector, 371 cells, tooltip and legends
// ---------------------------------------------------------------------------
const heatmapCardOf = host => classNodes(host, 'qwh-pool-heatmap')[0]
// The account scope control is a real button (select-only combobox) plus a
// custom fixed listbox; there is no native <select>/<option> to test.
const heatmapSelectButtonOf = host => nodesOf(host).find(node => node.type === 'button'
  && typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-heatmap-select'))
const heatmapPickerOf = host => nodesOf(host).find(node => node.props.role === 'listbox'
  && typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-heatmap-picker'))
const heatmapPickerOptionsOf = host => {
  const picker = heatmapPickerOf(host)
  return picker === undefined ? [] : [...walk(picker)].filter(node => node.props.role === 'option')
}
const heatmapPickerSelectedOptionOf = host => heatmapPickerOptionsOf(host)
  .find(node => node.props['aria-selected'] === true)
const heatmapPickerActiveOptionOf = host => heatmapPickerOptionsOf(host)
  .find(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-heatmap-picker-option-active'))
const heatmapPickerRectOf = host => {
  const picker = heatmapPickerOf(host)
  assert.ok(picker, 'the account picker popup must be open')
  const px = value => Number(String(value).replace('px', ''))
  return {
    left: px(picker.props.style.left),
    top: px(picker.props.style.top),
    width: px(picker.props.style.width),
    maxHeight: px(picker.props.style.maxHeight),
  }
}
// The mini harness never runs real DOM refs, so the trigger's DOM node is
// attached by hand: getBoundingClientRect() drives the fixed popup geometry and
// focus() proves focus returns to the trigger after a choice or Escape.
const attachHeatmapSelectDom = (host, rect) => {
  const button = heatmapSelectButtonOf(host)
  assert.ok(button, 'the heatmap account trigger must exist')
  assert.equal(typeof button.props.ref, 'function', 'the trigger must expose a DOM ref')
  const node = {
    focused: 0,
    getBoundingClientRect: () => rect,
    focus() { node.focused += 1 },
  }
  button.props.ref(node)
  return node
}
// Trigger rect used by the picker geometry tests. Width 168 keeps the popup at
// its 208px minimum; right edge 968 puts it well inside the 1280px viewport.
const SELECT_RECT = { left: 800, top: 120, right: 968, bottom: 152, width: 168, height: 32 }
const openHeatmapPickerByClick = (host, rect = SELECT_RECT) => {
  const node = attachHeatmapSelectDom(host, rect)
  heatmapSelectButtonOf(host).props.onClick({})
  const picker = heatmapPickerOf(host)
  assert.ok(picker, 'clicking the trigger must open the custom listbox')
  return { picker, node }
}
// Attach fake DOM option nodes so the scroll-into-view effect has real nodes to
// act on (the mini harness never runs refs by itself). Every option exposes its
// ref and the recorded scrollIntoView calls prove the active row stays visible.
const attachHeatmapPickerOptionDoms = (host, options = {}) => {
  const picker = heatmapPickerOf(host)
  assert.ok(picker, 'the account picker popup must be open')
  const calls = []
  for (const option of [...walk(picker)].filter(node => node.props.role === 'option')) {
    assert.equal(typeof option.props.ref, 'function', 'every option must expose a DOM ref')
    let node
    if (options.missingScroll === true) node = {}
    else if (options.throwing === true) {
      node = { scrollIntoView() { throw new Error('detached option') } }
    } else {
      node = {
        scrollIntoView(scrollOptions) {
          calls.push({ id: option.props.id, scrollOptions })
        },
      }
    }
    option.props.ref(node)
  }
  return calls
}
const pickHeatmapAccount = (host, id, rect = SELECT_RECT) => {
  if (heatmapPickerOf(host) === undefined) openHeatmapPickerByClick(host, rect)
  const option = heatmapPickerOptionsOf(host)
    .find(node => node.props.id === 'qwh-heatmap-account-listbox-option-' + id)
  assert.ok(option, 'the account option must exist: ' + id)
  option.props.onClick()
  assert.equal(heatmapPickerOf(host), undefined, 'choosing an option must close the picker')
  return option
}
// Press a key on the trigger exactly like the browser would, returning whether
// the control consumed (prevented and stopped) the key.
const heatmapSelectPress = (host, key, options = {}) => {
  const button = heatmapSelectButtonOf(host)
  assert.ok(button, 'the heatmap account trigger must exist')
  const event = {
    key,
    prevented: false,
    stopped: false,
    currentTarget: options.currentTarget,
    preventDefault() { event.prevented = true },
    stopPropagation() { event.stopped = true },
  }
  button.props.onKeyDown(event)
  return event
}
const heatmapGridOf = host => classNodes(host, 'qwh-pool-heatmap-grid')[0]
const heatmapCellsOf = host => {
  const grid = heatmapGridOf(host)
  assert.ok(grid, 'the heatmap grid must exist')
  return [...walk(grid)].filter(node => node.type === 'time'
    && typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-heatmap-cell'))
}
// The card head is title + selector only: neither the old fixed day detail row
// nor an annual-total summary line may sit above the grid.
const assertNoHeatmapDetailLine = host => {
  for (const className of ['qwh-pool-heatmap-detail', 'qwh-pool-heatmap-summary']) {
    assert.equal(classNodes(host, className).length, 0, className + ' must not exist')
  }
}
const heatmapTipOf = host => nodesOf(host).find(node => node.props.role === 'tooltip')
const heatmapTipTextOf = host => {
  const tip = heatmapTipOf(host)
  return tip === undefined ? '' : textOf(tip)
}
// Unified detail order for every usage surface: date/period title, then cost,
// tokens, API request count. The heatmap's unpriced note is a placeholder in
// the sequence so it can be asserted to sit directly under the amount.
const tipRowSequenceOf = (tip, rowClass, noteClass) => {
  const children = (Array.isArray(tip.children) ? tip.children : [tip.children]).flat(3)
  return children.filter(node => node !== null && typeof node === 'object').map(node => {
    const props = node.props === undefined || node.props === null ? {} : node.props
    const classes = typeof props.className === 'string' ? props.className.split(' ') : []
    if (classes.includes(rowClass)) {
      const label = (node.children || []).find(child => child !== null && typeof child === 'object')
      return label === undefined ? null : textOf(label)
    }
    if (noteClass !== undefined && classes.includes(noteClass)) return 'note'
    return null
  }).filter(entry => entry !== null)
}
const heatmapTipOrderOf = host => {
  const tip = classNodes(host, 'qwh-pool-heatmap-tip')[0]
  assert.ok(tip, 'the day tooltip must exist to read its row order')
  return tipRowSequenceOf(tip, 'qwh-pool-heatmap-tip-row', 'qwh-pool-heatmap-tip-note')
}
const spendingTipOrderOf = host => {
  const tip = classNodes(host, 'qwh-pool-spending-tip')[0]
  assert.ok(tip, 'the spending tooltip must exist to read its row order')
  return tipRowSequenceOf(tip, 'qwh-pool-spending-tip-row')
}
// The aria-label of both charts must announce the same field order; a
// sequential indexOf keeps the title out of the comparison and fails on any
// reordering or missing field.
const assertFieldOrder = (text, parts, label) => {
  let cursor = -1
  for (const part of parts) {
    const index = text.indexOf(part, cursor + 1)
    assert.ok(index > cursor, label + ': "' + part + '" must follow the previous field in "' + text + '"')
    cursor = index
  }
}
const heatmapTipPointOf = tip => ({
  x: Number(String(tip.props.style.left).replace('px', '')),
  y: Number(String(tip.props.style.top).replace('px', '')),
})
// Simulate the real DOM ref of the tooltip: the component writes same-day
// pointer positions straight to node.style, so the fake node is the only place
// that records them without a re-render.
const attachHeatmapTipDom = host => {
  const tip = heatmapTipOf(host)
  assert.ok(tip, 'the tooltip must exist to attach its DOM ref')
  assert.equal(typeof tip.props.ref, 'function', 'the tooltip must expose a DOM ref')
  const node = { style: {} }
  tip.props.ref(node)
  return { tip, node }
}
// Tooltip geometry mirrored from the plugin's HEATMAP_TIP_* constants and the
// shared spending section/detail CSS. Ordinary rows are 18px, model Token
// details are 16px, and the section adds 4px margin + 0.5px border + 4px
// padding. The border-box adds 16px padding + 1px border. The model variant is
// wider (256px) and capped against the viewport.
const TIP_WIDTH = 200
const TIP_HEIGHT = 71
const TIP_FUTURE_HEIGHT = 53
const TIP_COST_HEIGHT = 89
const TIP_COST_UNPRICED_HEIGHT = 107
const TIP_MODELS_WIDTH = 256
const TIP_MODELS_MAX_HEIGHT = 400
const TIP_LINE_HEIGHT = 18
const TIP_DETAIL_LINE_HEIGHT = 16
const TIP_SECTION_EXTRA_HEIGHT = 8.5
const TIP_CHROME = 17
const TIP_EDGE = 8
const TIP_OFFSET = 14
const TIP_FOCUS_GAP = 8
const VIEWPORT_WIDTH = 1280
const VIEWPORT_HEIGHT = 800
const tipLinesOf = tip => (Array.isArray(tip.children) ? tip.children : [tip.children])
  .flat(3)
  .filter(node => node !== null && node !== undefined && typeof node === 'object')
// The plugin computes the same number from the same row model; the test derives
// it from what is actually painted, so a missing/extra line cannot pass.
const tipGeometryOf = (tip, viewportHeight = VIEWPORT_HEIGHT) => {
  const className = tip.props.className
  const models = className.includes('qwh-pool-heatmap-tip-models')
  const natural = tipLinesOf(tip).reduce((height, node) => {
    const classes = typeof node.props.className === 'string' ? node.props.className.split(' ') : []
    if (classes.includes('qwh-pool-spending-tip-detail')) return height + TIP_DETAIL_LINE_HEIGHT
    if (classes.includes('qwh-pool-spending-tip-section')) {
      return height + TIP_LINE_HEIGHT + TIP_SECTION_EXTRA_HEIGHT
    }
    return height + TIP_LINE_HEIGHT
  }, TIP_CHROME)
  const height = models
    ? Math.min(natural, Math.min(TIP_MODELS_MAX_HEIGHT, viewportHeight - TIP_EDGE * 2))
    : natural
  return { width: models ? TIP_MODELS_WIDTH : TIP_WIDTH, height, natural, models }
}
const assertTipInsideViewport = (host, label, viewportHeight = VIEWPORT_HEIGHT) => {
  const tip = heatmapTipOf(host)
  assert.ok(tip, 'the day tooltip must be visible: ' + label)
  const point = heatmapTipPointOf(tip)
  const { width, height } = tipGeometryOf(tip, viewportHeight)
  assert.ok(point.x >= TIP_EDGE && point.y >= TIP_EDGE, label + ': tooltip must not leave the top/left edge')
  assert.ok(point.x + width <= VIEWPORT_WIDTH - TIP_EDGE + 0.001,
    label + ': tooltip must not overflow the right edge')
  assert.ok(point.y + height <= viewportHeight - TIP_EDGE + 0.001,
    label + ': tooltip must not overflow the bottom edge')
  return tip
}
const heatmapCellByDate = (host, date) => {
  const cell = heatmapCellsOf(host).find(node => node.props.dateTime === date)
  assert.ok(cell, 'heatmap cell must exist: ' + date)
  return cell
}
const heatmapHover = (host, date, clientX, clientY) => {
  heatmapCellByDate(host, date).props.onMouseEnter({ clientX, clientY })
}
const heatmapMove = (host, date, clientX, clientY) => {
  heatmapCellByDate(host, date).props.onMouseMove({ clientX, clientY })
}
const heatmapFocus = (host, date, rect, focusVisible) => {
  const target = { getBoundingClientRect: () => rect }
  // No matches() means the mock cannot tell: the component falls back to
  // treating the focus as keyboard focus (accessibility fallback).
  if (focusVisible !== undefined) target.matches = () => focusVisible
  heatmapCellByDate(host, date).props.onFocus({ currentTarget: target })
}
const heatmapActiveCellOf = host => heatmapCellsOf(host).find(node => node.props.tabIndex === 0)
const heatmapPress = (host, key) => {
  const cell = heatmapActiveCellOf(host)
  assert.ok(cell, 'a roving tab stop must exist')
  let prevented = false
  cell.props.onKeyDown({ key, preventDefault() { prevented = true } })
  assert.equal(prevented, true, 'heatmap navigation must consume the key: ' + key)
  return cell
}
// ---------------------------------------------------------------------------
// UI: starting a pointer drag dismisses every overlay that competed for input
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapFixture({
    days: [heatmapRow('2026-11-19', 'account-a', 1200, 3)],
  })))
  await flush()
  installRowLayout(ui)
  // Day tooltip open → drag start closes it.
  heatmapHover(ui.host, '2026-11-19', 300, 220)
  assert.ok(heatmapTipOf(ui.host), 'the day tooltip must be open before dragging')
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  assert.equal(heatmapTipOf(ui.host), undefined, 'drag start closes the day tooltip')
  ui.documentEvents.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assert.equal(ui.floatNode(), null)
  // Annual account listbox open → drag start closes it.
  openHeatmapPickerByClick(ui.host)
  assert.ok(heatmapPickerOf(ui.host), 'the listbox must be open before dragging')
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  assert.equal(heatmapPickerOf(ui.host), undefined, 'drag start closes the listbox')
  ui.documentEvents.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  // Account context menu open → drag start closes it.
  openRowMenu(ui.host, 'account-a')
  assert.ok(menuNodeOf(ui.host), 'the menu must be open before dragging')
  beginPointerDrag(ui, 'account-a')
  movePointerDrag(ui, 32, 130)
  assert.equal(menuNodeOf(ui.host), undefined, 'drag start closes the account menu')
  ui.documentEvents.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
const heatmapCssText = () => {
  const start = composedArtifact.indexOf('/* Annual usage heatmap')
  const end = composedArtifact.indexOf('/* end annual usage heatmap */')
  assert.ok(start >= 0 && end > start, 'the heatmap CSS must be auditable in one marked block')
  return composedArtifact.slice(start, end)
}

{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  // The card sits between the summary grid and the toolbar.
  const content = classNodes(ui.host, 'qwh-pool-content')[0]
  const childIndex = className => content.children.findIndex(child => child !== null
    && child !== undefined && typeof child === 'object'
    && typeof child.props.className === 'string'
    && child.props.className.split(' ').includes(className))
  const summaryIndex = childIndex('qwh-pool-summary')
  const spendingIndex = childIndex('qwh-pool-spending')
  const cardIndex = childIndex('qwh-pool-heatmap')
  const toolbarIndex = childIndex('qwh-pool-toolbar')
  assert.ok(summaryIndex >= 0, 'the summary must exist')
  assert.ok(spendingIndex > summaryIndex, 'the spending chart goes after the global cards')
  assert.ok(cardIndex > spendingIndex, 'the heatmap card goes after the spending chart')
  assert.ok(toolbarIndex > cardIndex, 'the heatmap card goes before the toolbar')
  // Old gateway (no usageSpending): the spending card still exists with an
  // honest unsupported placeholder, never a fabricated zero chart, and the
  // three range summary cards are absent instead of showing fabricated zeros.
  assert.ok([...walk(classNodes(ui.host, 'qwh-pool-spending')[0])]
    .some(node => textOf(node) === 'spending.emptyOldGateway'))
  assert.equal(classNodes(ui.host, 'qwh-pool-spending-summary').length, 0,
    'no range summary cards without range data')
  // Title plus a compact DSH-style selector listing every dynamic account
  // (archived history included); the card head has no detail/total line.
  assert.equal(textOf(classNodes(ui.host, 'qwh-pool-heatmap-title')[0]), 'heatmap.title')
  assertNoHeatmapDetailLine(ui.host)
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-head-main').length, 0,
    'the head must not grow a second text column above the grid')
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-select-wrap').length, 1,
    'the selector is wrapped so the token chevron can sit inside the pill')
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-select-icon').length, 1,
    'the account selector carries a DSH-style chevron icon')
  // No tooltip is shown until the pointer or keyboard visits a cell.
  assert.equal(heatmapTipOf(ui.host), undefined)
  // No native select/option exists anywhere: the trigger is a real button and
  // the popup is a custom listbox that is only rendered while open.
  for (const node of nodesOf(ui.host)) {
    assert.notEqual(node.type, 'select', 'the native <select> must be replaced')
    assert.notEqual(node.type, 'option', 'the native <option> must be replaced')
  }
  const trigger = heatmapSelectButtonOf(ui.host)
  assert.ok(trigger, 'the account scope control must be a real button')
  assert.equal(trigger.props.type, 'button')
  assert.equal(trigger.props['aria-label'], 'heatmap.selectLabel')
  assert.equal(trigger.props['aria-haspopup'], 'listbox')
  assert.equal(trigger.props['aria-expanded'], false, 'the closed trigger is collapsed')
  assert.equal(trigger.props['aria-controls'], undefined,
    'a closed combobox must not control a missing listbox node')
  assert.equal(trigger.props['aria-activedescendant'], undefined)
  assert.equal(textOf(trigger), 'heatmap.allAccounts', 'the trigger shows the current scope')
  assert.equal(heatmapPickerOf(ui.host), undefined, 'the custom popup only exists while open')
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-select-icon-open').length, 0)
  // 371 time cells, unique and contiguous, but exactly one Tab stop.
  const grid = heatmapGridOf(ui.host)
  assert.equal(grid.props.role, 'grid')
  assert.equal(grid.props['aria-label'], 'heatmap.gridLabel')
  assert.equal(grid.props['aria-rowcount'], 7)
  assert.equal(grid.props['aria-colcount'], 53)
  const cells = heatmapCellsOf(ui.host)
  assert.equal(cells.length, 371)
  assert.equal(new Set(cells.map(cell => cell.props.dateTime)).size, 371)
  assert.equal(cells[0].props.dateTime, '2025-11-16')
  assert.equal(cells[370].props.dateTime, '2026-11-21')
  const tabStops = cells.filter(cell => cell.props.tabIndex === 0)
  assert.equal(tabStops.length, 1, '371 cells but a single roving tab stop')
  assert.equal(tabStops[0].props.dateTime, '2026-11-19')
  assert.ok(cells.filter(cell => cell.props.tabIndex === -1).length > 0)
  const futureCells = cells.filter(cell => cell.props['aria-disabled'] === true)
  assert.equal(futureCells.length, 2)
  deepEqual(futureCells.map(cell => cell.props.dateTime), ['2026-11-20', '2026-11-21'])
  for (const future of futureCells) {
    assert.equal(future.props.tabIndex, undefined, 'future cells are never focusable')
    assert.equal(typeof future.props.onMouseEnter, 'function',
      'future cells still answer the pointer with a future-only tooltip')
    assert.equal(typeof future.props.onMouseMove, 'function')
    assert.equal(future.props.onFocus, undefined, 'future cells never take keyboard focus')
    assert.match(future.props.className, /qwh-pool-heatmap-cell-future/)
    assert.ok(future.props['aria-label'].includes(future.props.dateTime))
    assert.equal(future.props.title, undefined,
      'the native title tooltip must not duplicate the custom day tooltip')
  }
  // Every cell exposes dateTime/aria-label with tokens and requests, but no
  // native title (the fixed-position tooltip is the only day detail surface).
  const day = heatmapCellByDate(ui.host, '2026-11-15')
  assert.equal(day.type, 'time')
  assert.equal(day.props.dateTime, '2026-11-15')
  assert.equal(day.props.title, undefined)
  assert.ok(day.props['aria-label'].includes('2026-11-15'))
  assert.ok(day.props['aria-label'].includes(HM(750)), 'two accounts aggregate to 750 tokens')
  assert.ok(day.props['aria-label'].includes(HM(3)), 'two accounts aggregate to 3 requests')
  assert.match(day.props.className, /qwh-pool-heatmap-level-2/)
  assert.equal(typeof day.props.onMouseEnter, 'function', 'completed cells open the day tooltip')
  assert.equal(typeof day.props.onMouseMove, 'function', 'moving over a cell follows the pointer')
  // Months on top, Monday/Wednesday/Friday on the left, five legend squares.
  const months = classNodes(ui.host, 'qwh-pool-heatmap-month')
  assert.ok(months.length >= 12)
  assert.equal(textOf(months[0]), 'heatmap.month.11')
  const weekdayLabels = classNodes(ui.host, 'qwh-pool-heatmap-weekday')
  assert.equal(weekdayLabels.length, 7)
  deepEqual(weekdayLabels.map(label => textOf(label)), [
    '', 'heatmap.weekday.mon', '', 'heatmap.weekday.wed', '', 'heatmap.weekday.fri', '',
  ])
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-swatch').length, 5)
  const legendText = textOf(classNodes(ui.host, 'qwh-pool-heatmap-legend')[0])
  assert.ok(legendText.includes('heatmap.legendLess'))
  assert.ok(legendText.includes('heatmap.legendMore'))
  // Hover opens a non-modal tooltip next to the cursor with date/tokens/requests.
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  let tip = assertTipInsideViewport(ui.host, 'hover open')
  assert.equal(tip.props.role, 'tooltip')
  deepEqual(heatmapTipPointOf(tip), { x: 400 + TIP_OFFSET, y: 300 + TIP_OFFSET })
  let tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('2026-11-15'))
  assert.ok(tipText.includes(HM(750)))
  assert.ok(tipText.includes('heatmap.tokensUnit'))
  assert.ok(tipText.includes('heatmap.requestsUnit'))
  // Same-day pointer movement must not re-render: it updates only the fixed
  // tooltip's DOM style through its ref.
  let attached = attachHeatmapTipDom(ui.host)
  deepEqual(attached.node.style, {
    left: (400 + TIP_OFFSET) + 'px', top: (300 + TIP_OFFSET) + 'px',
  })
  let rendersBeforeMove = ui.host.renderCount
  heatmapMove(ui.host, '2026-11-15', 500, 340)
  assert.equal(ui.host.renderCount, rendersBeforeMove, 'same-day pointer move must not re-render')
  deepEqual(attached.node.style, {
    left: (500 + TIP_OFFSET) + 'px', top: (340 + TIP_OFFSET) + 'px',
  }, 'same-day pointer move writes the tooltip position directly to the DOM')
  // The unmoved vdom still holds the opening position (nothing re-rendered).
  deepEqual(heatmapTipPointOf(heatmapTipOf(ui.host)),
    { x: 400 + TIP_OFFSET, y: 300 + TIP_OFFSET })
  // Moving onto another cell is a state change: data swaps and position follows.
  heatmapMove(ui.host, '2026-11-17', 600, 360)
  tip = assertTipInsideViewport(ui.host, 'hover move cell')
  deepEqual(heatmapTipPointOf(tip), { x: 600 + TIP_OFFSET, y: 360 + TIP_OFFSET })
  tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('2026-11-17'))
  assert.ok(tipText.includes(HM(300)))
  assert.ok(!tipText.includes('2026-11-15'))
  attachHeatmapTipDom(ui.host)
  // Right/bottom viewport edges flip the tooltip left/above and stay inside.
  heatmapMove(ui.host, '2026-11-19', VIEWPORT_WIDTH - 10, VIEWPORT_HEIGHT - 10)
  tip = assertTipInsideViewport(ui.host, 'bottom-right flip')
  deepEqual(heatmapTipPointOf(tip), {
    x: VIEWPORT_WIDTH - 10 - TIP_WIDTH - TIP_OFFSET,
    y: VIEWPORT_HEIGHT - 10 - TIP_HEIGHT - TIP_OFFSET,
  })
  const dom = attachHeatmapTipDom(ui.host)
  // Same date again: positions beyond the viewport and negative pointer
  // coordinates clamp hard, and the write still bypasses React state.
  const rendersBeforeClamp = ui.host.renderCount
  heatmapMove(ui.host, '2026-11-19', 5000, 5000)
  assert.equal(ui.host.renderCount, rendersBeforeClamp,
    'same-day overflow clamping must not re-render')
  tip = assertTipInsideViewport(ui.host, 'far overflow clamp')
  deepEqual(dom.node.style, {
    left: (VIEWPORT_WIDTH - TIP_WIDTH - TIP_EDGE) + 'px',
    top: (VIEWPORT_HEIGHT - TIP_HEIGHT - TIP_EDGE) + 'px',
  })
  heatmapMove(ui.host, '2026-11-19', -40, -40)
  assert.equal(ui.host.renderCount, rendersBeforeClamp)
  deepEqual(dom.node.style, { left: TIP_EDGE + 'px', top: TIP_EDGE + 'px' })
  // Leaving the grid hides the pointer tooltip.
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(heatmapTipOf(ui.host), undefined, 'leaving the grid hides the tooltip')
  // Keyboard focus shows the same details near the focused cell, no mouse needed.
  heatmapFocus(ui.host, '2026-11-17', {
    left: 300, top: 200, right: 314, bottom: 214, width: 14, height: 14,
  })
  tip = assertTipInsideViewport(ui.host, 'keyboard focus')
  deepEqual(heatmapTipPointOf(tip), { x: 300, y: 214 + TIP_FOCUS_GAP })
  tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('2026-11-17'))
  assert.ok(tipText.includes(HM(300)))
  // A focused cell on the bottom row flips the keyboard tooltip above itself.
  heatmapFocus(ui.host, '2026-11-19', {
    left: 1200, top: 760, right: 1214, bottom: 774, width: 14, height: 14,
  })
  tip = assertTipInsideViewport(ui.host, 'keyboard focus bottom')
  deepEqual(heatmapTipPointOf(tip), {
    x: VIEWPORT_WIDTH - TIP_WIDTH - TIP_EDGE,
    y: 760 - TIP_HEIGHT - TIP_FOCUS_GAP,
  })
  // Focus moving inside the grid keeps the tooltip; leaving the grid hides it.
  heatmapGridOf(ui.host).props.onBlur({
    currentTarget: { contains: () => true }, relatedTarget: { inside: true },
  })
  assert.ok(heatmapTipOf(ui.host), 'focus inside the grid keeps the tooltip open')
  heatmapGridOf(ui.host).props.onBlur({
    currentTarget: { contains: () => false }, relatedTarget: null,
  })
  assert.equal(heatmapTipOf(ui.host), undefined, 'blurring out of the grid hides the tooltip')
  // A mouse click focuses the cell without :focus-visible, so it must not open
  // (or leave behind) the keyboard tooltip.
  heatmapFocus(ui.host, '2026-11-17', {
    left: 300, top: 200, right: 314, bottom: 214, width: 14, height: 14,
  }, false)
  assert.equal(heatmapTipOf(ui.host), undefined, 'a click focus must not open the tooltip')
  // A real keyboard focus (:focus-visible) does open it.
  heatmapFocus(ui.host, '2026-11-17', {
    left: 300, top: 200, right: 314, bottom: 214, width: 14, height: 14,
  }, true)
  assert.ok(heatmapTipOf(ui.host), 'a keyboard focus opens the tooltip')
  // Pointer entry clears the keyboard layer; leaving the grid leaves nothing.
  heatmapHover(ui.host, '2026-11-15', 480, 320)
  assert.ok(heatmapTipTextOf(ui.host).includes('2026-11-15'))
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(heatmapTipOf(ui.host), undefined,
    'pointer entry cleared the keyboard tooltip, so leaving the grid leaves none')
  // Pure local interactions: still exactly one dashboard read.
  assert.equal(ui.calls.length, 1, 'hover/move/focus must never refetch')
  // Unmounting while the tooltip is open must not leave timers or listeners.
  heatmapHover(ui.host, '2026-11-18', 320, 260)
  assert.ok(heatmapTipOf(ui.host), 'the tooltip is still open at unmount')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Performance contract: one shared Intl.NumberFormat, stable per-date cell
  // refs, and same-day pointer movement that updates only the tooltip DOM.
  assert.equal((composedArtifact.match(/new Intl\.NumberFormat\(/g) || []).length, 1,
    'the renderer must hold exactly one shared Intl.NumberFormat instance')
  assert.match(composedArtifact, /const NUMBER_FORMATTER = new Intl\.NumberFormat\(\)/)
  const ui = createUiHarness()
  assert.equal(ui.intlCounts.numberFormat, 1,
    'exactly one shared Intl.NumberFormat is constructed for the whole renderer')
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  assert.equal(ui.intlCounts.numberFormat, 1,
    'rendering 371 cells must not construct more Intl.NumberFormat instances')
  const refBefore = heatmapCellByDate(ui.host, '2026-11-15').props.ref
  const otherRefBefore = heatmapCellByDate(ui.host, '2026-11-16').props.ref
  assert.equal(typeof refBefore, 'function')
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  const { node } = attachHeatmapTipDom(ui.host)
  const renders = ui.host.renderCount
  for (let step = 1; step <= 5; step++) {
    heatmapMove(ui.host, '2026-11-15', 400 + step * 3, 300 + step * 2)
  }
  assert.equal(ui.host.renderCount, renders, 'same-day pointer moves never re-render')
  deepEqual(node.style, {
    left: (400 + 15 + TIP_OFFSET) + 'px', top: (300 + 10 + TIP_OFFSET) + 'px',
  }, 'same-day pointer moves write the latest position straight to the DOM')
  // A date change is the only pointer-driven state transition (one render).
  heatmapMove(ui.host, '2026-11-16', 520, 320)
  assert.equal(ui.host.renderCount, renders + 1, 'moving to another day renders once')
  // Cell ref callbacks are cached per date, so commits do not re-attach 371 refs.
  assert.equal(heatmapCellByDate(ui.host, '2026-11-15').props.ref, refBefore,
    'cell ref callbacks stay identical across renders')
  assert.equal(heatmapCellByDate(ui.host, '2026-11-16').props.ref, otherRefBefore)
  assert.equal(ui.calls.length, 1, 'pointer movement never refetches')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Scroll and resize listeners: a fixed tooltip must dismiss on any page /
  // heatmap-internal scroll or window resize, and every listener is removed on
  // dismiss, on close, and on unmount (same pattern as the context menu).
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.equal(ui.documentEvents.count('scroll'), 1,
    'an open tooltip installs one capture-phase document scroll listener')
  assert.equal(ui.windowEvents.count('resize'), 1, 'an open tooltip installs one window resize listener')
  ui.documentEvents.dispatch('scroll', {})
  assert.equal(heatmapTipOf(ui.host), undefined, 'scroll dismisses the pointer tooltip')
  assert.equal(ui.documentEvents.count('scroll'), 0, 'the scroll listener is removed after dismissal')
  assert.equal(ui.windowEvents.count('resize'), 0, 'the resize listener is removed after dismissal')
  // Reopening re-installs the listeners; resize dismisses too.
  heatmapHover(ui.host, '2026-11-15', 420, 320)
  assert.equal(ui.documentEvents.count('scroll'), 1)
  ui.windowEvents.dispatch('resize', {})
  assert.equal(heatmapTipOf(ui.host), undefined, 'resize dismisses the pointer tooltip')
  assert.equal(ui.documentEvents.count('scroll'), 0)
  assert.equal(ui.windowEvents.count('resize'), 0)
  // The keyboard tooltip layer is dismissed by the same listeners.
  heatmapFocus(ui.host, '2026-11-17', {
    left: 300, top: 200, right: 314, bottom: 214, width: 14, height: 14,
  })
  assert.ok(heatmapTipOf(ui.host))
  assert.equal(ui.documentEvents.count('scroll'), 1)
  ui.documentEvents.dispatch('scroll', {})
  assert.equal(heatmapTipOf(ui.host), undefined, 'scroll dismisses the keyboard tooltip')
  assert.equal(ui.documentEvents.count('scroll'), 0)
  // A fresh pointer move after dismissal reopens the tooltip (no stale coords).
  heatmapMove(ui.host, '2026-11-15', 480, 340)
  assert.ok(heatmapTipOf(ui.host), 'a pointer move after dismissal reopens the tooltip')
  deepEqual(heatmapTipPointOf(heatmapTipOf(ui.host)),
    { x: 480 + TIP_OFFSET, y: 340 + TIP_OFFSET })
  // Scrolling the tooltip itself (the scrollable model list uses the same
  // element) must not dismiss the very overlay the user is reading: the capture
  // listener skips events whose target is the tooltip or inside it, while a page
  // or grid scroll still closes it.
  const { tip: openTip, node: openTipNode } = attachHeatmapTipDom(ui.host)
  assert.ok(openTip)
  ui.documentEvents.dispatch('scroll', { target: openTipNode })
  assert.ok(heatmapTipOf(ui.host), 'scrolling inside the tooltip keeps it open')
  ui.documentEvents.dispatch('scroll', { target: null })
  assert.equal(heatmapTipOf(ui.host), undefined, 'a page scroll still dismisses it')
  assert.equal(ui.documentEvents.count('scroll'), 0,
    'the listener is removed after the real dismissal')
  // Unmounting with a tooltip open removes both listeners.
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.ok(heatmapTipOf(ui.host))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Future cells answer the pointer with a future-only tooltip: date + hint,
  // never fabricated zero token/request rows, and still no keyboard focus.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  const future = heatmapCellByDate(ui.host, '2026-11-20')
  assert.equal(future.props['aria-disabled'], true)
  assert.equal(future.props.tabIndex, undefined)
  assert.equal(future.props.onFocus, undefined)
  assert.equal(typeof future.props.onMouseEnter, 'function')
  assert.equal(typeof future.props.onMouseMove, 'function')
  heatmapHover(ui.host, '2026-11-20', 400, 300)
  const tip = assertTipInsideViewport(ui.host, 'future hover')
  assert.match(tip.props.className, /qwh-pool-heatmap-tip-future/,
    'the future tooltip uses its shorter variant')
  const tipText = heatmapTipTextOf(ui.host)
  assert.equal(tipText, '2026-11-20' + 'heatmap.future',
    'the future tooltip shows the date and the future hint only')
  assert.ok(!tipText.includes('heatmap.tokensUnit'), 'future days must not show token rows')
  assert.ok(!tipText.includes('heatmap.requestsUnit'), 'future days must not show request rows')
  assert.equal([...walk(tip)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-heatmap-tip-row')).length, 0,
  'future days must not render token/request rows (no fabricated zero usage)')
  // Same future day: pointer moves update the DOM only.
  const { node } = attachHeatmapTipDom(ui.host)
  const renders = ui.host.renderCount
  heatmapMove(ui.host, '2026-11-20', 520, 340)
  assert.equal(ui.host.renderCount, renders, 'future-day pointer moves never re-render')
  deepEqual(node.style, {
    left: (520 + TIP_OFFSET) + 'px', top: (340 + TIP_OFFSET) + 'px',
  })
  // The future variant clamps with its own 53px height, not the day's 71px.
  heatmapMove(ui.host, '2026-11-20', 400, VIEWPORT_HEIGHT - 10)
  assert.equal(ui.host.renderCount, renders, 'future-day pointer moves never re-render')
  deepEqual(node.style, {
    left: (400 + TIP_OFFSET) + 'px',
    top: (VIEWPORT_HEIGHT - 10 - TIP_FUTURE_HEIGHT - TIP_OFFSET) + 'px',
  }, 'the future tooltip flips above using its real 53px height')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(heatmapTipOf(ui.host), undefined)
  // Scroll dismissal applies to the future variant too.
  heatmapHover(ui.host, '2026-11-21', 420, 320)
  assert.ok(heatmapTipOf(ui.host))
  ui.windowEvents.dispatch('resize', {})
  assert.equal(heatmapTipOf(ui.host), undefined)
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A one-week month band keeps its column slot but renders no text instead of
  // a clipped "11月"/"Nov" fragment. Wider bands keep their normal label and the
  // 53-column grid is unchanged. The month row and the day grid share the same
  // gutter variables and the same 53 equal columns, so labels stay aligned.
  const payload = heatmapFixture({ endDate: '2027-01-01', days: [] })
  const data = core.normalizeDashboard(payload, {})
  const model = core.buildHeatmapModel(data.heatmap, data.accounts, 'all')
  const singleBands = model.monthSegments.filter(segment => segment.span === 1)
  assert.equal(singleBands.length, 1, 'the fixture must contain one single-column month band')
  assert.equal(singleBands[0].weekIndex, 0)
  assert.equal(singleBands[0].month, 12)
  assert.equal(model.monthSegments.reduce((total, segment) => total + segment.span, 0), 53)
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(payload))
  await flush()
  const monthNodes = classNodes(ui.host, 'qwh-pool-heatmap-month')
  assert.equal(monthNodes.length, model.monthSegments.length)
  for (let index = 0; index < monthNodes.length; index++) {
    const segment = model.monthSegments[index]
    const node = monthNodes[index]
    assert.equal(node.props.style.gridColumn,
      (segment.weekIndex + 1) + ' / span ' + segment.span, 'month bands keep their column span')
    if (segment.span < 2) {
      assert.equal(textOf(node), '', 'a single-week month band must not render a clipped label')
    } else {
      assert.equal(textOf(node), 'heatmap.month.' + segment.month, 'wider month bands keep their label')
    }
  }
  // The month row and the weekday gutter sit in the same two-column layout as
  // the main grid row; the chart owns one shared scroll container.
  const monthsGrid = classNodes(ui.host, 'qwh-pool-heatmap-months')[0]
  assert.ok(monthsGrid, 'the month grid must exist')
  assert.equal([...walk(monthsGrid)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-heatmap-month')).length,
  model.monthSegments.length, 'every month band stays a direct cell of the month grid')
  const monthsRow = classNodes(ui.host, 'qwh-pool-heatmap-months-row')[0]
  assert.equal(monthsRow.children.length, 2, 'the month row keeps a gutter cell plus the label grid')
  const mainRow = classNodes(ui.host, 'qwh-pool-heatmap-main')[0]
  assert.equal(mainRow.children.length, 2, 'the main row keeps the weekday gutter plus the day grid')
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-weekday-spacer').length, 1)
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-scroll').length, 1)
  // The grid and its future tail are untouched by the label fallback.
  assert.equal(heatmapCellsOf(ui.host).length, 371)
  assert.equal(heatmapCellsOf(ui.host).filter(cell => cell.props['aria-disabled'] === true).length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Roving keyboard navigation follows the grid's geometry: grid-auto-flow is
  // column (index%7 = weekday), so left/right = one week (same weekday) and
  // up/down = one row. Future cells are still clamped.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  // 2026-11-19 is a Thursday (index 368).
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-19')
  heatmapPress(ui.host, 'ArrowUp')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-18',
    'ArrowUp moves one row up (previous weekday)')
  heatmapPress(ui.host, 'ArrowDown')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-19')
  heatmapPress(ui.host, 'ArrowLeft')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-12',
    'ArrowLeft moves one week left and keeps the same weekday')
  heatmapPress(ui.host, 'ArrowRight')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-19',
    'ArrowRight moves one week right back to the same weekday')
  heatmapPress(ui.host, 'Home')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-16')
  heatmapPress(ui.host, 'ArrowUp')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-16',
    'Sunday never wraps up to the previous Saturday')
  heatmapPress(ui.host, 'ArrowLeft')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-16',
    'the first completed date is the left boundary')
  heatmapPress(ui.host, 'ArrowRight')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-23',
    'ArrowRight keeps Sunday on Sunday across the week boundary')
  heatmapPress(ui.host, 'End')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-19')
  heatmapPress(ui.host, 'ArrowRight')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-19',
    'the future tail is never focusable')
  heatmapPress(ui.host, 'ArrowDown')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-19',
    'a future row is never focusable either')
  assert.equal(heatmapCellsOf(ui.host).filter(cell => cell.props.tabIndex === 0).length, 1)
  assert.equal(ui.calls.length, 1, 'keyboard movement never refetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Saturday/Sunday boundaries: a completed grid that ends on a Saturday, so
  // ArrowDown on Saturday (last row) and ArrowUp on Sunday (first row) must
  // stay put instead of wrapping into the neighbouring week.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapFixture({ endDate: '2026-11-21', days: [] })))
  await flush()
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-21')
  assert.equal(heatmapCellsOf(ui.host).filter(cell => cell.props['aria-disabled'] === true).length, 0)
  heatmapPress(ui.host, 'ArrowDown')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-21',
    'Saturday (last row) never wraps down to the next Sunday')
  heatmapPress(ui.host, 'ArrowUp')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-20')
  heatmapPress(ui.host, 'ArrowDown')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-21')
  heatmapPress(ui.host, 'Home')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-16')
  heatmapPress(ui.host, 'ArrowUp')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-16',
    'Sunday (first row) never wraps up to the previous Saturday')
  heatmapPress(ui.host, 'ArrowDown')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-17')
  heatmapPress(ui.host, 'Home')
  heatmapPress(ui.host, 'ArrowLeft')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2025-11-16',
    'left at the first week is clamped')
  heatmapPress(ui.host, 'End')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-21')
  heatmapPress(ui.host, 'ArrowLeft')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-14',
    'ArrowLeft keeps Saturday on Saturday')
  heatmapPress(ui.host, 'ArrowRight')
  assert.equal(heatmapActiveCellOf(ui.host).props.dateTime, '2026-11-21')
  assert.equal(ui.calls.length, 1, 'keyboard movement never refetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Choosing an account in the custom listbox only recomputes the heatmap
  // locally, including dynamic and archived ids. The trigger label follows and
  // no request is issued.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  pickHeatmapAccount(ui.host, 'account-a')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '账号A')
  assert.equal(ui.calls.length, 1, 'switching the heatmap account must not fetch')
  // A day that belongs to the selected account still resolves to its own value
  // (previously 750 tokens across all accounts, now 500 for 账号A only).
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.ok(heatmapTipTextOf(ui.host).includes(HM(500)))
  assert.ok(heatmapTipTextOf(ui.host).includes(HM(3)))
  assert.ok(!heatmapTipTextOf(ui.host).includes(HM(750)))
  // A day that only belongs to another account is now a zero cell, while the
  // own rows recompute against this account's maximum.
  assert.match(heatmapCellByDate(ui.host, '2026-11-15').props.className, /level-1/)
  assert.match(heatmapCellByDate(ui.host, '2026-11-13').props.className, /level-0/)
  assert.match(heatmapCellByDate(ui.host, '2026-11-14').props.className, /level-4/)
  // Opening the picker drops the tooltip of the previous scope, and the next
  // choice selects the archived history account.
  openHeatmapPickerByClick(ui.host)
  assert.equal(heatmapTipOf(ui.host), undefined, 'opening the picker clears the stale tooltip')
  pickHeatmapAccount(ui.host, 'account-9f3c')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '已用尽')
  assert.match(heatmapCellByDate(ui.host, '2026-11-16').props.className, /level-4/)
  assert.match(heatmapCellByDate(ui.host, '2026-11-15').props.className, /level-0/)
  // Archived account history is selectable and keeps its own values.
  heatmapHover(ui.host, '2026-11-16', 400, 300)
  assert.ok(heatmapTipTextOf(ui.host).includes(HM(700)))
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A refresh keeps the selection while the account still exists and falls back
  // to all accounts once it disappears. A refresh also drops any tooltip
  // anchored to the replaced grid and closes an open picker immediately.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  pickHeatmapAccount(ui.host, 'account-1a2b')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '新同学')
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.ok(heatmapTipOf(ui.host), 'the tooltip is open before the refresh')
  // Reopen the picker, then refresh: the stale popup must not survive.
  openHeatmapPickerByClick(ui.host)
  assert.ok(heatmapPickerOf(ui.host), 'the picker is open before the refresh')
  buttonByText(ui.host, 'refresh').props.onClick()
  assert.equal(ui.calls.length, 2)
  assert.equal(heatmapPickerOf(ui.host), undefined, 'a refresh closes the open picker at once')
  ui.calls[1].resolve(okResponse(heatmapUiPayload()))
  await flush()
  assert.equal(heatmapTipOf(ui.host), undefined, 'a refresh clears the stale tooltip')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '新同学',
    'a refresh keeps an account that still exists')
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.ok(heatmapTipTextOf(ui.host).includes(HM(250)),
    'the kept account keeps its own day values after the refresh')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  const fallback = heatmapFixture({
    payload: basePayload(),
    days: [heatmapRow('2026-11-18', 'account-a', 100, 1)],
  })
  buttonByText(ui.host, 'refresh').props.onClick()
  assert.equal(ui.calls.length, 3)
  ui.calls[2].resolve(okResponse(fallback))
  await flush()
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), 'heatmap.allAccounts',
    'a vanished account falls back to all accounts')
  // Reopening after the fallback shows the complete new option list and marks
  // "all" as both selected and active, never the vanished account.
  openHeatmapPickerByClick(ui.host)
  const fallbackOptions = heatmapPickerOptionsOf(ui.host)
  deepEqual(fallbackOptions.map(node => textOf(node)),
    ['heatmap.allAccounts', '账号A', '账号B', '账号C'])
  assert.equal(heatmapPickerSelectedOptionOf(ui.host).props.id,
    'qwh-heatmap-account-listbox-option-all')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id,
    'qwh-heatmap-account-listbox-option-all')
  heatmapSelectPress(ui.host, 'Escape')
  heatmapHover(ui.host, '2026-11-18', 420, 320)
  assert.ok(heatmapTipTextOf(ui.host).includes(HM(100)))
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(ui.calls.length, 3)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Old gateway without usageHeatmap: only a status line, never 371 fake zeros,
  // and the existing summary/rows/toolbar keep working. No heatmap model means
  // no account picker trigger and no popup at all.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  const card = heatmapCardOf(ui.host)
  assert.ok(card, 'the heatmap card stays in the layout')
  assert.ok(textOf(card).includes('heatmap.emptyOldGateway'))
  assert.equal(heatmapGridOf(ui.host), undefined)
  assert.equal([...walk(card)].filter(node => node.type === 'time').length, 0)
  assert.equal(heatmapSelectButtonOf(ui.host), undefined)
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(heatmapTipOf(ui.host), undefined, 'no tooltip without a heatmap model')
  assertNoHeatmapDetailLine(ui.host)
  assert.equal(bigCardsOf(ui.host).length, 2, 'the two global cards survive an old gateway')
  deepEqual(rowIds(ui.host), ['account-a', 'account-b', 'account-1a2b'])
  assert.ok(classNodes(ui.host, 'qwh-pool-toolbar')[0])
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Loading, disconnected and invalid data show only the necessary status and no
  // fabricated zero grid.
  const loading = createUiHarness()
  assert.equal(phaseOf(loading.host), 'loading')
  assert.ok(textOf(heatmapCardOf(loading.host)).includes('heatmap.emptyLoading'))
  assert.equal(heatmapGridOf(loading.host), undefined)
  assert.equal(heatmapSelectButtonOf(loading.host), undefined)
  assert.equal(heatmapPickerOf(loading.host), undefined)
  loading.host.unmount()
  assertNoRuntimeLeft(loading)
  const offline = createUiHarness()
  offline.calls[0].reject(new Error('offline'))
  await flush()
  assert.equal(phaseOf(offline.host), 'disconnected')
  assert.ok(textOf(heatmapCardOf(offline.host)).includes('heatmap.emptyDisconnected'))
  assert.equal(heatmapGridOf(offline.host), undefined)
  assert.equal(heatmapSelectButtonOf(offline.host), undefined)
  assert.equal(rowIds(offline.host).length, 3)
  offline.host.unmount()
  assertNoRuntimeLeft(offline)
  const invalid = createUiHarness()
  const broken = heatmapUiPayload()
  broken.usageHeatmap.days = [heatmapRow('2026-11-19', 'account-a', -1, 1)]
  invalid.calls[0].resolve(okResponse(broken))
  await flush()
  assert.equal(phaseOf(invalid.host), 'invalid')
  assert.ok(textOf(heatmapCardOf(invalid.host)).includes('heatmap.emptyInvalid'))
  assert.equal(heatmapGridOf(invalid.host), undefined)
  assert.deepEqual(connectionAlert(invalid.host).children, ['invalidNotice'])
  invalid.host.unmount()
  assertNoRuntimeLeft(invalid)
}
{
  // A new gateway with no usage still renders the full empty grid and an
  // explicit zero tooltip; future cells stay visually distinct and unfocusable.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapFixture({ endDate: '2026-11-19', days: [] })))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assertNoHeatmapDetailLine(ui.host)
  const cells = heatmapCellsOf(ui.host)
  assert.equal(cells.length, 371)
  const occurred = cells.filter(cell => cell.props['aria-disabled'] !== true)
  assert.ok(occurred.every(cell => cell.props.className.includes('qwh-pool-heatmap-level-0')))
  assert.equal(cells.filter(cell => cell.props['aria-disabled'] === true).length, 2)
  // A brand-new gateway with no usage still offers every account in the
  // custom scope picker and closing it leaves no tooltip behind.
  openHeatmapPickerByClick(ui.host)
  deepEqual(heatmapPickerOptionsOf(ui.host).map(node => textOf(node)),
    ['heatmap.allAccounts', '账号A', '账号B', '账号C', '新同学', '已用尽'])
  heatmapSelectPress(ui.host, 'Escape')
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(heatmapTipOf(ui.host), undefined)
  // A zero-usage day still opens a tooltip that states the zeros explicitly.
  heatmapHover(ui.host, '2026-11-10', 420, 320)
  const tip = assertTipInsideViewport(ui.host, 'zero-usage day')
  const tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('2026-11-10'))
  assert.ok(tipText.includes('heatmap.tokensUnit'))
  assert.ok(tipText.includes('heatmap.requestsUnit'))
  assert.ok(tipText.includes(HM(0)), 'zero usage is shown, not hidden')
  assert.deepEqual(heatmapTipPointOf(tip), { x: 420 + TIP_OFFSET, y: 320 + TIP_OFFSET })
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: daily cost in the annual heatmap tooltip/aria-label
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapCostUiPayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  // All-account scope on 2026-11-15: 1.25 CNY priced + one unpriced request.
  const day = heatmapCellByDate(ui.host, '2026-11-15')
  assert.equal(day.props.title, undefined, 'the native title must stay absent')
  assert.ok(day.props['aria-label'].includes('heatmap.cost'), 'aria-label names the cost')
  assert.ok(day.props['aria-label'].includes('¥1.25+'), 'the partially priced amount keeps the + marker')
  assert.ok(day.props['aria-label'].includes('heatmap.costUnknown'),
    'aria-label explicitly says the amount includes unpriced usage')
  // Unified field order: the title stays out of it, cost leads, its unpriced
  // note hugs the amount, then tokens, then API requests.
  assertFieldOrder(day.props['aria-label'],
    ['heatmap.cost', '¥1.25+', 'heatmap.costUnknown', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'unpriced heatmap aria-label')
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  let tip = assertTipInsideViewport(ui.host, 'unpriced cost hover')
  assert.match(tip.props.className, /qwh-pool-heatmap-tip-cost-unpriced/,
    'the unpriced variant grows to its own 107px box')
  let tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('heatmap.cost'))
  assert.ok(tipText.includes('¥1.25+'), 'the amount is visibly partial, never a complete-looking total')
  assert.ok(tipText.includes('heatmap.costUnknown'))
  assert.equal([...walk(tip)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-heatmap-tip-note')).length, 1,
  'the partial-pricing note is its own line')
  deepEqual(heatmapTipOrderOf(ui.host),
    ['heatmap.cost', 'note', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'visible tooltip rows use the unified order and keep the note under the amount')
  assert.deepEqual(heatmapTipPointOf(tip), { x: 400 + TIP_OFFSET, y: 300 + TIP_OFFSET })
  // A real zero-spend completed day still shows ¥0.00 (it is not an old gateway).
  heatmapMove(ui.host, '2026-11-18', 500, 340)
  tip = assertTipInsideViewport(ui.host, 'zero cost day')
  assert.ok(tip.props.className.includes(' qwh-pool-heatmap-tip-cost'))
  assert.ok(!tip.props.className.includes('qwh-pool-heatmap-tip-cost-unpriced'))
  tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('¥0.00'), 'a real zero cost is shown explicitly')
  assert.ok(!tipText.includes('heatmap.costUnknown'), 'a priced zero has no unknown-price note')
  deepEqual(heatmapTipOrderOf(ui.host),
    ['heatmap.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'a fully priced day keeps cost, tokens, requests')
  assertFieldOrder(heatmapCellByDate(ui.host, '2026-11-18').props['aria-label'],
    ['heatmap.cost', '¥0.00', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'priced heatmap aria-label')
  // Clamp bounds use each variant's real height (89px for complete cost).
  heatmapMove(ui.host, '2026-11-18', VIEWPORT_WIDTH - 10, VIEWPORT_HEIGHT - 10)
  tip = assertTipInsideViewport(ui.host, 'zero cost bottom flip')
  deepEqual(heatmapTipPointOf(tip), {
    x: VIEWPORT_WIDTH - 10 - TIP_WIDTH - TIP_OFFSET,
    y: VIEWPORT_HEIGHT - 10 - TIP_COST_HEIGHT - TIP_OFFSET,
  })
  // The partially priced variant clamps with 107px, not 71/89.
  heatmapMove(ui.host, '2026-11-15', 400, VIEWPORT_HEIGHT - 10)
  tip = assertTipInsideViewport(ui.host, 'unpriced bottom flip')
  deepEqual(heatmapTipPointOf(tip), {
    x: 400 + TIP_OFFSET,
    y: VIEWPORT_HEIGHT - 10 - TIP_COST_UNPRICED_HEIGHT - TIP_OFFSET,
  })
  // Keyboard focus shows the same money and flips above with the 89px box.
  heatmapGridOf(ui.host).props.onMouseLeave({})
  heatmapFocus(ui.host, '2026-11-19', {
    left: 1200, top: 760, right: 1214, bottom: 774, width: 14, height: 14,
  })
  tip = assertTipInsideViewport(ui.host, 'cost keyboard focus')
  assert.ok(heatmapTipTextOf(ui.host).includes('¥2.00'))
  deepEqual(heatmapTipOrderOf(ui.host),
    ['heatmap.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'the keyboard/focus-visible tooltip keeps the same row order')
  deepEqual(heatmapTipPointOf(tip), {
    x: VIEWPORT_WIDTH - TIP_WIDTH - TIP_EDGE,
    y: 760 - TIP_COST_HEIGHT - TIP_FOCUS_GAP,
  })
  heatmapGridOf(ui.host).props.onBlur({
    currentTarget: { contains: () => false }, relatedTarget: null,
  })
  // Single/archived scopes only show their own money: the archived account has
  // 0.50 on 11-16 and a real zero (not the all-account 1.25) on 11-15.
  pickHeatmapAccount(ui.host, 'account-9f3c')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '已用尽')
  heatmapHover(ui.host, '2026-11-16', 400, 300)
  tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('¥0.50'))
  assert.ok(!tipText.includes('heatmap.costUnknown'))
  heatmapHover(ui.host, '2026-11-15', 420, 320)
  tipText = heatmapTipTextOf(ui.host)
  assert.ok(tipText.includes('¥0.00'))
  assert.ok(!tipText.includes('¥1.25'), 'an archived scope never borrows another account cost')
  // A future day keeps only the future hint; it never fabricates cost.
  heatmapHover(ui.host, '2026-11-20', 400, 300)
  tip = assertTipInsideViewport(ui.host, 'future with cost capability')
  assert.match(tip.props.className, /qwh-pool-heatmap-tip-future/)
  assert.ok(!heatmapTipTextOf(ui.host).includes('heatmap.cost'))
  assert.equal(heatmapTipTextOf(ui.host), '2026-11-20' + 'heatmap.future')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(ui.calls.length, 1, 'cost display never fetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Old gateway without cost support: no cost row, no "+", no fabricated ¥0.00
  // in either the tooltip or the aria-label. The rest of the day detail is
  // unchanged.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  const day = heatmapCellByDate(ui.host, '2026-11-15')
  assert.ok(!day.props['aria-label'].includes('heatmap.cost'))
  assert.ok(!day.props['aria-label'].includes('¥'))
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  const tip = assertTipInsideViewport(ui.host, 'old gateway')
  assert.equal(tip.props.className, 'qwh-pool-heatmap-tip')
  const tipText = heatmapTipTextOf(ui.host)
  assert.ok(!tipText.includes('heatmap.cost'))
  assert.ok(!tipText.includes('¥'))
  assert.ok(tipText.includes('heatmap.tokensUnit'))
  assert.ok(tipText.includes('heatmap.requestsUnit'))
  deepEqual(heatmapTipOrderOf(ui.host), ['heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'an old gateway omits the cost row without reordering the remaining fields')
  assertFieldOrder(day.props['aria-label'],
    ['heatmap.tokensUnit', 'heatmap.requestsUnit'], 'old-gateway heatmap aria-label')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: per-day model detail (spending amount + total tokens) in the annual
// heatmap tooltip and its accessible name
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapModelUiPayload()))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  // 2026-11-17: two priced models, one with an unpriced record. The listed rows
  // add up exactly to the day total, so there is no "other" row, and the day
  // totals keep their established order above the compact model list.
  const aria = heatmapCellByDate(ui.host, '2026-11-17').props['aria-label']
  assertFieldOrder(aria, [
    'heatmap.cost', '¥3.00+', 'heatmap.costUnknown', 'heatmap.tokensUnit', 'heatmap.requestsUnit',
    'heatmap.modelsTitle', 'qwen-max', '¥2.00', HM(600), 'qwen-plus', '¥1.00+', HM(300),
  ], 'model-capable heatmap aria-label')
  heatmapHover(ui.host, '2026-11-17', 400, 300)
  const tip = assertTipInsideViewport(ui.host, 'model-capable day')
  assert.ok(tip.props.className.includes('qwh-pool-heatmap-tip-models'),
    'the model list uses the wider model variant')
  assert.equal(tip.props.className.includes('qwh-pool-heatmap-tip-scroll'), false,
    'a short list never gains an internal scroller')
  const totalTokensRow = tipLinesOf(tip).find(node => {
    const classes = typeof node.props.className === 'string' ? node.props.className.split(' ') : []
    return classes.includes('qwh-pool-heatmap-tip-row') && (node.children || [])
      .some(child => child !== null && typeof child === 'object' && textOf(child) === 'heatmap.tokensUnit')
  })
  assert.ok(totalTokensRow, 'the bucket Tokens row exists')
  assert.ok(totalTokensRow.props.className.split(' ').includes('qwh-pool-spending-tip-row'),
    'the bucket Tokens row reuses the spending flex layout')
  const totalTokensFields = (totalTokensRow.children || [])
    .filter(child => child !== null && typeof child === 'object')
  assert.equal(totalTokensFields.length, 2)
  assert.equal(textOf(totalTokensFields[0]), 'heatmap.tokensUnit', 'the Tokens label stays on the left')
  assert.equal(textOf(totalTokensFields[1]), HM(900), 'the Tokens value stays on the right')
  assert.ok(totalTokensFields[1].props.className.split(' ').includes('qwh-pool-spending-tip-value'))
  assert.equal(tipGeometryOf(tip).natural, 201.5,
    'five 18px day rows + section 26.5px + two model rows + two 16px Token details + chrome')
  deepEqual(heatmapTipOrderOf(ui.host),
    ['heatmap.cost', 'note', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'the day totals keep their order before the model list')
  const text = heatmapTipTextOf(ui.host)
  assert.ok(text.includes('heatmap.modelsTitle'))
  deepEqual(heatmapTipModelRowTexts(tip), [
    ['qwen-max', '¥2.00', 'spending.modelTokens ' + HM(600)],
    ['qwen-plus', '¥1.00+', 'spending.modelTokens ' + HM(300)],
  ], 'two DOM lines per model: name + spending amount, then the shared Tokens n detail')
  assert.equal(text.includes('spending.other'), false,
    'a fully attributed day needs no other row')
  assert.equal(/spending\.(inputTokens|outputTokens|cacheTokens)/.test(text), false,
    'no prompt/output/cache split is shown for a model')
  // The model section directly reuses the spending section class and carries
  // only its title: there is no right-side tokens column label.
  assert.ok(text.includes('heatmap.modelsTitle'))
  const modelSections = [...walk(tip)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-tip-section'))
  assert.equal(modelSections.length, 1, 'exactly one shared section header row')
  assert.equal(textOf(modelSections[0]), 'heatmap.modelsTitle')
  assert.equal(textOf(modelSections[0]).includes('heatmap.tokensUnit'), false,
    'the model section has no right-side tokens label')

  // 2026-11-18: the day has spend but no retained model detail; its whole
  // amount and token count appear under the neutral "other" row instead of a
  // fabricated model or a dropped amount.
  heatmapMove(ui.host, '2026-11-18', 500, 340)
  const unattributed = assertTipInsideViewport(ui.host, 'unattributed day')
  deepEqual(heatmapTipModelRowTexts(unattributed), [[
    'spending.other', '¥0.40', 'spending.modelTokens ' + HM(40),
  ]], 'an unattributed day is grouped under other with its exact totals')
  // 2026-11-19: thirteen models collapse into the twelve largest plus other.
  heatmapMove(ui.host, '2026-11-19', 520, 360)
  const capped = assertTipInsideViewport(ui.host, 'thirteen-model day')
  const cappedRows = heatmapTipModelRowTexts(capped)
  assert.equal(cappedRows.length, 13, 'twelve models plus the other row')
  deepEqual(cappedRows[0], ['model-01', '¥13.00', 'spending.modelTokens ' + HM(13000)])
  deepEqual(cappedRows[11], ['model-12', '¥2.00', 'spending.modelTokens ' + HM(2000)])
  deepEqual(cappedRows[12], ['spending.other', '¥1.00', 'spending.modelTokens ' + HM(1000)],
    'the capped thirteenth model is folded into other with its exact numbers')
  const cappedGeometry = tipGeometryOf(capped)
  assert.equal(cappedGeometry.natural, 557.5,
    'four 18px day rows + section 26.5px + thirteen 18px model rows + thirteen 16px details + chrome')
  assert.equal(cappedGeometry.models, true)
  assert.equal(cappedGeometry.height, TIP_MODELS_MAX_HEIGHT,
    'the two-line model list is capped at the existing 400px maximum')
  assert.ok(capped.props.className.includes('qwh-pool-heatmap-tip-scroll'),
    'the capped list uses the existing internal scroller')
  // A partially unpriced day with the same thirteen models grows the extra
  // "includes unpriced usage" note line: 32 rows / 575.5px before clamping.
  // Close the frozen scrollable tooltip before opening the other day.
  heatmapGridOf(ui.host).props.onMouseLeave({})
  heatmapHover(ui.host, '2026-11-16', 540, 380)
  const unpricedCapped = assertTipInsideViewport(ui.host, 'unpriced thirteen-model day')
  const unpricedGeometry = tipGeometryOf(unpricedCapped)
  assert.equal(unpricedGeometry.natural, 575.5,
    'five 18px day rows + section 26.5px + thirteen 18px model rows + thirteen 16px details + chrome')
  assert.equal(unpricedGeometry.height, TIP_MODELS_MAX_HEIGHT,
    'the unpriced two-line list is also capped at 400px')
  deepEqual(heatmapTipModelRowTexts(unpricedCapped)[12],
    ['spending.other', '¥1.00+', 'spending.modelTokens ' + HM(1000)],
  'the capped unpriced model keeps its + marker inside other')
  // Keyboard users get byte-identical content: same rows, same order, same
  // clamped box, only anchored to the focused cell instead of the pointer.
  const keyboardText = textOf(capped)
  const keyboardAria = heatmapCellByDate(ui.host, '2026-11-19').props['aria-label']
  assertFieldOrder(keyboardAria, ['heatmap.modelsTitle', 'model-01', '¥13.00', HM(13000),
    'model-12', '¥2.00', HM(2000), 'spending.other', '¥1.00', HM(1000)],
  'aria-label carries the same model list')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  heatmapFocus(ui.host, '2026-11-19', { left: 300, top: 200, bottom: 216 }, true)
  const focused = assertTipInsideViewport(ui.host, 'model list keyboard focus')
  assert.equal(textOf(focused), keyboardText, 'keyboard tooltip equals the pointer tooltip')
  assert.deepEqual(tipGeometryOf(focused), cappedGeometry, 'same box size for the keyboard tooltip')
  heatmapGridOf(ui.host).props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: null })
  assert.equal(ui.calls.length, 1, 'model detail never fetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // The heatmap uses the same display-aware "other" rule as the spending chart:
  // a sub-cent floating-point residual from `day total - listed models` must not
  // render an empty "其他 ¥0.00 / Tokens 0" row. The tooltip and the aria-label
  // read the very same `heatmapModelTipRows`, so both must stay clean.
  const residualFixture = heatmapModelFixture([
    heatmapModelDay('2026-11-19', 'account-a', [
      heatmapModelRow('model-a', 3, 300),
      heatmapModelRow('model-b', 2, 200),
      heatmapModelRow('model-c', 1, 100),
    ], { costCny: 6.000000000000001 }),
  ])
  const residualUi = createUiHarness()
  residualUi.calls[0].resolve(okResponse(residualFixture))
  await flush()
  heatmapHover(residualUi.host, '2026-11-19', 400, 300)
  const residualTip = heatmapTipOf(residualUi.host)
  assert.ok(residualTip)
  assert.equal(textOf(residualTip).includes('spending.other'), false,
    'a sub-cent residual must not render an empty 其他 row in the heatmap')
  assert.ok(textOf(residualTip).includes('heatmap.modelsTitle'),
    'the real model list still renders')
  deepEqual(heatmapTipModelRowTexts(residualTip).map(row => row[0]),
    ['model-a', 'model-b', 'model-c'])
  const residualAria = heatmapCellByDate(residualUi.host, '2026-11-19').props['aria-label']
  assert.equal(residualAria.includes('spending.other'), false,
    'the heatmap accessible name must agree with the tooltip')
  assert.ok(residualAria.includes('heatmap.modelsTitle'))
  residualUi.host.unmount()
  assertNoRuntimeLeft(residualUi)

  // A real cent-level remainder keeps the row (and its exact amount).
  const centFixture = heatmapModelFixture([
    heatmapModelDay('2026-11-19', 'account-a', [
      heatmapModelRow('model-a', 3, 300),
      heatmapModelRow('model-b', 2, 200),
      heatmapModelRow('model-c', 1, 100),
    ], { costCny: 6.02 }),
  ])
  const centUi = createUiHarness()
  centUi.calls[0].resolve(okResponse(centFixture))
  await flush()
  heatmapHover(centUi.host, '2026-11-19', 400, 300)
  const centTip = heatmapTipOf(centUi.host)
  assert.ok(centTip)
  assert.equal(textOf(centTip).includes('spending.other'), true,
    'a real cent-level remainder keeps the 其他 row')
  assert.equal(textOf(centTip).includes('¥0.02'), true,
    'the real remainder keeps its amount')
  assert.ok(heatmapCellByDate(centUi.host, '2026-11-19').props['aria-label']
    .includes('spending.other'), 'the aria-label keeps the real remainder too')
  centUi.host.unmount()
  assertNoRuntimeLeft(centUi)

  // A real token remainder at zero cost also keeps the row, so unattributed
  // usage is never silently dropped by the zero-money guard.
  const tokenFixture = heatmapModelFixture([
    heatmapModelDay('2026-11-19', 'account-a', [
      heatmapModelRow('model-a', 3, 300),
      heatmapModelRow('model-b', 2, 200),
      heatmapModelRow('model-c', 1, 100),
    ], { tokens: 650 }),
  ])
  const tokenUi = createUiHarness()
  tokenUi.calls[0].resolve(okResponse(tokenFixture))
  await flush()
  heatmapHover(tokenUi.host, '2026-11-19', 400, 300)
  const tokenTip = heatmapTipOf(tokenUi.host)
  assert.ok(tokenTip)
  assert.equal(textOf(tokenTip).includes('spending.other'), true,
    'a token-only remainder keeps the 其他 row')
  deepEqual(heatmapTipModelRowTexts(tokenTip).slice(-1), [[
    'spending.other', '¥0.00', 'spending.modelTokens ' + HM(50),
  ]], 'the unattributed 50 tokens stay under other')
  tokenUi.host.unmount()
  assertNoRuntimeLeft(tokenUi)
}
{
  // A short viewport caps the model list and gives it its own scroll container
  // (the overlay stays inside the screen, the annual card never changes size).
  // A scrollable list also freezes where it opened, so the pointer can actually
  // reach the overlay to wheel through it instead of being chased away by the
  // usual 14px follow offset.
  const ui = createUiHarness({ viewport: { width: 1280, height: 300 } })
  ui.calls[0].resolve(okResponse(heatmapModelUiPayload()))
  await flush()
  heatmapHover(ui.host, '2026-11-19', 400, 120)
  const tip = heatmapTipOf(ui.host)
  assert.ok(tip, 'the capped tooltip must still be visible')
  const geometry = tipGeometryOf(tip, 300)
  assert.ok(geometry.natural > geometry.height,
    'the full list is taller than the viewport cap')
  assert.equal(geometry.height, 300 - TIP_EDGE * 2,
    'the box is capped against the viewport, never pushed off screen')
  assert.ok(tip.props.className.includes('qwh-pool-heatmap-tip-scroll'),
    'only an overflowing list gains the internal scroll container')
  const point = heatmapTipPointOf(tip)
  assert.ok(point.y + geometry.height <= 300 - TIP_EDGE + 0.001,
    'the capped box never leaves the viewport')
  // Scrolling the overlay itself (capture-phase document scroll) must keep it
  // open; the user has to be able to wheel the model list.
  const { node } = attachHeatmapTipDom(ui.host)
  ui.documentEvents.dispatch('scroll', { target: node })
  assert.ok(heatmapTipOf(ui.host), 'scrolling inside the scrollable tooltip keeps it open')
  // Same-day pointer movement must not move the frozen overlay; otherwise the
  // pointer could never catch up with it. Frozen means no React position change
  // and no direct DOM style write at all (the ref wrote the opening position).
  const frozenLeft = node.style.left
  const frozenTop = node.style.top
  const frozenText = heatmapTipTextOf(ui.host)
  assert.equal(frozenLeft, (point.x) + 'px', 'the ref wrote the opening position')
  heatmapMove(ui.host, '2026-11-19', 900, 260)
  deepEqual(heatmapTipPointOf(heatmapTipOf(ui.host)), point,
    'a scrollable tooltip stays frozen at the position it opened')
  assert.equal(node.style.left, frozenLeft,
    'a frozen list never writes a follow position to the DOM')
  assert.equal(node.style.top, frozenTop)
  // The freeze is global: entering or moving over a neighbouring cell must not
  // re-anchor the overlay nor replace its date/content, so the pointer can travel
  // across cells into the overlay and wheel through the list.
  heatmapHover(ui.host, '2026-11-16', 700, 150)
  assert.ok(heatmapTipOf(ui.host), 'crossing to a neighbouring cell keeps the overlay open')
  deepEqual(heatmapTipPointOf(heatmapTipOf(ui.host)), point,
    'entering another cell never re-anchors a frozen list')
  assert.equal(heatmapTipTextOf(ui.host), frozenText,
    'entering another cell never replaces the frozen day/content')
  assert.ok(frozenText.includes('2026-11-19'), 'the frozen tooltip still shows its own day')
  heatmapMove(ui.host, '2026-11-16', 760, 170)
  deepEqual(heatmapTipPointOf(heatmapTipOf(ui.host)), point,
    'moving inside another cell never re-anchors a frozen list')
  assert.equal(heatmapTipTextOf(ui.host), frozenText,
    'moving inside another cell never replaces the frozen day/content')
  assert.equal(node.style.left, frozenLeft, 'no follow write while frozen')
  // Moving the pointer into the scrollable overlay must not count as leaving the
  // grid, otherwise the list could never be scrolled; leaving both closes it.
  const { node: reattached } = attachHeatmapTipDom(ui.host)
  const inside = { tag: 'tooltip-child' }
  reattached.contains = target => target === inside
  heatmapGridOf(ui.host).props.onMouseLeave({ relatedTarget: inside })
  assert.ok(heatmapTipOf(ui.host), 'entering the scrollable tooltip keeps it open')
  assert.equal(typeof heatmapTipOf(ui.host).props.onMouseLeave, 'function',
    'leaving the scrollable tooltip hides it again')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(heatmapTipOf(ui.host), undefined, 'leaving the grid hides the tooltip')
  // Closing unfreezes: the next day opens normally at its own pointer position
  // with its own content.
  heatmapHover(ui.host, '2026-11-16', 700, 150)
  const reopened = assertTipInsideViewport(ui.host, 'reopened unpriced day', 300)
  const reopenedPoint = heatmapTipPointOf(reopened)
  assert.notDeepEqual(reopenedPoint, point, 'after closing, a new day anchors at the new cell')
  assert.equal(reopenedPoint.x, Math.min(700 + TIP_OFFSET,
    VIEWPORT_WIDTH - TIP_MODELS_WIDTH - TIP_EDGE), 'the new anchor uses the model width')
  const reopenedText = heatmapTipTextOf(ui.host)
  assert.ok(reopenedText.includes('2026-11-16'), 'the reopened tooltip shows the new day')
  assert.ok(reopenedText.includes('heatmap.costUnknown'),
    'the new day carries its own unpriced note')
  assert.notEqual(reopenedText, frozenText, 'the reopened tooltip shows different content')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(heatmapTipOf(ui.host), undefined)
  // A short (non-scrollable) list is never frozen: it follows the pointer on the
  // same day (a direct DOM write) and switches days on enter/move.
  heatmapHover(ui.host, '2026-11-17', 400, 120)
  const shortBefore = heatmapTipPointOf(heatmapTipOf(ui.host))
  const { node: shortNode } = attachHeatmapTipDom(ui.host)
  heatmapMove(ui.host, '2026-11-17', 520, 160)
  assert.equal(shortNode.style.left, (520 + TIP_OFFSET) + 'px',
    'a short tooltip keeps following the pointer on the same day')
  assert.notEqual(shortNode.style.top, undefined)
  assert.equal(heatmapTipPointOf(heatmapTipOf(ui.host)).x, shortBefore.x,
    'the follow is a DOM write, not a React state update')
  assertTipInsideViewport(ui.host, 'short tooltip', 300)
  heatmapHover(ui.host, '2026-11-18', 480, 180)
  assert.ok(heatmapTipTextOf(ui.host).includes('2026-11-18'),
    'a short tooltip still switches to the newly entered day')
  assertTipInsideViewport(ui.host, 'short tooltip after day switch', 300)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // No model capability: an intermediate gateway (daily cost but no model
  // detail) keeps the exact cost-only tooltip and the old box variants.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapCostUiPayload()))
  await flush()
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  const tip = assertTipInsideViewport(ui.host, 'intermediate gateway')
  assert.equal(tip.props.className.includes('qwh-pool-heatmap-tip-models'), false)
  assert.equal(tip.props.className.includes('qwh-pool-heatmap-tip-scroll'), false)
  const text = heatmapTipTextOf(ui.host)
  assert.equal(text.includes('heatmap.modelsTitle'), false,
    'a cost-only gateway never fabricates a model list')
  assert.equal(text.includes('spending.other'), false)
  deepEqual(heatmapTipOrderOf(ui.host),
    ['heatmap.cost', 'note', 'heatmap.tokensUnit', 'heatmap.requestsUnit'])
  const day = heatmapCellByDate(ui.host, '2026-11-15')
  assert.equal(day.props['aria-label'].includes('heatmap.modelsTitle'), false)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A zero-usage day on a model-capable gateway has nothing to list, so it keeps
  // the exact legacy box (200px wide, 89px tall with the cost line) instead of
  // reserving the wider model variant, and near the right edge it clamps with
  // that legacy width.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapModelUiPayload()))
  await flush()
  heatmapHover(ui.host, '2026-11-10', 400, 300)
  const tip = assertTipInsideViewport(ui.host, 'model-capable zero day')
  assert.equal(tip.props.className.includes('qwh-pool-heatmap-tip-models'), false,
    'no model rows means no wider model variant')
  assert.equal(tip.props.className.includes('qwh-pool-heatmap-tip-scroll'), false)
  assert.equal(heatmapTipTextOf(ui.host).includes('heatmap.modelsTitle'), false)
  assert.equal(tipGeometryOf(tip).natural, TIP_COST_HEIGHT,
    'the day keeps its four-line legacy box')
  deepEqual(heatmapTipPointOf(tip), { x: 400 + TIP_OFFSET, y: 300 + TIP_OFFSET })
  heatmapMove(ui.host, '2026-11-10', VIEWPORT_WIDTH - 10, 300)
  const clamped = heatmapTipOf(ui.host)
  assert.equal(heatmapTipPointOf(clamped).x, VIEWPORT_WIDTH - 10 - TIP_WIDTH - TIP_OFFSET,
    'the clamp uses the legacy width for a day without a model list')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: the annual-usage account scope is a custom DSH listbox, never the native
// select whose OS popup is an opaque white system menu
// ---------------------------------------------------------------------------
{
  // Structure and semantics: a select-only combobox trigger plus a listbox with
  // complete dynamic/archived options, one selected+active current account and
  // a business check on that row; the popup escapes the card and its scroller.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  const { picker } = openHeatmapPickerByClick(ui.host)
  assert.equal(picker.props.role, 'listbox')
  assert.equal(picker.props['aria-label'], 'heatmap.selectLabel')
  const trigger = heatmapSelectButtonOf(ui.host)
  assert.equal(trigger.props.role, 'combobox')
  assert.equal(trigger.props['aria-expanded'], true)
  assert.equal(trigger.props['aria-controls'], 'qwh-heatmap-account-listbox')
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-select-open').length, 1,
    'the open trigger keeps a business border/fill state')
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-select-icon-open').length, 1,
    'the open chevron direction changes')
  const options = heatmapPickerOptionsOf(ui.host)
  assert.equal(options.length, 6, 'all + every dynamic and archived account')
  deepEqual(options.map(node => node.props.id), [
    'qwh-heatmap-account-listbox-option-all',
    'qwh-heatmap-account-listbox-option-account-a',
    'qwh-heatmap-account-listbox-option-account-b',
    'qwh-heatmap-account-listbox-option-account-c',
    'qwh-heatmap-account-listbox-option-account-1a2b',
    'qwh-heatmap-account-listbox-option-account-9f3c',
  ])
  deepEqual(options.map(node => textOf(node)),
    ['heatmap.allAccounts', '账号A', '账号B', '账号C', '新同学', '已用尽'])
  for (const option of options) {
    assert.equal(option.props.role, 'option')
    assert.equal(option.props['aria-selected'], option.props.id.endsWith('-all'),
      'only the current scope is marked selected')
    assert.ok(option.props.className.includes('qwh-pool-heatmap-picker-option'))
    assert.equal([...walk(option)].filter(node => typeof node.type === 'function'
      && node.type.name === 'CheckIcon').length,
    option.props['aria-selected'] ? 1 : 0,
    'the business check marks only the selected row')
    assert.equal([...walk(option)].filter(node => typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('qwh-pool-heatmap-picker-check')).length, 1,
    'every row keeps the same check slot so labels align')
  }
  const selected = heatmapPickerSelectedOptionOf(ui.host)
  assert.equal(selected.props.id, 'qwh-heatmap-account-listbox-option-all')
  assert.ok(selected.props.className.includes('qwh-pool-heatmap-picker-option-selected'),
    'the selected row uses the business-selected styling hook')
  const active = heatmapPickerActiveOptionOf(ui.host)
  assert.equal(active.props.id, selected.props.id, 'the current account is active on open')
  assert.equal(trigger.props['aria-activedescendant'], active.props.id)
  // The fixed popup is rendered at the page root, never inside the card or the
  // page scroller that could clip it.
  const pageScroll = classNodes(ui.host, 'qwh-pool-scroll')[0]
  const card = heatmapCardOf(ui.host)
  assert.ok(![...walk(pageScroll)].includes(picker), 'the fixed popup must escape the page scroller')
  assert.ok(![...walk(card)].includes(picker), 'the fixed popup must escape the heatmap card')
  assert.equal(ui.calls.length, 1, 'opening the picker never fetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Geometry: below the trigger by default (208px wide, right-aligned), above
  // when the lower half is full, width following the trigger inside 208-240px,
  // and hard 8px viewport margins on the left/right/bottom edges.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  openHeatmapPickerByClick(ui.host)
  deepEqual(heatmapPickerRectOf(ui.host),
    { left: 760, top: 158, width: 208, maxHeight: 217 })
  heatmapSelectPress(ui.host, 'Escape')
  // A trigger at its real 240px max-width keeps the popup at 240px (the wide
  // branch is reachable with the shipped CSS, not only with a fake DOM rect).
  openHeatmapPickerByClick(ui.host,
    { left: 700, top: 120, right: 940, bottom: 152, width: 240, height: 32 })
  deepEqual(heatmapPickerRectOf(ui.host),
    { left: 700, top: 158, width: 240, maxHeight: 217 })
  heatmapSelectPress(ui.host, 'Escape')
  // Trigger low on the page: flip above with the same 6px trigger gap.
  openHeatmapPickerByClick(ui.host,
    { left: 800, top: 700, right: 968, bottom: 732, width: 168, height: 32 })
  deepEqual(heatmapPickerRectOf(ui.host),
    { left: 760, top: 477, width: 208, maxHeight: 217 })
  heatmapSelectPress(ui.host, 'Escape')
  // Trigger near the right edge: the popup's left edge clamps to the 8px margin.
  openHeatmapPickerByClick(ui.host,
    { left: 1240, top: 400, right: 1300, bottom: 432, width: 60, height: 32 })
  const rightEdge = heatmapPickerRectOf(ui.host)
  deepEqual(rightEdge, { left: 1064, top: 438, width: 208, maxHeight: 217 })
  assert.ok(rightEdge.left + rightEdge.width <= 1280 - 8, 'the right edge keeps the viewport margin')
  heatmapSelectPress(ui.host, 'Escape')
  // Opening from the keyboard uses the same trigger-rect path.
  const focusRect = { left: 300, top: 260, right: 468, bottom: 292, width: 168, height: 32 }
  const event = heatmapSelectPress(ui.host, 'ArrowDown', {
    currentTarget: { getBoundingClientRect: () => focusRect },
  })
  assert.equal(event.prevented, true)
  deepEqual(heatmapPickerRectOf(ui.host),
    { left: 260, top: 298, width: 208, maxHeight: 217 })
  heatmapSelectPress(ui.host, 'Escape')
  assert.equal(ui.calls.length, 1, 'positioning never fetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A long account list is capped at 320px and scrolls internally; on a short
  // viewport the fixed popup still stays between the 8px margins instead of
  // running off screen.
  const manyPayload = heatmapManyAccountsPayload()
  assert.equal(core.normalizeDashboard(manyPayload, {}).accounts.length, 15)
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(manyPayload))
  await flush()
  openHeatmapPickerByClick(ui.host)
  assert.equal(heatmapPickerOptionsOf(ui.host).length, 16, 'all 15 accounts stay listed')
  const box = heatmapPickerRectOf(ui.host)
  assert.equal(box.width, 208)
  assert.equal(box.maxHeight, 320, '16 options are capped at the 320px scroll box')
  assert.ok(box.top >= 8 && box.top + box.maxHeight <= 800 - 8,
    'the capped popup sits inside the viewport margins')
  heatmapSelectPress(ui.host, 'Escape')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
  // Short viewport: 400px tall still fits the 320px list between the margins.
  const small = createUiHarness({ viewport: { width: 600, height: 400 } })
  small.calls[0].resolve(okResponse(manyPayload))
  await flush()
  openHeatmapPickerByClick(small.host,
    { left: 400, top: 200, right: 568, bottom: 232, width: 168, height: 32 })
  const smallBox = heatmapPickerRectOf(small.host)
  assert.equal(smallBox.maxHeight, 320)
  assert.ok(smallBox.left >= 8 && smallBox.left + smallBox.width <= 600 - 8,
    'the short-viewport popup keeps the horizontal margins')
  assert.ok(smallBox.top >= 8 && smallBox.top + smallBox.maxHeight <= 400 - 8,
    'the short-viewport popup keeps the vertical margins')
  assert.equal(heatmapPickerSelectedOptionOf(small.host).props.id,
    'qwh-heatmap-account-listbox-option-all')
  assert.equal(small.calls.length, 1, 'a long list never fetches')
  small.host.unmount()
  assertNoRuntimeLeft(small)
}
{
  // scrollIntoView({block:'nearest'}): opening with the selected account at the
  // end of a long list, and every ArrowUp/ArrowDown/Home/End move, keeps the
  // active option visible. The popup's own scroll is allowed, so this is the
  // only guard that the highlighted row never hides below the 320px fold.
  const manyPayload = heatmapManyAccountsPayload()
  const lastId = 'qwh-heatmap-account-listbox-option-account-x12'
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(manyPayload))
  await flush()
  // Choose the last account, then reopen: the popup opens with it active and
  // scrolls it into view. The stable per-id refs keep the fake DOM nodes
  // registered across the close, so the open effect sees the last option.
  openHeatmapPickerByClick(ui.host)
  const scrollCalls = attachHeatmapPickerOptionDoms(ui.host)
  pickHeatmapAccount(ui.host, 'account-x12')
  scrollCalls.length = 0
  openHeatmapPickerByClick(ui.host)
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, lastId)
  deepEqual(scrollCalls, [{ id: lastId, scrollOptions: { block: 'nearest' } }],
    'opening at the end of a long list reveals the selected option')
  // Keyboard moves scroll the newly active row, not the old one.
  scrollCalls.length = 0
  heatmapSelectPress(ui.host, 'ArrowUp')
  deepEqual(scrollCalls, [{
    id: 'qwh-heatmap-account-listbox-option-account-x11',
    scrollOptions: { block: 'nearest' },
  }])
  scrollCalls.length = 0
  heatmapSelectPress(ui.host, 'ArrowDown')
  deepEqual(scrollCalls.map(call => call.id), [lastId])
  scrollCalls.length = 0
  heatmapSelectPress(ui.host, 'Home')
  deepEqual(scrollCalls.map(call => call.id),
    ['qwh-heatmap-account-listbox-option-all'])
  scrollCalls.length = 0
  heatmapSelectPress(ui.host, 'End')
  deepEqual(scrollCalls.map(call => call.id), [lastId])
  // Fake DOM guards: an option without scrollIntoView and one that throws must
  // never break keyboard navigation.
  heatmapSelectPress(ui.host, 'Escape')
  openHeatmapPickerByClick(ui.host)
  attachHeatmapPickerOptionDoms(ui.host, { missingScroll: true })
  heatmapSelectPress(ui.host, 'ArrowDown')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id,
    'qwh-heatmap-account-listbox-option-all',
  'a node without scrollIntoView still navigates (Down from the last wraps)')
  heatmapSelectPress(ui.host, 'Escape')
  openHeatmapPickerByClick(ui.host)
  attachHeatmapPickerOptionDoms(ui.host, { throwing: true })
  heatmapSelectPress(ui.host, 'Home')
  heatmapSelectPress(ui.host, 'ArrowDown')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id,
    'qwh-heatmap-account-listbox-option-account-a',
  'a throwing scrollIntoView is swallowed and navigation continues')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
  assert.equal(ui.calls.length, 1, 'scrolling the active option never fetches')
}
{
  // Mouse: hover moves the active row without changing the selection, clicking
  // a row selects locally, closes the popup and returns focus to the trigger;
  // reopening starts from the new current account.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  const node = attachHeatmapSelectDom(ui.host, SELECT_RECT)
  heatmapSelectButtonOf(ui.host).props.onClick({})
  const hovered = heatmapPickerOptionsOf(ui.host)
    .find(option => option.props.id === 'qwh-heatmap-account-listbox-option-account-b')
  hovered.props.onMouseEnter()
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, hovered.props.id)
  assert.equal(heatmapPickerSelectedOptionOf(ui.host).props.id,
    'qwh-heatmap-account-listbox-option-all', 'hover alone never changes the selection')
  assert.equal(heatmapSelectButtonOf(ui.host).props['aria-activedescendant'], hovered.props.id)
  // Pressing in the popup padding/scroll area must not blur the trigger (which
  // would silently kill the keyboard while the listbox stays open). The fix is
  // a mousedown default-prevent, not a stopPropagation that could break the
  // existing outside-click/scroll listeners.
  const paddingDown = {
    prevented: false,
    stopped: false,
    preventDefault() { paddingDown.prevented = true },
    stopPropagation() { paddingDown.stopped = true },
  }
  heatmapPickerOf(ui.host).props.onMouseDown(paddingDown)
  assert.equal(paddingDown.prevented, true,
    'the popup padding/scroll area must keep DOM focus on the trigger')
  assert.equal(paddingDown.stopped, false,
    'the fix must not add an unnecessary stopPropagation')
  assert.ok(heatmapPickerOf(ui.host), 'preventing mousedown must not close the picker')
  // Clicking the archived account: local selection, closed popup, focus back.
  heatmapPickerOptionsOf(ui.host)
    .find(option => option.props.id === 'qwh-heatmap-account-listbox-option-account-9f3c')
    .props.onClick()
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '已用尽')
  assert.equal(node.focused, 1, 'choosing an option returns focus to the trigger')
  const closedTrigger = heatmapSelectButtonOf(ui.host)
  assert.equal(closedTrigger.props['aria-expanded'], false)
  assert.equal(closedTrigger.props['aria-controls'], undefined)
  assert.equal(ui.calls.length, 1, 'choosing an account never fetches')
  // Reopening starts with the current account both selected and active.
  openHeatmapPickerByClick(ui.host)
  const selected = heatmapPickerSelectedOptionOf(ui.host)
  assert.equal(selected.props.id, 'qwh-heatmap-account-listbox-option-account-9f3c')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, selected.props.id)
  assert.equal([...walk(selected)].filter(item => typeof item.type === 'function'
    && item.type.name === 'CheckIcon').length, 1)
  const aggregate = heatmapPickerOptionsOf(ui.host)
    .find(option => option.props.id === 'qwh-heatmap-account-listbox-option-all')
  assert.equal([...walk(aggregate)].filter(item => typeof item.type === 'function'
    && item.type.name === 'CheckIcon').length, 0)
  // Choosing "all" goes back to the aggregate scope; still no request.
  pickHeatmapAccount(ui.host, 'all')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), 'heatmap.allAccounts')
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Full keyboard: Enter/Space/ArrowDown/ArrowUp open with the current account
  // active, Up/Down wrap, Home/End jump, Enter/Space choose, Escape closes
  // without a change, Tab closes without trapping focus, and no key fetches.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  const node = attachHeatmapSelectDom(ui.host, SELECT_RECT)
  const firstId = 'qwh-heatmap-account-listbox-option-all'
  const secondId = 'qwh-heatmap-account-listbox-option-account-a'
  const lastId = 'qwh-heatmap-account-listbox-option-account-9f3c'
  // Enter opens: the key is consumed so it cannot reach a card menu or grid.
  let event = heatmapSelectPress(ui.host, 'Enter')
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true, 'picker keys must not bubble into another menu/grid handler')
  assert.ok(heatmapPickerOf(ui.host))
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, firstId)
  // Down/Up walk with wrapping and update aria-activedescendant.
  heatmapSelectPress(ui.host, 'ArrowDown')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, secondId)
  heatmapSelectPress(ui.host, 'ArrowUp')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, firstId)
  heatmapSelectPress(ui.host, 'ArrowUp')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, lastId,
    'Up from the first option wraps to the last')
  heatmapSelectPress(ui.host, 'ArrowDown')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, firstId,
    'Down from the last option wraps to the first')
  heatmapSelectPress(ui.host, 'End')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, lastId)
  heatmapSelectPress(ui.host, 'Home')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, firstId)
  assert.equal(heatmapSelectButtonOf(ui.host).props['aria-activedescendant'], firstId)
  // Escape closes with no change and restores focus to the trigger.
  event = heatmapSelectPress(ui.host, 'Escape')
  assert.equal(event.prevented, true)
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), 'heatmap.allAccounts')
  assert.equal(node.focused, 1)
  assert.equal(ui.calls.length, 1)
  // Tab closes without preventing Tab: focus must move on, not get trapped.
  heatmapSelectPress(ui.host, 'ArrowDown')
  assert.ok(heatmapPickerOf(ui.host))
  const tab = heatmapSelectPress(ui.host, 'Tab')
  assert.equal(tab.prevented, false, 'Tab must not be trapped by the picker')
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(node.focused, 1, 'Tab must not pull focus back to the trigger')
  // Space opens; Down+Space chooses the active account and returns focus.
  event = heatmapSelectPress(ui.host, ' ')
  assert.equal(event.prevented, true)
  heatmapSelectPress(ui.host, 'ArrowDown')
  heatmapSelectPress(ui.host, ' ')
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '账号A')
  assert.equal(node.focused, 2)
  // ArrowDown opens directly; Enter chooses the already-current active row.
  event = heatmapSelectPress(ui.host, 'ArrowDown')
  assert.equal(event.prevented, true)
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, secondId)
  heatmapSelectPress(ui.host, 'Enter')
  assert.equal(heatmapPickerOf(ui.host), undefined, 'Enter chooses and closes')
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), '账号A')
  assert.equal(node.focused, 3)
  // ArrowUp also opens with the current account, never the last one.
  heatmapSelectPress(ui.host, 'ArrowUp')
  assert.equal(heatmapPickerActiveOptionOf(ui.host).props.id, secondId)
  heatmapSelectPress(ui.host, 'Escape')
  assert.equal(ui.calls.length, 1, 'the picker keyboard never refetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Pointer-outside, page/internal scroll and window resize dismiss the popup;
  // every listener is removed on close and unmount. A pointer inside the
  // trigger/popup is not "outside".
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  const node = attachHeatmapSelectDom(ui.host, SELECT_RECT)
  heatmapSelectButtonOf(ui.host).props.onClick({})
  assert.equal(ui.documentEvents.count('mousedown'), 1)
  assert.equal(ui.documentEvents.count('scroll'), 1)
  assert.equal(ui.windowEvents.count('resize'), 1)
  // Scrolling the popup's own option list must not self-dismiss, or a long
  // account list could never be scrolled; a page/heatmap-internal scroll does.
  heatmapPickerOf(ui.host).props.ref({ contains: target => target !== null && target.inside === true })
  ui.documentEvents.dispatch('scroll', { target: { inside: true } })
  assert.ok(heatmapPickerOf(ui.host), 'scrolling inside the popup keeps it open')
  assert.equal(ui.documentEvents.count('scroll'), 1)
  ui.documentEvents.dispatch('scroll', { target: { inside: false } })
  assert.equal(heatmapPickerOf(ui.host), undefined, 'a page/internal scroll dismisses the popup')
  assert.equal(ui.documentEvents.count(), 0)
  // Reopen for the pointer-outside checks.
  heatmapSelectButtonOf(ui.host).props.onClick({})
  assert.equal(ui.documentEvents.count('mousedown'), 1)
  ui.documentEvents.dispatch('mousedown', { target: { closest: () => ({}) } })
  assert.ok(heatmapPickerOf(ui.host), 'a pointer inside the trigger/popup keeps it open')
  assert.equal(node.focused, 0)
  // Outside: close without stealing focus back to the trigger.
  ui.documentEvents.dispatch('mousedown', { target: { closest: () => null } })
  assert.equal(heatmapPickerOf(ui.host), undefined)
  assert.equal(node.focused, 0, 'an outside click owns focus, so it is not pulled back')
  assert.equal(ui.documentEvents.count(), 0, 'every listener is removed after dismissal')
  assert.equal(ui.windowEvents.count(), 0)
  // A page/inner scroll dismisses it and removes the listeners.
  heatmapSelectButtonOf(ui.host).props.onClick({})
  assert.equal(ui.documentEvents.count('scroll'), 1)
  ui.documentEvents.dispatch('scroll', {})
  assert.equal(heatmapPickerOf(ui.host), undefined, 'scroll dismisses the popup')
  assert.equal(ui.documentEvents.count('scroll'), 0)
  assert.equal(ui.windowEvents.count('resize'), 0)
  // Window resize dismisses it too.
  heatmapSelectButtonOf(ui.host).props.onClick({})
  ui.windowEvents.dispatch('resize', {})
  assert.equal(heatmapPickerOf(ui.host), undefined, 'resize dismisses the popup')
  assert.equal(ui.documentEvents.count(), 0)
  // Unmounting while open removes every document/window listener and timer.
  heatmapSelectButtonOf(ui.host).props.onClick({})
  assert.ok(heatmapPickerOf(ui.host))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Opening the account picker drops the day tooltip; opening the account
  // context menu closes the picker, so two overlays never fight for input.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapUiPayload()))
  await flush()
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.ok(heatmapTipOf(ui.host))
  openHeatmapPickerByClick(ui.host)
  assert.equal(heatmapTipOf(ui.host), undefined, 'opening the picker closes the day tooltip')
  assert.equal(ui.documentEvents.count('scroll'), 1, 'only the picker keeps a scroll listener')
  // While the picker owns the overlay layer, pointer hover/move over a cell
  // underneath must not raise the z-index-1100 day tooltip above the listbox.
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  heatmapMove(ui.host, '2026-11-15', 420, 320)
  assert.equal(heatmapTipOf(ui.host), undefined,
    'cell hover/move must not show a tooltip above the open listbox')
  assert.equal(ui.documentEvents.count('scroll'), 1, 'the picker scroll listener is untouched')
  // Right-clicking an account row takes over: the picker closes first.
  openRowMenu(ui.host, 'account-a')
  assert.equal(heatmapPickerOf(ui.host), undefined,
    'opening the account context menu closes the picker')
  assert.equal(ui.documentEvents.count('mousedown'), 1,
    'the context menu is the only remaining overlay listener owner')
  assert.equal(menuNodeOf(ui.host).props.role, 'menu')
  // Dismiss the menu, then open the picker: the menu must be gone first.
  ui.windowEvents.dispatch('resize', {})
  assert.equal(menuNodeOf(ui.host), undefined)
  openHeatmapPickerByClick(ui.host)
  assert.ok(heatmapPickerOf(ui.host))
  assert.equal(menuNodeOf(ui.host), undefined, 'the picker never leaves an account menu open')
  heatmapSelectPress(ui.host, 'Escape')
  // Closing the picker restores the normal day tooltip behaviour.
  heatmapHover(ui.host, '2026-11-15', 400, 300)
  assert.ok(heatmapTipOf(ui.host), 'closing the picker restores the day tooltip')
  heatmapGridOf(ui.host).props.onMouseLeave({})
  assert.equal(ui.documentEvents.count(), 0)
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// Artifact audit: only heatmap-internal scrolling, DSH theme tokens only, no
// new dependency/polling, existing 900/640 responsive rules untouched
// ---------------------------------------------------------------------------
{
  const css = heatmapCssText()
  assert.match(composedArtifact, /\.qwh-pool-heatmap\{[^}]*min-width:0/)
  // Bigger, responsive cells: the old fixed 10px square is replaced by 53 equal
  // 1fr columns with a 12px floor, a 4px gap, a 3px radius and square cells.
  assert.match(css, /--qwh-heatmap-gap:4px/)
  assert.match(css, /--qwh-heatmap-gutter:32px/)
  assert.match(css, /--qwh-heatmap-gutter-gap:10px/)
  assert.match(css, /--qwh-heatmap-cell-min:12px/)
  assert.match(css, /--qwh-heatmap-cell-radius:3px/)
  assert.doesNotMatch(css, /--qwh-heatmap-cell:10px/, 'the cramped fixed 10px cell must be gone')
  assert.match(css, /\.qwh-pool-heatmap-grid\{[^}]*grid-template-columns:repeat\(53,minmax\(0,1fr\)\)/)
  assert.match(css, /\.qwh-pool-heatmap-grid\{[^}]*grid-template-rows:repeat\(7,auto\)/)
  assert.match(css, /\.qwh-pool-heatmap-grid\{[^}]*grid-auto-flow:column/)
  assert.match(css, /\.qwh-pool-heatmap-grid\{[^}]*gap:var\(--qwh-heatmap-gap\)/)
  assert.match(css, /\.qwh-pool-heatmap-cell\{[^}]*aspect-ratio:1/)
  assert.match(css, /\.qwh-pool-heatmap-cell\{[^}]*border-radius:var\(--qwh-heatmap-cell-radius\)/)
  // The chart fills the card width and only drops to internal scrolling below
  // the responsive minimum.
  assert.match(css, /\.qwh-pool-heatmap-scroll\{[^}]*overflow-x:auto/)
  assert.match(css, /\.qwh-pool-heatmap-scroll\{[^}]*overflow-y:hidden/)
  // Outset highlight rings (1.5px hover box-shadow, 1px-offset 2px focus
  // outline) are ink overflow and never extend the scrollable area, so the
  // scroller must reserve a 4px right/bottom paint gutter; without it the
  // bottom ring edge of the last row and the right ring edge of the last
  // column are clipped at the scroller's padding box.
  assert.match(css, /\.qwh-pool-heatmap-scroll\{[^}]*padding:0 4px 4px 0/,
    'the scroller must keep a right/bottom paint gutter for the highlight rings')
  assert.match(css, /\.qwh-pool-heatmap-cell:not\(\.qwh-pool-heatmap-cell-future\):hover\{[^}]*box-shadow:0 0 0 1\.5px/,
    'the hover ring stays a 1.5px outset shadow covered by the 4px gutter')
  assert.match(css, /\.qwh-pool-heatmap-cell:focus-visible\{[^}]*outline-offset:1px/,
    'the focus ring stays 1px offset + 2px outline = 3px, covered by the 4px gutter')
  assert.match(css, /\.qwh-pool-heatmap-chart\{[^}]*width:100%/)
  assert.match(css, /\.qwh-pool-heatmap-chart\{[^}]*min-width:calc\(var\(--qwh-heatmap-gutter\) \+ var\(--qwh-heatmap-gutter-gap\) \+ 53 \* var\(--qwh-heatmap-cell-min\) \+ 52 \* var\(--qwh-heatmap-gap\)\)/)
  // Month row and grid row share the gutter columns and the 53 equal day
  // columns (same gap), so month labels sit exactly above their weeks; the
  // weekday gutter rows mirror the 7 cell rows.
  for (const selector of ['qwh-pool-heatmap-months-row', 'qwh-pool-heatmap-main']) {
    const rule = new RegExp('\\.' + selector + '\\{[^}]*grid-template-columns:var\\(--qwh-heatmap-gutter\\) minmax\\(0,1fr\\)')
    assert.match(css, rule, selector + ' must share the gutter columns')
    const gapRule = new RegExp('\\.' + selector + '\\{[^}]*column-gap:var\\(--qwh-heatmap-gutter-gap\\)')
    assert.match(css, gapRule, selector + ' must share the gutter gap')
  }
  assert.match(css, /\.qwh-pool-heatmap-months\{[^}]*grid-template-columns:repeat\(53,minmax\(0,1fr\)\)/)
  assert.match(css, /\.qwh-pool-heatmap-months\{[^}]*column-gap:var\(--qwh-heatmap-gap\)/)
  assert.match(css, /\.qwh-pool-heatmap-weekdays\{[^}]*grid-template-rows:repeat\(7,minmax\(0,1fr\)\)/)
  assert.match(css, /\.qwh-pool-heatmap-weekdays\{[^}]*row-gap:var\(--qwh-heatmap-gap\)/)
  assert.match(css, /\.qwh-pool-heatmap-weekday\{[^}]*justify-content:flex-end/)
  assert.match(css, /\.qwh-pool-heatmap-month\{[^}]*overflow:hidden/)
  assert.match(css, /\.qwh-pool-heatmap-month\{[^}]*white-space:nowrap/)
  // The legend is indented by the same gutter as the day grid, so the month
  // band, the weekday+grid band and the legend all line up on one left edge.
  // Its 8px top margin + the scroller's 4px bottom paint padding keep the
  // visible grid-to-legend gap at the original 12px (no card-height change).
  assert.match(css, /\.qwh-pool-heatmap-legend\{[^}]*margin:8px 0 0 calc\(var\(--qwh-heatmap-gutter\) \+ var\(--qwh-heatmap-gutter-gap\)\)/)
  assert.match(css, /\.qwh-pool-heatmap-legend-swatches\{[^}]*grid-template-columns:repeat\(5,12px\)/)
  // Custom DSH account picker, never a native select: the pill trigger keeps its
  // 32px geometry/token border/fill, and the popup is a rounded menu surface
  // with prominent elevation, 6px padding and 34px options. Every color is a
  // theme token; there is no white/system background and no native option row.
  assert.match(css, /\.qwh-pool-heatmap-select\{[^}]*height:32px/)
  assert.match(css, /\.qwh-pool-heatmap-select\{[^}]*border:0\.5px solid var\(--dsw-alias-border-l3\)/)
  assert.match(css, /\.qwh-pool-heatmap-select\{[^}]*border-radius:16px/)
  assert.match(css, /\.qwh-pool-heatmap-select\{[^}]*background:var\(--dsw-alias-button-elevated-fill\)/)
  assert.match(css, /\.qwh-pool-heatmap-select\{[^}]*max-width:240px/,
    'the trigger must reach 240px so the popup 208-240px width range is real')
  assert.match(css, /\.qwh-pool-heatmap-select\{[^}]*cursor:pointer/)
  assert.doesNotMatch(css, /\.qwh-pool-heatmap-select\{[^}]*appearance:none/,
    'the trigger is a button now, so it no longer hides a native select')
  assert.match(css, /\.qwh-pool-heatmap-select:hover\{[^}]*background:var\(--dsw-alias-interactive-bg-hover\)/)
  // Minimal specificity model for this cascade: a lone class (0,1,0) loses to
  // class+pseudo-class (0,2,0), so the open state must also be class+class and
  // appear after :hover to win the equal-specificity tie. This is the actual
  // regression that made the open business border invisible while hovering.
  const selectorSpecificity = selector => {
    const ids = (selector.match(/#[\w-]+/g) || []).length
    const classes = (selector.match(/\.[\w-]+/g) || []).length
    const pseudoClasses = (selector.match(/(^|[^:]):(?!:)[\w-]+/g) || []).length
    return ids * 100 + (classes + pseudoClasses) * 10
  }
  const hoverRuleIndex = css.indexOf('.qwh-pool-heatmap-select:hover{')
  const openRuleIndex = css.indexOf('.qwh-pool-heatmap-select.qwh-pool-heatmap-select-open{')
  assert.ok(hoverRuleIndex >= 0, 'the trigger :hover rule must exist')
  assert.ok(openRuleIndex > hoverRuleIndex,
    'the open rule must come after :hover so equal specificity resolves to the business border')
  assert.ok(selectorSpecificity('.qwh-pool-heatmap-select.qwh-pool-heatmap-select-open')
    >= selectorSpecificity('.qwh-pool-heatmap-select:hover'),
  'the open rule must not be outranked by :hover (the old 0,1,0 rule lost)')
  assert.ok(!css.includes('\n.qwh-pool-heatmap-select-open{'),
    'a lone (0,1,0) .qwh-pool-heatmap-select-open rule must never return')
  assert.match(css, /\.qwh-pool-heatmap-select\.qwh-pool-heatmap-select-open\{[^}]*border-color:var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.qwh-pool-heatmap-select\.qwh-pool-heatmap-select-open\{[^}]*background:var\(--dsw-alias-interactive-bg-hover\)/)
  assert.match(css, /\.qwh-pool-heatmap-select:focus-visible\{[^}]*outline:2px solid var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.qwh-pool-heatmap-select-icon\{[^}]*pointer-events:none/)
  assert.match(css, /\.qwh-pool-heatmap-select-icon-open\{[^}]*transform:rotate\(180deg\)/)
  assert.doesNotMatch(css, /\.qwh-pool-heatmap-select-icon-open\{[^}]*transition/,
    'Reduced Motion: the open chevron changes direction without an animation')
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*position:fixed/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*z-index:1000/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*box-sizing:border-box/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*max-height:min\(320px,calc\(100vh - 16px\)\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*padding:6px/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*border:0\.5px solid var\(--dsw-alias-border-l2\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*border-radius:var\(--dsw-radius-md\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*background:var\(--dsw-specific-menu\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*box-shadow:var\(--dsw-elevation-prominent\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker\{[^}]*overflow-y:auto/)
  assert.match(css, /\.qwh-pool-heatmap-picker-option\{[^}]*min-height:34px/)
  assert.match(css, /\.qwh-pool-heatmap-picker-option\{[^}]*border-radius:var\(--dsw-radius-sm\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker-option-active\{[^}]*background:var\(--dsw-alias-interactive-bg-hover\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker-option-selected[^}]*\{[^}]*background:var\(--dsw-alias-state-business-tertiary\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker-option-selected[^}]*\{[^}]*color:var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.qwh-pool-heatmap-picker-check\{[^}]*color:var\(--dsw-alias-state-business-primary\)/)
  // The geometry constants mirror the CSS box: 34px rows, 6px padding, 1px
  // border, a 320px cap and 8px viewport margins.
  assert.ok(composedArtifact.includes('HEATMAP_PICKER_ITEM_HEIGHT = 34'))
  assert.ok(composedArtifact.includes('HEATMAP_PICKER_PADDING = 6'))
  assert.ok(composedArtifact.includes('HEATMAP_PICKER_MAX_HEIGHT = 320'))
  assert.ok(composedArtifact.includes('HEATMAP_PICKER_EDGE = 8'))
  // No native select/option survives, so there is no browser-default white
  // popup to patch with color-scheme or option CSS.
  assert.ok(!composedArtifact.includes("h('select'"), 'the native select must be gone')
  assert.ok(!composedArtifact.includes("h('option'"), 'the native option rows must be gone')
  assert.ok(!composedArtifact.includes("type === 'option'"))
  assert.ok(!composedArtifact.includes('color-scheme'))
  // Only theme tokens: no white background and no literal color for the popup.
  assert.doesNotMatch(css, /\bwhite\b(?!-)/)
  assert.doesNotMatch(css, /background:\s*(?:#|rgb|hsl)/)
  assert.doesNotMatch(css, /transition:|animation:/, 'the picker adds no animation')
  // The old fixed top-left day detail line is gone, and no annual-total summary
  // line may replace it above the grid; details are a fixed non-modal,
  // click-through tooltip above the scrollers.
  assert.doesNotMatch(composedArtifact, /qwh-pool-heatmap-detail/)
  assert.doesNotMatch(composedArtifact, /qwh-pool-heatmap-summary/)
  assert.match(css, /\.qwh-pool-heatmap-head\{[^}]*align-items:center/)
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*position:fixed/)
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*z-index:1100/)
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*width:200px/)
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*pointer-events:none/)
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*background-color:var\(--dsw-alias-bg-base\)/) // tooltip is opaque, not the translucent menu token
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*box-shadow:var\(--dsw-elevation-prominent\)/)
  // The CSS box and the clamp constants must be the same real size: 3 x 18px
  // lines + 16px padding + 1px border = 71px for a day, 53px for a future day,
  // 89px with the cost line and 107px when the cost needs the unpriced note.
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*height:71px/)
  assert.match(css, /\.qwh-pool-heatmap-tip-future\{[^}]*height:53px/)
  assert.match(css, /\.qwh-pool-heatmap-tip-cost\{[^}]*height:89px/)
  assert.match(css, /\.qwh-pool-heatmap-tip-cost-unpriced\{[^}]*height:107px/)
  assert.match(css, /\.qwh-pool-heatmap-tip-note\{[^}]*color:var\(--dsw-alias-label-caption\)/)
  assert.ok(composedArtifact.includes('HEATMAP_TIP_WIDTH = 200'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_HEIGHT = 71'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_FUTURE_HEIGHT = 53'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_COST_HEIGHT = 89'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_COST_UNPRICED_HEIGHT = 107'))
  assert.doesNotMatch(composedArtifact, /HEATMAP_TIP_HEIGHT = 88/,
    'the stale 88px clamp constant must not return')
  // Per-day model list: primary rows stay 18px, the shared Tokens detail is
  // 16px, and the shared section contributes 8.5px beyond its text line. The
  // wider model variant remains capped with an internal scroller; long model
  // names ellipsize instead of wrapping and breaking the clamp arithmetic.
  assert.ok(composedArtifact.includes('HEATMAP_TIP_LINE_HEIGHT = 18'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_MODEL_DETAIL_HEIGHT = 16'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_SECTION_EXTRA_HEIGHT = 8.5'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_CHROME = 17'))
  // The twelve-model cap lives in the core (HEATMAP_MODEL_TOP, embedded in the
  // composed artifact); the client renders exactly the rows it validated and
  // must not keep a second, unused model cap of its own.
  assert.equal(read('src/client.js').includes('HEATMAP_MODEL_TOP'), false,
    'the client must not keep a second, unused model cap')
  assert.ok(composedArtifact.includes('HEATMAP_TIP_MODELS_WIDTH = 256'))
  assert.ok(composedArtifact.includes('HEATMAP_TIP_MODELS_MAX_HEIGHT = 400'))
  assert.match(css,
    /\.qwh-pool-heatmap-tip-models\{[^}]*width:min\(256px,calc\(100vw - 16px\)\)/,
    'the model tooltip stays inside an ultra-narrow viewport')
  assert.match(css, /\.qwh-pool-heatmap-tip-models\{[^}]*height:auto/)
  assert.match(css,
    /\.qwh-pool-heatmap-tip-models\{[^}]*max-height:min\(400px,calc\(100vh - 16px\)\)/,
    'a long model list is capped against the viewport')
  assert.match(css, /\.qwh-pool-heatmap-tip-scroll\{[^}]*overflow-y:auto/,
    'an overflowing model list scrolls inside the tooltip')
  assert.match(css, /\.qwh-pool-heatmap-tip-scroll\{[^}]*pointer-events:auto/,
    'the scrollable overlay accepts the wheel (the plain tooltip stays click-through)')
  assert.match(css, /\.qwh-pool-heatmap-tip\{[^}]*pointer-events:none/,
    'the normal day tooltip keeps pointer-events:none')
  assert.match(css,
    /\.qwh-pool-heatmap-tip-model-text\{[^}]*overflow:hidden[^}]*text-overflow:ellipsis|\.qwh-pool-heatmap-tip-model-text\{[^}]*text-overflow:ellipsis/,
    'long model names ellipsize so every row stays one 18px line')
  assert.match(css, /\.qwh-pool-heatmap-tip-model-text\{[^}]*white-space:nowrap/)
  assert.match(css, /\.qwh-pool-heatmap-tip-model-name\{[^}]*display:flex/,
    'the heatmap model name hosts the shared color swatch inline')
  assert.match(css, /\.qwh-pool-heatmap-tip-model-name\{[^}]*gap:5px/,
    'the swatch spacing matches the spending tooltip')
  assert.match(css, /\.qwh-pool-heatmap-tip-model-value\{[^}]*font-variant-numeric:tabular-nums/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-row\{[^}]*display:flex/,
    'the bucket Tokens row shares the spending flex layout')
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-row\{[^}]*justify-content:space-between/,
    'the Tokens label and value stay at opposite ends of the row')
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-section\{[^}]*margin:4px 0 0/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-section\{[^}]*padding-top:4px/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-section\{[^}]*border-top:0\.5px solid var\(--dsw-alias-border-l2\)/,
    'the model section reuses the spending top divider')
  assert.doesNotMatch(composedArtifact, /\.qwh-pool-spending-tip-section\{[^}]*border-bottom/,
    'no fictitious model-section bottom divider is added')
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-detail\{[^}]*display:block/,
    'Tokens render as their own block line instead of sharing the spending flex row')
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-detail\{[^}]*padding:0 0 0 13px/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-detail\{[^}]*font-size:11px/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-detail\{[^}]*line-height:16px/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-detail\{[^}]*font-variant-numeric:tabular-nums/)
  // The selected cell keeps a token-colored focus ring and a hover cue.
  assert.match(css, /\.qwh-pool-heatmap-cell:focus-visible\{[^}]*outline:2px solid var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.qwh-pool-heatmap-cell:not\(\.qwh-pool-heatmap-cell-future\):hover\{[^}]*var\(--dsw-alias-label-secondary\)/)
  // Five usage steps: level 0 uses the interactive fill, levels 1-4 are an
  // increasing business-primary/card-fill color-mix; no literal colors at all.
  const mixes = css.match(/color-mix\(in srgb,var\(--dsw-alias-state-business-primary\) \d+%,var\(--dsw-alias-card-fill\)\)/g) || []
  assert.equal(mixes.length, 4, 'the four filled levels use DSH token color-mix only')
  assert.match(css, /\.qwh-pool-heatmap-level-0\{[^}]*var\(--dsw-alias-interactive-bg-hover\)/)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
  assert.doesNotMatch(css, /\brgba?\(/)
  assert.doesNotMatch(css, /\bhsla?\(/)
  // No literal colors anywhere in the renderer, not just the heatmap block. The
  // only exception is the user-chosen brand model colors (contract §5.3:
  // qwen4* = #a855f7, kimi* = #6b7280). Exactly those two string literals are
  // stripped before the scan, so a stray hardcoded theme color still fails.
  const stripBrandColors = text => text.split("'#a855f7'").join('').split("'#6b7280'").join('')
  assert.doesNotMatch(stripBrandColors(composedArtifact), /#[0-9a-fA-F]{3,8}\b/)
  assert.doesNotMatch(composedArtifact, /\brgba?\(/)
  assert.doesNotMatch(composedArtifact, /\bhsla?\(/)
  assert.doesNotMatch(css, /@media/, 'the heatmap must not add its own breakpoint')
  // Existing responsive layout and the page scroll container are untouched.
  assert.match(composedArtifact, /@media\(max-width:900px\)\{[^@]*\.qwh-pool-summary\{/)
  assert.match(composedArtifact, /@media\(max-width:640px\)\{[^@]*\.qwh-pool-content\{padding-inline:20px\}/)
  assert.doesNotMatch(composedArtifact, /\.qwh-pool-page\{[^}]*overflow-x:auto/)
  // No third-party runtime dependency and no polling. requestAnimationFrame is
  // only used for the transient drag preview/edge-scroll choreography, is
  // bounded per gesture and is always cancelled on drop/cancel/unmount.
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.devDependencies, undefined)
  assert.ok(!composedArtifact.includes('setInterval('))
  const rafUses = (composedArtifact.match(/requestAnimationFrame/g) || []).length
  assert.ok(rafUses <= 6, 'rAF must stay limited to the transient drag animation')
  assert.ok(composedArtifact.includes('cancelAnimationFrame'))
}

// ---------------------------------------------------------------------------
// Dictionaries: every new heatmap string exists in both languages
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  const dictionaries = ui.dictionaries.qianwenKeypool
  for (const dictionary of [dictionaries.zh, dictionaries.en]) {
    for (const key of [
      'heatmap.title', 'heatmap.selectLabel', 'heatmap.allAccounts',
      'heatmap.tokensUnit', 'heatmap.requestsUnit', 'heatmap.cost', 'heatmap.costUnknown',
      'heatmap.legendLess', 'heatmap.legendMore',
      'heatmap.future', 'heatmap.gridLabel', 'heatmap.emptyOldGateway',
      'heatmap.emptyDisconnected', 'heatmap.emptyInvalid', 'heatmap.emptyLoading',
      'heatmap.weekday.mon', 'heatmap.weekday.wed', 'heatmap.weekday.fri',
      ...Array.from({ length: 12 }, (unused, index) => 'heatmap.month.' + (index + 1)),
    ]) {
      assert.equal(typeof dictionary[key], 'string', 'heatmap dictionary key missing: ' + key)
      assert.ok(dictionary[key].length > 0, 'heatmap copy must not be empty: ' + key)
    }
  }
  assert.equal(dictionaries.zh['heatmap.title'], '年度用量')
  assert.equal(dictionaries.en['heatmap.title'], 'Annual usage')
  assert.equal(dictionaries.zh['heatmap.allAccounts'], '全部账号')
  assert.equal(dictionaries.en['heatmap.allAccounts'], 'All accounts')
  assert.equal(dictionaries.zh['heatmap.cost'], '消费金额')
  assert.equal(dictionaries.en['heatmap.cost'], 'Spending')
  assert.equal(dictionaries.zh['heatmap.costUnknown'], '含未知价格')
  assert.equal(dictionaries.en['heatmap.costUnknown'], 'includes unpriced usage')
  assert.equal(dictionaries.zh['heatmap.legendLess'], '少')
  assert.equal(dictionaries.zh['heatmap.legendMore'], '多')
  assert.equal(dictionaries.en['heatmap.legendLess'], 'Less')
  assert.equal(dictionaries.en['heatmap.legendMore'], 'More')
  assert.equal(dictionaries.zh['heatmap.weekday.mon'], '周一')
  assert.equal(dictionaries.zh['heatmap.weekday.wed'], '周三')
  assert.equal(dictionaries.zh['heatmap.weekday.fri'], '周五')
  assert.equal(dictionaries.en['heatmap.weekday.mon'], 'Mon')
  assert.equal(dictionaries.en['heatmap.weekday.wed'], 'Wed')
  assert.equal(dictionaries.en['heatmap.weekday.fri'], 'Fri')
  for (let month = 1; month <= 12; month++) {
    assert.match(dictionaries.zh['heatmap.month.' + month], /月$/)
    assert.match(dictionaries.en['heatmap.month.' + month], /^[A-Z][a-z]{2}$/)
  }
  // The removed fixed detail line left no dead dictionary key behind.
  assert.ok(!('heatmap.totalScope' in dictionaries.zh), 'heatmap.totalScope must be deleted (zh)')
  assert.ok(!('heatmap.totalScope' in dictionaries.en), 'heatmap.totalScope must be deleted (en)')
  assert.ok(!composedArtifact.includes('heatmap.totalScope'))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// Spending chart: normalization, pure model and UI
// (docs/contracts/usage-spending-chart.md v1)
// ---------------------------------------------------------------------------
function spendingRow(date, accountId, tokens, requests, costCny, unpricedRequests = 0) {
  return { date, accountId, tokens, requests, costCny, unpricedRequests }
}
function spendingHourRow(hour, accountId, tokens, requests, costCny, unpricedRequests = 0) {
  return { date: '2026-11-19', hour, accountId, tokens, requests, costCny, unpricedRequests }
}
function spendingFixture({ endDate = '2026-11-19', currentHour = 10, days = [], hours = [], payload } = {}) {
  const base = payload === undefined ? uiPayload() : payload
  const endTime = Date.parse(endDate + 'T00:00:00.000Z')
  const startDate = isoDateOf(endTime - 29 * HEATMAP_DAY_MS)
  return {
    ...base,
    usageSpending: { timeZone: 'Asia/Shanghai', endDate, currentHour, startDate, days, hours },
  }
}
function spendingModelOf({ endDate = '2026-11-19', currentHour = 10, days = [], hours = [], range = 'today', accountId } = {}) {
  const data = core.normalizeDashboard(spendingFixture({ endDate, currentHour, days, hours }), {})
  return core.buildSpendingModel(data.spending, data.accounts, range, accountId)
}
function spendingUiPayload() {
  return spendingFixture({
    currentHour: 10,
    days: [
      spendingRow('2026-11-18', 'account-a', 2000, 3, 2.5),
      spendingRow('2026-11-19', 'account-a', 1500, 3, 2),
      spendingRow('2026-11-19', 'account-b', 0, 1, 0),
    ],
    hours: [
      spendingHourRow(9, 'account-a', 1000, 2, 1.5),
      spendingHourRow(10, 'account-a', 500, 1, 0.5),
    ],
  })
}
// Stacked-by-model fixture: six priced models plus one unpriced model in the
// first hour, a second account with a different model mix, and matching daily
// rows so the 7d/30d ranges have the same totals. Every row carries the bounded
// `models` array and `modelOverflow` aggregate a new gateway emits.
function stackModelRows(entries) {
  return entries.map(([model, costCny, unpricedRequests = 0]) => ({ model, costCny, unpricedRequests }))
    .sort((a, b) => (a.costCny === b.costCny
      ? (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
      : b.costCny - a.costCny))
}
function stackBucket({ date, hour, accountId, tokens, requests, entries, overflow }) {
  const models = stackModelRows(entries)
  const costCny = models.reduce((total, row) => total + row.costCny, 0) + (overflow ? overflow.costCny : 0)
  const unpricedRequests = models.reduce((total, row) => total + row.unpricedRequests, 0)
    + (overflow ? overflow.unpricedRequests : 0)
  const row = {
    date,
    accountId,
    tokens,
    requests,
    costCny,
    unpricedRequests,
    models,
    modelOverflow: overflow || { costCny: 0, unpricedRequests: 0, records: 0 },
  }
  if (hour !== undefined) row.hour = hour
  return row
}
function stackedSpendingPayload() {
  const accountAHourModels = [
    ['model-lima', 1.5],
    ['model-bravo', 1.2],
    ['model-charlie', 1.0],
    ['model-delta', 0.8],
    ['model-echo', 0.6],
    ['model-foxtrot', 0.4],
    ['unknown-model', 0, 2],
  ]
  const payload = spendingFixture({
    currentHour: 10,
    days: [
      stackBucket({ date: '2026-11-18', accountId: 'account-a', tokens: 100, requests: 1,
        entries: [['model-lima', 1]] }),
      stackBucket({ date: '2026-11-18', accountId: 'account-b', tokens: 100, requests: 1,
        entries: [['model-bravo', 2], ['model-zulu', 0.5]] }),
      stackBucket({ date: '2026-11-19', accountId: 'account-a', tokens: 900, requests: 7,
        entries: accountAHourModels }),
      stackBucket({ date: '2026-11-19', accountId: 'account-b', tokens: 300, requests: 3,
        entries: [['model-bravo', 4], ['model-zulu', 1]] }),
    ],
    hours: [
      stackBucket({ date: '2026-11-19', hour: 9, accountId: 'account-a', tokens: 900, requests: 7,
        entries: accountAHourModels }),
      stackBucket({ date: '2026-11-19', hour: 10, accountId: 'account-b', tokens: 300, requests: 3,
        entries: [['model-bravo', 4], ['model-zulu', 1]] }),
    ],
  })
  payload.usageSpending.modelBreakdownSupported = true
  return payload
}
function tokenModelRow(model, costCny, tokens, unpricedRequests = 0) {
  return { model, costCny, unpricedRequests, tokens }
}
// New-gateway fixture for the per-model token detail. Hour 0 keeps 100 tokens
// that no retained model row represents (overflow records), so the "other" token
// remainder is a real subtraction rather than a copy of the top-model sum.
function tokenSpendingPayload() {
  const modelA = tokenModelRow('model-a', 2, 600)
  const modelB = tokenModelRow('model-b', 1, 300)
  const accountBModelA = tokenModelRow('model-a', 0.5, 200)
  const overflow = { costCny: 0.5, unpricedRequests: 0, records: 2 }
  const payload = spendingFixture({
    currentHour: 1,
    days: [
      {
        date: '2026-11-18', accountId: 'account-a', tokens: 400, requests: 2, costCny: 1.4,
        unpricedRequests: 0, models: [tokenModelRow('model-a', 1.4, 400)],
        modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
      },
      {
        date: '2026-11-19', accountId: 'account-a', tokens: 1000, requests: 4, costCny: 3.5,
        unpricedRequests: 0, models: [modelA, modelB], modelOverflow: overflow,
      },
      {
        date: '2026-11-19', accountId: 'account-b', tokens: 200, requests: 1, costCny: 0.5,
        unpricedRequests: 0, models: [accountBModelA],
        modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
      },
    ],
    hours: [
      {
        date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 1000, requests: 4,
        costCny: 3.5, unpricedRequests: 0, models: [modelA, modelB], modelOverflow: overflow,
      },
      {
        date: '2026-11-19', hour: 1, accountId: 'account-b', tokens: 200, requests: 1,
        costCny: 0.5, unpricedRequests: 0, models: [accountBModelA],
        modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
      },
    ],
  })
  payload.usageSpending.modelBreakdownSupported = true
  payload.usageSpending.modelTokenBreakdownSupported = true
  return payload
}
const spendingModeButtonOf = host => nodesOf(host).find(node => node.type === 'button'
  && typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-spending-mode'))
// The bar-metric segmented group: two native buttons inside one labelled group,
// left of the by-model toggle. Helpers read the rendered tree, not internals.
const spendingMetricGroupOf = host => classNodes(host, 'qwh-pool-spending-metrics')[0]
const spendingMetricButtonsOf = host => {
  const group = spendingMetricGroupOf(host)
  return group === undefined ? [] : [...walk(group)].filter(node => node.type === 'button')
}
const spendingMetricButtonOf = (host, metric) => spendingMetricButtonsOf(host)
  .find(node => Array.isArray(node.children) && node.children.includes('spending.metric.' + metric))
const metricPressedOf = (host, metric) => {
  const button = spendingMetricButtonOf(host, metric)
  assert.ok(button, 'the metric button must exist: ' + metric)
  return button.props['aria-pressed']
}
// The chart intentionally has no inline color legend in either paint mode:
// names and colors live in the hover/focus detail, so switching modes only
// repaints the bars and never inserts or removes a block above the chart. The
// legend selector below asserts that absence; the geometry snapshot captures
// everything that decides title/bar/y-axis/gap/card height so both modes can be
// compared without a fixed-height patch.
const spendingLegendOf = host => classNodes(host, 'qwh-pool-spending-legend')[0]
const spendingChartOf = host => classNodes(host, 'qwh-pool-spending-chart')[0]
const spendingCardChildrenOf = host => (spendingCardOf(host).children || [])
  .filter(child => child !== null && child !== undefined)
  .map(child => (child.props && child.props.className) || '')
const spendingChartGeometryOf = host => {
  const chart = spendingChartOf(host)
  assert.ok(chart, 'the spending chart body must exist')
  const slots = spendingSlotsOf(host)
  const yaxis = classNodes(host, 'qwh-pool-spending-yaxis')[0]
  return {
    chartClass: chart.props.className,
    cardChildren: spendingCardChildrenOf(host),
    yLabels: [...walk(yaxis)].filter(node => node !== yaxis)
      .filter(node => typeof node.type === 'string').map(textOf),
    gridlines: classNodes(host, 'qwh-pool-spending-gridline').length,
    minWidth: classNodes(host, 'qwh-pool-spending-plot')[0].props.style.minWidth,
    slots: slots.length,
    barHeights: slots.map(slot => {
      const bar = [...walk(slot)].find(node => typeof node.props.className === 'string'
        && node.props.className.split(' ').includes('qwh-pool-spending-bar'))
      return bar === undefined ? null : bar.props.style.height
    }),
    xLabels: slots.map(slot => textOf([...walk(slot)].find(node =>
      typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('qwh-pool-spending-xlabel')))),
  }
}
// Model identity in the stacked tooltip: one row per model/other with the full
// name and the same deterministic color used by its segment.
const spendingTipModelRowsOf = host => {
  const tip = spendingTipOf(host)
  assert.ok(tip, 'the spending tooltip must exist')
  return [...walk(tip)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-tip-model-row')).map(row => {
    const nodes = [...walk(row)]
    return {
      name: textOf(nodes.find(node => typeof node.props.className === 'string'
        && node.props.className.split(' ').includes('qwh-pool-spending-tip-model-name'))),
      color: nodes.find(node => typeof node.props.className === 'string'
        && node.props.className.split(' ').includes('qwh-pool-spending-tip-model-swatch'))
        .props.style.background,
    }
  })
}
// Every color actually painted by the current stacked chart; used to prove a
// scope change only re-ranks segments (no legend list to re-read).
const spendingSegmentColorsOf = host => {
  const colors = new Set()
  spendingSlotsOf(host).forEach((slot, index) => {
    for (const segment of spendingSegmentsOf(host, index)) {
      colors.add(segment.props.style.background)
    }
  })
  return colors
}
const spendingSegmentsOf = (host, index) => {
  const slot = spendingSlotsOf(host)[index]
  return [...walk(slot)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-segment'))
}
const spendingBarOf = (host, index) => [...walk(spendingSlotsOf(host)[index])].find(node =>
  typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-spending-bar'))
const spendingCardOf = host => classNodes(host, 'qwh-pool-spending')[0]
const spendingSelectButtonOf = host => nodesOf(host).find(node => node.type === 'button'
  && typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-spending-select'))
const spendingPickerOf = host => nodesOf(host).find(node => node.props.role === 'listbox'
  && typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-spending-picker'))
const spendingPickerOptionsOf = host => {
  const picker = spendingPickerOf(host)
  return picker === undefined ? [] : [...walk(picker)].filter(node => node.props.role === 'option')
}
const spendingBarsRowOf = host => classNodes(host, 'qwh-pool-spending-bars')[0]
const spendingSlotsOf = host => {
  const bars = spendingBarsRowOf(host)
  assert.ok(bars, 'the spending bar row must exist')
  return [...walk(bars)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-slot'))
}
const spendingTipOf = host => nodesOf(host).find(node => typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-spending-tip'))
const spendingRangeButtonOf = (host, range) => nodesOf(host).find(node => node.type === 'button'
  && typeof node.props.className === 'string'
  && node.props.className.split(' ').includes('qwh-pool-spending-range')
  && Array.isArray(node.children) && node.children.includes('spending.range.' + range))
// The selected range + chart scope totals live in three standalone cards above
// the chart: cost (label + big amount + CNY), requests (count + 次), tokens
// (count, no unit). Order, values and units are asserted per card.
const spendingSummaryOf = host => classNodes(host, 'qwh-pool-spending-summary')[0]
const spendingSummaryCardsOf = host => {
  const container = spendingSummaryOf(host)
  assert.ok(container, 'the range summary cards must exist')
  return [...walk(container)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-summary-card'))
}
const spendingSummaryLineOf = (host, className) => spendingSummaryCardsOf(host).map(card =>
  [...walk(card)].find(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes(className)))
const spendingSummaryValuesOf = host =>
  spendingSummaryLineOf(host, 'qwh-pool-spending-summary-value').map(textOf)
// The cost label may carry the unpriced tag beside it; only the copy itself counts.
const spendingSummaryLabelsOf = host => spendingSummaryLineOf(host, 'qwh-pool-spending-summary-label')
  .map(node => (node === undefined ? null
    : (node.children || []).filter(child => typeof child === 'string').join('')))
const spendingSummaryUnitsOf = host => spendingSummaryLineOf(host, 'qwh-pool-spending-summary-unit')
  .map(node => (node === undefined ? null : textOf(node)))
const spendingSummaryTagOf = host => {
  const card = spendingSummaryCardsOf(host)[0]
  const tag = [...walk(card)].find(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-tag'))
  return tag === undefined ? null : textOf(tag)
}
const attachSpendingSelectDom = (host, rect) => {
  const button = spendingSelectButtonOf(host)
  assert.ok(button, 'the spending account trigger must exist')
  const node = {
    focused: 0,
    getBoundingClientRect: () => rect,
    focus() { node.focused += 1 },
  }
  button.props.ref(node)
  return node
}
const openSpendingPickerByClick = (host, rect = SELECT_RECT) => {
  const node = attachSpendingSelectDom(host, rect)
  spendingSelectButtonOf(host).props.onClick({})
  assert.ok(spendingPickerOf(host), 'clicking the trigger must open the custom listbox')
  return node
}
const spendingSelectPress = (host, key, options = {}) => {
  const button = spendingSelectButtonOf(host)
  assert.ok(button)
  const event = {
    key,
    prevented: false,
    stopped: false,
    currentTarget: options.currentTarget,
    preventDefault() { event.prevented = true },
    stopPropagation() { event.stopped = true },
  }
  button.props.onKeyDown(event)
  return event
}
const attachSpendingTipDom = host => {
  const tip = spendingTipOf(host)
  assert.ok(tip, 'the spending tooltip must exist to attach its DOM ref')
  const node = { style: {} }
  tip.props.ref(node)
  return { tip, node }
}

{
  // Old gateway compatibility and the global-card pure summary.
  const legacy = core.normalizeDashboard(uiPayload(), {})
  assert.equal(legacy.spending, null)
  assert.equal(core.SPENDING_TIME_ZONE, 'Asia/Shanghai')
  assert.equal(core.SPENDING_DAYS, 30)
  deepEqual(core.SPENDING_RANGES, ['today', '7d', '30d'])
  deepEqual(core.summarizeGlobal(legacy.accounts), {
    availableCount: 2,
    accountCount: 3,
    estimatedBalanceCny: 896,
    totalCostCny: 5,
    totalTokens: 4_000_000,
  })
  // Unknown price propagates null instead of a partial spend total.
  const missingPrice = uiPayload()
  missingPrice.accounts[0].usage[0].model = 'unpriced-model'
  const missing = core.normalizeDashboard(missingPrice, {})
  const globalMissing = core.summarizeGlobal(missing.accounts)
  assert.equal(globalMissing.totalCostCny, null)
  assert.equal(globalMissing.estimatedBalanceCny, null)
  assert.equal(globalMissing.totalTokens, 4_000_000)
  // Disconnected placeholders: everything null, never fabricated zeros.
  const unknown = core.summarizeGlobal(core.createUnknownAccounts())
  assert.equal(unknown.availableCount, null)
  assert.equal(unknown.estimatedBalanceCny, null)
  assert.equal(unknown.totalCostCny, null)
  assert.equal(unknown.totalTokens, null)
}
{
  // A legal field normalizes verbatim; every malformed shape is rejected.
  const payload = spendingUiPayload()
  const data = core.normalizeDashboard(payload, {})
  deepEqual(data.spending, {
    ...payload.usageSpending,
    modelBreakdownSupported: false,
    modelTokenBreakdownSupported: false,
    futureTruncated: false,
  })
  const mutate = fn => {
    const bad = spendingUiPayload()
    fn(bad.usageSpending)
    assert.throws(() => core.normalizeDashboard(bad, {}), core.DashboardDataError)
  }
  mutate(raw => { raw.timeZone = 'UTC' })
  mutate(raw => { raw.endDate = '2026-02-30' })
  mutate(raw => { raw.startDate = '2026-10-22' })
  mutate(raw => { raw.currentHour = 24 })
  mutate(raw => { raw.currentHour = -1 })
  mutate(raw => { raw.currentHour = 1.5 })
  mutate(raw => { raw.days = null })
  mutate(raw => { raw.hours = null })
  mutate(raw => { raw.days.push(spendingRow('2026-10-20', 'account-a', 1, 1, 1)) })
  mutate(raw => { raw.days.push(spendingRow('2026-11-20', 'account-a', 1, 1, 1)) })
  mutate(raw => { raw.days.push(spendingRow('2026-11-19', 'not-an-account', 1, 1, 1)) })
  mutate(raw => { raw.days.push(spendingRow('2026-11-19', 'account-a', 1, 1, 1)) })
  mutate(raw => { raw.days.reverse() })
  mutate(raw => { raw.days[0].costCny = -1 })
  mutate(raw => { raw.days[0].tokens = 1.5 })
  mutate(raw => { raw.days[0].unpricedRequests = -1 })
  mutate(raw => { raw.hours.push(spendingHourRow(9, 'account-a', 1, 1, 1)) })
  mutate(raw => { raw.hours.push({ ...spendingHourRow(11, 'account-a', 1, 1, 1), date: '2026-11-18' }) })
  mutate(raw => { raw.hours.push(spendingHourRow(24, 'account-a', 1, 1, 1)) })
  mutate(raw => { raw.hours.reverse() })
  mutate(raw => { raw.hours[0].requests = '2' })
}
{
  // Today: 24 hour buckets, future hours never zero-filled nor counted.
  const model = spendingModelOf({
    currentHour: 10,
    hours: [spendingHourRow(9, 'account-a', 1000, 2, 1.5), spendingHourRow(10, 'account-b', 500, 1, 0.5)],
  })
  assert.equal(model.range, 'today')
  assert.equal(model.buckets.length, 24)
  assert.equal(model.focusIndex, 10)
  assert.equal(model.buckets[9].costCny, 1.5)
  assert.equal(model.buckets[9].future, false)
  assert.equal(model.buckets[10].costCny, 0.5)
  assert.equal(model.buckets[11].future, true)
  assert.equal(model.buckets[23].future, true)
  assert.equal(model.buckets[0].costCny, 0, 'elapsed empty hours are honest zeros')
  assert.equal(model.buckets[0].requests, 0)
  deepEqual(model.totals, { costCny: 2, tokens: 1500, requests: 3, unpricedRequests: 0, costKnown: true })
  assert.equal(model.maxCostCny, 1.5)
  // maxTokens is the symmetric derived maximum for the token metric: the
  // largest non-future bucket token count (all zero -> 0).
  assert.equal(model.maxTokens, 1000)
  const futureTokens = spendingModelOf({
    currentHour: 10,
    hours: [
      spendingHourRow(9, 'account-a', 1000, 2, 1.5),
      spendingHourRow(11, 'account-a', 999_999, 1, 1),
    ],
  })
  assert.equal(futureTokens.maxTokens, 1000, 'future buckets never raise the token maximum')
  assert.equal(futureTokens.maxCostCny, 1.5, 'future buckets never raise the spend maximum')
  assert.equal(spendingModelOf({ currentHour: 10 }).maxTokens, 0,
    'a range without tokens yields a zero maximum instead of dividing by zero')
  // Account scope only filters the chart model.
  const accountB = spendingModelOf({
    currentHour: 10,
    hours: [spendingHourRow(9, 'account-a', 1000, 2, 1.5), spendingHourRow(10, 'account-b', 500, 1, 0.5)],
    accountId: 'account-b',
  })
  assert.equal(accountB.selectedAccountId, 'account-b')
  assert.equal(accountB.maxTokens, 500, 'the token maximum follows the account scope')
  deepEqual(accountB.totals, { costCny: 0.5, tokens: 500, requests: 1, unpricedRequests: 0, costKnown: true })
  const unknownScope = spendingModelOf({ accountId: 'not-an-account' })
  assert.equal(unknownScope.selectedAccountId, 'all')
  // 7d / 30d natural-day windows with honest zero days.
  const days = [
    spendingRow('2026-10-25', 'account-a', 900, 1, 1),
    spendingRow('2026-11-18', 'account-a', 2000, 3, 2.5),
    spendingRow('2026-11-19', 'account-a', 1500, 3, 2),
  ]
  const week = spendingModelOf({ days, range: '7d' })
  assert.equal(week.buckets.length, 7)
  assert.equal(week.buckets[0].date, '2026-11-13')
  assert.equal(week.buckets[6].date, '2026-11-19')
  assert.ok(week.buckets.every(bucket => bucket.future === false))
  deepEqual(week.totals, { costCny: 4.5, tokens: 3500, requests: 6, unpricedRequests: 0, costKnown: true })
  const month = spendingModelOf({ days, range: '30d' })
  assert.equal(month.buckets.length, 30)
  assert.equal(month.buckets[0].date, '2026-10-21')
  deepEqual(month.totals, { costCny: 5.5, tokens: 4400, requests: 7, unpricedRequests: 0, costKnown: true })
  assert.equal(spendingModelOf({ range: 'bogus' }).range, 'today')
  // Unpriced records keep the priced partial sum but mark it incomplete.
  const unpriced = spendingModelOf({
    hours: [spendingHourRow(9, 'account-a', 1000, 2, 1.5, 1)],
  })
  assert.equal(unpriced.totals.costKnown, false)
  assert.equal(unpriced.totals.costCny, 1.5)
  assert.equal(unpriced.totals.unpricedRequests, 1)
  assert.equal(core.buildSpendingModel(null, [], 'today', 'all'), null)
}
{
  // Stacked-model normalization and pure model: bounded per-row arrays, top five
  // by known spend inside the selected range + account scope, neutral "other"
  // remainder, unpriced model entries kept at zero cost and stable colors.
  const payload = stackedSpendingPayload()
  const data = core.normalizeDashboard(payload, {})
  assert.equal(data.spending.modelBreakdownSupported, true)
  assert.equal(data.spending.futureTruncated, false)
  const all = core.buildSpendingModel(data.spending, data.accounts, 'today', 'all')
  assert.equal(all.modelBreakdownSupported, true)
  assert.equal(all.futureTruncated, false)
  assert.equal(core.SPENDING_MODEL_TOP, 5)
  deepEqual(all.topModels.map(row => row.model),
    ['model-bravo', 'model-lima', 'model-charlie', 'model-zulu', 'model-delta'])
  assert.equal(all.topModels[0].costCny, 5.2)
  assert.equal(all.other.costCny, 1)
  assert.equal(all.other.unpricedRequests, 2)
  assert.equal(all.other.modelCount, 3)
  assert.equal(all.other.hasAny, true)
  const hour9 = all.buckets[9]
  assert.equal(hour9.costCny, 5.5)
  assert.equal(hour9.unpricedRequests, 2)
  assert.equal(hour9.otherCostCny, 1)
  assert.equal(hour9.otherUnpricedRequests, 2)
  assert.equal(hour9.otherModelCount, 3)
  deepEqual(hour9.models.map(row => row.model), [
    'model-lima', 'model-bravo', 'model-charlie', 'model-delta',
    'model-echo', 'model-foxtrot', 'unknown-model',
  ])
  assert.equal(hour9.models.find(row => row.model === 'unknown-model').costCny, 0)
  assert.equal(hour9.models.find(row => row.model === 'unknown-model').unpricedRequests, 2)
  const hour10 = all.buckets[10]
  assert.equal(hour10.costCny, 5)
  assert.equal(hour10.otherCostCny, 0)
  assert.equal(hour10.otherModelCount, 0)
  // Single-account scope re-ranks models from only that account; archived or
  // other accounts never leak a model into the selection.
  const accountB = core.buildSpendingModel(data.spending, data.accounts, 'today', 'account-b')
  deepEqual(accountB.topModels.map(row => row.model), ['model-bravo', 'model-zulu'])
  assert.equal(accountB.other.hasAny, false)
  assert.equal(accountB.totals.costCny, 5)
  // A model keeps the same deterministic palette slot when the rank changes,
  // because slots are assigned over the whole payload, not the selected scope.
  const assigned = core.assignSpendingModelColors(['model-bravo', 'model-lima', 'model-zulu'])
  assert.equal(assigned.get('model-bravo'), 0)
  assert.equal(assigned.get('model-lima'), 1)
  assert.equal(assigned.get('model-zulu'), 2)
  assert.equal(new Set([...assigned.values()]).size, 3)
  assert.equal(all.topModels.find(row => row.model === 'model-bravo').colorIndex,
    accountB.topModels.find(row => row.model === 'model-bravo').colorIndex)
  assert.equal(core.SPENDING_MODEL_COLOR_COUNT, 12)
  assert.equal(core.spendingModelColorIndex('', 10), 0)
  assert.equal(core.spendingModelColorIndex(null, 10), 0)
  // 7d totals include the same model rows aggregated across days.
  const week = core.buildSpendingModel(data.spending, data.accounts, '7d', 'all')
  assert.equal(week.buckets.length, 7)
  assert.equal(week.totals.costCny, 14)
  assert.equal(week.totals.unpricedRequests, 2)
  assert.equal(week.topModels[0].model, 'model-bravo')
  assert.equal(week.topModels[0].costCny, 7.2)
  // Cross-bucket accumulation: model-a spends 0.6 in two hours and outranks
  // the 1.0 single-hour low models in the range top five.
  const crossLow = Array.from({ length: 11 }, (_, index) => ['cross-low-' + String(index).padStart(2, '0'), 1])
  const crossPayload = spendingFixture({
    currentHour: 2,
    days: [],
    hours: [
      stackBucket({ date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 120, requests: 12,
        entries: crossLow.concat([['model-a', 0.6]]) }),
      stackBucket({ date: '2026-11-19', hour: 1, accountId: 'account-a', tokens: 10, requests: 1,
        entries: [['model-a', 0.6]] }),
    ],
  })
  crossPayload.usageSpending.modelBreakdownSupported = true
  const crossData = core.normalizeDashboard(crossPayload, {})
  const crossModel = core.buildSpendingModel(crossData.spending, crossData.accounts, 'today', 'all')
  assert.equal(crossModel.topModels[0].model, 'model-a')
  assert.equal(crossModel.topModels[0].costCny, 1.2)
  assert.equal(crossModel.totals.costCny, 12.2)
  // Monochrome/old payload keeps working: no capability flag, no model fields,
  // empty top list and no other segment.
  const legacy = core.normalizeDashboard(spendingUiPayload(), {})
  const legacyModel = core.buildSpendingModel(legacy.spending, legacy.accounts, 'today', 'all')
  assert.equal(legacyModel.modelBreakdownSupported, false)
  deepEqual(legacyModel.topModels, [])
  assert.equal(legacyModel.other.hasAny, false)
  assert.equal('models' in legacyModel.buckets[9], false)
}
{
  // Malformed or inconsistent model data: present-but-invalid arrays fail the
  // dashboard; a missing row array downgrades the whole payload to monochrome
  // instead of crashing or pretending the total is a breakdown.
  const mutate = fn => {
    const bad = stackedSpendingPayload()
    fn(bad.usageSpending)
    assert.throws(() => core.normalizeDashboard(bad, {}), core.DashboardDataError)
  }
  mutate(raw => { raw.modelBreakdownSupported = 'yes' })
  mutate(raw => { raw.futureTruncated = 'yes' })
  mutate(raw => { raw.hours[0].models = null })
  mutate(raw => { raw.hours[0].models[0].costCny = -1 })
  mutate(raw => { raw.hours[0].models[0].unpricedRequests = -1 })
  mutate(raw => { raw.hours[0].models[1].model = raw.hours[0].models[0].model })
  mutate(raw => { raw.hours[0].models.reverse() })
  mutate(raw => { raw.hours[0].models[0].model = '' })
  mutate(raw => { raw.hours[0].models.push({ model: 'model-over', costCny: 100, unpricedRequests: 0 }) })
  mutate(raw => { raw.hours[0].models.push({ model: 'x'.repeat(core.SPENDING_MODEL_NAME_MAX + 1), costCny: 0.01, unpricedRequests: 0 }) })
  mutate(raw => { raw.hours[0].modelOverflow = { costCny: '1', unpricedRequests: 0, records: 0 } })
  // A row without the optional array is an intermediate gateway: normalize
  // succeeds with the capability flag false and build falls back to mono.
  const partial = stackedSpendingPayload()
  delete partial.usageSpending.hours[0].models
  delete partial.usageSpending.hours[0].modelOverflow
  const downgraded = core.normalizeDashboard(partial, {})
  assert.equal(downgraded.spending.modelBreakdownSupported, false)
  assert.equal(core.buildSpendingModel(downgraded.spending, downgraded.accounts, 'today', 'all')
    .modelBreakdownSupported, false)
}
{
  // Per-model token detail: strict capability normalization, exact per-model
  // input/output/cache aggregation and an "other" token remainder that is really
  // subtracted from the bucket total (never presented as the top-model sum).
  const data = core.normalizeDashboard(tokenSpendingPayload(), {})
  assert.equal(data.spending.modelTokenBreakdownSupported, true)
  const hour0 = data.spending.hours.find(row => row.hour === 0)
  assert.ok(hour0)
  // The model row keeps exactly one token number: the total. The removed
  // prompt/completion/cache split must not reappear in the normalized shape.
  deepEqual(hour0.models, [
    { model: 'model-a', costCny: 2, unpricedRequests: 0, tokens: 600 },
    { model: 'model-b', costCny: 1, unpricedRequests: 0, tokens: 300 },
  ])
  const all = core.buildSpendingModel(data.spending, data.accounts, 'today', 'all')
  assert.equal(all.modelTokenBreakdownSupported, true)
  assert.equal(all.totals.tokens, 1200)
  const topA = all.topModels.find(row => row.model === 'model-a')
  deepEqual(Object.keys(topA).sort(), ['colorIndex', 'costCny', 'model', 'tokens', 'unpricedRequests'],
    'a top model carries spending, tokens and its color slot only')
  assert.equal(topA.tokens, 800,
    'top-model tokens aggregate every selected bucket and account')
  assert.equal(all.buckets[0].otherTokens, 100)
  assert.equal(all.other.tokens, 100, 'range other = bucket tokens minus top-model tokens')
  assert.equal(all.buckets[0].models.find(row => row.model === 'model-a').tokens, 600)
  const accountB = core.buildSpendingModel(data.spending, data.accounts, 'today', 'account-b')
  assert.equal(accountB.topModels[0].tokens, 200, 'account scope never borrows the other account tokens')
  assert.equal(accountB.other.tokens, 0)
  const week = core.buildSpendingModel(data.spending, data.accounts, '7d', 'all')
  assert.equal(week.totals.tokens, 1600)
  assert.equal(week.topModels.find(row => row.model === 'model-a').tokens, 1200)
  assert.equal(week.other.tokens, 100)
  // The derived maxima are per metric and both come from non-future buckets;
  // maxCostCny is untouched by the token capability.
  assert.equal(all.maxCostCny, 3.5)
  assert.equal(all.maxTokens, 1000)
  // The metric never re-ranks: the top-model set stays the known-spend ranking
  // even when the token ranking is the exact opposite.
  const rankPayload = spendingFixture({
    currentHour: 1,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 1000, requests: 2,
      costCny: 3, unpricedRequests: 0,
      models: [
        { model: 'model-expensive', costCny: 2, unpricedRequests: 0, tokens: 100 },
        { model: 'model-chatty', costCny: 1, unpricedRequests: 0, tokens: 900 },
      ],
      modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  rankPayload.usageSpending.modelBreakdownSupported = true
  rankPayload.usageSpending.modelTokenBreakdownSupported = true
  const rankData = core.normalizeDashboard(rankPayload, {})
  const ranked = core.buildSpendingModel(rankData.spending, rankData.accounts, 'today', 'all')
  deepEqual(ranked.topModels.map(row => row.model), ['model-expensive', 'model-chatty'],
    'top models stay ranked by known spend, not by tokens')
  assert.equal(ranked.maxCostCny, 3)
  assert.equal(ranked.maxTokens, 1000)

  // A payload without the token flag keeps the cost-only shape and ignores any
  // stray token fields; an intermediate gateway is never half-trusted.
  const unflagged = tokenSpendingPayload()
  delete unflagged.usageSpending.modelTokenBreakdownSupported
  const ignored = core.normalizeDashboard(unflagged, {})
  assert.equal(ignored.spending.modelTokenBreakdownSupported, false)
  assert.equal('tokens' in ignored.spending.hours[0].models[0], false)
  const legacyModel = core.buildSpendingModel(ignored.spending, ignored.accounts, 'today', 'all')
  assert.equal(legacyModel.modelTokenBreakdownSupported, false)
  assert.equal('tokens' in legacyModel.buckets[0].models[0], false)
  assert.equal(legacyModel.other.tokens, 0)

  const mutate = fn => {
    const bad = tokenSpendingPayload()
    fn(bad.usageSpending)
    assert.throws(() => core.normalizeDashboard(bad, {}), core.DashboardDataError)
  }
  mutate(raw => { raw.modelTokenBreakdownSupported = 'yes' })
  mutate(raw => { delete raw.hours[0].models[0].tokens })
  mutate(raw => { raw.hours[0].models[0].tokens = -1 })
  mutate(raw => { raw.hours[0].models[0].tokens = 1.5 })
  mutate(raw => { raw.hours[0].tokens = 800 })
  // A row without its model array downgrades the whole payload, including the
  // token capability, instead of showing tokens for only some buckets.
  const partial = tokenSpendingPayload()
  delete partial.usageSpending.hours[0].models
  delete partial.usageSpending.hours[0].modelOverflow
  const downgraded = core.normalizeDashboard(partial, {})
  assert.equal(downgraded.spending.modelBreakdownSupported, false)
  assert.equal(downgraded.spending.modelTokenBreakdownSupported, false)
}
{
  // UI structure: range switch, range-card linkage, bar proportions, roving focus.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapFixture({
    endDate: '2026-11-19', days: heatmapUiDays(), payload: spendingUiPayload(),
  })))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  const card = spendingCardOf(ui.host)
  assert.ok(card)
  // Fixed vertical order: two global big cards -> 1px divider -> independent
  // filter row -> three range cards -> chart card -> annual heatmap. The filter
  // row owns the range switch and the chart account selector; the chart card
  // below keeps only its title and bars and repeats neither control nor summary.
  const content = classNodes(ui.host, 'qwh-pool-content')[0]
  const childIndex = className => content.children.findIndex(child => child !== null
    && child !== undefined && typeof child === 'object'
    && typeof child.props.className === 'string'
    && child.props.className.split(' ').includes(className))
  const summaryIndex = childIndex('qwh-pool-summary')
  const dividerIndex = childIndex('qwh-pool-divider')
  const filterIndex = childIndex('qwh-pool-spending-filters')
  const rangeIndex = childIndex('qwh-pool-spending-summary')
  const chartIndex = childIndex('qwh-pool-spending')
  const heatmapIndex = childIndex('qwh-pool-heatmap')
  assert.ok(dividerIndex > summaryIndex, 'the 1px divider sits below the two global cards')
  assert.ok(filterIndex > dividerIndex, 'the independent filter row sits below the divider')
  assert.ok(rangeIndex > filterIndex, 'the three range cards come after the filter row')
  assert.ok(chartIndex > rangeIndex, 'the range cards go above the spending chart')
  assert.ok(heatmapIndex > chartIndex, 'the chart card stays above the annual heatmap')
  const divider = classNodes(ui.host, 'qwh-pool-divider')[0]
  assert.ok(divider, 'the global cards are followed by a dedicated divider element')
  assert.equal(divider.type, 'hr', 'the divider is a real rule element, not a styled gap')
  // The filter row is one group split across its two edges: the segmented
  // range switch stays flush left and the single account trigger is pushed to
  // the right edge by its wrapper's auto start margin. No extra API Key label,
  // no export or menu.
  const filterRow = classNodes(ui.host, 'qwh-pool-spending-filters')[0]
  assert.ok(filterRow, 'the filter controls live in their own row')
  const filterButtons = [...walk(filterRow)].filter(node => node.type === 'button')
  assert.equal(filterButtons.filter(node => node.props.className.split(' ')
    .includes('qwh-pool-spending-range')).length, 3,
  'all three segmented range buttons stay native buttons in the filter row')
  assert.equal(filterButtons.filter(node => node.props.className.split(' ')
    .includes('qwh-pool-spending-select')).length, 1,
  'the filter row owns the single account trigger')
  assert.equal(textOf(filterRow).includes('spending.selectLabel'), false,
    'the account trigger shows only 全部账号/账号名, no API Key label')
  const filterWalk = [...walk(filterRow)]
  const rangeGroupOrder = filterWalk.findIndex(node => node.props.className === 'qwh-pool-spending-ranges')
  const selectOrder = filterWalk.findIndex(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-select'))
  assert.ok(rangeGroupOrder >= 0, 'the filter row starts with the segmented range switch')
  assert.ok(selectOrder > rangeGroupOrder, 'the account trigger follows the range switch')
  // Time ranges stay left, the account scope sits on the right edge: the range
  // group is the row's first child and the account wrapper is its last one, so
  // the wrapper's auto start margin has the whole leftover row width to absorb.
  const filterChildren = filterRow.children.filter(node => node !== null && node !== undefined
    && typeof node === 'object')
  assert.equal(filterChildren.length, 2,
    'the filter row holds exactly the range switch and the account scope')
  assert.equal(filterChildren[0].props.className, 'qwh-pool-spending-ranges',
    'the time ranges keep the row start')
  assert.deepEqual(filterChildren[1].props.className.split(' '),
    ['qwh-pool-spending-select-wrap'],
    'the account scope is the row end and owns the right-edge alignment')
  assert.equal(filterRow.props.style, undefined,
    'right-edge alignment lives in CSS, not in inline layout style')
  // The chart card no longer repeats the range switch or the account selector,
  // and it still owns its title so the chart keeps a heading.
  const cardControlNodes = [...walk(card)].filter(node => typeof node.props.className === 'string'
    && (node.props.className.split(' ').includes('qwh-pool-spending-range')
      || node.props.className.split(' ').includes('qwh-pool-spending-select')))
  assert.equal(cardControlNodes.length, 0,
    'the chart card head carries no duplicated range/account controls')
  assert.equal(textOf(classNodes(ui.host, 'qwh-pool-spending-title')[0]), 'spending.title',
    'the chart card keeps its own title')
  assert.equal(classNodes(ui.host, 'qwh-pool-spending-totals').length, 0,
    'the old inline summary row is gone')
  assert.equal([...walk(card)].filter(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-summary-card')).length, 0,
  'the chart card carries no summary cards of its own')
  assert.equal(spendingSummaryCardsOf(ui.host).length, 3, 'exactly three range cards')
  assert.equal(spendingSummaryOf(ui.host).props.role, 'group',
    'the three cards form one labelled group')
  assert.equal(spendingSummaryOf(ui.host).props['aria-label'], 'spending.summary.label')
  deepEqual(spendingSummaryLabelsOf(ui.host),
    ['spending.summary.cost', 'spending.summary.requests', 'spending.summary.tokens'])
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥2.00', HM(3), HM(1500)])
  deepEqual(spendingSummaryUnitsOf(ui.host),
    ['spending.summary.costUnit', 'spending.summary.requestsUnit', null])
  assert.equal(spendingSummaryTagOf(ui.host), null, 'a fully priced range carries no tag')
  for (const range of ['today', '7d', '30d']) {
    assert.ok(spendingRangeButtonOf(ui.host, range), 'range button must exist: ' + range)
  }
  assert.equal(spendingRangeButtonOf(ui.host, 'today').props['aria-pressed'], true)
  assert.equal(spendingRangeButtonOf(ui.host, '7d').props['aria-pressed'], false)
  let slots = spendingSlotsOf(ui.host)
  assert.equal(slots.length, 24)
  assert.ok(!spendingBarsRowOf(ui.host).props.className.split(' ').includes('qwh-pool-spending-bars-week'),
    'the hourly bars keep the base width')
  const barOf = index => [...walk(slots[index])].find(node => typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-bar'))
  assert.equal(barOf(9).props.style.height, '100%')
  assert.equal(barOf(10).props.style.height, '33.33%')
  assert.equal(barOf(0).props.style.height, '0%')
  assert.equal(barOf(11), undefined, 'future hours paint no bar at all')
  assert.equal(slots[11].props['aria-disabled'], true)
  assert.equal(slots[11].props.tabIndex, undefined)
  const tabStops = slots.filter(slot => slot.props.tabIndex === 0)
  assert.equal(tabStops.length, 1, 'exactly one roving tab stop')
  assert.equal(slots[10].props.tabIndex, 0, 'the current hour owns the tab stop')
  assert.ok(slots[9].props['aria-label'].includes('09:00 ~ 10:00'))
  assert.ok(slots[9].props['aria-label'].includes('¥1.50'))
  // Range switch is local and relinks cards + bucket count together.
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  assert.equal(ui.calls.length, 1, 'switching range never fetches')
  assert.equal(spendingRangeButtonOf(ui.host, '7d').props['aria-pressed'], true)
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥4.50', HM(7), HM(3500)])
  deepEqual(spendingSummaryLabelsOf(ui.host),
    ['spending.summary.cost', 'spending.summary.requests', 'spending.summary.tokens'])
  assert.equal(spendingSlotsOf(ui.host).length, 7)
  assert.ok(spendingBarsRowOf(ui.host).props.className.split(' ').includes('qwh-pool-spending-bars-week'),
    'the 7-day row opts into the wider bar cap')
  spendingRangeButtonOf(ui.host, '30d').props.onClick()
  assert.equal(spendingSlotsOf(ui.host).length, 30)
  assert.ok(!spendingBarsRowOf(ui.host).props.className.split(' ').includes('qwh-pool-spending-bars-week'),
    'the 30-day bars keep the base width')
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥4.50', HM(7), HM(3500)])
  spendingRangeButtonOf(ui.host, 'today').props.onClick()
  assert.equal(spendingSlotsOf(ui.host).length, 24)
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥2.00', HM(3), HM(1500)],
    'switching back to today relinks the cards to the hourly buckets')
  // The global cards never react to the chart scope.
  const balanceBefore = bigCardValueOf(ui.host, 'balance')
  const costBefore = bigCardValueOf(ui.host, 'cost')
  openSpendingPickerByClick(ui.host)
  const options = spendingPickerOptionsOf(ui.host)
  assert.equal(options.length, 6, 'all + every dynamic and archived account')
  const accountBOption = options.find(node => node.props.id.endsWith('-account-b'))
  accountBOption.props.onClick()
  assert.equal(spendingPickerOf(ui.host), undefined, 'choosing closes the popup')
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥0.00', HM(0), HM(0)],
    'the cards follow the chart account scope')
  assert.equal(bigCardValueOf(ui.host, 'balance'), balanceBefore)
  assert.equal(bigCardValueOf(ui.host, 'cost'), costBefore)
  assert.equal(textOf(heatmapSelectButtonOf(ui.host)), 'heatmap.allAccounts',
    'the heatmap scope is untouched by the chart filter')
  assert.equal(ui.calls.length, 1)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // ---------------------------------------------------------------------------
// Spending chart: bar metric switch (spending amount / tokens)
// (docs/contracts/usage-spending-chart.md v5 §5.4)
// ---------------------------------------------------------------------------
{
  // The metric group is a two-key segmented control in the chart head. The
  // fixture's buckets have clearly different amount and token rankings, so a
  // missed re-scale cannot accidentally pass. Switching only repaints bars and
  // axis labels: buckets, geometry, tooltip fields, the three range cards and
  // both global cards stay exactly as they were.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(tokenSpendingPayload()))
  await flush()
  const group = spendingMetricGroupOf(ui.host)
  assert.ok(group, 'the bar-metric group lives in the chart head')
  assert.equal(group.props.role, 'group')
  assert.equal(group.props['aria-label'], 'spending.metricLabel')
  const metricButtons = spendingMetricButtonsOf(ui.host)
  assert.equal(metricButtons.length, 2, 'exactly two native metric buttons')
  assert.deepEqual(metricButtons.map(button => button.children.join('')),
    ['spending.metric.cost', 'spending.metric.tokens'])
  assert.equal(metricButtons.every(button => button.props.type === 'button'), true)
  assert.equal(metricButtons.every(button => button.props.title === 'spending.metric.hint'), true)
  assert.equal(metricPressedOf(ui.host, 'cost'), true, 'the spending amount is the default metric')
  assert.equal(metricPressedOf(ui.host, 'tokens'), false)
  const headActions = classNodes(ui.host, 'qwh-pool-spending-head-actions')[0]
  const actionNodes = [...walk(headActions)].filter(node => node !== headActions)
  const metricGroupIndex = actionNodes.indexOf(group)
  const modeButtonIndex = actionNodes.indexOf(spendingModeButtonOf(ui.host))
  assert.ok(metricGroupIndex >= 0 && modeButtonIndex > metricGroupIndex,
    'the metric group sits left of the by-model toggle in the same head row')
  // Cost-mode baseline: percentages, money axis, amount copy, three cards.
  const costGeometry = spendingChartGeometryOf(ui.host)
  assert.deepEqual(costGeometry.barHeights.slice(0, 2), ['100%', '14.29%'])
  assert.deepEqual(costGeometry.yLabels, ['¥3.50', '¥1.75', '0'])
  assert.equal(textOf(classNodes(ui.host, 'qwh-pool-spending-title')[0]), 'spending.title')
  assert.equal(spendingCardOf(ui.host).props['aria-label'], 'spending.title')
  assert.equal(spendingBarsRowOf(ui.host).props['aria-label'], 'spending.chartLabel')
  const summaryValuesBefore = spendingSummaryValuesOf(ui.host)
  const summaryLabelsBefore = spendingSummaryLabelsOf(ui.host)
  const summaryUnitsBefore = spendingSummaryUnitsOf(ui.host)
  const balanceBefore = bigCardValueOf(ui.host, 'balance')
  const globalCostBefore = bigCardValueOf(ui.host, 'cost')
  spendingModeButtonOf(ui.host).props.onClick({})
  assert.deepEqual(spendingSegmentsOf(ui.host, 0).map(segment => segment.props.style.flexGrow),
    [2, 1, 0.5], 'cost mode seeds flex-grow from model spending plus the other remainder')
  const costSegmentColors = spendingSegmentsOf(ui.host, 0).map(segment => segment.props.style.background)
  // Switch to Tokens: same buckets, same card structure, token-proportional bars.
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  assert.equal(metricPressedOf(ui.host, 'tokens'), true)
  assert.equal(metricPressedOf(ui.host, 'cost'), false)
  const tokenGeometry = spendingChartGeometryOf(ui.host)
  assert.deepEqual(tokenGeometry.barHeights.slice(0, 2), ['100%', '20%'],
    'token mode divides by the bucket token max, not the spend max')
  assert.deepEqual(tokenGeometry.yLabels, ['1K', '500', '0'],
    'the token axis uses compact magnitudes')
  assert.equal(tokenGeometry.yLabels.some(label => String(label).includes('¥')), false,
    'the token axis carries no currency sign')
  assert.equal(tokenGeometry.slots, costGeometry.slots)
  assert.equal(tokenGeometry.minWidth, costGeometry.minWidth)
  assert.equal(tokenGeometry.gridlines, costGeometry.gridlines)
  assert.deepEqual(tokenGeometry.xLabels, costGeometry.xLabels)
  assert.deepEqual(tokenGeometry.cardChildren, costGeometry.cardChildren,
    'the chart card keeps its head + chart children')
  assert.equal(textOf(classNodes(ui.host, 'qwh-pool-spending-title')[0]), 'spending.title.tokens')
  assert.equal(spendingCardOf(ui.host).props['aria-label'], 'spending.title.tokens')
  assert.equal(spendingBarsRowOf(ui.host).props['aria-label'], 'spending.chartLabel.tokens')
  deepEqual(spendingSummaryValuesOf(ui.host), summaryValuesBefore,
    'the three summary cards never change with the metric')
  deepEqual(spendingSummaryLabelsOf(ui.host), summaryLabelsBefore)
  deepEqual(spendingSummaryUnitsOf(ui.host), summaryUnitsBefore)
  assert.equal(bigCardValueOf(ui.host, 'balance'), balanceBefore)
  assert.equal(bigCardValueOf(ui.host, 'cost'), globalCostBefore)
  // Stacked token segments keep the same top-five models and colors; only their
  // weights change to the models' own tokens plus the bucket token remainder.
  assert.deepEqual(spendingSegmentsOf(ui.host, 0).map(segment => segment.props.style.flexGrow),
    [600, 300, 100], 'token mode seeds flex-grow from model tokens and the token remainder')
  assert.deepEqual(spendingSegmentsOf(ui.host, 0).map(segment => segment.props.style.background),
    costSegmentColors, 'the metric switch never repaints or re-ranks the model segments')
  assert.equal(spendingBarOf(ui.host, 1).props.style.height, '20%',
    'a stacked token bar keeps exactly the monochrome token height')
  // Tooltip and aria-label keep the v4 field order in both metrics; a metric
  // switch closes the old tooltip so nothing floats over the repainted bars.
  spendingSlotsOf(ui.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  assert.ok(spendingTipOf(ui.host), 'the token-mode tooltip opens like any other')
  deepEqual(spendingTipOrderOf(ui.host),
    ['spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'the tooltip field order is metric-independent')
  assertFieldOrder(spendingSlotsOf(ui.host)[0].props['aria-label'],
    ['spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'the token-mode aria label keeps the same field order')
  spendingMetricButtonOf(ui.host, 'cost').props.onClick({})
  assert.equal(spendingTipOf(ui.host), undefined, 'switching the metric closes the old tooltip')
  assert.equal(metricPressedOf(ui.host, 'cost'), true, 'switching back restores the amount metric')
  deepEqual(spendingChartGeometryOf(ui.host).barHeights.slice(0, 2), ['100%', '14.29%'],
    'the amount bars come back exactly as before')
  assert.equal(spendingBarOf(ui.host, 0).props.style.height, '100%')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Metric switch without any per-model capability: the token bars still scale
  // honestly (bucket tokens are unconditional) while the by-model toggle stays
  // disabled with the v4 explanation and paints no segments.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingUiPayload()))
  await flush()
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  assert.equal(metricPressedOf(ui.host, 'tokens'), true)
  const mode = spendingModeButtonOf(ui.host)
  assert.equal(mode.props.disabled, true, 'no model detail means no by-model mode in either metric')
  assert.equal(mode.props['aria-pressed'], false)
  assert.ok([...walk(spendingCardOf(ui.host))].some(node => node.props
    && node.props.className === 'qwh-pool-spending-mode-note'
    && textOf(node) === 'spending.stackUnsupported'),
  'the v4 honest explanation is reused when model detail is missing entirely')
  assert.equal(spendingSegmentsOf(ui.host, 9).length, 0)
  assert.equal(spendingBarOf(ui.host, 9).props.style.height, '100%',
    'the token metric alone does not need the per-model token flag')
  assert.equal(spendingBarOf(ui.host, 10).props.style.height, '50%')
  assert.deepEqual(spendingChartGeometryOf(ui.host).yLabels, ['1K', '500', '0'])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Intermediate gateway: model spend exists, per-model tokens do not. The
  // token metric must disable the by-model toggle, show the dedicated honest
  // note, render monochrome token bars, and re-apply the stored by-model
  // preference as soon as the amount metric is selected again.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(stackedSpendingPayload()))
  await flush()
  spendingModeButtonOf(ui.host).props.onClick({})
  assert.ok(spendingSegmentsOf(ui.host, 9).length > 0, 'cost mode stacks model spend')
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  const mode = spendingModeButtonOf(ui.host)
  assert.equal(mode.props.disabled, true, 'token stacking needs per-model tokens')
  assert.equal(mode.props['aria-pressed'], false, 'a disabled toggle never looks pressed')
  assert.ok([...walk(spendingCardOf(ui.host))].some(node => node.props
    && node.props.className === 'qwh-pool-spending-mode-note'
    && textOf(node) === 'spending.stackTokensUnsupported'),
  'the dedicated note explains the metric + by-model limitation')
  assert.equal(spendingSegmentsOf(ui.host, 9).length, 0,
    'no segment may invent token weights from spending')
  spendingMetricButtonOf(ui.host, 'cost').props.onClick({})
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], true,
    'the stored by-model preference re-applies in the amount metric')
  assert.ok(spendingSegmentsOf(ui.host, 9).length > 0)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Zero-token buckets with real spending: the token bars are honest zero
  // height, never a fabricated share, while the tooltip still reports the
  // amount and request count of that period.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingFixture({
    currentHour: 1,
    hours: [spendingHourRow(0, 'account-a', 0, 2, 1.5)],
  })))
  await flush()
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  assert.deepEqual(spendingChartGeometryOf(ui.host).yLabels, ['0', '0', '0'])
  assert.equal(spendingBarOf(ui.host, 0).props.style.height, '0%',
    'a zero-token bucket is a real zero, not missing data')
  spendingSlotsOf(ui.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const tipText = textOf(spendingTipOf(ui.host))
  assert.ok(tipText.includes('¥1.50'), 'the tooltip still carries the bucket amount')
  assert.ok(tipText.includes('heatmap.requestsUnit'))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // formatCompactNumber boundaries, exercised through the only consumer (the
  // token y axis). Non-numeric/negative inputs are unreachable: the normalized
  // bucket tokens are always non-negative safe integers, and the axis only ever
  // asks for max, max/2 and 0.
  const tokenAxisOf = async tokens => {
    const ui = createUiHarness()
    ui.calls[0].resolve(okResponse(spendingFixture({
      currentHour: 1,
      hours: [spendingHourRow(0, 'account-a', tokens, 1, 1)],
    })))
    await flush()
    spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
    const labels = spendingChartGeometryOf(ui.host).yLabels
    ui.host.unmount()
    assertNoRuntimeLeft(ui)
    return labels
  }
  deepEqual(await tokenAxisOf(0), ['0', '0', '0'])
  deepEqual(await tokenAxisOf(999), ['999', '500', '0'])
  deepEqual(await tokenAxisOf(1000), ['1K', '500', '0'])
  deepEqual(await tokenAxisOf(1_500_000), ['1.5M', '750K', '0'], 'one decimal survives the zero trim')
  deepEqual(await tokenAxisOf(80_261_684), ['80M', '40M', '0'])
  deepEqual(await tokenAxisOf(Number.MAX_SAFE_INTEGER), ['9007199B', '4503600B', '0'],
    'the B unit is the last step and still renders deterministically')
}
{
  // Old gateway: no usageSpending means no metric control either (the slot
  // stays a placeholder that explains the gateway limitation).
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  assert.equal(spendingMetricGroupOf(ui.host), undefined,
    'the metric control is not offered without range data')
  assert.equal(spendingMetricButtonsOf(ui.host).length, 0)
  assert.equal(spendingModeButtonOf(ui.host), undefined)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // Brand color overrides (contract §5.3): qwen4* is fixed purple, kimi* is
  // fixed mid-grey #6b7280 (dark enough to read on both themes without a special
  // border), and every other model keeps exactly the palette slot it had before
  // the rule (a hit model still consumes its own sorted position, so nothing
  // compacts).
  assert.equal(core.spendingModelColorOverride('qwen4-max'), '#a855f7')
  assert.equal(core.spendingModelColorOverride('Qwen4-Max'), '#a855f7',
    'the family prefix match is case-insensitive')
  assert.equal(core.spendingModelColorOverride('qwen4'), '#a855f7')
  assert.equal(core.spendingModelColorOverride('kimi-k3.1-pro'), '#6b7280')
  assert.equal(core.spendingModelColorOverride('KIMI-K3'), '#6b7280')
  assert.equal(core.spendingModelColorOverride('qwen-max'), null)
  assert.equal(core.spendingModelColorOverride('model-kimi'), null,
    'a name merely containing the family keeps its palette slot')
  assert.equal(core.spendingModelColorOverride(''), null)
  assert.equal(core.spendingModelColorOverride(null), null)
  deepEqual(core.MODEL_COLOR_OVERRIDES.map(override => override.color), ['#a855f7', '#6b7280'])
  // The pre-override assignment rule, reimplemented here as the baseline: every
  // distinct sorted name takes `index % 12`. Non-hit models must keep that exact
  // value; only the hit models may differ.
  const paletteBeforeOverrides = names => {
    const sorted = [...new Set(names)]
      .filter(name => typeof name === 'string' && name.length > 0)
      .sort()
    return new Map(sorted.map((name, index) => [name, index % 12]))
  }
  const brandNames = ['zzz-model', 'aaa-model', 'kimi-k3.1-pro', 'qwen4-max', 'm-model']
  const beforeOverrides = paletteBeforeOverrides(brandNames)
  const afterOverrides = core.assignSpendingModelColors(brandNames)
  assert.equal(afterOverrides.size, beforeOverrides.size)
  for (const name of brandNames) {
    if (name.startsWith('qwen4') || name.startsWith('kimi')) {
      assert.notEqual(afterOverrides.get(name), beforeOverrides.get(name))
    } else {
      assert.equal(afterOverrides.get(name), beforeOverrides.get(name),
        'ordinary model keeps the exact pre-override palette slot: ' + name)
    }
  }
  assert.equal(afterOverrides.get('aaa-model'), 0)
  assert.equal(afterOverrides.get('m-model'), 2, 'the hit models are not removed from the slot sequence')
  assert.equal(afterOverrides.get('zzz-model'), 4)
  assert.equal(afterOverrides.get('qwen4-max'), '#a855f7')
  assert.equal(afterOverrides.get('kimi-k3.1-pro'), '#6b7280')

  const brandPayload = spendingFixture({
    currentHour: 1,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 900, requests: 3,
      costCny: 4, unpricedRequests: 0,
      models: [
        { model: 'qwen4-max', costCny: 2, unpricedRequests: 0 },
        { model: 'kimi-k3.1-pro', costCny: 1.5, unpricedRequests: 0 },
        { model: 'aaa-model', costCny: 0.5, unpricedRequests: 0 },
      ],
      modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  brandPayload.usageSpending.modelBreakdownSupported = true
  const brandData = core.normalizeDashboard(brandPayload, {})
  const brandModel = core.buildSpendingModel(brandData.spending, brandData.accounts, 'today', 'all')
  deepEqual(brandModel.topModels.map(row => row.model), ['qwen4-max', 'kimi-k3.1-pro', 'aaa-model'],
    'the spend ranking is unchanged by the color override')
  assert.equal(brandModel.topModels[0].colorIndex, '#a855f7')
  assert.equal(brandModel.topModels[1].colorIndex, '#6b7280')
  assert.equal(brandModel.topModels[2].colorIndex, 0,
    'the ordinary model keeps the palette slot it had before the override')
  assert.equal(brandModel.maxCostCny, 4)

  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(brandPayload))
  await flush()
  const plainGeometry = spendingChartGeometryOf(ui.host)
  spendingModeButtonOf(ui.host).props.onClick({})
  const brandSegments = spendingSegmentsOf(ui.host, 0)
  deepEqual(brandSegments.map(segment => segment.props.style.flexGrow), [2, 1.5, 0.5],
    'the override never changes the segment proportions')
  deepEqual(brandSegments.map(segment => segment.props.style.background), [
    '#a855f7', '#6b7280', 'var(--qwh-spending-model-0)',
  ])
  // No current brand color needs the dark-theme hairline (kimi is now mid-grey):
  // every segment keeps an inset-free style. The ink class/rule stays available
  // for a future override flagged `border: true`.
  assert.equal(brandSegments.every(segment => segment.props.style.boxShadow === undefined), true,
    'no brand segment needs an inset border now that kimi is mid-grey')
  // The tooltip pairs the same model names with the same override colors.
  spendingSlotsOf(ui.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  deepEqual(spendingTipModelRowsOf(ui.host).map(row => row.name),
    ['qwen4-max', 'kimi-k3.1-pro', 'aaa-model'])
  deepEqual(spendingTipModelRowsOf(ui.host).map(row => row.color),
    ['#a855f7', '#6b7280', 'var(--qwh-spending-model-0)'])
  // The border is an inset shadow, not a layout border: switching the paint mode
  // leaves the card structure, y axis, slots, min width and bar heights intact.
  const brandedGeometry = spendingChartGeometryOf(ui.host)
  assert.deepEqual(brandedGeometry.cardChildren, plainGeometry.cardChildren)
  assert.equal(brandedGeometry.slots, plainGeometry.slots)
  assert.equal(brandedGeometry.minWidth, plainGeometry.minWidth)
  assert.deepEqual(brandedGeometry.yLabels, plainGeometry.yLabels)
  assert.deepEqual(brandedGeometry.barHeights, plainGeometry.barHeights)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // A sub-cent floating-point residual must not invent an empty "other" row.
  // Live case: the 2026-11-25 bucket cost was 243.31741004000017 while the
  // per-model rows summed to 243.31741004000014 → +2.842e-14, printed as
  // "¥0.00 / Tokens 0" in the tooltip while the stacked segment was a sub-pixel
  // sliver (the 2026-11-26 bucket happened to leave exactly 0).
  const residualPayload = spendingFixture({
    currentHour: 1,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 600, requests: 3,
      costCny: 6.000000000000001, unpricedRequests: 0,
      models: [
        { model: 'model-bravo', costCny: 3, unpricedRequests: 0 },
        { model: 'model-lima', costCny: 2, unpricedRequests: 0 },
        { model: 'model-zulu', costCny: 1, unpricedRequests: 0 },
      ],
      modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  residualPayload.usageSpending.modelBreakdownSupported = true
  const residualData = core.normalizeDashboard(residualPayload, {})
  const residualModel = core.buildSpendingModel(residualData.spending, residualData.accounts, 'today', 'all')
  assert.ok(residualModel.buckets[0].otherCostCny > 0 && residualModel.buckets[0].otherCostCny < 0.005,
    'the fixture must reproduce a positive sub-cent residual: ' + residualModel.buckets[0].otherCostCny)
  const residualUi = createUiHarness()
  residualUi.calls[0].resolve(okResponse(residualPayload))
  await flush()
  spendingModeButtonOf(residualUi.host).props.onClick({})
  spendingSlotsOf(residualUi.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const residualTip = spendingTipOf(residualUi.host)
  assert.ok(residualTip)
  assert.equal(textOf(residualTip).includes('spending.other'), false,
    'a sub-cent residual must not render an empty 其他 row')
  deepEqual(spendingTipModelRowsOf(residualUi.host).map(row => row.name),
    ['model-bravo', 'model-lima', 'model-zulu'])
  assert.equal(spendingSlotsOf(residualUi.host)[0].props['aria-label'].includes('spending.other'), false,
    'the accessible name must agree with the tooltip')
  assert.equal(spendingSegmentsOf(residualUi.host, 0).length, 3,
    'the stacked segment uses the same display-aware rule')
  residualUi.host.unmount()
  assertNoRuntimeLeft(residualUi)

  // A real remainder of at least one cent still shows the row (and the segment).
  const centPayload = spendingFixture({
    currentHour: 1,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 600, requests: 3,
      costCny: 6.02, unpricedRequests: 0,
      models: [
        { model: 'model-bravo', costCny: 3, unpricedRequests: 0 },
        { model: 'model-lima', costCny: 2, unpricedRequests: 0 },
        { model: 'model-zulu', costCny: 1, unpricedRequests: 0 },
      ],
      modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  centPayload.usageSpending.modelBreakdownSupported = true
  const centUi = createUiHarness()
  centUi.calls[0].resolve(okResponse(centPayload))
  await flush()
  spendingModeButtonOf(centUi.host).props.onClick({})
  spendingSlotsOf(centUi.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const centTipText = textOf(spendingTipOf(centUi.host))
  assert.ok(centTipText.includes('spending.other'), 'a real cent-level remainder keeps the 其他 row')
  assert.ok(centTipText.includes('¥0.02'), 'the real remainder keeps its amount')
  assert.equal(spendingSegmentsOf(centUi.host, 0).length, 4,
    'the real remainder also keeps its stacked 其他 segment')
  centUi.host.unmount()
  assertNoRuntimeLeft(centUi)

  // Overflow records with zero money/tokens are still honest information: the
  // row and its note stay, and only the pure floating-point residual is hidden.
  const overflowPayload = spendingFixture({
    currentHour: 1,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 600, requests: 5,
      costCny: 6, unpricedRequests: 0,
      models: [
        { model: 'model-bravo', costCny: 3, unpricedRequests: 0 },
        { model: 'model-lima', costCny: 2, unpricedRequests: 0 },
        { model: 'model-zulu', costCny: 1, unpricedRequests: 0 },
      ],
      modelOverflow: { costCny: 0, unpricedRequests: 0, records: 2 },
    }],
  })
  overflowPayload.usageSpending.modelBreakdownSupported = true
  const overflowUi = createUiHarness()
  overflowUi.calls[0].resolve(okResponse(overflowPayload))
  await flush()
  spendingModeButtonOf(overflowUi.host).props.onClick({})
  spendingSlotsOf(overflowUi.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const overflowTipText = textOf(spendingTipOf(overflowUi.host))
  assert.ok(overflowTipText.includes('spending.other'),
    'overflow information must never be silently dropped even at zero money/tokens')
  assert.ok(overflowTipText.includes('spending.overflowNotePrefix') && overflowTipText.includes('2'),
    'the overflow records note is preserved')
  overflowUi.host.unmount()
  assertNoRuntimeLeft(overflowUi)
}


{
  // Heatmap model rows carry the same color swatch as the spending tooltip. The
  // colors come from the spending chart's own slot map (passed into the heatmap
  // model builder), so a model visible in both charts is guaranteed one color
  // (kimi mid-grey #6b7280, qwen4 purple, the rest the shared palette slot).
  const swatchSpending = spendingFixture({
    currentHour: 1,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 1000, requests: 3,
      costCny: 4.5, unpricedRequests: 0,
      models: [
        { model: 'qwen4-max', costCny: 2, unpricedRequests: 0 },
        { model: 'kimi-k3.1-pro', costCny: 1.5, unpricedRequests: 0 },
        { model: 'deepseek-v4.1-flash-1017', costCny: 1, unpricedRequests: 0 },
      ],
      modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  swatchSpending.usageSpending.modelBreakdownSupported = true
  const swatchPayload = heatmapModelFixture([
    heatmapModelDay('2026-11-19', 'account-a', [
      heatmapModelRow('qwen4-max', 2, 300),
      heatmapModelRow('kimi-k3.1-pro', 1.5, 200),
      heatmapModelRow('deepseek-v4.1-flash-1017', 1, 100),
    ]),
  ])
  swatchPayload.usageSpending = swatchSpending.usageSpending
  const swatchUi = createUiHarness()
  swatchUi.calls[0].resolve(okResponse(swatchPayload))
  await flush()
  assert.equal(phaseOf(swatchUi.host), 'ready')
  // Heatmap day tooltip: every model row has a swatch, in the day's spend order,
  // using the shared spending swatch element (no brand color needs the dark
  // border now that kimi is mid-grey).
  heatmapHover(swatchUi.host, '2026-11-19', 400, 300)
  const heatmapTipElement = heatmapTipOf(swatchUi.host)
  deepEqual(heatmapTipModelSwatchesOf(swatchUi.host), [
    { name: 'qwen4-max', color: '#a855f7', ink: false },
    { name: 'kimi-k3.1-pro', color: '#6b7280', ink: false },
    { name: 'deepseek-v4.1-flash-1017', color: 'var(--qwh-spending-model-0)', ink: false },
  ], 'heatmap swatches reuse the spending colors, with kimi now mid-grey')
  // Assert the actual DOM background on every swatch, not just the core value:
  // the ordinary palette slot must be a real `var(...)`, never an empty string.
  const heatmapSwatchNodes = [...walk(heatmapTipElement)].filter(node =>
    typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-tip-model-swatch'))
  deepEqual(heatmapSwatchNodes.map(node => node.props.style.background), [
    '#a855f7', '#6b7280', 'var(--qwh-spending-model-0)',
  ], 'the rendered heatmap swatches carry real background values')
  assert.ok(typeof heatmapSwatchNodes[2].props.style.background === 'string'
    && heatmapSwatchNodes[2].props.style.background.startsWith('var(--qwh-spending-model-'),
  'the ordinary model swatch keeps its palette variable instead of an empty background')
  const pageRoot = classNodes(swatchUi.host, 'qwh-pool-page')[0]
  assert.ok(pageRoot, 'the plugin page root exists')
  assert.ok([...walk(pageRoot)].includes(heatmapTipElement),
    'the heatmap tooltip sits inside the page root that owns the palette variables')
  assert.match(composedArtifact, /\.qwh-pool-page\{--qwh-spending-model-0:/,
    'the palette is defined on the common page root so every tooltip card resolves it')
  assert.doesNotMatch(composedArtifact, /\.qwh-pool-spending\{--qwh-spending-model-0:/,
    'a card-scoped palette would leave the heatmap tooltip ordinary swatches transparent')
  assert.equal(textOf(heatmapTipElement).includes('spending.other'), false,
    'a fully attributed day keeps no other row with the new swatches')
  heatmapGridOf(swatchUi.host).props.onMouseLeave({})
  // The spending tooltip paints the same three models in the same colors,
  // proving both charts share one mapping.
  spendingModeButtonOf(swatchUi.host).props.onClick({})
  spendingSlotsOf(swatchUi.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  deepEqual(spendingTipModelRowsOf(swatchUi.host).map(row => ({ name: row.name, color: row.color })), [
    { name: 'qwen4-max', color: '#a855f7' },
    { name: 'kimi-k3.1-pro', color: '#6b7280' },
    { name: 'deepseek-v4.1-flash-1017', color: 'var(--qwh-spending-model-0)' },
  ], 'the same model keeps one color across both tooltips')
  const spendingTipElement = spendingTipOf(swatchUi.host)
  assert.ok(spendingTipElement, 'the spending tooltip must be open')
  // Every state update re-creates the tree, so resolve the page root from the
  // same render as the tooltip before checking containment.
  const spendingPageRoot = classNodes(swatchUi.host, 'qwh-pool-page')[0]
  assert.ok(spendingPageRoot)
  assert.ok([...walk(spendingPageRoot)].includes(spendingTipElement),
    'the spending tooltip also sits inside the palette-owning page root')
  const spendingSwatchNodes = [...walk(spendingTipElement)].filter(node =>
    typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('qwh-pool-spending-tip-model-swatch'))
  deepEqual(spendingSwatchNodes.map(node => node.props.style.background), [
    '#a855f7', '#6b7280', 'var(--qwh-spending-model-0)',
  ], 'the rendered spending swatches keep every background (ordinary slot included)')
  assert.ok(typeof spendingSwatchNodes[2].props.style.background === 'string'
    && spendingSwatchNodes[2].props.style.background.startsWith('var(--qwh-spending-model-'),
  'the ordinary spending swatch background is not empty')
  // kimi is mid-grey now, so no brand swatch needs the dark-theme border. The
  // ink class + CSS rule stay in place for a future override flagged border:true.
  assert.equal(spendingSwatchNodes.every(node => node.props.className.split(' ')
    .includes('qwh-pool-spending-tip-model-swatch-ink') === false), true,
  'no swatch carries the dark-theme border class after the kimi color change')
  assert.match(composedArtifact,
    /\.qwh-pool-spending-tip-model-swatch-ink\{[^}]*box-shadow:inset 0 0 0 1px var\(--dsw-alias-border-l2\)/,
    'the ink border rule stays available for future dark brand colors')
  // Shared sizing (8x8 pill) for both charts' swatches.
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-model-swatch\{[^}]*width:8px/)
  assert.match(composedArtifact, /\.qwh-pool-spending-tip-model-swatch\{[^}]*height:8px/)
  assert.match(composedArtifact, /\.qwh-pool-heatmap-tip-model-name\{[^}]*align-items:flex-start/,
    'the heatmap name row aligns the shared 8px swatch the same way')
  swatchUi.host.unmount()
  assertNoRuntimeLeft(swatchUi)
}
// ---------------------------------------------------------------------------
// Keyboard: range buttons are real buttons; the listbox owns the full key set;
  // the bar row is a single roving tab stop with Left/Right/Home/End.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingUiPayload()))
  await flush()
  const trigger = spendingSelectButtonOf(ui.host)
  assert.equal(trigger.props.role, 'combobox')
  assert.equal(trigger.props['aria-haspopup'], 'listbox')
  assert.equal(trigger.props['aria-expanded'], false)
  const node = attachSpendingSelectDom(ui.host, SELECT_RECT)
  const opened = spendingSelectPress(ui.host, 'ArrowDown')
  assert.equal(opened.prevented, true)
  assert.ok(spendingPickerOf(ui.host))
  assert.equal(spendingSelectButtonOf(ui.host).props['aria-expanded'], true)
  spendingSelectPress(ui.host, 'ArrowDown')
  const activeId = spendingSelectButtonOf(ui.host).props['aria-activedescendant']
  assert.equal(activeId, 'qwh-spending-account-listbox-option-account-a')
  spendingSelectPress(ui.host, 'End')
  assert.equal(spendingSelectButtonOf(ui.host).props['aria-activedescendant'],
    'qwh-spending-account-listbox-option-account-9f3c')
  spendingSelectPress(ui.host, 'Enter')
  assert.equal(spendingPickerOf(ui.host), undefined)
  assert.ok(node.focused >= 1, 'choosing returns focus to the trigger')
  assert.deepEqual(spendingSummaryValuesOf(ui.host), ['¥0.00', HM(0), HM(0)], 'archived history is selectable')
  spendingSelectPress(ui.host, 'Escape')
  // Bar keyboard navigation with real fake-DOM focus handoff.
  let slots = spendingSlotsOf(ui.host)
  const focusedKeys = []
  for (const slot of slots) {
    if (typeof slot.props.ref === 'function') {
      slot.props.ref({ focus() { focusedKeys.push(slot.props['aria-label']) } })
    }
  }
  slots[10].props.onFocus({ currentTarget: { matches: () => true, getBoundingClientRect: () => ({ left: 400, top: 300, bottom: 480 }) } })
  assert.ok(spendingTipOf(ui.host), 'keyboard focus opens the same detail tooltip')
  deepEqual(spendingTipOrderOf(ui.host),
    ['spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'the keyboard/focus-visible spending tooltip keeps the unified order')
  assertFieldOrder(slots[10].props['aria-label'],
    ['10:00 ~ 11:00', 'spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'keyboard spending slot aria-label')
  slots[10].props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
  slots = spendingSlotsOf(ui.host)
  assert.equal(slots[9].props.tabIndex, 0)
  assert.equal(focusedKeys.length, 1, 'focus hands off to the new roving stop')
  slots[9].props.onKeyDown({ key: 'Home', preventDefault() {} })
  slots = spendingSlotsOf(ui.host)
  assert.equal(slots[0].props.tabIndex, 0)
  slots[0].props.onKeyDown({ key: 'End', preventDefault() {} })
  slots = spendingSlotsOf(ui.host)
  assert.equal(slots[10].props.tabIndex, 0, 'End lands on the current hour, never a future bucket')
  slots[10].props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  slots = spendingSlotsOf(ui.host)
  assert.equal(slots[10].props.tabIndex, 0, 'future buckets are not reachable')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Tooltip: pointer hover/move/leave, future buckets, viewport clamping and
  // same-bucket moves that never re-render the dashboard.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingUiPayload()))
  await flush()
  assert.equal(spendingTipOf(ui.host), undefined)
  let slots = spendingSlotsOf(ui.host)
  slots[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  let tip = spendingTipOf(ui.host)
  assert.ok(tip)
  const tipText = textOf(tip)
  assert.ok(tipText.includes('09:00 ~ 10:00'))
  assert.ok(tipText.includes('¥1.50'))
  assert.ok(tipText.includes(HM(1000)))
  assert.ok(tipText.includes(HM(2)))
  // Unified detail order: period title, cost, tokens, API requests.
  deepEqual(spendingTipOrderOf(ui.host),
    ['spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'the spending tooltip orders cost, tokens, requests')
  assertFieldOrder(slots[9].props['aria-label'],
    ['09:00 ~ 10:00', 'spending.cost', '¥1.50', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'today spending aria-label')
  assert.deepEqual({ x: Number(String(tip.props.style.left).replace('px', '')), y: Number(String(tip.props.style.top).replace('px', '')) },
    { x: 414, y: 314 })
  const { node } = attachSpendingTipDom(ui.host)
  slots = spendingSlotsOf(ui.host)
  const renders = ui.host.renderCount
  slots[9].props.onMouseMove({ clientX: 420, clientY: 320 })
  assert.equal(ui.host.renderCount, renders, 'same-bucket pointer move must not re-render')
  assert.equal(node.style.left, '434px')
  assert.equal(node.style.top, '334px')
  slots[10].props.onMouseMove({ clientX: 460, clientY: 320 })
  assert.equal(ui.host.renderCount, renders + 1, 'another bucket renders once')
  // Right/bottom edge clamping against the fixed 220x89 box.
  slots = spendingSlotsOf(ui.host)
  slots[10].props.onMouseEnter({ clientX: 1270, clientY: 790 })
  tip = spendingTipOf(ui.host)
  const point = { x: Number(String(tip.props.style.left).replace('px', '')), y: Number(String(tip.props.style.top).replace('px', '')) }
  assert.ok(point.x + 220 <= 1280 - 8 + 0.001)
  assert.ok(point.y + 89 <= 800 - 8 + 0.001)
  // Future bucket: future-only tooltip, never fabricated zeros.
  slots[12].props.onMouseEnter({ clientX: 600, clientY: 300 })
  tip = spendingTipOf(ui.host)
  assert.ok(tip.props.className.includes('qwh-pool-spending-tip-future'))
  assert.ok(textOf(tip).includes('spending.future'))
  assert.ok(!textOf(tip).includes('¥0.00'))
  deepEqual(spendingTipOrderOf(ui.host), [],
    'a future bucket never fabricates cost/tokens/requests rows')
  classNodes(ui.host, 'qwh-pool-spending-bars')[0].props.onMouseLeave()
  assert.equal(spendingTipOf(ui.host), undefined)
  // Scroll and resize dismiss the tooltip; unmount leaves no listeners.
  slots[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  assert.ok(spendingTipOf(ui.host))
  ui.documentEvents.dispatch('scroll', { target: null })
  assert.equal(spendingTipOf(ui.host), undefined)
  slots[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  ui.windowEvents.dispatch('resize')
  assert.equal(spendingTipOf(ui.host), undefined)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Overlay mutual exclusion: chart listbox vs heatmap tooltip/picker vs menu.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapFixture({
    endDate: '2026-11-19',
    days: heatmapUiDays(),
    payload: spendingUiPayload(),
  })))
  await flush()
  // Hover a bar, then open the heatmap picker: the bar tooltip must drop.
  spendingSlotsOf(ui.host)[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  assert.ok(spendingTipOf(ui.host))
  openHeatmapPickerByClick(ui.host)
  assert.equal(spendingTipOf(ui.host), undefined)
  assert.equal(spendingPickerOf(ui.host), undefined)
  heatmapSelectPress(ui.host, 'Escape')
  // Open the chart listbox, then hover heatmap cells: no day tooltip may stack.
  openSpendingPickerByClick(ui.host)
  heatmapHover(ui.host, '2026-11-18', 420, 320)
  assert.equal(heatmapTipOf(ui.host), undefined)
  // The context menu dismisses the chart listbox.
  openRowMenu(ui.host, 'account-a')
  assert.equal(spendingPickerOf(ui.host), undefined)
  ui.windowEvents.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assertMenuClosed(ui.host)
  // Opening the chart listbox dismisses an open heatmap picker and day tip.
  heatmapHover(ui.host, '2026-11-18', 420, 320)
  assert.ok(heatmapTipOf(ui.host))
  openSpendingPickerByClick(ui.host)
  assert.equal(heatmapTipOf(ui.host), undefined)
  assert.equal(heatmapPickerOf(ui.host), undefined)
  // Outside pointer / page scroll / resize dismiss the chart listbox; its own
  // option-list scroll keeps it open.
  ui.documentEvents.dispatch('mousedown', { target: { closest: () => null } })
  assert.equal(spendingPickerOf(ui.host), undefined)
  openSpendingPickerByClick(ui.host)
  spendingPickerOf(ui.host).props.ref({ contains: target => target !== null && target.inside === true })
  ui.documentEvents.dispatch('scroll', { target: { inside: true } })
  assert.ok(spendingPickerOf(ui.host), 'internal option scroll keeps the popup open')
  ui.documentEvents.dispatch('scroll', { target: null })
  assert.equal(spendingPickerOf(ui.host), undefined)
  openSpendingPickerByClick(ui.host)
  ui.windowEvents.dispatch('resize')
  assert.equal(spendingPickerOf(ui.host), undefined)
  assert.equal(ui.calls.length, 1, 'overlay choreography never fetches')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Unpriced spend is marked incomplete in the cost card and the tooltip, never
  // hidden.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingFixture({
    currentHour: 10,
    hours: [spendingHourRow(9, 'account-a', 1000, 2, 1.5, 1)],
  })))
  await flush()
  // The cost card carries the clear tag only: no duplicate trailing + on the amount.
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥1.50', HM(2), HM(1000)])
  assert.ok(!spendingSummaryValuesOf(ui.host)[0].endsWith('+'),
    'the range amount never grows a trailing + next to the tag')
  assert.equal(spendingSummaryTagOf(ui.host), 'spending.unpricedTag',
    'the cost card keeps the explicit unpriced tag')
  spendingSlotsOf(ui.host)[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  assert.ok(textOf(spendingTipOf(ui.host)).includes('¥1.50+'))
  deepEqual(spendingTipOrderOf(ui.host),
    ['spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'an unpriced bucket keeps cost first with its + marker')
  assertFieldOrder(spendingSlotsOf(ui.host)[9].props['aria-label'],
    ['spending.cost', '¥1.50+', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'unpriced spending aria-label')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Empty data: honest zero cards and zero-height bars, future hours still empty.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingFixture({ currentHour: 10, days: [], hours: [] })))
  await flush()
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥0.00', HM(0), HM(0)],
    'zero values render normally instead of a blank or a dash')
  deepEqual(spendingSummaryUnitsOf(ui.host),
    ['spending.summary.costUnit', 'spending.summary.requestsUnit', null])
  assert.equal(spendingSummaryTagOf(ui.host), null)
  assert.equal(spendingSlotsOf(ui.host).length, 24)
  for (let index = 0; index <= 10; index++) {
    const bar = [...walk(spendingSlotsOf(ui.host)[index])].find(node => typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('qwh-pool-spending-bar'))
    assert.equal(bar.props.style.height, '0%')
  }
  assert.equal(spendingSlotsOf(ui.host)[11].props['aria-disabled'], true)
  // Old gateway / disconnected / invalid placeholders never draw fake bars and
  // never fabricate three zero range cards.
  const old = createUiHarness()
  old.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  assert.ok([...walk(spendingCardOf(old.host))].some(node => textOf(node) === 'spending.emptyOldGateway'))
  assert.equal(classNodes(old.host, 'qwh-pool-spending-bars').length, 0)
  assert.equal(classNodes(old.host, 'qwh-pool-spending-summary').length, 0,
    'no range cards when the gateway has no range data')
  assert.equal(classNodes(old.host, 'qwh-pool-spending-filters').length, 0,
    'no filter row over range data the gateway does not provide')
  old.host.unmount()
  assertNoRuntimeLeft(old)
  const offline = createUiHarness()
  offline.calls[0].reject(new Error('offline'))
  await flush()
  assert.ok([...walk(spendingCardOf(offline.host))].some(node => textOf(node) === 'spending.emptyDisconnected'))
  assert.equal(classNodes(offline.host, 'qwh-pool-spending-summary').length, 0,
    'no fabricated range cards while disconnected')
  offline.host.unmount()
  assertNoRuntimeLeft(offline)
  const invalid = createUiHarness()
  const bad = spendingUiPayload()
  bad.usageSpending.currentHour = 99
  invalid.calls[0].resolve(okResponse(bad))
  await flush()
  assert.equal(phaseOf(invalid.host), 'invalid')
  assert.ok([...walk(spendingCardOf(invalid.host))].some(node => textOf(node) === 'spending.emptyInvalid'))
  assert.equal(classNodes(invalid.host, 'qwh-pool-spending-summary').length, 0,
    'no range cards for invalid data')
  invalid.host.unmount()
  assertNoRuntimeLeft(invalid)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Refresh keeps a still-existing chart scope and drops a vanished one; the
  // open overlays never survive a payload replacement.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(spendingUiPayload()))
  await flush()
  openSpendingPickerByClick(ui.host)
  spendingPickerOptionsOf(ui.host).find(node => node.props.id.endsWith('-account-b')).props.onClick()
  openSpendingPickerByClick(ui.host)
  assert.ok(spendingPickerOf(ui.host))
  buttonByText(ui.host, 'refresh').props.onClick()
  assert.equal(spendingPickerOf(ui.host), undefined, 'refresh dismisses the open listbox')
  ui.calls[1].resolve(okResponse(spendingUiPayload()))
  await flush()
  assert.equal(textOf(spendingSelectButtonOf(ui.host)), '账号B', 'a surviving scope is kept')
  const gone = spendingUiPayload()
  gone.accounts = gone.accounts.filter(entry => entry.id !== 'account-b')
  gone.usageSpending.days = gone.usageSpending.days.filter(entry => entry.accountId !== 'account-b')
  gone.usageSpending.hours = gone.usageSpending.hours.filter(entry => entry.accountId !== 'account-b')
  buttonByText(ui.host, 'refresh').props.onClick()
  ui.calls[2].resolve(okResponse(gone))
  await flush()
  assert.equal(textOf(spendingSelectButtonOf(ui.host)), 'heatmap.allAccounts', 'a vanished scope falls back to all')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Stacked UI: top-right mode toggle, legend names + stable colors, top-five
  // segments, neutral other, tooltip order/detail, keyboard, filter linkage and
  // unchanged three-card totals. Existing 7d bar width and filter placement are
  // re-asserted after switching modes/ranges.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(stackedSpendingPayload()))
  await flush()
  let mode = spendingModeButtonOf(ui.host)
  assert.ok(mode, 'the by-model toggle must exist in the chart card head')
  assert.equal(mode.props['aria-pressed'], false)
  assert.equal(mode.props.disabled, false)
  assert.equal(typeof mode.props.onKeyDown, 'undefined', 'native button semantics own Enter/Space')
  assert.equal(textOf(mode), 'spending.stackToggle')
  assert.equal(spendingLegendOf(ui.host), undefined, 'monochrome mode has no inline model legend')
  assert.equal(classNodes(ui.host, 'qwh-pool-spending-legend').length, 0)
  assert.equal(spendingSegmentsOf(ui.host, 9).length, 0, 'monochrome bars stay single-fill')
  const baseSummary = spendingSummaryValuesOf(ui.host)
  deepEqual(baseSummary, ['¥10.50', HM(10), HM(1200)])
  const monochromeGeometry = spendingChartGeometryOf(ui.host)
  // The snapshot is real, not vacuous: it reads the actual y labels, gridlines,
  // slots, bar heights and x labels of the monochrome chart.
  deepEqual(monochromeGeometry.yLabels, ['¥5.50', '¥2.75', '0'])
  assert.equal(monochromeGeometry.gridlines, 3)
  assert.equal(monochromeGeometry.slots, 24)
  deepEqual(monochromeGeometry.barHeights, [
    '0%', '0%', '0%', '0%', '0%', '0%', '0%', '0%', '0%', '100%', '90.91%',
    null, null, null, null, null, null, null, null, null, null, null, null, null,
  ])
  deepEqual(monochromeGeometry.cardChildren,
    ['qwh-pool-spending-head', 'qwh-pool-spending-chart'],
    'the card holds only the title row and the chart in monochrome mode')
  mode.props.onClick({})
  mode = spendingModeButtonOf(ui.host)
  assert.equal(mode.props['aria-pressed'], true)
  deepEqual(spendingSummaryValuesOf(ui.host), baseSummary,
    'the three summary cards always show all-model totals and never change with the paint mode')
  assert.equal(spendingLegendOf(ui.host), undefined,
    'stacked mode also renders no inline legend above the bars')
  assert.equal(classNodes(ui.host, 'qwh-pool-spending-legend').length, 0,
    'no legend node appears anywhere in stacked mode')
  deepEqual(spendingChartGeometryOf(ui.host), monochromeGeometry,
    'switching paint mode keeps the card structure, title row, y axis, bar heights and gaps identical')
  const payloadModelNames = []
  for (const day of stackedSpendingPayload().usageSpending.days.concat(
    stackedSpendingPayload().usageSpending.hours)) {
    for (const modelRow of day.models) payloadModelNames.push(modelRow.model)
  }
  const colorSlots = core.assignSpendingModelColors(payloadModelNames)
  const colorOf = name => 'var(--qwh-spending-model-' + colorSlots.get(name) + ')'
  let segments = spendingSegmentsOf(ui.host, 9)
  assert.equal(segments.length, 5, 'five visible top models plus other fill hour 9')
  deepEqual(segments.map(segment => segment.props.style.flexGrow), [1.2, 1.5, 1, 0.8, 1],
    'stack order follows the scope-wide top-five ranking and other absorbs the remainder')
  deepEqual(segments.map(segment => segment.props.style.background), [
    colorOf('model-bravo'), colorOf('model-lima'), colorOf('model-charlie'),
    colorOf('model-delta'), 'var(--qwh-spending-model-other)',
  ])
  assert.equal(new Set(segments.map(segment => segment.props.style.background)).size, segments.length,
    'the five top models plus other use distinct colors inside one bucket')
  assert.equal(segments.reduce((total, segment) => total + segment.props.style.flexGrow, 0), 5.5,
    'the stack segments fill the same known bucket total as the monochrome bar')
  const stackedBar = spendingBarOf(ui.host, 9)
  assert.ok(stackedBar.props.className.includes('qwh-pool-spending-bar-stacked'))
  assert.equal(stackedBar.props.style.height, '100%', 'stack top equals the monochrome bar height')
  segments = spendingSegmentsOf(ui.host, 10)
  deepEqual(segments.map(segment => segment.props.style.flexGrow), [4, 1])
  assert.deepEqual(spendingSegmentsOf(ui.host, 0), [], 'real-zero bucket has no segment')

  // Tooltip: same main rows, then model spending with full names, unpriced
  // state and the specific models merged into other.
  let slots = spendingSlotsOf(ui.host)
  slots[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  let tip = spendingTipOf(ui.host)
  assert.ok(tip.props.className.includes('qwh-pool-spending-tip-stacked'),
    'stacked mode uses the wider, content-height tooltip')
  assert.ok([...walk(spendingBarsRowOf(ui.host))].includes(tip),
    'the tooltip lives inside the bar row so moving onto it does not trigger mouseleave')
  const tipText = textOf(tip)
  for (const name of ['model-bravo', 'model-lima', 'model-charlie', 'model-delta',
    'model-echo', 'model-foxtrot', 'unknown-model']) {
    assert.ok(tipText.includes(name), 'tooltip names model: ' + name)
  }
  assert.ok(tipText.includes('¥5.50+'))
  assert.ok(tipText.includes('¥1.00+'), 'other carries its own amount and unpriced marker')
  assert.ok(tipText.includes('spending.otherContains'))
  assert.ok(tipText.includes('spending.unpricedShort'))
  deepEqual(spendingTipOrderOf(ui.host),
    ['spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit'],
    'main tooltip rows keep period -> cost -> tokens -> requests order')
  assertFieldOrder(tipText, [
    '09:00 ~ 10:00', 'spending.cost', '¥5.50+', 'heatmap.tokensUnit',
    'heatmap.requestsUnit', 'spending.modelsTitle', 'model-bravo', 'spending.other',
    'spending.otherContains', 'model-echo', 'unknown-model',
  ], 'stacked tooltip detail order')
  assertFieldOrder(slots[9].props['aria-label'], [
    '09:00 ~ 10:00', 'spending.cost', '¥5.50+', 'heatmap.tokensUnit',
    'heatmap.requestsUnit', 'spending.modelsLabel', 'model-bravo', 'spending.other',
  ], 'stacked aria-label model detail order')
  // With the inline legend gone, the tooltip is the one place that still pairs
  // every color with its model name and spend. Order and palette stay the same
  // as the segments, so the removed legend loses no identity information.
  const tipModelRows = spendingTipModelRowsOf(ui.host)
  deepEqual(tipModelRows.map(row => row.name), [
    'model-bravo', 'model-lima', 'model-charlie', 'model-delta', 'spending.other',
  ], 'tooltip names the top models in ranking order plus other')
  for (const row of tipModelRows) {
    assert.equal(row.color, row.name === 'spending.other'
      ? 'var(--qwh-spending-model-other)' : colorOf(row.name),
    'tooltip swatch keeps the deterministic model color: ' + row.name)
  }
  const { node: stackedTipDom } = attachSpendingTipDom(ui.host)
  ui.documentEvents.dispatch('scroll', { target: stackedTipDom })
  assert.ok(spendingTipOf(ui.host),
    'scrolling the tooltip itself does not dismiss the tooltip')
  ui.documentEvents.dispatch('scroll', { target: null })
  assert.equal(spendingTipOf(ui.host), undefined)
  // Viewport clamp uses the wider stacked width.
  slots[9].props.onMouseEnter({ clientX: 1270, clientY: 790 })
  tip = spendingTipOf(ui.host)
  const point = {
    x: Number(String(tip.props.style.left).replace('px', '')),
    y: Number(String(tip.props.style.top).replace('px', '')),
  }
  assert.ok(point.x + 280 <= 1280 - 8 + 0.001, 'stacked tooltip clamps to the right edge')
  assert.ok(point.y >= 8 && point.y < 790, 'stacked tooltip stays inside the viewport')
  // Keyboard focus opens the same stacked detail and the roving tab stop stays.
  slots[10].props.onFocus({
    currentTarget: { matches: () => true, getBoundingClientRect: () => ({ left: 400, top: 300, bottom: 480 }) },
  })
  assert.ok(spendingTipOf(ui.host))
  const slotsAfterFocus = spendingSlotsOf(ui.host)
  const tabStops = slotsAfterFocus.filter(slot => slot.props.tabIndex === 0)
  assert.equal(tabStops.length, 1)
  assert.equal(tabStops[0], slotsAfterFocus[10])
  assert.ok(textOf(spendingTipOf(ui.host)).includes('model-bravo'))

  // Filters stay live and the stacked paint mode survives range/account changes
  // without repainting model-bravo.
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], true)
  assert.ok(spendingBarsRowOf(ui.host).props.className.split(' ').includes('qwh-pool-spending-bars-week'),
    'the 7-day wide bar cap still applies in stacked mode')
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥14.00', HM(12), HM(1400)])
  assert.equal(spendingLegendOf(ui.host), undefined, 'the 7-day stacked view also has no inline legend')
  const bravoColor = colorOf('model-bravo')
  openSpendingPickerByClick(ui.host)
  spendingPickerOptionsOf(ui.host).find(node => node.props.id.endsWith('-account-b')).props.onClick()
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], true)
  deepEqual([...spendingSegmentColorsOf(ui.host)].sort(), [colorOf('model-bravo'), colorOf('model-zulu')].sort(),
    'single-account scope repaints only that account models, with their stable colors')
  assert.equal(spendingSegmentColorsOf(ui.host).has(bravoColor), true,
    'a model keeps its color across account switches')
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥7.50', HM(4), HM(400)])
  spendingRangeButtonOf(ui.host, 'today').props.onClick()
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥5.00', HM(3), HM(300)])
  deepEqual([...spendingSegmentColorsOf(ui.host)].sort(), [colorOf('model-bravo'), colorOf('model-zulu')].sort(),
    'the today range keeps the same model colors')
  // Toggling back restores the exact monochrome chart and totals, with the same
  // card structure (no block disappears and shrinks the card).
  const stackedTodayGeometry = spendingChartGeometryOf(ui.host)
  spendingModeButtonOf(ui.host).props.onClick({})
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], false)
  assert.equal(spendingLegendOf(ui.host), undefined)
  deepEqual(spendingChartGeometryOf(ui.host), stackedTodayGeometry,
    'toggling back to monochrome keeps the same title row, y axis, bar heights and gaps')
  assert.equal(spendingSegmentsOf(ui.host, 9).length, 0)
  deepEqual(spendingSummaryValuesOf(ui.host), ['¥5.00', HM(3), HM(300)])
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Per-model detail in the stacked tooltip is exactly the model's spending
  // amount plus its total tokens: no prompt/completion/cache split exists any
  // more, and the neutral "other" group shows the remainder token total instead
  // of only the bucket total.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(tokenSpendingPayload()))
  await flush()
  spendingModeButtonOf(ui.host).props.onClick({})
  assert.equal(spendingSegmentsOf(ui.host, 0).length, 3,
    'two top models plus the neutral other segment')
  spendingSlotsOf(ui.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const tip = spendingTipOf(ui.host)
  assert.ok(tip)
  const text = textOf(tip)
  assert.ok(text.includes('spending.modelTokens'), 'model token total label is rendered')
  assert.ok(text.includes(HM(600)), 'model-a total tokens')
  assert.ok(text.includes(HM(100)), 'other token remainder')
  assert.equal(/spending\.(inputTokens|outputTokens|cacheTokens)/.test(text), false,
    'the removed prompt/output/cache split is gone from the tooltip')
  assertFieldOrder(text, [
    'spending.modelsTitle',
    'model-a', 'spending.modelTokens', HM(600),
    'model-b', 'spending.modelTokens', HM(300),
    'spending.other', 'spending.modelTokens', HM(100),
  ], 'stacked tooltip per-model spending + total tokens')
  assertFieldOrder(text, [
    'spending.cost', 'heatmap.tokensUnit', 'heatmap.requestsUnit',
  ], 'the bucket total keeps spending -> tokens -> requests before the model list')
  const aria = spendingSlotsOf(ui.host)[0].props['aria-label']
  assertFieldOrder(aria, [
    'model-a', 'spending.modelTokens', HM(600),
    'model-b', 'spending.modelTokens', HM(300), 'spending.other', 'spending.modelTokens', HM(100),
  ], 'stacked aria-label carries the same per-model detail')
  // The chart itself is untouched: same slots, same bar heights, same segments.
  assert.equal(spendingSegmentsOf(ui.host, 0)[0].props.style.flexGrow, 2)
  assert.equal(spendingSegmentsOf(ui.host, 0)[1].props.style.flexGrow, 1)
  assert.equal(spendingSegmentsOf(ui.host, 0)[2].props.style.flexGrow, 0.5)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)

  // An intermediate gateway with model cost but no token capability keeps the
  // cost detail and explains the missing token total instead of showing 0.
  const legacy = createUiHarness()
  legacy.calls[0].resolve(okResponse(stackedSpendingPayload()))
  await flush()
  spendingModeButtonOf(legacy.host).props.onClick({})
  spendingSlotsOf(legacy.host)[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const legacyText = textOf(spendingTipOf(legacy.host))
  assert.ok(legacyText.includes('spending.modelTokensUnsupported'),
    'a cost-only model breakdown explains the absent token detail')
  assert.equal(/spending\.modelTokens(?!Unsupported)/.test(legacyText), false,
    'no fabricated per-model token rows are rendered')
  assert.ok(legacyText.includes('spending.modelsTitle'))
  assert.ok(legacyText.includes('model-bravo'))
  const legacyAria = spendingSlotsOf(legacy.host)[9].props['aria-label']
  assert.ok(legacyAria.includes('spending.modelTokensUnsupported'),
    'the accessible name is honest about the missing token detail too')
  legacy.host.unmount()
  assertNoRuntimeLeft(legacy)
}
{
  // A legal bucket whose tokens cannot be attributed to a priced model row
  // (zero-priced models, unreadable model names or the twelve-model overflow)
  // keeps its token remainder visible as "other": a token-only other must not be
  // hidden just because cost, unpriced count and model count are all zero.
  const payload = spendingFixture({
    currentHour: 0,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a',
      tokens: 500, requests: 1, costCny: 0, unpricedRequests: 0,
      models: [], modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  payload.usageSpending.modelBreakdownSupported = true
  payload.usageSpending.modelTokenBreakdownSupported = true
  const data = core.normalizeDashboard(payload, {})
  const model = core.buildSpendingModel(data.spending, data.accounts, 'today', 'all')
  assert.equal(model.topModels.length, 0)
  assert.equal(model.buckets[0].models.length, 0)
  assert.equal(model.buckets[0].otherTokens, 500, 'the unlisted tokens stay in the bucket other')
  assert.equal(model.other.tokens, 500)
  assert.equal(model.other.hasAny, true, 'a token-only remainder is still a visible other')
  // Without the token capability the same bucket has no token remainder to show.
  const costOnly = spendingFixture({
    currentHour: 0,
    hours: [{
      date: '2026-11-19', hour: 0, accountId: 'account-a',
      tokens: 500, requests: 1, costCny: 0, unpricedRequests: 0,
      models: [], modelOverflow: { costCny: 0, unpricedRequests: 0, records: 0 },
    }],
  })
  costOnly.usageSpending.modelBreakdownSupported = true
  const costOnlyData = core.normalizeDashboard(costOnly, {})
  const costOnlyModel = core.buildSpendingModel(costOnlyData.spending, costOnlyData.accounts, 'today', 'all')
  assert.equal(costOnlyModel.other.tokens, 0)
  assert.equal(costOnlyModel.other.hasAny, false,
    'without token detail an empty other stays hidden')

  // The stacked tooltip and aria-label announce that remainder.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(payload))
  await flush()
  spendingModeButtonOf(ui.host).props.onClick({})
  spendingSlotsOf(ui.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const text = textOf(spendingTipOf(ui.host))
  assert.ok(text.includes('spending.other'), 'the token-only other row is rendered')
  assert.ok(text.includes('spending.modelTokens'), 'the other row keeps its token total')
  assert.ok(text.includes(HM(500)))
  assert.equal(text.includes('spending.modelEmpty'), false,
    'the empty-model note does not replace the token remainder')
  const aria = spendingSlotsOf(ui.host)[0].props['aria-label']
  assert.ok(aria.includes('spending.other'))
  assert.ok(aria.includes(HM(500)), 'the accessible name carries the same token remainder')
  assert.equal(spendingSegmentsOf(ui.host, 0).length, 0,
    'a zero-cost bucket paints no stacked segment')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Cap regression: the separator hairline belongs only to interior segment
  // boundaries. column-reverse renders the last DOM segment at the top, so the
  // top segment must keep one flat color across the rounded cap (otherwise the
  // tallest stacked bar looks sliced by a line) and a lone segment has no
  // boundary at all. The matching CSS selector contract is asserted in the
  // spending CSS block; here we pin the DOM order that makes :last-child the
  // cap, for both the single-segment and multi-segment shapes.
  const capPayload = stackedSpendingPayload()
  capPayload.usageSpending.currentHour = 1
  capPayload.usageSpending.days = []
  capPayload.usageSpending.hours = [
    stackBucket({ date: '2026-11-19', hour: 0, accountId: 'account-b', tokens: 10, requests: 1,
      entries: [['model-bravo', 2]] }),
    stackBucket({ date: '2026-11-19', hour: 1, accountId: 'account-b', tokens: 30, requests: 3,
      entries: [['model-bravo', 1], ['model-lima', 2]] }),
  ]
  const capUi = createUiHarness()
  capUi.calls[0].resolve(okResponse(capPayload))
  await flush()
  spendingModeButtonOf(capUi.host).props.onClick({})
  const barChildrenOf = index => {
    // The harness keeps the segments.map(...) argument as one nested child
    // array (the real renderer flattens it), so flatten exactly one level to
    // recover the painted bottom-to-top segment order.
    const children = []
    for (const child of spendingBarOf(capUi.host, index).children || []) {
      if (Array.isArray(child)) children.push(...child.filter(node => node !== null && node !== undefined))
      else if (child !== null && child !== undefined) children.push(child)
    }
    return children
  }
  assert.ok(spendingBarOf(capUi.host, 0).props.className.includes('qwh-pool-spending-bar-stacked'))
  assert.ok(spendingBarOf(capUi.host, 1).props.className.includes('qwh-pool-spending-bar-stacked'))
  const singleSegments = spendingSegmentsOf(capUi.host, 0)
  assert.equal(singleSegments.length, 1, 'one priced top model paints a single segment')
  deepEqual(barChildrenOf(0), singleSegments,
    'the lone segment is both first and last child, so the cap rule leaves it line-free')
  const multiSegments = spendingSegmentsOf(capUi.host, 1)
  assert.equal(multiSegments.length, 2, 'two priced top models paint two segments')
  deepEqual(barChildrenOf(1), multiSegments,
    'segments are the only bar children, in bottom-to-top DOM order')
  assert.equal(barChildrenOf(1)[barChildrenOf(1).length - 1], multiSegments[1],
    'the last DOM segment is the top cap that must stay line-free')
  capUi.host.unmount()
  assertNoRuntimeLeft(capUi)
}
{
  // Cross-panel keyboard focus: only one detail tooltip may be visible at a
  // time, whichever chart received the most recent focus.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(heatmapFixture({
    endDate: '2026-11-19',
    days: heatmapUiDays(),
    payload: stackedSpendingPayload(),
  })))
  await flush()
  spendingSlotsOf(ui.host)[9].props.onFocus({
    currentTarget: { matches: () => true, getBoundingClientRect: () => ({ left: 400, top: 300, bottom: 480 }) },
  })
  assert.ok(spendingTipOf(ui.host))
  heatmapFocus(ui.host, '2026-11-18', { left: 300, top: 200, bottom: 216 }, true)
  assert.equal(spendingTipOf(ui.host), undefined,
    'focusing the heatmap closes the spending keyboard tooltip')
  assert.ok(classNodes(ui.host, 'qwh-pool-heatmap-tip')[0])
  spendingSlotsOf(ui.host)[9].props.onFocus({
    currentTarget: { matches: () => true, getBoundingClientRect: () => ({ left: 400, top: 300, bottom: 480 }) },
  })
  assert.equal(classNodes(ui.host, 'qwh-pool-heatmap-tip')[0], undefined,
    'focusing a spending bar closes the heatmap keyboard tooltip')
  assert.ok(spendingTipOf(ui.host))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Empty / all-unpriced / intermediate-gateway states stay honest: no fake
  // model segments, no fabricated zero legend content, and the disabled toggle
  // explains a payload without model breakdown.
  const empty = createUiHarness()
  const emptyPayload = stackedSpendingPayload()
  emptyPayload.usageSpending.days = []
  emptyPayload.usageSpending.hours = []
  empty.calls[0].resolve(okResponse(emptyPayload))
  await flush()
  assert.equal(spendingModeButtonOf(empty.host).props.disabled, false)
  spendingModeButtonOf(empty.host).props.onClick({})
  assert.equal(spendingLegendOf(empty.host), undefined,
    'an empty stacked chart has no legend block either')
  deepEqual(spendingSummaryValuesOf(empty.host), ['¥0.00', HM(0), HM(0)])
  assert.equal(spendingSegmentsOf(empty.host, 10).length, 0)
  spendingSlotsOf(empty.host)[10].props.onMouseEnter({ clientX: 400, clientY: 300 })
  assert.ok(textOf(spendingTipOf(empty.host)).includes('spending.modelEmpty'))
  empty.host.unmount()
  assertNoRuntimeLeft(empty)

  const unknown = createUiHarness()
  const unknownPayload = stackedSpendingPayload()
  unknownPayload.usageSpending.currentHour = 0
  unknownPayload.usageSpending.days = []
  unknownPayload.usageSpending.hours = [
    stackBucket({
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 10, requests: 1,
      entries: [['unknown-model', 0, 2]],
    }),
  ]
  unknown.calls[0].resolve(okResponse(unknownPayload))
  await flush()
  spendingModeButtonOf(unknown.host).props.onClick({})
  spendingSlotsOf(unknown.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const unknownRows = spendingTipModelRowsOf(unknown.host)
  deepEqual(unknownRows.map(row => row.name), ['unknown-model'],
    'an unpriced model is still named in the tooltip at zero known cost')
  assert.match(unknownRows[0].color, /^var\(--qwh-spending-model-\d+\)$/,
    'an unpriced model still shows its named palette color in the tooltip')
  assert.equal(spendingSummaryTagOf(unknown.host), 'spending.unpricedTag')
  deepEqual(spendingSummaryValuesOf(unknown.host), ['¥0.00', HM(1), HM(10)])
  assert.equal(spendingSegmentsOf(unknown.host, 0).length, 0, 'unknown price never invents a stack')
  const unknownTip = textOf(spendingTipOf(unknown.host))
  assert.ok(unknownTip.includes('¥0.00+'))
  assert.ok(unknownTip.includes('unknown-model'))
  assert.ok(unknownTip.includes('spending.unpricedShort'))
  unknown.host.unmount()
  assertNoRuntimeLeft(unknown)

  const overflow = createUiHarness()
  const overflowPayload = stackedSpendingPayload()
  overflowPayload.usageSpending.currentHour = 0
  overflowPayload.usageSpending.days = []
  overflowPayload.usageSpending.hours = [
    stackBucket({
      date: '2026-11-19', hour: 0, accountId: 'account-a', tokens: 60, requests: 6,
      entries: [
        ['model-bravo', 1], ['model-lima', 1], ['model-charlie', 1],
        ['model-delta', 1], ['model-echo', 1], ['model-foxtrot', 1],
      ],
      overflow: { costCny: 0.5, unpricedRequests: 0, records: 3 },
    }),
  ]
  overflow.calls[0].resolve(okResponse(overflowPayload))
  await flush()
  spendingModeButtonOf(overflow.host).props.onClick({})
  assert.equal(spendingSegmentsOf(overflow.host, 0).length, 6,
    'overflow cost still fills the neutral other segment')
  spendingSlotsOf(overflow.host)[0].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const overflowTip = textOf(spendingTipOf(overflow.host))
  assert.ok(overflowTip.includes('spending.overflowNotePrefix'))
  assert.ok(overflowTip.includes('3'))
  assert.ok(overflowTip.includes('¥1.50'), 'other includes the sixth model and overflow cost')
  overflow.host.unmount()
  assertNoRuntimeLeft(overflow)

  const intermediate = createUiHarness()
  intermediate.calls[0].resolve(okResponse(spendingUiPayload()))
  await flush()
  const disabledMode = spendingModeButtonOf(intermediate.host)
  assert.ok(disabledMode, 'the mode control exists but is disabled without model data')
  assert.equal(disabledMode.props.disabled, true)
  assert.equal(disabledMode.props['aria-pressed'], false)
  assert.ok([...walk(spendingCardOf(intermediate.host))].some(node =>
    node.props && node.props.className === 'qwh-pool-spending-mode-note'
    && textOf(node) === 'spending.stackUnsupported'))
  assert.equal(spendingLegendOf(intermediate.host), undefined)
  disabledMode.props.onClick({})
  assert.equal(spendingModeButtonOf(intermediate.host).props['aria-pressed'], false)
  intermediate.host.unmount()
  assertNoRuntimeLeft(intermediate)

  const old = createUiHarness()
  old.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  assert.equal(spendingModeButtonOf(old.host), undefined,
    'an old gateway without usageSpending has no by-model control to offer')
  old.host.unmount()
  assertNoRuntimeLeft(old)

  const partial = createUiHarness()
  const partialPayload = stackedSpendingPayload()
  delete partialPayload.usageSpending.days[0].models
  delete partialPayload.usageSpending.days[0].modelOverflow
  partial.calls[0].resolve(okResponse(partialPayload))
  await flush()
  assert.equal(spendingModeButtonOf(partial.host).props.disabled, true,
    'one row without model detail downgrades the whole payload to monochrome')
  assert.ok(spendingSegmentsOf(partial.host, 9).length === 0)
  partial.host.unmount()
  assertNoRuntimeLeft(partial)

  const truncated = createUiHarness()
  const truncatedPayload = stackedSpendingPayload()
  truncatedPayload.usageSpending.futureTruncated = true
  truncated.calls[0].resolve(okResponse(truncatedPayload))
  await flush()
  assert.ok([...walk(spendingCardOf(truncated.host))].some(node =>
    node.props && node.props.className === 'qwh-pool-spending-truncated'
    && textOf(node) === 'spending.futureTruncated'),
  'a truncated future window is visibly marked instead of silently showing zero')
  truncated.host.unmount()
  assertNoRuntimeLeft(truncated)
}
{
  // Archived history is a real selectable scope and must keep its own model
  // rows: selecting it never borrows a model from an active account, and the
  // all-account view legitimately includes it.
  const archivedPayload = stackedSpendingPayload()
  archivedPayload.usageSpending.days.push(stackBucket({
    date: '2026-11-19', accountId: 'account-9f3c', tokens: 100, requests: 1,
    entries: [['archive-model', 2]],
  }))
  archivedPayload.usageSpending.days.sort((a, b) => (a.date === b.date
    ? (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0)
    : a.date < b.date ? -1 : 1))
  archivedPayload.usageSpending.hours.push(stackBucket({
    date: '2026-11-19', hour: 9, accountId: 'account-9f3c', tokens: 100, requests: 1,
    entries: [['archive-model', 2]],
  }))
  archivedPayload.usageSpending.hours.sort((a, b) => (a.hour === b.hour
    ? (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0)
    : a.hour - b.hour))
  const archivedUi = createUiHarness()
  archivedUi.calls[0].resolve(okResponse(archivedPayload))
  await flush()
  spendingModeButtonOf(archivedUi.host).props.onClick({})
  deepEqual(spendingSummaryValuesOf(archivedUi.host), ['¥12.50', HM(11), HM(1300)],
    'the all-account total includes archived history')
  spendingSlotsOf(archivedUi.host)[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  assert.ok(textOf(spendingTipOf(archivedUi.host)).includes('archive-model'),
    'the tooltip names the archived model, so removing the legend loses no identity')
  openSpendingPickerByClick(archivedUi.host)
  spendingPickerOptionsOf(archivedUi.host).find(node => node.props.id.endsWith('-account-9f3c')).props.onClick()
  deepEqual(spendingSummaryValuesOf(archivedUi.host), ['¥2.00', HM(1), HM(100)])
  spendingSlotsOf(archivedUi.host)[9].props.onMouseEnter({ clientX: 400, clientY: 300 })
  const archivedTip = textOf(spendingTipOf(archivedUi.host))
  assert.ok(archivedTip.includes('archive-model'),
    'single archived scope keeps only its own model')
  assert.equal(archivedTip.includes('model-bravo'), false,
    'a single archived scope never borrows an active-account model')
  archivedUi.host.unmount()
  assertNoRuntimeLeft(archivedUi)
}
{
  // Spending CSS regressions: token-only bars, fixed clamped tooltip, paint
  // gutter for the focus ring, the three range cards and the removal of the old
  // inline totals row; the heatmap edge geometry must not regress.
  const start = composedArtifact.indexOf('/* Spending chart (docs/contracts/usage-spending-chart.md)')
  const end = composedArtifact.indexOf('/* end spending chart */')
  assert.ok(start >= 0 && end > start, 'the spending CSS must be auditable in one marked block')
  const css = composedArtifact.slice(start, end)
  // Divider + independent filter row: one 1px hairline in the DSH l1 border
  // token and a wrapping filter row whose time ranges stay left while the
  // account scope is pushed to the right edge by an auto start margin; the old
  // in-card controls rule is gone instead of lingering as dead CSS.
  assert.match(css, /\.qwh-pool-divider\{[^}]*height:1px/, 'the section divider is exactly 1px')
  assert.match(css, /\.qwh-pool-divider\{[^}]*border:0/,
    'the divider resets the native hr border and paints only its 1px hairline')
  assert.match(css, /\.qwh-pool-divider\{[^}]*background:var\(--dsw-alias-border-l1\)/,
    'the divider uses the DSH border token so both themes stay quiet')
  assert.match(css, /\.qwh-pool-divider\{[^}]*margin:0 0 16px/)
  assert.match(css, /\.qwh-pool-spending-filters\{[^}]*display:flex/,
    'the filter row is a flex row, not a card head')
  assert.match(css, /\.qwh-pool-spending-filters\{[^}]*flex-wrap:wrap/,
    'the filter row wraps on narrow viewports instead of overflowing')
  assert.match(css, /\.qwh-pool-spending-filters\{[^}]*margin:0 0 16px/)
  assert.match(css,
    /\.qwh-pool-spending-select-wrap\{[^}]*margin-inline-start:auto/,
    'the account scope is pushed to the filter row right edge without media queries')
  assert.match(css, /\.qwh-pool-spending-select-wrap\{[^}]*display:inline-flex/,
    'the account wrapper stays an inline-flex box so the auto margin works when wrapped')
  assert.doesNotMatch(css, /\.qwh-pool-spending-ranges\{[^}]*margin-inline-start:auto/,
    'the time ranges are never pushed off the left edge')
  assert.doesNotMatch(css, /qwh-pool-spending-controls/,
    'the old in-card controls container left no dead CSS behind')
  assert.match(css, /\.qwh-pool-spending-bar\{[^}]*background:var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.qwh-pool-spending-bar\{[^}]*max-width:28px/,
    'today and the 30-day bars keep the original 28px cap')
  assert.match(css, /\.qwh-pool-spending-bars-week \.qwh-pool-spending-bar\{max-width:min\(128px,max\(28px,50%\)\)\}/,
    'only the 7-day row opts into the wider, slot-proportional bar cap')
  // Three independent cards: wide screens are an equal three-column grid, the
  // card reuses the global big-card language (l1 border, large radius, card
  // fill) and the value is a 28px tabular number with a secondary unit.
  assert.match(css, /\.qwh-pool-spending-summary\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/)
  assert.match(css, /\.qwh-pool-spending-summary\{[^}]*gap:12px/)
  assert.match(css, /\.qwh-pool-spending-summary-card\{[^}]*border:0\.5px solid var\(--dsw-alias-border-l1\)/)
  assert.match(css, /\.qwh-pool-spending-summary-card\{[^}]*border-radius:var\(--dsw-radius-lg,var\(--dsw-radius-md\)\)/)
  assert.match(css, /\.qwh-pool-spending-summary-card\{[^}]*background:var\(--dsw-alias-card-fill\)/)
  assert.match(css, /\.qwh-pool-spending-summary-value\{[^}]*font-size:28px/)
  assert.match(css, /\.qwh-pool-spending-summary-value\{[^}]*font-variant-numeric:tabular-nums/)
  assert.match(css, /\.qwh-pool-spending-summary-value\{[^}]*overflow-wrap:anywhere/)
  assert.match(css, /\.qwh-pool-spending-summary-unit\{[^}]*color:var\(--dsw-alias-label-secondary\)/)
  // The chart card no longer owns a totals row, and its head keeps no summary.
  assert.doesNotMatch(css, /qwh-pool-spending-total/)
  assert.match(composedArtifact,
    /@media\(max-width:640px\)\{[^@]*\.qwh-pool-spending-summary\{grid-template-columns:1fr\}/,
    'narrow screens stack the three range cards')
  assert.match(composedArtifact,
    /@media\(max-width:900px\)\{[^@]*\.qwh-pool-spending-summary\{gap:10px\}/)
  assert.match(css, /\.qwh-pool-spending-scroll\{[^}]*padding:4px/)
  assert.match(css, /\.qwh-pool-spending-scroll\{[^}]*overflow-x:auto/)
  assert.match(css, /\.qwh-pool-spending-tip\{[^}]*position:fixed/)
  assert.match(css, /\.qwh-pool-spending-tip\{[^}]*z-index:1100/)
  assert.match(css, /\.qwh-pool-spending-tip\{[^}]*width:220px/)
  assert.match(css, /\.qwh-pool-spending-tip\{[^}]*height:89px/)
  assert.match(css, /\.qwh-pool-spending-tip\{[^}]*pointer-events:none/)
  assert.match(css, /\.qwh-pool-spending-tip\{[^}]*background-color:var\(--dsw-alias-bg-base\)/)
  assert.match(css, /\.qwh-pool-spending-tip-future\{[^}]*height:53px/)
  assert.match(css, /\.qwh-pool-spending-slot:focus-visible\{[^}]*outline:2px solid var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /\.qwh-pool-spending-picker\{[^}]*position:fixed/)
  assert.match(css, /\.qwh-pool-spending-picker\{[^}]*background:var\(--dsw-specific-menu\)/)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
  assert.doesNotMatch(css, /\brgba?\(/)
  assert.doesNotMatch(css, /\bhsla?\(/)
  assert.doesNotMatch(css, /@media/)
  assert.ok(composedArtifact.includes('SPENDING_TIP_WIDTH = 220'))
  assert.ok(composedArtifact.includes('SPENDING_TIP_HEIGHT = 89'))
  assert.ok(composedArtifact.includes('SPENDING_TIP_FUTURE_HEIGHT = 53'))
  // Stacked-by-model additions: finite token palette, top-right toggle, segmented
  // bar and a viewport-capped tooltip with internal scrolling. The inline legend
  // is intentionally gone: no legend node/CSS remains, so toggling modes cannot
  // change the card height, and the fixed 12px title-to-chart gap keeps the
  // title row, y axis, bar row, bar heights and spacing identical in both modes.
  // The palette custom properties must live on a scope that both chart cards
  // inherit: the spending tooltip and the heatmap tooltip are rendered inside
  // different cards, so a palette scoped to `.qwh-pool-spending` leaves every
  // ordinary model swatch in the heatmap tooltip transparent (only literal
  // brand colors survive). This is exactly the 08d8cbd regression.
  assert.match(css, /\.qwh-pool-page\{--qwh-spending-model-0:/,
    'the categorical palette is defined on the page root so both charts inherit it')
  assert.doesNotMatch(css, /\.qwh-pool-spending\{--qwh-spending-model-0:/,
    'the palette must never be scoped to the spending card alone')
  assert.match(css, /\.qwh-pool-page\{[^}]*--qwh-spending-model-11:/,
    'the palette is finite and covers a full server bucket')
  assert.match(css, /\.qwh-pool-page\{[^}]*--qwh-spending-model-other:/,
    'other has a dedicated neutral token')
  assert.match(css, /\.qwh-pool-spending-head-actions\{[^}]*margin-inline-start:auto/,
    'the by-model toggle sits at the chart head right edge')
  assert.match(css, /\.qwh-pool-spending-mode\[aria-pressed="true"\]/,
    'the toggle exposes its pressed state for styling and accessibility')
  assert.doesNotMatch(css, /qwh-pool-spending-legend/,
    'the removed inline legend left no dead CSS behind')
  assert.doesNotMatch(css, /\.qwh-pool-spending-swatch/,
    'the legend-only swatch rule is gone as well')
  assert.match(css, /\.qwh-pool-spending-chart\{[^}]*margin-top:12px/,
    'the chart keeps one fixed title-to-chart gap in both paint modes')
  assert.match(css, /\.qwh-pool-spending-yaxis\{[^}]*height:180px/,
    'the y axis height is mode-independent')
  assert.match(css, /\.qwh-pool-spending-bar-area\{[^}]*height:180px/,
    'the bar area height is mode-independent')
  assert.match(css, /\.qwh-pool-spending-bar-stacked\{[^}]*flex-direction:column-reverse/,
    'stacked segments fill the same bar from the bottom')
  assert.match(css, /\.qwh-pool-spending-segment\{[^}]*width:100%/,
    'segments share the bar width')
  // Cap regression: the hairline separates models, never the stack's rounded
  // cap. The base segment rule must stay shadow-free and the hairline must be
  // scoped to interior boundaries (:not(:last-child)); column-reverse puts the
  // last DOM segment on top, so the tallest stacked bar paints one continuous
  // cap color instead of a horizontal slice.
  const segmentRule = /\.qwh-pool-spending-segment\{([^}]*)\}/.exec(css)
  assert.ok(segmentRule, 'the stacked segment base rule must exist')
  assert.doesNotMatch(segmentRule[1], /box-shadow/,
    'the top segment keeps no inset cap hairline')
  assert.match(css,
    /\.qwh-pool-spending-segment:not\(:last-child\)\{[^}]*box-shadow:inset 0 1px 0 /,
    'only interior segment boundaries keep the separator hairline')
  assert.match(css, /\.qwh-pool-spending-tip-stacked\{[^}]*width:min\(280px,calc\(100vw - 16px\)\)/,
    'the stacked tooltip never exceeds an ultra-narrow viewport')
  assert.match(css, /\.qwh-pool-spending-tip-stacked\{[^}]*max-height:min\(360px,calc\(100vh - 16px\)\)/,
    'the stacked tooltip is capped against the viewport')
  assert.match(css, /\.qwh-pool-spending-tip-stacked\{[^}]*overflow-y:auto/,
    'a pathological model list scrolls inside the tooltip')
  assert.match(css, /\.qwh-pool-spending-tip-stacked\{[^}]*pointer-events:auto/,
    'the stacked tooltip accepts the wheel/focus so its internal scroll is usable')
  assert.match(css, /\.qwh-pool-spending-tip-model-name\{[^}]*overflow-wrap:anywhere/,
    'long model names wrap readably inside the tooltip')
  assert.ok(composedArtifact.includes('SPENDING_TIP_STACKED_WIDTH = 280'))
  assert.ok(composedArtifact.includes('SPENDING_TIP_STACKED_MAX_HEIGHT = 360'))
  assert.ok(composedArtifact.includes('SPENDING_MODEL_COLOR_COUNT'))
  // The filter-row right alignment and heatmap edge ring still use the same
  // tokens/rules after the in-card toggle was added.
  assert.match(css, /\.qwh-pool-spending-select-wrap\{[^}]*margin-inline-start:auto/)
  assert.match(composedArtifact, /\.qwh-pool-heatmap-cell:focus-visible\{[^}]*outline-offset:1px/)
  assert.match(composedArtifact, /\.qwh-pool-drag-float\{[^}]*pointer-events:none/)
  // The freshly fixed heatmap edge padding and highlight ring stay intact.
  assert.match(composedArtifact, /\.qwh-pool-heatmap-scroll\{[^}]*padding:0 4px 4px 0/)
  assert.match(composedArtifact, /\.qwh-pool-heatmap-cell:focus-visible\{[^}]*outline:2px solid var\(--dsw-alias-state-business-primary\)/)
  assert.match(composedArtifact, /\.qwh-pool-heatmap-cell:focus-visible\{[^}]*outline-offset:1px/)
  assert.match(composedArtifact, /\.qwh-pool-heatmap-cell:not\(\.qwh-pool-heatmap-cell-future\):hover\{[^}]*box-shadow:0 0 0 1\.5px/)
  // Narrow screens stack the two global cards; the chart scrolls internally.
  assert.match(composedArtifact, /@media\(max-width:640px\)\{[^@]*\.qwh-pool-summary\{grid-template-columns:1fr\}/)
  assert.doesNotMatch(composedArtifact, /\.qwh-pool-page\{[^}]*overflow-x:auto/)
}
{
  // Dictionaries: every spending string exists in both languages; the removed
  // five-metric summary keys left no dead entries behind.
  const ui = createUiHarness()
  const dictionaries = ui.dictionaries.qianwenKeypool
  for (const dictionary of [dictionaries.zh, dictionaries.en]) {
    for (const key of [
      'spending.title', 'spending.rangeLabel', 'spending.range.today', 'spending.range.7d',
      'spending.range.30d', 'spending.selectLabel', 'spending.cost', 'spending.tokens',
      'spending.requests', 'spending.unpricedTag', 'spending.chartLabel', 'spending.future',
      'spending.summary.cost', 'spending.summary.requests', 'spending.summary.tokens',
      'spending.summary.costUnit', 'spending.summary.requestsUnit', 'spending.summary.label',
      'spending.emptyOldGateway', 'spending.emptyDisconnected', 'spending.emptyInvalid',
      'spending.emptyLoading', 'summary.totalCost', 'summary.costUnknown',
      'spending.stackToggle', 'spending.stackLabel', 'spending.stackHint',
      'spending.stackUnsupported', 'spending.futureTruncated', 'spending.listSeparator',
      'spending.metricLabel', 'spending.metric.cost', 'spending.metric.tokens',
      'spending.metric.hint', 'spending.title.tokens', 'spending.chartLabel.tokens',
      'spending.stackTokensUnsupported',
      'spending.modelsTitle', 'spending.modelsLabel', 'spending.other',
      'spending.otherContains', 'spending.modelEmpty', 'spending.unpricedShort',
      'spending.overflowNotePrefix', 'spending.overflowNoteSuffix',
      'spending.modelTokens', 'spending.modelTokensUnsupported',
      'heatmap.modelsTitle',
    ]) {
      assert.equal(typeof dictionary[key], 'string', 'spending dictionary key missing: ' + key)
      assert.ok(dictionary[key].length > 0, 'spending copy must not be empty: ' + key)
    }
    // The prompt/completion/cache split was removed with the simplified
    // per-model detail; those keys must not linger as dead copy.
    for (const removed of ['spending.inputTokens', 'spending.outputTokens', 'spending.cacheTokens']) {
      assert.equal(dictionary[removed], undefined, 'removed per-model split key still present: ' + removed)
    }
    assert.equal(dictionary['summary.concurrency'], undefined)
    assert.equal(dictionary['summary.todayTokens'], undefined)
    // The removed inline legend left no dead copy behind.
    assert.equal(dictionary['spending.legendLabel'], undefined)
    assert.equal(dictionary['spending.legendEmpty'], undefined)
  }
  assert.equal(dictionaries.zh['spending.range.today'], '今日')
  assert.equal(dictionaries.zh['spending.range.7d'], '近7天')
  assert.equal(dictionaries.zh['spending.range.30d'], '近30天')
  // The three range cards: Chinese label order, CNY and 次 units, bare tokens.
  assert.equal(dictionaries.zh['spending.summary.label'], '所选范围摘要')
  assert.equal(dictionaries.zh['spending.summary.cost'], '消费金额')
  assert.equal(dictionaries.zh['spending.summary.requests'], 'API 请求次数')
  assert.equal(dictionaries.zh['spending.summary.tokens'], 'Tokens')
  assert.equal(dictionaries.zh['spending.summary.costUnit'], 'CNY')
  assert.equal(dictionaries.zh['spending.summary.requestsUnit'], '次')
  assert.equal(dictionaries.en['spending.summary.costUnit'], 'CNY')
  assert.equal(dictionaries.zh['summary.totalCost'], '累计消费金额')
  assert.equal(dictionaries.en['spending.range.today'], 'Today')
  // Both charts (spending bars and annual heatmap) name the same metric with the
  // same term: Chinese "消费金额", English "Spending". No leftover "费用/成本" or
  // "Cost/Spend" split between the title, summary card, tooltip and aria labels.
  assert.equal(dictionaries.zh['spending.title'], '消费金额')
  assert.equal(dictionaries.zh['spending.cost'], '消费金额')
  assert.equal(dictionaries.zh['spending.summary.cost'], '消费金额')
  assert.equal(dictionaries.zh['heatmap.cost'], '消费金额')
  assert.equal(dictionaries.zh['spending.chartLabel'], '消费金额柱状图')
  assert.equal(dictionaries.en['spending.title'], 'Spending')
  assert.equal(dictionaries.en['spending.cost'], 'Spending')
  assert.equal(dictionaries.en['spending.summary.cost'], 'Spending')
  assert.equal(dictionaries.en['heatmap.cost'], 'Spending')
  assert.equal(dictionaries.en['spending.chartLabel'], 'Spending bar chart')
  // The bar-metric switch: the amount key reuses the established "消费金额 /
  // Spending" term, the token key reuses the existing bare "Tokens" copy, and
  // the token title/chart label are distinct from the amount ones.
  assert.equal(dictionaries.zh['spending.metricLabel'], '柱状图度量')
  assert.equal(dictionaries.zh['spending.metric.cost'], '消费金额')
  assert.equal(dictionaries.zh['spending.metric.tokens'], 'Tokens')
  assert.equal(dictionaries.zh['spending.title.tokens'], 'Tokens 用量')
  assert.equal(dictionaries.zh['spending.chartLabel.tokens'], 'Tokens 用量柱状图')
  assert.equal(dictionaries.en['spending.metricLabel'], 'Chart metric')
  assert.equal(dictionaries.en['spending.metric.cost'], 'Spending')
  assert.equal(dictionaries.en['spending.metric.tokens'], 'Tokens')
  assert.equal(dictionaries.en['spending.title.tokens'], 'Token usage')
  assert.equal(dictionaries.en['spending.chartLabel.tokens'], 'Token usage bar chart')
  assert.equal(dictionaries.zh['spending.tokens'], 'Tokens', 'the token metric reuses the existing copy key')
  assert.equal(dictionaries.en['spending.tokens'], 'Tokens')
  assert.equal(dictionaries.en['summary.totalCost'], 'Total spending')
  const chartCopyKeys = Object.keys(dictionaries.zh)
    .filter(key => key.startsWith('spending.') || key === 'heatmap.cost' || key === 'summary.totalCost')
  for (const key of chartCopyKeys) {
    assert.doesNotMatch(dictionaries.zh[key], /费用|成本/,
      'chart copy must not fall back to another cost term: ' + key)
  }
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// Persisted view preferences (docs/contracts/view-preferences.md v1)
// ---------------------------------------------------------------------------
// The four durable choices travel in the dashboard snapshot and are written
// back through `PUT /api/admin/view-preferences`. These regressions pin the
// contract rules the user asked for: first-run defaults, four independent
// restores, account deletion/archival semantics, corrupt/older documents,
// write timing, storage failure and an origin-independent "restart" (no
// browser storage is involved at all).
function viewPreferencesPayload(view, { extra, base } = {}) {
  const payload = base === undefined ? stackedSpendingPayload() : base
  payload.usageHeatmap = heatmapUiPayload().usageHeatmap
  if (extra !== undefined) payload.viewPreferences = extra
  else payload.viewPreferences = { version: 1, view }
  return payload
}
const DEFAULT_VIEW = {
  spendingRange: 'today',
  spendingByModel: false,
  spendingAccountId: null,
  heatmapAccountId: null,
  spendingMetric: 'cost',
}
const RESTORED_VIEW = {
  spendingRange: '30d',
  spendingByModel: true,
  spendingAccountId: 'account-b',
  heatmapAccountId: 'account-a',
  spendingMetric: 'tokens',
}
const viewPutCallsOf = ui => ui.calls.filter(call => call.options && call.options.method === 'PUT'
  && typeof call.url === 'string' && call.url.endsWith('/api/admin/view-preferences'))
const heatmapSelectTextOf = host => textOf(heatmapSelectButtonOf(host))
const spendingSelectTextOf = host => textOf(spendingSelectButtonOf(host))
const rangePressedOf = (host, range) => spendingRangeButtonOf(host, range).props['aria-pressed']
const resolveViewPut = async (ui, options = {}) => {
  const puts = viewPutCallsOf(ui)
  const call = puts[puts.length - 1]
  assert.ok(call, 'a view preference PUT must have been issued')
  if (options.fail === true) call.reject(new Error('offline'))
  else if (options.status !== undefined) call.resolve(errorResponse(options.status, 'VIEW_PREFERENCES_WRITE_FAILED'))
  else call.resolve(okResponse({ version: 1, view: JSON.parse(call.options.body).view }))
  await flush()
  return call
}
const chooseSpendingScope = (host, id) => {
  openSpendingPickerByClick(host)
  const option = spendingPickerOptionsOf(host).find(node => node.props.id.endsWith('-' + id))
  assert.ok(option, 'spending scope option must exist: ' + id)
  option.props.onClick()
}
const chooseHeatmapScope = (host, id) => {
  openHeatmapPickerByClick(host)
  const option = heatmapPickerOptionsOf(host).find(node => node.props.id.endsWith('-option-' + id))
  assert.ok(option, 'heatmap scope option must exist: ' + id)
  option.props.onClick()
}

{
  // Core rules: strict versioned whitelist, proto-safe, canonical key, request.
  deepEqual(core.normalizeViewPreferencesView(DEFAULT_VIEW), DEFAULT_VIEW)
  deepEqual(core.normalizeViewPreferencesView({ ...DEFAULT_VIEW, heatmapAccountId: 'account-9f3c' }),
    { ...DEFAULT_VIEW, heatmapAccountId: 'account-9f3c' })
  assert.equal(core.normalizeViewPreferencesView({ ...DEFAULT_VIEW, extra: 1 }), null)
  assert.equal(core.normalizeViewPreferencesView({ ...DEFAULT_VIEW, spendingRange: '90d' }), null)
  assert.equal(core.normalizeViewPreferencesView({ ...DEFAULT_VIEW, spendingByModel: 'yes' }), null)
  assert.equal(core.normalizeViewPreferencesView({ ...DEFAULT_VIEW, spendingAccountId: 'Account-B' }), null)
  assert.equal(core.normalizeViewPreferencesView({ ...DEFAULT_VIEW, spendingAccountId: 7 }), null)
  assert.equal(core.normalizeViewPreferencesView(null), null)
  assert.equal(core.normalizeViewPreferencesView([]), null)
  // The fifth field is the only optional one: a four-field view (old file, old
  // plugin body) is legal and reads as `cost`; an explicit value must be exactly
  // `cost` or `tokens` (any other string, a case variant, a boolean or a number
  // is rejected rather than coerced).
  const legacyView = {
    spendingRange: '7d',
    spendingByModel: true,
    spendingAccountId: 'account-b',
    heatmapAccountId: null,
  }
  deepEqual(core.normalizeViewPreferencesView(legacyView), { ...legacyView, spendingMetric: 'cost' })
  deepEqual(core.normalizeViewPreferencesView({ ...legacyView, spendingMetric: 'cost' }),
    { ...legacyView, spendingMetric: 'cost' })
  deepEqual(core.normalizeViewPreferencesView({ ...legacyView, spendingMetric: 'tokens' }),
    { ...legacyView, spendingMetric: 'tokens' })
  for (const bad of ['Cost', 'TOKENS', 'usage', '', true, 1, null, []]) {
    assert.equal(core.normalizeViewPreferencesView({ ...legacyView, spendingMetric: bad }), null,
      'an illegal spendingMetric must be rejected: ' + JSON.stringify(bad))
  }
  // An own `__proto__` key is an unknown field, so it can never be adopted.
  assert.equal(core.normalizeViewPreferencesView(JSON.parse('{"spendingRange":"7d","spendingByModel":false,'
    + '"spendingAccountId":null,"heatmapAccountId":null,"__proto__":{"polluted":true}}')), null)
  assert.equal({}.polluted, undefined)
  assert.equal(core.parseViewPreferencesDocument({ version: 2, view: DEFAULT_VIEW }), null)
  assert.equal(core.parseViewPreferencesDocument({ version: 1, view: { ...DEFAULT_VIEW, extra: 1 } }), null)
  deepEqual(core.parseViewPreferencesDocument({ version: 1, view: RESTORED_VIEW }), {
    view: RESTORED_VIEW,
    includesSpendingMetric: true,
  })
  deepEqual(core.parseViewPreferencesDocument({ version: 1, view: legacyView }), {
    view: { ...legacyView, spendingMetric: 'cost' },
    includesSpendingMetric: false,
    // The echo had four keys, so this gateway cannot store the metric.
  })
  // The canonical key is stable, sensitive to the metric, and defaults to the
  // pristine view for garbage.
  assert.equal(core.viewPreferencesKey(null), core.viewPreferencesKey(DEFAULT_VIEW))
  assert.equal(core.viewPreferencesKey(RESTORED_VIEW), core.viewPreferencesKey({ ...RESTORED_VIEW }))
  assert.notEqual(core.viewPreferencesKey(RESTORED_VIEW), core.viewPreferencesKey(DEFAULT_VIEW))
  assert.notEqual(core.viewPreferencesKey(RESTORED_VIEW),
    core.viewPreferencesKey({ ...RESTORED_VIEW, spendingMetric: 'cost' }),
    'a metric switch is a real preference change')
  assert.equal(core.viewPreferencesKey(legacyView), core.viewPreferencesKey({ ...legacyView, spendingMetric: 'cost' }))
  // The request is a CSRF-carrying, credential-free JSON PUT of the whitelist.
  const request = core.buildViewPreferencesRequest(RESTORED_VIEW)
  assert.equal(request.url, 'http://127.0.0.1:8788/api/admin/view-preferences')
  assert.equal(request.options.method, 'PUT')
  assert.equal(request.options.credentials, 'omit')
  assert.equal(request.options.mode, 'cors')
  assert.equal(request.options.cache, 'no-store')
  deepEqual(request.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  deepEqual(JSON.parse(request.options.body), { version: 1, view: RESTORED_VIEW })
  // Write-side capability negotiation: an old gateway that validates four
  // fields only must still get a four-field body, or the whole document would
  // be rejected (losing the other four preferences too).
  const fourFieldRequest = core.buildViewPreferencesRequest(RESTORED_VIEW, { includeMetric: false })
  deepEqual(JSON.parse(fourFieldRequest.options.body), {
    version: 1,
    view: {
      spendingRange: '30d',
      spendingByModel: true,
      spendingAccountId: 'account-b',
      heatmapAccountId: 'account-a',
    },
  })
  assert.equal('spendingMetric' in JSON.parse(fourFieldRequest.options.body).view, false)
  deepEqual(JSON.parse(core.buildViewPreferencesRequest(RESTORED_VIEW, { includeMetric: true })
    .options.body), { version: 1, view: RESTORED_VIEW })
  // An invalid view can never be sent, and no account secret is ever part of it.
  // (The core runs in its own vm context, so match the error shape, not identity.)
  assert.throws(() => core.buildViewPreferencesRequest({ ...DEFAULT_VIEW, spendingRange: '90d' }),
    error => error && error.name === 'RangeError' && error.message === 'invalidViewPreferences')
  assert.throws(() => core.buildViewPreferencesRequest({ ...DEFAULT_VIEW, spendingMetric: 'usage' }),
    error => error && error.name === 'RangeError' && error.message === 'invalidViewPreferences')
  // The only token-shaped value allowed in the body is the metric enum; no key,
  // key suffix, Authorization header or secret may ever ride along.
  assert.ok(!/apiKey|keySuffix|suffix|authorization|secret|bearer/i.test(request.options.body))
  assert.ok(!/"key"|key4|lastFour/i.test(request.options.body))
  // Dashboard normalization: absent = unsupported, corrupt = defaults + repair.
  const old = core.normalizeDashboard(uiPayload(), {})
  assert.equal(old.viewPreferences, null, 'an older gateway stays unsupported, never "valid defaults"')
  const supported = core.normalizeDashboard(viewPreferencesPayload(RESTORED_VIEW), {})
  deepEqual(supported.viewPreferences,
    { supported: true, view: RESTORED_VIEW, includesSpendingMetric: true })
  // A gateway that echoes only the four legacy keys still restores them; the
  // metric defaults to cost and the write-side capability stays false.
  const fourOnly = core.normalizeDashboard(viewPreferencesPayload(legacyView), {})
  deepEqual(fourOnly.viewPreferences, {
    supported: true,
    view: { ...legacyView, spendingMetric: 'cost' },
    includesSpendingMetric: false,
  })
  const corrupt = core.normalizeDashboard(viewPreferencesPayload(DEFAULT_VIEW,
    { extra: { version: 1, view: { ...DEFAULT_VIEW, spendingRange: 'yesterday' } } }), {})
  deepEqual(corrupt.viewPreferences, { supported: true, view: null, includesSpendingMetric: false })
  assert.equal(corrupt.accounts.length, supported.accounts.length, 'a corrupt document never drops accounts')
}

{
  // First run: no stored document, no write, and an old gateway never gets a
  // doomed PUT even after the user changes every control.
  const payload = viewPreferencesPayload(DEFAULT_VIEW)
  delete payload.viewPreferences
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(payload))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assert.equal(rangePressedOf(ui.host, 'today'), true)
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], false)
  assert.equal(heatmapSelectTextOf(ui.host), 'heatmap.allAccounts')
  assert.equal(viewPutCallsOf(ui).length, 0, 'restoring must never write')
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  chooseHeatmapScope(ui.host, 'account-b')
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 0,
    'a gateway without the additive field is left completely alone')
  assert.equal(ui.storage.size, 0, 'view preferences never touch browser storage')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // Five independent restores (range, by-model, chart scope, heatmap scope and
// the bar metric), applied with the snapshot (no defaults paint), and never
// written back. This payload advertises per-model token detail, so the restored
// token metric can actually paint stacked token bars.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload(RESTORED_VIEW, { base: tokenSpendingPayload() })))
  await flush()
  assert.equal(rangePressedOf(ui.host, '30d'), true)
  assert.equal(spendingSlotsOf(ui.host).length, 30, 'the restored 30d range is what actually renders')
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], true)
  assert.equal(spendingSlotsOf(ui.host).some((slot, index) => spendingSegmentsOf(ui.host, index).length > 0),
    true, 'restored by-model mode paints stacked segments')
  assert.equal(metricPressedOf(ui.host, 'tokens'), true, 'the stored token metric is what renders')
  assert.equal(textOf(classNodes(ui.host, 'qwh-pool-spending-title')[0]), 'spending.title.tokens',
    'the title follows the restored token metric')
  assert.equal(spendingSelectTextOf(ui.host), '账号B')
  assert.equal(heatmapSelectTextOf(ui.host), '账号A')
  assert.equal(viewPutCallsOf(ui).length, 0, 'a restore is a read, never a write')
  assert.equal(ui.storage.size, 0)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // Each control persists exactly its own field, the body is the whitelisted
  // document, and re-selecting the stored value writes nothing.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload(RESTORED_VIEW)))
  await flush()
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1, 'one user change, one write')
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[0].options.body), {
    version: 1,
    view: { ...RESTORED_VIEW, spendingRange: '7d' },
  })
  await resolveViewPut(ui)
  chooseSpendingScope(ui.host, 'account-c')
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 2)
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[1].options.body).view, {
    ...RESTORED_VIEW,
    spendingRange: '7d',
    spendingAccountId: 'account-c',
  }, 'the chart scope changes alone and the heatmap scope is untouched')
  await resolveViewPut(ui)
  chooseHeatmapScope(ui.host, 'account-1a2b')
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 3)
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[2].options.body).view, {
    ...RESTORED_VIEW,
    spendingRange: '7d',
    spendingAccountId: 'account-c',
    heatmapAccountId: 'account-1a2b',
  }, 'the heatmap scope changes alone and the chart scope is untouched')
  await resolveViewPut(ui)
  // Selecting the already-stored value again is not a change.
  chooseHeatmapScope(ui.host, 'account-1a2b')
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 3, 'an unchanged view is never re-written')
  // "All accounts" is stored as null, never as a fake account id.
  chooseSpendingScope(ui.host, 'all')
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 4)
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[3].options.body).view, {
    ...RESTORED_VIEW,
    spendingRange: '7d',
    spendingAccountId: null,
    heatmapAccountId: 'account-1a2b',
  })
  await resolveViewPut(ui)
  assert.equal(ui.storage.size, 0, 'nothing is mirrored into localStorage')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // The metric is the fifth durable preference: one switch is exactly one write
  // carrying the five-field whitelist document, re-selecting the stored value
  // writes nothing, and a later range change keeps the stored metric.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload(DEFAULT_VIEW)))
  await flush()
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1, 'one metric switch, one write')
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[0].options.body), {
    version: 1,
    view: { ...DEFAULT_VIEW, spendingMetric: 'tokens' },
  }, 'the body is the full five-field whitelist document')
  await resolveViewPut(ui)
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1, 're-selecting the stored metric writes nothing')
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 2)
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[1].options.body).view, {
    ...DEFAULT_VIEW,
    spendingRange: '7d',
    spendingMetric: 'tokens',
  }, 'a later range change keeps the stored token metric')
  await resolveViewPut(ui)
  assert.equal(spendingSlotsOf(ui.host).length, 7)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Write-side capability negotiation (contract §4.2): a gateway that echoes
  // only the four legacy keys can still save the other four preferences, while
  // the metric selection stays session-local instead of producing a document the
  // old gateway would reject as out of range.
  const legacyView = {
    spendingRange: 'today',
    spendingByModel: false,
    spendingAccountId: null,
    heatmapAccountId: null,
  }
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload(legacyView)))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assert.equal(metricPressedOf(ui.host, 'cost'), true, 'a four-field echo reads as the cost default')
  spendingMetricButtonOf(ui.host, 'tokens').props.onClick({})
  await flush()
  assert.equal(metricPressedOf(ui.host, 'tokens'), true, 'the metric still applies on screen')
  assert.equal(viewPutCallsOf(ui).length, 0,
    'a session-only metric never writes a field the gateway cannot store')
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1)
  const legacyBody = JSON.parse(viewPutCallsOf(ui)[0].options.body)
  deepEqual(legacyBody, {
    version: 1,
    view: {
      spendingRange: '7d',
      spendingByModel: false,
      spendingAccountId: null,
      heatmapAccountId: null,
    },
  }, 'the four-field body keeps the old whitelist intact')
  assert.equal('spendingMetric' in legacyBody.view, false)
  await resolveViewPut(ui)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // A deleted account falls back to all accounts for its own chart only; an
  // archived account still exists, so it restores exactly as before.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload({
    ...DEFAULT_VIEW,
    spendingAccountId: 'deleted-account',
    heatmapAccountId: 'account-9f3c',
  })))
  await flush()
  assert.equal(spendingSelectTextOf(ui.host), 'heatmap.allAccounts',
    'a deleted chart scope falls back to all accounts')
  assert.equal(heatmapSelectTextOf(ui.host), '已用尽',
    'the archived account still exists and keeps its stored heatmap scope')
  assert.equal(spendingSlotsOf(ui.host).length, 24, 'the chart still renders the all-account today view')
  assert.equal(viewPutCallsOf(ui).length, 0, 'a fallback is a render decision, not a write')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // Corrupt, unsupported-version and non-object documents degrade to defaults
  // and never break the page or the account controls.
  for (const extra of [
    { version: 2, view: RESTORED_VIEW },
    { version: 1, view: { ...RESTORED_VIEW, spendingRange: '90d' } },
    { version: 1, view: { ...RESTORED_VIEW, extra: true } },
    { version: 1, view: null },
    'corrupt',
    null,
  ]) {
    const ui = createUiHarness()
    ui.calls[0].resolve(okResponse(viewPreferencesPayload(DEFAULT_VIEW, { extra })))
    await flush()
    assert.equal(phaseOf(ui.host), 'ready', 'a bad preference document never breaks the page')
    assert.equal(rangePressedOf(ui.host, 'today'), true)
    assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], false)
    assert.equal(spendingSelectTextOf(ui.host), 'heatmap.allAccounts')
    assert.equal(heatmapSelectTextOf(ui.host), 'heatmap.allAccounts')
    assert.equal(rowIds(ui.host).length > 0, true, 'account rows still render and stay operable')
    assert.equal(viewPutCallsOf(ui).length, 0, 'starting from defaults never writes them')
    ui.host.unmount()
    assertNoRuntimeLeft(ui)
  }
}

{
  // A stored by-model preference on a gateway without the model breakdown, and
  // an older gateway without spending data at all, must never damage the other
  // preferences: the by-model state is kept but rendered disabled/monochrome,
  // and the heatmap scope restores regardless.
  const capped = viewPreferencesPayload(RESTORED_VIEW)
  delete capped.usageSpending.modelBreakdownSupported
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(capped))
  await flush()
  assert.equal(phaseOf(ui.host), 'ready')
  assert.equal(rangePressedOf(ui.host, '30d'), true, 'the stored range still applies')
  assert.equal(spendingSlotsOf(ui.host).length, 30)
  assert.equal(spendingModeButtonOf(ui.host).props.disabled, true,
    'the by-model toggle is disabled without the capability')
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], false,
    'an unsupported by-model mode never paints stacked bars')
  assert.equal(spendingSelectTextOf(ui.host), '账号B')
  assert.equal(heatmapSelectTextOf(ui.host), '账号A', 'the heatmap preference is untouched by the missing capability')
  assert.equal(viewPutCallsOf(ui).length, 0, 'a read-only capability gap never writes')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)

  const older = viewPreferencesPayload(RESTORED_VIEW)
  delete older.usageSpending
  const old = createUiHarness()
  old.calls[0].resolve(okResponse(older))
  await flush()
  assert.equal(phaseOf(old.host), 'ready')
  assert.ok([...walk(spendingCardOf(old.host))].some(node => node.textContent === 'spending.emptyOldGateway'
    || textOf(node) === 'spending.emptyOldGateway'))
  assert.equal(classNodes(old.host, 'qwh-pool-spending-range').length, 0, 'no range switch without range data')
  assert.equal(heatmapSelectTextOf(old.host), '账号A', 'the heatmap restores even when the chart is unsupported')
  assert.equal(viewPutCallsOf(old).length, 0)
  old.host.unmount()
  assertNoRuntimeLeft(old)
}

{
  // A stored by-model preference must survive a capability gap: the disabled
  // toggle renders monochrome, but changing another field writes the stored
  // `true` back instead of silently flattening it to the disabled `false`.
  const capped = viewPreferencesPayload(RESTORED_VIEW)
  delete capped.usageSpending.modelBreakdownSupported
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(capped))
  await flush()
  assert.equal(spendingModeButtonOf(ui.host).props.disabled, true)
  assert.equal(spendingModeButtonOf(ui.host).props['aria-pressed'], false)
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1)
  assert.deepEqual(JSON.parse(viewPutCallsOf(ui)[0].options.body).view, {
    spendingRange: '7d',
    spendingByModel: true,
    spendingAccountId: 'account-b',
    heatmapAccountId: 'account-a',
    spendingMetric: 'tokens',
  }, 'the unavailable by-model preference is preserved, not rewritten to false')
  await resolveViewPut(ui)
  chooseHeatmapScope(ui.host, 'account-c')
  await flush()
  assert.equal(JSON.parse(viewPutCallsOf(ui)[1].options.body).view.spendingByModel, true)
  await resolveViewPut(ui)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // A hung gateway write is abandoned after its own timeout: the panel reports
  // once and a later change saves again instead of waiting on the stuck queue.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload(DEFAULT_VIEW)))
  await flush()
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1)
  assert.ok([...ui.timers.values()].some(timer => timer.ms === 5000), 'the write owns a bounded timeout')
  fireTimer(ui, 5000)
  await flush()
  assertToast(ui.host, 'prefs.saveFailed', 'error')
  assert.equal(viewPutCallsOf(ui)[0].options.signal.aborted, true,
    'the hung request is aborted rather than left running')
  spendingRangeButtonOf(ui.host, '30d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 2, 'the queue is released for the next change')
  await resolveViewPut(ui)
  assert.equal(toastNodeOf(ui.host) === undefined || textOf(toastNodeOf(ui.host)) === 'prefs.saveFailed', true)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // A refresh that was already in flight can never overwrite a choice the user
  // made after it was issued.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload({ ...DEFAULT_VIEW, spendingRange: '7d' })))
  await flush()
  assert.equal(rangePressedOf(ui.host, '7d'), true)
  buttonByText(ui.host, 'refresh').props.onClick()
  assert.equal(ui.calls.length, 2, 'the refresh is the only new request')
  spendingRangeButtonOf(ui.host, '30d').props.onClick()
  await flush()
  assert.equal(viewPutCallsOf(ui).length, 1)
  // The stale snapshot (still 7d) lands after the user's click.
  ui.calls[1].resolve(okResponse(viewPreferencesPayload({ ...DEFAULT_VIEW, spendingRange: '7d' })))
  await flush()
  assert.equal(rangePressedOf(ui.host, '30d'), true,
    'a late snapshot must not re-apply the older stored range over the user choice')
  assert.equal(JSON.parse(viewPutCallsOf(ui)[0].options.body).view.spendingRange, '30d')
  await resolveViewPut(ui)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // A rejected write is quiet and one-time: the page keeps working, the choice
  // still applies on screen, and no repeated toast is raised.
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(viewPreferencesPayload(DEFAULT_VIEW)))
  await flush()
  spendingRangeButtonOf(ui.host, '7d').props.onClick()
  await flush()
  await resolveViewPut(ui, { fail: true })
  assertToast(ui.host, 'prefs.saveFailed', 'error')
  assert.equal(rangePressedOf(ui.host, '7d'), true, 'the local choice survives a failed write')
  spendingRangeButtonOf(ui.host, '30d').props.onClick()
  await flush()
  await resolveViewPut(ui, { status: 500 })
  assertToast(ui.host, 'prefs.saveFailed', 'error')
  assert.equal(rangePressedOf(ui.host, '30d'), true)
  // Dismiss the toast, then fail once more: nothing new appears.
  fireTimer(ui, 2000)
  fireTimer(ui, 2240)
  await flush()
  assert.equal(toastNodeOf(ui.host), undefined, 'the toast goes away on its own timers')
  spendingRangeButtonOf(ui.host, 'today').props.onClick()
  await flush()
  await resolveViewPut(ui, { fail: true })
  assert.equal(toastNodeOf(ui.host), undefined, 'the failure is reported at most once per panel')
  assert.equal(rowIds(ui.host).length > 0, true, 'account management still works after a storage failure')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

{
  // "Restart" the page in a fresh origin: the first instance writes, the second
  // instance restores from the same gateway document. The harnesses share no
  // browser storage, which is exactly the situation after a DSH restart binds a
  // new loopback port; the mechanism therefore cannot depend on localStorage.
  const first = createUiHarness()
  first.calls[0].resolve(okResponse(viewPreferencesPayload(DEFAULT_VIEW)))
  await flush()
  spendingRangeButtonOf(first.host, '7d').props.onClick()
  await flush()
  await resolveViewPut(first)
  chooseHeatmapScope(first.host, 'account-c')
  await flush()
  await resolveViewPut(first)
  chooseSpendingScope(first.host, 'account-1a2b')
  await flush()
  const storedCall = viewPutCallsOf(first)[viewPutCallsOf(first).length - 1]
  const sharedDocument = JSON.parse(storedCall.options.body)
  assert.deepEqual(sharedDocument.view, {
    spendingRange: '7d',
    spendingByModel: false,
    spendingAccountId: 'account-1a2b',
    heatmapAccountId: 'account-c',
    spendingMetric: 'cost',
  })
  await resolveViewPut(first)
  first.host.unmount()
  assertNoRuntimeLeft(first)
  assert.equal(first.storage.size, 0, 'the first page never stored anything locally')

  const second = createUiHarness()
  assert.equal(second.storage.size, 0, 'the fresh page starts with empty browser storage')
  second.calls[0].resolve(okResponse(viewPreferencesPayload(sharedDocument.view)))
  await flush()
  assert.equal(rangePressedOf(second.host, '7d'), true, 'range restored after the simulated restart')
  assert.equal(spendingSelectTextOf(second.host), '新同学', 'chart scope restored after the restart')
  assert.equal(heatmapSelectTextOf(second.host), '账号C', 'heatmap scope restored after the restart')
  assert.equal(viewPutCallsOf(second).length, 0)
  second.host.unmount()
  assertNoRuntimeLeft(second)
}

{
  // Localization: the one quiet failure notice exists in both dictionaries.
  const ui = createUiHarness()
  const dictionaries = ui.dictionaries.qianwenKeypool
  for (const dictionary of [dictionaries.zh, dictionaries.en]) {
    assert.equal(typeof dictionary['prefs.saveFailed'], 'string')
    assert.ok(dictionary['prefs.saveFailed'].length > 0)
  }
  assert.equal(dictionaries.zh['prefs.saveFailed'].includes('视图偏好'), true)
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// ---------------------------------------------------------------------------
// UI: edit account (reuses the add form, never prefills the key, sends only
// the changed fields) and delete account (two-step confirmation, one DELETE)
// ---------------------------------------------------------------------------
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  const { menu } = openRowMenu(ui.host, 'account-1a2b')
  menuItemByText(menu, 'account.edit').props.onClick()
  await flush()
  assertMenuClosed(ui.host)
  const addHost = mountAddForm(ui)
  const formNode = nodesOf(ui.host).find(node => typeof node.type === 'function'
    && node.type.name === 'AddAccountForm')
  assert.equal(formNode.props.mode, 'edit')
  assert.equal(formNode.props.initialName, '新同学')
  let inputs = addFormInputs(addHost)
  // The name is prefilled, the key is empty and its placeholder says "keep".
  assert.equal(inputs[0].props.value, '新同学')
  assert.equal(inputs[1].props.value, '')
  assert.equal(inputs[1].props.placeholder, 'edit.keyKeep')
  assert.equal(inputs[1].props.type, 'password')
  // Submitting without any change is a local error and issues no request.
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, 1, 'an unchanged edit must not touch the gateway')
  assert.ok(textOf(addHost.tree).includes('edit.noChange'))
  // Rename only: the body carries the name and nothing else.
  addFormInputs(addHost)[0].props.onChange({ target: { value: '  改名后  ' } })
  addFormSubmit(addHost)({ preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, 2)
  const renameCall = ui.calls[1]
  assert.equal(renameCall.options.method, 'PATCH')
  assert.equal(renameCall.url, 'http://127.0.0.1:8788/api/admin/accounts/account-1a2b')
  deepEqual(JSON.parse(renameCall.options.body), { name: '改名后' })
  assert.equal(renameCall.options.credentials, 'omit')
  deepEqual(renameCall.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  renameCall.resolve(okResponse({
    ok: true,
    account: {
      id: 'account-1a2b', name: '改名后', keySuffix: '1a2b', enabled: true,
      active: false, archived: false, archiveReason: null, archivedAt: null,
    },
  }))
  await flush()
  assertToast(ui.host, 'edit.saved', 'success')
  const renamedPayload = uiPayload()
  renamedPayload.accounts.find(entry => entry.id === 'account-1a2b').name = '改名后'
  ui.calls[2].resolve(okResponse(renamedPayload))
  await flush()
  assert.ok(!nodesOf(ui.host).some(node => typeof node.type === 'function'
    && node.type.name === 'AddAccountForm'), 'a successful edit closes the form')
  // Re-key only: the key travels in the JSON body, never in the URL or storage.
  const reopen = openRowMenu(ui.host, 'account-1a2b').menu
  menuItemByText(reopen, 'account.edit').props.onClick()
  await flush()
  const rekeyHost = mountAddForm(ui)
  addFormInputs(rekeyHost)[1].props.onChange({ target: { value: '  ' + SECRET_KEY + '  ' } })
  addFormSubmit(rekeyHost)({ preventDefault() {} })
  await flush()
  const rekeyCall = ui.calls[3]
  assert.equal(rekeyCall.options.method, 'PATCH')
  deepEqual(JSON.parse(rekeyCall.options.body), { key: SECRET_KEY })
  assert.ok(!rekeyCall.url.includes(SECRET_KEY), 'the API key must not travel in the URL')
  assert.ok(![...ui.storage.values()].some(value => value.includes(SECRET_KEY)),
    'the API key must never be persisted to localStorage')
  rekeyCall.resolve(okResponse({
    ok: true,
    account: {
      id: 'account-1a2b', name: '改名后', keySuffix: '4321', enabled: true,
      active: false, archived: false, archiveReason: null, archivedAt: null,
    },
  }))
  await flush()
  ui.calls[4].resolve(okResponse(renamedPayload))
  await flush()
  rekeyHost.unmount()
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(uiPayload()))
  await flush()
  const { menu } = openRowMenu(ui.host, 'account-a')
  menuItemByText(menu, 'account.delete').props.onClick()
  await flush()
  // First click only swaps the menu: no request, and the confirm pair is shown.
  assert.equal(ui.calls.length, 1, 'the delete affordance must confirm before writing')
  const confirmMenu = menuNodeOf(ui.host)
  deepEqual(menuItemsOf(confirmMenu).map(item => item.children[0]),
    ['account.deleteConfirm', 'account.deleteCancel'])
  assert.ok(menuItemByText(confirmMenu, 'account.deleteConfirm').props.className
    .includes('qwh-pool-menu-item-danger'))
  // Cancel returns to the normal menu without writing anything.
  menuItemByText(confirmMenu, 'account.deleteCancel').props.onClick()
  await flush()
  assert.equal(ui.calls.length, 1)
  assert.ok(menuItemByText(menuNodeOf(ui.host), 'account.delete'))
  // Confirming issues exactly one DELETE with the CSRF header and no body.
  menuItemByText(menuNodeOf(ui.host), 'account.delete').props.onClick()
  await flush()
  menuItemByText(menuNodeOf(ui.host), 'account.deleteConfirm').props.onClick()
  await flush()
  assert.equal(ui.calls.length, 2, 'confirming must issue exactly one DELETE')
  const call = ui.calls[1]
  assert.equal(call.options.method, 'DELETE')
  assert.equal(call.url, 'http://127.0.0.1:8788/api/admin/accounts/account-a')
  assert.equal(call.options.body, undefined)
  deepEqual(call.options.headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  call.resolve(okResponse({ ok: true, account: { id: 'account-a', name: '账号A', keySuffix: '1234' } }))
  await flush()
  assertToast(ui.host, 'account.deletedSaved', 'success')
  const afterDelete = uiPayload()
  afterDelete.accounts = afterDelete.accounts.filter(entry => entry.id !== 'account-a')
  ui.calls[2].resolve(okResponse(afterDelete))
  await flush()
  assert.ok(!rowIds(ui.host).includes('account-a'))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
{
  // Deleted accounts feed the cumulative cards but never the queue or archive
  // lists, and they are not selectable in either chart.
  const payload = uiPayload()
  payload.retiredAccounts = [
    { id: 'account-deleted', name: '已删除账号', totalCostCny: 2.5, totalTokens: 1000 },
  ]
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(payload))
  await flush()
  assert.ok(!rowIds(ui.host).includes('account-deleted'))
  buttonByText(ui.host, 'view.archived').props.onClick()
  await flush()
  assert.ok(!rowIds(ui.host).includes('account-deleted'), 'a deleted account is not an archive entry')
  assert.equal(bigCardValueOf(ui.host, 'cost'), '¥7.50', 'deleted spend stays in the cumulative card')
  assert.ok(bigCardSubOf(ui.host, 'cost').includes(new Intl.NumberFormat().format(4_001_000)))
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}

// Contract docs/contracts/model-pricing-tiers.md §4: a dashboard that echoes
// `tiers` must still normalize, the gateway's totalCostCny stays authoritative,
// and the plugin never re-tiers locally (it only ever sees the base prices).
{
  const payload = basePayload()
  payload.modelPrices = [{
    model: 'model-a',
    inputCnyPerMillion: 4.8,
    outputCnyPerMillion: 19.2,
    cachedInputCnyPerMillion: 0.96,
    tiers: [{
      maxPromptTokens: 256000,
      inputCnyPerMillion: 1.6,
      outputCnyPerMillion: 6.4,
      cachedInputCnyPerMillion: 0.32,
    }],
  }]
  payload.accounts[0].totalCostCny = 12.3456
  payload.accounts[1].usage = [{
    model: 'model-a',
    todayInputTokens: 0,
    todayOutputTokens: 0,
    totalInputTokens: 1_000_000,
    totalOutputTokens: 0,
  }]
  const normalized = core.normalizeDashboard(payload, {})
  const gatewayPriced = normalized.accounts.find(entry => entry.id === 'account-a')
  assert.equal(gatewayPriced.totalCostCny, 12.3456, 'a tiered dashboard keeps the gateway cost authoritative')
  const locallyPriced = normalized.accounts.find(entry => entry.id === 'account-b')
  assert.equal(locallyPriced.totalCostCny, 4.8, 'the plugin falls back to base prices and never re-tiers')
}
// ---------------------------------------------------------------------------
// UI: the archived tab is renamed and archived rows sort through archived-order
// ---------------------------------------------------------------------------
{
  const payload = archivedAccountAPayload()
  // Keep exactly two archived rows so the expected order is unambiguous, and
  // keep the remaining three accounts usable so the queue geometry is fixed.
  payload.accounts = payload.accounts.filter(entry => !entry.archived || entry.id === 'account-a')
  const usableC = payload.accounts.find(entry => entry.id === 'account-c')
  usableC.enabled = true
  usableC.status = 'available'
  const firstArchived = payload.accounts.find(entry => entry.id === 'account-a')
  payload.accounts.push({
    ...firstArchived,
    id: 'account-deadbeef',
    name: '第二个归档',
    keySuffix: '9999',
    archivedAt: '2026-11-19T10:30:00.000Z',
  })
  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(payload))
  await flush()
  const markerSnapshot = () => ['account-b', 'account-c', 'account-1a2b']
    .map(id => {
      const account = rowFor(ui.host, id).props.account
      return [id, account.active, account.preferred]
    })
  const markersBefore = markerSnapshot()
  buttonByText(ui.host, 'view.archived').props.onClick()
  await flush()
  deepEqual(rowIds(ui.host), ['account-a', 'account-deadbeef'])
  // The layout registry tracks the rows that are actually mounted, so it is
  // installed for the archived view after the switch.
  installRowLayout(ui, { top: 100, height: 64, gap: 8 })
  // Archived rows now carry the same drag handle and keyboard ordering as the queue.
  assert.equal(rowFor(ui.host, 'account-a').props.canReorder, true)
  assert.equal(typeof dragHandleOf(ui.host, 'account-a').props.onPointerDown, 'function')

  // Keyboard ordering on an archived row submits the complete archived order to
  // the dedicated endpoint (never to the queue order endpoint).
  const keyboardCalls = ui.calls.length
  const archivedArticle = id => renderIsolated(rowFor(ui.host, id).type, rowFor(ui.host, id).props)
  archivedArticle('account-a').props.onKeyDown({ key: 'ArrowDown', altKey: true, shiftKey: false, preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, keyboardCalls + 1)
  const keyboardCall = ui.calls[ui.calls.length - 1]
  assert.equal(keyboardCall.options.method, 'PUT')
  assert.equal(keyboardCall.url, 'http://127.0.0.1:8788/api/admin/accounts/archived-order')
  deepEqual(JSON.parse(keyboardCall.options.body), { ids: ['account-deadbeef', 'account-a'] })
  keyboardCall.resolve(okResponse({ ok: true, ids: ['account-deadbeef', 'account-a'] }))
  await flush()
  deepEqual(rowIds(ui.host), ['account-deadbeef', 'account-a'])

  // A boundary move writes nothing.
  const boundaryCalls = ui.calls.length
  archivedArticle('account-deadbeef').props.onKeyDown({ key: 'ArrowUp', altKey: true, shiftKey: false, preventDefault() {} })
  await flush()
  assert.equal(ui.calls.length, boundaryCalls, 'moving past the archived head must not write')
  // The queue keeps its own order and the queue markers are not recomputed by an
  // archived reorder.
  buttonByText(ui.host, 'view.accounts').props.onClick()
  await flush()
  deepEqual(rowIds(ui.host), ['account-b', 'account-c', 'account-1a2b'])
  deepEqual(markerSnapshot(), markersBefore, 'an archived reorder never moves the queue markers')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
// ---------------------------------------------------------------------------
// UI: two partitions — usable queue vs archived (disabled + exhausted rows),
// badges by reason, per-partition sorting and negative calibrations
// ---------------------------------------------------------------------------
{
  // Fixture: 账号A and the dynamic account are usable; 账号C is disabled (parked)
  // and 账号B is exhausted (archived). Gateway order: usable first, parked last.
  const partitionPayload = () => {
    const base = uiPayload()
    const byId = new Map(base.accounts.map(entry => [entry.id, entry]))
    const usableA = byId.get('account-a')
    const exhaustedB = {
      ...byId.get('account-b'),
      archived: true,
      archiveReason: 'exhausted',
      archivedAt: '2026-11-19T09:00:00.000Z',
      enabled: false,
      status: 'disabled',
      active: false,
      preferred: false,
    }
    const disabledC = {
      ...byId.get('account-c'),
      enabled: false,
      status: 'disabled',
      archived: false,
      archiveReason: null,
      archivedAt: null,
      active: false,
      preferred: false,
    }
    return {
      ...base,
      accounts: [usableA, byId.get('account-1a2b'), disabledC, exhaustedB],
    }
  }
  const rowKeyDown = (ui, id, key, altKey = true) => {
    const row = rowFor(ui.host, id)
    renderIsolated(row.type, row.props).props.onKeyDown({ key, altKey, shiftKey: false, preventDefault() {} })
  }

  const ui = createUiHarness()
  ui.calls[0].resolve(okResponse(partitionPayload()))
  await flush()
  // The queue lists `enabled && !archived` only.
  deepEqual(rowIds(ui.host), ['account-a', 'account-1a2b'])
  assert.equal(rowFor(ui.host, 'account-c'), undefined)
  assert.equal(rowFor(ui.host, 'account-b'), undefined)

  // The archived view lists both parked reasons, in gateway order.
  buttonByText(ui.host, 'view.archived').props.onClick()
  deepEqual(rowIds(ui.host), ['account-c', 'account-b'])
  const disabledTree = [...walk(rowTree(ui.host, 'account-c'))]
  const exhaustedTree = [...walk(rowTree(ui.host, 'account-b'))]
  // Badges follow the reason: 禁用 from the status pill, 余额用尽 from the archive
  // pill, never both.
  assert.ok(disabledTree.some(node => typeof node.type === 'function' && node.type.name === 'StatusPill'))
  assert.ok(!disabledTree.some(node => typeof node.type === 'function' && node.type.name === 'ArchivedPill'))
  assert.ok(exhaustedTree.some(node => typeof node.type === 'function' && node.type.name === 'ArchivedPill'))
  assert.ok(!exhaustedTree.some(node => typeof node.type === 'function' && node.type.name === 'StatusPill'))
  assert.equal(rowFor(ui.host, 'account-c').props.account.status, 'disabled')
  assert.equal(rowFor(ui.host, 'account-b').props.account.archived, true)
  // Parked rows keep the shared order handle but no priority number.
  assert.equal(rowFor(ui.host, 'account-c').props.canReorder, true)
  const disabledRowTree = [...walk(rowTree(ui.host, 'account-c'))]
  assert.ok(!disabledRowTree.some(node => typeof node.props.className === 'string'
    && node.props.className === 'qwh-pool-priority'))

  // Menus are decided by the parked reason.
  deepEqual(menuItemsOf(openRowMenu(ui.host, 'account-c').menu).map(item => item.children[0]),
    ['account.enable', 'account.edit', 'account.calibrate', 'account.delete'])
  deepEqual(menuItemsOf(openRowMenu(ui.host, 'account-b').menu).map(item => item.children[0]),
    ['account.restore', 'account.edit', 'account.calibrate', 'account.delete'])

  // Archived-view keyboard sorting submits the parked ids to archived-order only.
  const archivedCalls = ui.calls.length
  rowKeyDown(ui, 'account-c', 'ArrowDown')
  await flush()
  assert.equal(ui.calls.length, archivedCalls + 1)
  const archivedCall = ui.calls[ui.calls.length - 1]
  assert.equal(archivedCall.options.method, 'PUT')
  assert.equal(archivedCall.url, 'http://127.0.0.1:8788/api/admin/accounts/archived-order')
  deepEqual(JSON.parse(archivedCall.options.body), { ids: ['account-b', 'account-c'] })
  // While that write is pending no row of either view may start another sort.
  buttonByText(ui.host, 'view.accounts').props.onClick()
  assert.equal(rowFor(ui.host, 'account-a').props.canReorder, false,
    'an archived write blocks the queue sort too')
  buttonByText(ui.host, 'view.archived').props.onClick()
  assert.equal(rowFor(ui.host, 'account-c').props.canReorder, false)
  // A failed archived write reports the toast and restores the server order.
  archivedCall.reject(new Error('gateway offline'))
  await flush()
  assertToast(ui.host, 'order.saveFailed', 'error')
  assert.equal(ui.calls.length, archivedCalls + 2, 'the failed sort reloads the server order')
  ui.calls[ui.calls.length - 1].resolve(okResponse(partitionPayload()))
  await flush()
  deepEqual(rowIds(ui.host), ['account-c', 'account-b'])
  // The queue order was never part of that write.
  buttonByText(ui.host, 'view.accounts').props.onClick()
  deepEqual(rowIds(ui.host), ['account-a', 'account-1a2b'])

  // Queue sorting submits only usable ids, never a parked one.
  const queueCalls = ui.calls.length
  rowKeyDown(ui, 'account-a', 'ArrowDown')
  await flush()
  assert.equal(ui.calls.length, queueCalls + 1)
  const queueCall = ui.calls[ui.calls.length - 1]
  assert.equal(queueCall.url, 'http://127.0.0.1:8788/api/admin/accounts/order')
  deepEqual(JSON.parse(queueCall.options.body), { ids: ['account-1a2b', 'account-a'] })
  queueCall.resolve(okResponse({ ok: true, ids: ['account-1a2b', 'account-a'] }))
  await flush()
  ui.calls[ui.calls.length - 1].resolve(okResponse(partitionPayload()))
  await flush()

  // 启用 on the disabled row PATCHes enabled:true; the row then re-enters the
  // usable queue tail after the refresh.
  buttonByText(ui.host, 'view.archived').props.onClick()
  const enableCalls = ui.calls.length
  clickMenuItem(ui.host, 'account-c', 'account.enable')
  assert.equal(ui.calls.length, enableCalls + 1)
  const enableCall = ui.calls[ui.calls.length - 1]
  assert.equal(enableCall.options.method, 'PATCH')
  assert.equal(enableCall.url, 'http://127.0.0.1:8788/api/admin/accounts/account-c')
  deepEqual(JSON.parse(enableCall.options.body), { enabled: true })
  enableCall.resolve(okResponse({ ok: true, account: { id: 'account-c', enabled: true } }))
  await flush()
  assert.equal(ui.calls.length, enableCalls + 2, 'a successful enable reloads the dashboard')
  assertToast(ui.host, 'account.enabledSaved', 'success')
  const enabledPayload = partitionPayload()
  // The gateway appends the just-enabled account to the usable tail.
  enabledPayload.accounts = [
    ...enabledPayload.accounts.slice(0, 2),
    enabledPayload.accounts[3],
    { ...enabledPayload.accounts[2], enabled: true, status: 'available' },
  ]
  ui.calls[ui.calls.length - 1].resolve(okResponse(enabledPayload))
  await flush()
  deepEqual(rowIds(ui.host), ['account-b'], 'the enabled row leaves the archived view')
  buttonByText(ui.host, 'view.accounts').props.onClick()
  deepEqual(rowIds(ui.host), ['account-a', 'account-1a2b', 'account-c'])

  // Negative calibration on a parked row: the boundary value is accepted and
  // the estimate can go negative without an extra caption.
  buttonByText(ui.host, 'view.archived').props.onClick()
  const negativeInput = openCalibrationEditor(ui.host, 'account-b')
  assert.equal(negativeInput.props.min, '-1000000')
  changeBalance(ui.host, 'account-b', '-1000000')
  commitWithEnter(ui.host, 'account-b')
  assert.equal(storedCalibration(ui, 'account-b').balance, -1000000)
  const negativeParam = new URL(ui.calls[ui.calls.length - 1].url).searchParams.getAll('calibration')[0]
  assert.ok(negativeParam.startsWith('account-b,'))
  const negativePayload = partitionPayload()
  negativePayload.accounts[3].calibrationCostCny = 0
  ui.calls[ui.calls.length - 1].resolve(okResponse(negativePayload))
  await flush()
  // estimate = -1000000 - (cost - calibrationCost); the row still renders.
  const parkedEstimate = rowFor(ui.host, 'account-b').props.account.estimatedBalanceCny
  assert.ok(parkedEstimate < 0, 'a negative calibration produces a negative estimate')
  ui.host.unmount()
  assertNoRuntimeLeft(ui)
}
console.log('All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart, view-preference and admin-UI checks passed.')
