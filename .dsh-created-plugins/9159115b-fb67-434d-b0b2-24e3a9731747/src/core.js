/*
 * Pure dashboard and admin-request rules. The build embeds this file in the
 * Client artifact and the test runner evaluates it directly; it has no browser
 * or Host dependency.
 */
function createKeypoolCore() {
  const PACKAGE_NAME = '@dsh-local/view-9159115b-fb67-434d-b0b2-24e3a9731747'
  const ADMIN_BASE = 'http://127.0.0.1:8788'
  const ENDPOINT = ADMIN_BASE + '/api/admin/dashboard'
  const STORAGE_KEY = PACKAGE_NAME + ':calibrations:v1'
  // Every admin write is non-simple JSON carrying the CSRF header. The page
  // never sends credentials and never puts a secret in a URL.
  const ADMIN_HEADERS = Object.freeze({
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-KeyPool-Admin': '1',
  })
  const ACCOUNT_PATH = '/api/admin/accounts'
  const ORDER_PATH = ACCOUNT_PATH + '/order'
  // Archived-partition ordering is a separate endpoint (contract §4.8): the two
  // orders never rewrite each other.
  const ARCHIVED_ORDER_PATH = ACCOUNT_PATH + '/archived-order'
  const DEFAULT_INITIAL_COUPON_CNY = 300
  const MAX_ACCOUNT_NAME_LENGTH = 80
  const MAX_ACCOUNT_KEY_LENGTH = 4096
  const MAX_ACCOUNT_ID_LENGTH = 128
  // Same lowercase-slug rule as the gateway's validateConfig: a leading letter,
  // then lowercase letters/digits separated by single hyphens.
  const ACCOUNT_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
  // A masked suffix is at most the last four characters (or the same number of
  // stars for a short key). Reject anything longer so a gateway bug can never
  // make the row render a full secret.
  const MAX_KEY_SUFFIX_LENGTH = 8
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
  const ARCHIVE_REASON_EXHAUSTED = 'exhausted'
  // Annual tokens heatmap (docs/contracts/usage-heatmap.md v1). The grid is
  // always 53 weeks x 7 days with Sunday first. Date keys are strict
  // YYYY-MM-DD strings handled with UTC day arithmetic so the host time zone
  // and DST can never move a cell; the gateway owns the Shanghai day boundary.
  const HEATMAP_TIME_ZONE = 'Asia/Shanghai'
  const HEATMAP_WEEKS = 53
  const HEATMAP_DAYS = HEATMAP_WEEKS * 7
  const MILLISECONDS_PER_DAY = 86400000
  const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
  // The day tooltip lists each day's models by known spend. The gateway already
  // caps one (date, accountId) row at twelve retained models; merging accounts
  // can exceed that, so the client re-applies the same twelve-model cap and
  // folds the rest into one "other" remainder. The validator accepts a
  // defensive bound and rejects anything larger as malformed data instead of
  // silently truncating money or tokens away.
  const HEATMAP_MODEL_TOP = 12
  const HEATMAP_MODEL_LIMIT = 64
  const HEATMAP_MODEL_NAME_MAX = 200
  // Only Monday/Wednesday/Friday carry a visible row label; the other four
  // rows stay empty so the 10px row labels can never overlap.
  const HEATMAP_WEEKDAY_KEYS = Object.freeze([
    null,
    'heatmap.weekday.mon',
    null,
    'heatmap.weekday.wed',
    null,
    'heatmap.weekday.fri',
    null,
  ])
  // Fixed placeholders keep an old install usable while the gateway is
  // unreachable. Once connected, the gateway's dynamic account array wins.
  const ACCOUNT_DEFINITIONS = Object.freeze([
    Object.freeze({ id: 'account-a', name: '账号A', initialCouponCny: 300 }),
    Object.freeze({ id: 'account-b', name: '账号B', initialCouponCny: 300 }),
    Object.freeze({ id: 'account-c', name: '账号C', initialCouponCny: 300 }),
  ])
  const STATUSES = new Set(['available', 'cooldown', 'disabled'])

  class DashboardDataError extends Error {
    constructor(message) {
      super(message)
      this.name = 'DashboardDataError'
    }
  }

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  }

  function isNonnegativeNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
  }

  // Calibration balances are a *finite* number that may be negative: a user can
  // save a platform balance that is already in debt. The range is the only hard
  // limit, so an accidental huge/constant value can never poison the estimate
  // (docs/contracts/keypool.md calibration section, account-management.md §6).
  const CALIBRATION_BALANCE_LIMIT = 1_000_000

  function isCalibrationBalance(value) {
    return typeof value === 'number' && Number.isFinite(value)
      && value >= -CALIBRATION_BALANCE_LIMIT && value <= CALIBRATION_BALANCE_LIMIT
  }

  function isTokenCount(value) {
    return Number.isSafeInteger(value) && value >= 0
  }

  function isIsoTimestamp(value) {
    return typeof value === 'string' && value !== '' && Number.isFinite(Date.parse(value))
  }

  // Strict calendar validation for heatmap date keys: the shape must be
  // YYYY-MM-DD and the day must exist (2026-02-30 is rejected, 2028-02-29 is
  // accepted). Returns the UTC epoch milliseconds, or null.
  function parseIsoDateKey(value) {
    if (typeof value !== 'string') return null
    const match = ISO_DATE_PATTERN.exec(value)
    if (match === null) return null
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    // Date.UTC treats years 0-99 as 1900-1999, so build a modern date first and
    // then set the real year.
    const date = new Date(Date.UTC(2000, month - 1, day))
    date.setUTCFullYear(year)
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1
      || date.getUTCDate() !== day) {
      return null
    }
    return date.getTime()
  }

  function formatIsoDateKey(time) {
    const date = new Date(time)
    const pad = number => String(number).padStart(2, '0')
    return String(date.getUTCFullYear()).padStart(4, '0')
      + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate())
  }

  function isoWeekday(time) {
    return new Date(time).getUTCDay()
  }

  function addIsoDays(dateKey, amount) {
    const time = parseIsoDateKey(dateKey)
    if (time === null || !Number.isSafeInteger(amount)) return null
    return formatIsoDateKey(time + amount * MILLISECONDS_PER_DAY)
  }

  // 0 for zero/absent usage; 1-4 for the quarter bands of the selected range's
  // biggest non-future day. Division keeps the 25/50/75% limits exact instead
  // of multiplying very large token counts.
  function heatmapLevel(tokens, maxTokens) {
    if (!isTokenCount(tokens) || tokens <= 0) return 0
    if (!isTokenCount(maxTokens) || maxTokens <= 0) return 0
    if (tokens <= maxTokens / 4) return 1
    if (tokens <= maxTokens / 2) return 2
    if (tokens <= maxTokens * 0.75) return 3
    return 4
  }

  function assertRecord(value, label) {
    if (!isRecord(value)) throw new DashboardDataError(label + ' must be an object')
  }

  function assertNonnegative(value, label) {
    if (!isNonnegativeNumber(value)) throw new DashboardDataError(label + ' must be a nonnegative number')
    return value
  }

  function assertTokens(value, label) {
    if (!isTokenCount(value)) throw new DashboardDataError(label + ' must be a nonnegative safe integer')
    return value
  }

  function assertAccountId(id) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ACCOUNT_ID_LENGTH
      || !ACCOUNT_ID_PATTERN.test(id)) {
      throw new RangeError('invalidAccountId')
    }
    return id
  }

  function normalizeAccountName(value) {
    if (typeof value !== 'string') throw new RangeError('invalidAccountName')
    const name = value.trim()
    if (name.length < 1 || name.length > MAX_ACCOUNT_NAME_LENGTH || CONTROL_CHARACTERS.test(name)) {
      throw new RangeError('invalidAccountName')
    }
    return name
  }

  function normalizeAccountKey(value) {
    if (typeof value !== 'string') throw new RangeError('invalidAccountKey')
    const key = value.trim()
    if (key.length < 1 || key.length > MAX_ACCOUNT_KEY_LENGTH || CONTROL_CHARACTERS.test(key)) {
      throw new RangeError('invalidAccountKey')
    }
    return key
  }

  function unknownAccount(definition) {
    return {
      ...definition,
      keySuffix: null,
      enabled: null,
      active: false,
      preferred: false,
      archived: false,
      archiveReason: null,
      archivedAt: null,
      status: 'unknown',
      concurrency: null,
      todayTokens: null,
      totalTokens: null,
      totalCostCny: null,
      estimatedBalanceCny: null,
      estimateIssue: 'missingData',
    }
  }

  function createUnknownAccounts() {
    return ACCOUNT_DEFINITIONS.map(unknownAccount)
  }

  function isCalibrationId(id) {
    // The slug rule starts with a lowercase letter, so `__proto__` and other
    // injection-style keys can never become record keys in the first place.
    return typeof id === 'string' && id.length > 0 && id.length <= MAX_ACCOUNT_ID_LENGTH
      && ACCOUNT_ID_PATTERN.test(id)
  }

  // Calibrations are keyed by gateway account id, so any dynamic id is valid.
  // The three legacy ids are no longer special-cased.
  function normalizeCalibrations(value) {
    if (!isRecord(value) || value.version !== 1 || !isRecord(value.records)) return {}
    const result = {}
    for (const id of Object.keys(value.records)) {
      if (!isCalibrationId(id)) continue
      const candidate = value.records[id]
      if (!isRecord(candidate) || !isCalibrationBalance(candidate.balance)) continue
      if (!isIsoTimestamp(candidate.calibratedAt)) continue
      result[id] = {
        balance: candidate.balance,
        calibratedAt: new Date(candidate.calibratedAt).toISOString(),
      }
    }
    return result
  }

  function parseCalibrations(text) {
    if (typeof text !== 'string' || text === '') return {}
    try {
      return normalizeCalibrations(JSON.parse(text))
    } catch {
      return {}
    }
  }

  function serializeCalibrations(records) {
    return JSON.stringify({
      version: 1,
      records: normalizeCalibrations({ version: 1, records }),
    })
  }

  function createCalibration(balanceText, localTime, now) {
    const balance = typeof balanceText === 'number' ? balanceText : Number(balanceText)
    if (!isCalibrationBalance(balance)) throw new RangeError('invalidBalance')
    const calibratedAt = new Date(localTime)
    if (localTime === '' || !Number.isFinite(calibratedAt.getTime())) throw new RangeError('invalidTime')
    const current = now instanceof Date ? now : new Date()
    if (calibratedAt.getTime() > current.getTime()) throw new RangeError('futureTime')
    return { balance, calibratedAt: calibratedAt.toISOString() }
  }

  function toLocalInputValue(date) {
    const value = date instanceof Date ? date : new Date(date)
    const pad = number => String(number).padStart(2, '0')
    return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate())
      + 'T' + pad(value.getHours()) + ':' + pad(value.getMinutes())
  }

  // ---- persisted view preferences (docs/contracts/view-preferences.md v1.1) ----
  // The five choices below are the only durable ones: the spending range, the
  // by-model paint mode, the bar metric (spending amount or token usage) and the
  // two independent account scopes. They are stored
  // by the gateway (never in browser storage): the DSH Web GUI binds a fresh
  // ephemeral loopback port on every restart, so an origin-scoped localStorage
  // copy would silently disappear exactly when it matters. The wire document is
  // versioned, whitelisted and rebuilt field by field, so `__proto__`, extra
  // fields, an unknown range, an unknown metric or a non-slug account id can
  // never become state.
  const VIEW_PREFERENCES_PATH = '/api/admin/view-preferences'
  const VIEW_PREFERENCES_VERSION = 1
  const VIEW_PREFERENCES_RANGES = Object.freeze(['today', '7d', '30d'])
  const VIEW_PREFERENCES_METRICS = Object.freeze(['cost', 'tokens'])
  const VIEW_PREFERENCES_FIELDS = Object.freeze([
    'spendingRange',
    'spendingByModel',
    'spendingAccountId',
    'heatmapAccountId',
    'spendingMetric',
  ])
  const VIEW_PREFERENCES_ACCOUNT_ID_MAX = 128

  function defaultViewPreferences() {
    return {
      spendingRange: 'today',
      spendingByModel: false,
      spendingAccountId: null,
      heatmapAccountId: null,
      spendingMetric: 'cost',
    }
  }

  // `null` means "all accounts"; otherwise the same lowercase slug the gateway
  // generates for an account id, so an arbitrary string can never be stored.
  function isViewPreferenceAccountId(value) {
    if (value === null) return true
    return typeof value === 'string' && value.length > 0 && value.length <= VIEW_PREFERENCES_ACCOUNT_ID_MAX
      && ACCOUNT_ID_PATTERN.test(value)
  }

  // Tolerant reader for one view object: returns a fresh whitelisted view or
  // null. It never throws and never merges unknown keys. `spendingMetric` is
  // the one deliberately optional field (contract v1.1): an older document that
  // predates it stays legal and reads as `cost`; a present value must be exactly
  // `cost` or `tokens`.
  function normalizeViewPreferencesView(raw) {
    if (!isRecord(raw)) return null
    for (const key of Object.keys(raw)) {
      if (!VIEW_PREFERENCES_FIELDS.includes(key)) return null
    }
    const { spendingRange, spendingByModel, spendingAccountId, heatmapAccountId } = raw
    const spendingMetric = raw.spendingMetric === undefined ? 'cost' : raw.spendingMetric
    if (!VIEW_PREFERENCES_RANGES.includes(spendingRange)) return null
    if (typeof spendingByModel !== 'boolean') return null
    if (!isViewPreferenceAccountId(spendingAccountId)) return null
    if (!isViewPreferenceAccountId(heatmapAccountId)) return null
    if (!VIEW_PREFERENCES_METRICS.includes(spendingMetric)) return null
    return { spendingRange, spendingByModel, spendingAccountId, heatmapAccountId, spendingMetric }
  }

  // A stored/echoed document is accepted only at this exact version; an older
  // or newer version, a corrupt payload or an injected object degrades to null
  // (defaults) without breaking the dashboard. `includesSpendingMetric` reports
  // whether the gateway echoed the fifth key: an older gateway validates four
  // fields only, so the plugin must not send `spendingMetric` to it (write
  // capability negotiation, view-preferences contract §4.2).
  function parseViewPreferencesDocument(raw) {
    if (!isRecord(raw) || raw.version !== VIEW_PREFERENCES_VERSION) return null
    const view = normalizeViewPreferencesView(raw.view)
    if (view === null) return null
    return {
      view,
      includesSpendingMetric: isRecord(raw.view)
        && Object.prototype.hasOwnProperty.call(raw.view, 'spendingMetric'),
    }
  }

  // Stable canonical key of one view, used to decide whether a write is
  // actually needed. Invalid input falls back to the defaults key.
  function viewPreferencesKey(raw) {
    const view = normalizeViewPreferencesView(raw) || defaultViewPreferences()
    return JSON.stringify([view.spendingRange, view.spendingByModel,
      view.spendingAccountId, view.heatmapAccountId, view.spendingMetric])
  }

  // One PUT body. `includeMetric: false` is the write-side capability
  // negotiation for a gateway whose echo never carried `spendingMetric`: the
  // body keeps the original four-field whitelist so the other preferences still
  // save instead of being rejected as an out-of-range view.
  function buildViewPreferencesRequest(raw, options) {
    const view = normalizeViewPreferencesView(raw)
    if (view === null) throw new RangeError('invalidViewPreferences')
    const includeMetric = !(options !== undefined && options !== null && options.includeMetric === false)
    const wireView = includeMetric ? view : {
      spendingRange: view.spendingRange,
      spendingByModel: view.spendingByModel,
      spendingAccountId: view.spendingAccountId,
      heatmapAccountId: view.heatmapAccountId,
    }
    return {
      url: ADMIN_BASE + VIEW_PREFERENCES_PATH,
      options: {
        method: 'PUT',
        headers: { ...ADMIN_HEADERS },
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        body: JSON.stringify({ version: VIEW_PREFERENCES_VERSION, view: wireView }),
      },
    }
  }

  // Every stored calibration becomes one repeated query parameter, in a stable
  // id order, whatever the id happens to be.
  function buildDashboardUrl(calibrations) {
    const url = new URL(ENDPOINT)
    const records = calibrations === undefined || calibrations === null ? {} : calibrations
    for (const id of Object.keys(records).sort()) {
      // Never let a corrupted or injected localStorage record put an illegal id
      // into the gateway URL; the gateway only knows lowercase slugs.
      if (!isCalibrationId(id)) continue
      const calibration = records[id]
      if (!isRecord(calibration) || !isIsoTimestamp(calibration.calibratedAt)) continue
      url.searchParams.append('calibration', id + ',' + calibration.calibratedAt)
    }
    return url.toString()
  }

  function adminRequest(method, path, body) {
    const headers = { ...ADMIN_HEADERS }
    const options = {
      method,
      headers,
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
    }
    if (body !== undefined) options.body = JSON.stringify(body)
    return { url: ADMIN_BASE + path, options }
  }

  function accountPath(id) {
    return ACCOUNT_PATH + '/' + encodeURIComponent(assertAccountId(id))
  }

  function buildCreateAccountRequest(name, key) {
    const body = { name: normalizeAccountName(name), key: normalizeAccountKey(key) }
    return adminRequest('POST', ACCOUNT_PATH, body)
  }

  function buildToggleAccountRequest(id, enabled) {
    if (typeof enabled !== 'boolean') throw new RangeError('invalidEnabled')
    return adminRequest('PATCH', accountPath(id), { enabled })
  }

  // Dragging persists the complete active-queue order, never a single move.
  function buildOrderRequest(ids) {
    if (!Array.isArray(ids)) throw new RangeError('invalidOrder')
    const seen = new Set()
    const normalized = ids.map(id => {
      const valid = assertAccountId(id)
      if (seen.has(valid)) throw new RangeError('invalidOrder')
      seen.add(valid)
      return valid
    })
    return adminRequest('PUT', ORDER_PATH, { ids: normalized })
  }

  // Archived rows reorder their own partition; the active prefix keeps its order.
  function buildArchivedOrderRequest(ids) {
    if (!Array.isArray(ids)) throw new RangeError('invalidOrder')
    const seen = new Set()
    const normalized = ids.map(id => {
      const valid = assertAccountId(id)
      if (seen.has(valid)) throw new RangeError('invalidOrder')
      seen.add(valid)
      return valid
    })
    return adminRequest('PUT', ARCHIVED_ORDER_PATH, { ids: normalized })
  }

  function buildRestoreAccountRequest(id) {
    return adminRequest('POST', accountPath(id) + '/restore', {})
  }

  // Manual "mark exhausted": the user confirms the platform already reports an
  // empty balance even though upstream has not returned HTTP 402 yet. The body
  // is always an empty JSON object; the operation is reversible from the archive
  // view and is never a delete.
  function buildArchiveAccountRequest(id) {
    return adminRequest('POST', accountPath(id) + '/archive', {})
  }

  // Editing an existing account sends only what the user actually changed, so a
  // name-only edit can never blank the key and a key-only edit can never rename.
  // The key is validated exactly like account creation and is only ever sent (it
  // is never read back: the gateway answers with `keySuffix` only).
  function buildEditAccountRequest(id, changes) {
    if (!isRecord(changes)) throw new RangeError('invalidAccountEdit')
    const body = {}
    if (Object.prototype.hasOwnProperty.call(changes, 'name')) {
      body.name = normalizeAccountName(changes.name)
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'key')) {
      body.key = normalizeAccountKey(changes.key)
    }
    if (Object.keys(body).length === 0) throw new RangeError('invalidAccountEdit')
    return adminRequest('PATCH', accountPath(id), body)
  }

  // Permanent removal from keys.json. Destructive, so the UI raises a
  // confirmation first; the gateway keeps the account's ledger history.
  function buildDeleteAccountRequest(id) {
    return adminRequest('DELETE', accountPath(id))
  }

  function normalizePrices(value) {
    if (!Array.isArray(value)) throw new DashboardDataError('modelPrices must be an array')
    const prices = new Map()
    for (const entry of value) {
      assertRecord(entry, 'modelPrices entry')
      if (typeof entry.model !== 'string' || entry.model === '' || prices.has(entry.model)) {
        throw new DashboardDataError('modelPrices model must be unique and nonempty')
      }
      const inputCnyPerMillion = assertNonnegative(entry.inputCnyPerMillion, 'inputCnyPerMillion')
      // Cache-hit price is optional; missing it falls back to the plain input
      // price so old gateway configs keep their previous cost semantics.
      const cachedInputCnyPerMillion = entry.cachedInputCnyPerMillion === undefined
        ? inputCnyPerMillion
        : assertNonnegative(entry.cachedInputCnyPerMillion, 'cachedInputCnyPerMillion')
      prices.set(entry.model, {
        inputCnyPerMillion,
        outputCnyPerMillion: assertNonnegative(entry.outputCnyPerMillion, 'outputCnyPerMillion'),
        cachedInputCnyPerMillion,
      })
    }
    return prices
  }

  function readOptionalString(raw, field, label, fallback) {
    if (raw[field] === undefined) return fallback
    if (typeof raw[field] !== 'string') throw new DashboardDataError(label + '.' + field + ' must be a string')
    return raw[field]
  }

  function readOptionalBoolean(raw, field, label, fallback) {
    if (raw[field] === undefined) return fallback
    if (typeof raw[field] !== 'boolean') throw new DashboardDataError(label + '.' + field + ' must be a boolean')
    return raw[field]
  }

  function normalizeAccount(raw, prices, calibration, definition) {
    assertRecord(raw, 'account')
    let id
    try {
      id = assertAccountId(raw.id)
    } catch {
      // A dashboard id outside the lowercase-slug rule is contract-breaking
      // data, not a transport failure: surface it as "invalid data".
      throw new DashboardDataError('account id must be a lowercase slug')
    }
    if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) {
      throw new DashboardDataError(id + ' has an invalid status')
    }
    const status = raw.status
    const fallbackName = definition === undefined ? id : definition.name
    let name = readOptionalString(raw, 'name', id, fallbackName).trim()
    if (name === '') name = fallbackName
    const keySuffix = readOptionalString(raw, 'keySuffix', id, '')
    if (keySuffix.length > MAX_KEY_SUFFIX_LENGTH) {
      throw new DashboardDataError(id + '.keySuffix must be a short masked suffix')
    }
    const enabled = readOptionalBoolean(raw, 'enabled', id, status !== 'disabled')
    // `active` ("使用中") and `preferred` ("优先") are pure queue positions sent
    // by the gateway: the first and second currently selectable account. They are
    // mutually exclusive in current gateways, but older gateway responses may
    // still set both on one account, so normalization accepts that and the UI
    // collapses it to the single 使用中 marker. Old gateways that omit both get
    // the same queue-position derivation locally below.
    const active = readOptionalBoolean(raw, 'active', id, false)
    const preferred = readOptionalBoolean(raw, 'preferred', id, false)
    const archived = readOptionalBoolean(raw, 'archived', id, false)
    let archiveReason = null
    let archivedAt = null
    if (archived) {
      if (raw.archiveReason !== ARCHIVE_REASON_EXHAUSTED) {
        throw new DashboardDataError(id + '.archiveReason must be exhausted for an archived account')
      }
      if (!isIsoTimestamp(raw.archivedAt)) {
        throw new DashboardDataError(id + '.archivedAt must be a valid timestamp')
      }
      archiveReason = ARCHIVE_REASON_EXHAUSTED
      archivedAt = new Date(raw.archivedAt).toISOString()
    }
    if (active && archived) throw new DashboardDataError(id + ' cannot be active while archived')
    // Archived accounts never participate in routing, so they can never be the
    // next preferred account either.
    if (preferred && archived) throw new DashboardDataError(id + ' cannot be preferred while archived')
    const concurrency = assertTokens(raw.concurrency, id + '.concurrency')
    if (!Array.isArray(raw.usage)) throw new DashboardDataError(id + '.usage must be an array')
    let todayTokens = 0
    let totalTokens = 0
    let computedTotalCostCny = 0
    let hasAllPrices = true
    const models = new Set()
    for (const usage of raw.usage) {
      assertRecord(usage, id + '.usage entry')
      if (typeof usage.model !== 'string' || usage.model === '' || models.has(usage.model)) {
        throw new DashboardDataError(id + ' usage model must be unique and nonempty')
      }
      models.add(usage.model)
      const todayInput = assertTokens(usage.todayInputTokens, 'todayInputTokens')
      const todayOutput = assertTokens(usage.todayOutputTokens, 'todayOutputTokens')
      const totalInput = assertTokens(usage.totalInputTokens, 'totalInputTokens')
      const totalOutput = assertTokens(usage.totalOutputTokens, 'totalOutputTokens')
      // Cache-hit tokens are optional for old responses; they are already part
      // of the corresponding input tokens and must never be added again.
      const todayCache = usage.todayCacheTokens === undefined
        ? 0
        : assertTokens(usage.todayCacheTokens, 'todayCacheTokens')
      const totalCache = usage.totalCacheTokens === undefined
        ? 0
        : assertTokens(usage.totalCacheTokens, 'totalCacheTokens')
      if (totalInput < todayInput || totalOutput < todayOutput || totalCache < todayCache) {
        throw new DashboardDataError(id + ' total tokens cannot be below today tokens')
      }
      if (todayCache > todayInput || totalCache > totalInput) {
        throw new DashboardDataError(id + ' cache tokens cannot exceed input tokens')
      }
      todayTokens += todayInput + todayOutput
      totalTokens += totalInput + totalOutput
      const price = prices.get(usage.model)
      if (price === undefined) {
        hasAllPrices = false
      } else {
        // Same discounted formula as the gateway's calibration cost: plain
        // input at the input price, cache hits at the cached-input price.
        computedTotalCostCny += ((totalInput - totalCache) * price.inputCnyPerMillion
          + totalCache * price.cachedInputCnyPerMillion
          + totalOutput * price.outputCnyPerMillion) / 1_000_000
      }
    }

    // The gateway can report an authoritative cumulative cost that already
    // applies per-record time-of-day (busy/off-peak) prices, which aggregate
    // token counts cannot reproduce. Prefer it and keep the modelPrices
    // computation only as a compatibility fallback for older gateways.
    let totalCostCny = null
    if (raw.totalCostCny !== undefined) {
      totalCostCny = raw.totalCostCny === null
        ? null
        : assertNonnegative(raw.totalCostCny, id + '.totalCostCny')
    } else if (hasAllPrices) {
      totalCostCny = computedTotalCostCny
    }

    // New and old accounts share the same 300 CNY starting assumption; a user
    // calibration overwrites it.
    const initialCouponCny = definition === undefined ? DEFAULT_INITIAL_COUPON_CNY : definition.initialCouponCny
    let estimatedBalanceCny = null
    let estimateIssue = null
    if (totalCostCny === null) {
      estimateIssue = 'missingPrice'
    } else if (calibration === undefined) {
      estimatedBalanceCny = initialCouponCny - totalCostCny
    } else if (raw.calibrationCostCny === undefined || raw.calibrationCostCny === null) {
      estimateIssue = 'missingCalibrationCost'
    } else {
      const calibrationCostCny = assertNonnegative(raw.calibrationCostCny, id + '.calibrationCostCny')
      if (calibrationCostCny > totalCostCny + 1e-9) {
        estimateIssue = 'inconsistentCalibration'
      } else {
        estimatedBalanceCny = calibration.balance - (totalCostCny - calibrationCostCny)
      }
    }

    return {
      id,
      name,
      keySuffix,
      enabled,
      active,
      preferred,
      archived,
      archiveReason,
      archivedAt,
      initialCouponCny,
      status,
      concurrency,
      todayTokens,
      totalTokens,
      totalCostCny,
      estimatedBalanceCny,
      estimateIssue,
    }
  }

  // Gateway heatmap validation. `undefined` means an older gateway that predates
  // the field and is normalized to null (shown as a status message); any field
  // that is present must be structurally valid, otherwise the whole dashboard
  // counts as invalid data instead of being rendered as zero usage.
  // `costSupported` is the capability flag for the per-day spending extension:
  // an older gateway omits it (and the row cost fields), so the client must not
  // invent a zero cost. A gateway that advertises it must send costCny and
  // unpricedRequests on every row; those values come from the gateway's single
  // computeCostCny path, never from a client-side repricing.
  // `modelBreakdownSupported` is the additive per-day per-model capability: an
  // advertising gateway sends `models: [{ model, costCny, unpricedRequests,
  // tokens }]` (bounded, sorted) on every row, taken from the same pricing pass
  // as the row totals. It is only meaningful together with `costSupported`,
  // because a model row carries money. A row that omits the array marks an
  // intermediate gateway and downgrades the whole payload's model capability to
  // false (the UI then omits the model list instead of rendering fabricated
  // zeros), while a present but malformed array is bad data.
  function normalizeHeatmap(raw, accountIds) {
    if (raw === undefined) return null
    assertRecord(raw, 'usageHeatmap')
    if (raw.timeZone !== HEATMAP_TIME_ZONE) {
      throw new DashboardDataError('usageHeatmap.timeZone must be ' + HEATMAP_TIME_ZONE)
    }
    const costSupported = raw.costSupported === undefined ? false : raw.costSupported
    if (typeof costSupported !== 'boolean') {
      throw new DashboardDataError('usageHeatmap.costSupported must be a boolean')
    }
    const advertisedModels = raw.modelBreakdownSupported === undefined
      ? false
      : raw.modelBreakdownSupported
    if (typeof advertisedModels !== 'boolean') {
      throw new DashboardDataError('usageHeatmap.modelBreakdownSupported must be a boolean')
    }
    const modelBreakdown = costSupported && advertisedModels
    const startTime = parseIsoDateKey(raw.startDate)
    if (startTime === null) {
      throw new DashboardDataError('usageHeatmap.startDate must be a valid YYYY-MM-DD date')
    }
    const endTime = parseIsoDateKey(raw.endDate)
    if (endTime === null) {
      throw new DashboardDataError('usageHeatmap.endDate must be a valid YYYY-MM-DD date')
    }
    const gridEndTime = parseIsoDateKey(raw.gridEndDate)
    if (gridEndTime === null) {
      throw new DashboardDataError('usageHeatmap.gridEndDate must be a valid YYYY-MM-DD date')
    }
    if (isoWeekday(startTime) !== 0) {
      throw new DashboardDataError('usageHeatmap.startDate must be a Sunday')
    }
    if (gridEndTime - startTime !== (HEATMAP_DAYS - 1) * MILLISECONDS_PER_DAY) {
      throw new DashboardDataError('usageHeatmap grid must span ' + HEATMAP_DAYS + ' days')
    }
    if (endTime < startTime || endTime > gridEndTime) {
      throw new DashboardDataError('usageHeatmap.endDate must fall inside startDate..gridEndDate')
    }
    // The 52 preceding full weeks plus the endDate week put endDate in the
    // final grid week; anything earlier does not match the 53x7 contract.
    if (endTime < startTime + (HEATMAP_WEEKS - 1) * 7 * MILLISECONDS_PER_DAY) {
      throw new DashboardDataError('usageHeatmap.endDate must fall in the final grid week')
    }
    if (!Array.isArray(raw.days)) throw new DashboardDataError('usageHeatmap.days must be an array')
    const days = []
    const seen = new Set()
    let previousDate = null
    let previousAccountId = null
    // A day row either carries its complete bounded model list or omits it; a
    // single omission marks an intermediate gateway and disables model detail
    // for the whole payload instead of mixing complete and partial days.
    let everyRowHasModels = true
    const readModels = (entry, label, tokens, costCny) => {
      if (entry.models === undefined) {
        everyRowHasModels = false
        return null
      }
      if (!Array.isArray(entry.models)) {
        throw new DashboardDataError(label + ' models must be an array')
      }
      if (entry.models.length > HEATMAP_MODEL_LIMIT) {
        throw new DashboardDataError(label + ' models exceeds the ' + HEATMAP_MODEL_LIMIT + '-entry bound')
      }
      const models = []
      const seenModels = new Set()
      let previousCost = null
      let previousModel = null
      for (const modelEntry of entry.models) {
        assertRecord(modelEntry, label + ' model entry')
        if (typeof modelEntry.model !== 'string') {
          throw new DashboardDataError(label + ' model name must be a string')
        }
        const model = modelEntry.model.trim()
        if (model.length === 0 || model.length > HEATMAP_MODEL_NAME_MAX) {
          throw new DashboardDataError(label + ' model name must be 1-' + HEATMAP_MODEL_NAME_MAX + ' characters')
        }
        if (seenModels.has(model)) {
          throw new DashboardDataError(label + ' contains a duplicate model')
        }
        seenModels.add(model)
        const modelCost = assertNonnegative(modelEntry.costCny, label + ' model costCny')
        const modelUnpriced = assertTokens(modelEntry.unpricedRequests, label + ' model unpricedRequests')
        const modelTokens = assertTokens(modelEntry.tokens, label + ' model tokens')
        if (modelCost === 0 && modelUnpriced === 0) {
          throw new DashboardDataError(label + ' model entry must carry cost or unpriced requests')
        }
        // Gateway serialization is cost-desc/name-asc; rejecting a different
        // order keeps the payload deterministic instead of silently reordering.
        if (previousCost !== null
          && (modelCost > previousCost || (modelCost === previousCost && model < previousModel))) {
          throw new DashboardDataError(label + ' models must be sorted by costCny descending then model')
        }
        previousCost = modelCost
        previousModel = model
        models.push({ model, costCny: modelCost, unpricedRequests: modelUnpriced, tokens: modelTokens })
      }
      // Retained models may cover less than the row (records without a readable
      // model name, zero-priced records and the gateway's own twelve-model cap),
      // but they can never claim more money or tokens than the row recorded; the
      // client shows the remainder as "other".
      const listedCost = models.reduce((total, row) => total + row.costCny, 0)
      if (listedCost > costCny + 0.005) {
        throw new DashboardDataError(label + ' model costs must not exceed the row costCny')
      }
      const listedTokens = models.reduce((total, row) => total + row.tokens, 0)
      if (listedTokens > tokens) {
        throw new DashboardDataError(label + ' model tokens must not exceed the row tokens')
      }
      return models
    }
    for (const entry of raw.days) {
      assertRecord(entry, 'usageHeatmap.days entry')
      const dateTime = parseIsoDateKey(entry.date)
      if (dateTime === null) {
        throw new DashboardDataError('usageHeatmap entry date must be a valid YYYY-MM-DD date')
      }
      // Future rows are never allowed: endDate is the last day with data.
      if (dateTime < startTime || dateTime > endTime) {
        throw new DashboardDataError('usageHeatmap entry date must fall inside startDate..endDate')
      }
      let accountId
      try {
        accountId = assertAccountId(entry.accountId)
      } catch {
        throw new DashboardDataError('usageHeatmap entry accountId must be a lowercase slug')
      }
      if (!accountIds.has(accountId)) {
        throw new DashboardDataError('usageHeatmap entry accountId must exist in accounts')
      }
      const tokens = assertTokens(entry.tokens, 'usageHeatmap entry tokens')
      const requests = assertTokens(entry.requests, 'usageHeatmap entry requests')
      const date = entry.date
      if (previousDate !== null
        && (date < previousDate || (date === previousDate && accountId < previousAccountId))) {
        throw new DashboardDataError('usageHeatmap.days must be sorted by date then accountId')
      }
      const key = date + '\n' + accountId
      if (seen.has(key)) {
        throw new DashboardDataError('usageHeatmap contains a duplicate date/account row')
      }
      seen.add(key)
      previousDate = date
      previousAccountId = accountId
      const row = { date, accountId, tokens, requests }
      if (costSupported) {
        row.costCny = assertNonnegative(entry.costCny, 'usageHeatmap entry costCny')
        row.unpricedRequests = assertTokens(entry.unpricedRequests, 'usageHeatmap entry unpricedRequests')
        if (modelBreakdown) {
          const models = readModels(entry, 'usageHeatmap entry', tokens, row.costCny)
          if (models !== null) row.models = models
        }
      }
      days.push(row)
    }
    const modelDetail = modelBreakdown && everyRowHasModels
    // A payload that advertised the capability but missed it on some row is not
    // half-trusted: the whole payload drops the model arrays so neither the UI
    // nor a later consumer can read a partial breakdown.
    if (!modelDetail) {
      for (const row of days) {
        if (row.models !== undefined) delete row.models
      }
    }
    return {
      timeZone: HEATMAP_TIME_ZONE,
      startDate: raw.startDate,
      endDate: raw.endDate,
      gridEndDate: raw.gridEndDate,
      costSupported,
      // Only true when the payload advertised per-model detail AND every row
      // kept its model array; otherwise the tooltip omits the model list and the
      // client never fabricates zero per-model money or tokens.
      modelBreakdownSupported: modelDetail,
      days,
    }
  }

  // Month bands for the header. Each week belongs to the month that owns most of
  // its seven days, so labels switch on a natural boundary and consecutive weeks
  // of the same month become one segment with a start column and a span.
  function buildHeatmapMonths(cells) {
    const segments = []
    for (let week = 0; week < HEATMAP_WEEKS; week++) {
      const counts = new Map()
      for (let day = 0; day < 7; day++) {
        const cell = cells[week * 7 + day]
        const month = new Date(parseIsoDateKey(cell.date)).getUTCMonth() + 1
        counts.set(month, (counts.get(month) || 0) + 1)
      }
      let month = 1
      let best = -1
      for (const [candidate, count] of counts) {
        if (count > best) {
          best = count
          month = candidate
        }
      }
      const last = segments[segments.length - 1]
      if (last !== undefined && last.month === month && last.weekIndex + last.span === week) {
        last.span += 1
      } else {
        segments.push({ weekIndex: week, span: 1, month })
      }
    }
    return segments
  }

  // One day's tooltip model list: the models with the largest known spend (ties
// by name, same rule as the spending chart) get their own row, everything else
// is one neutral "other" row. "Other" is derived from the day totals minus the
// listed rows, so it also covers the gateway's own overflow (unreadable model
// names, more than twelve models in one account row) and any floating-point
// residual: listed rows plus "other" always add back up to the day's exact
// spend and token totals, and no cache-hit prompt token is counted twice.
  // Color for one heatmap model row: the brand override first, then the exact
  // slot the spending chart assigned to the same name (passed in by the UI, so
  // both charts always agree), and the deterministic name-based slot only for a
  // model that exists outside the 30-day spending payload.
  function heatmapModelColorSlot(model, colorSlots) {
    const override = spendingModelColorOverride(model)
    if (override !== null) return override
    if (colorSlots !== undefined && colorSlots !== null
      && typeof colorSlots.has === 'function' && colorSlots.has(model)) {
      return colorSlots.get(model)
    }
    return spendingModelColorIndex(model)
  }

  function attachHeatmapCellModels(cell, aggregate, colorSlots) {
    const models = aggregate === undefined || aggregate === null ? [] : aggregate.models
    const allRows = [...models]
      .map(([model, entry]) => ({
        model,
        costCny: entry.costCny,
        unpricedRequests: entry.unpricedRequests,
        tokens: entry.tokens,
      }))
      .sort((a, b) => (a.costCny === b.costCny
        ? (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
        : b.costCny - a.costCny))
    const rows = allRows.slice(0, HEATMAP_MODEL_TOP).map(row => ({
      ...row,
      colorIndex: heatmapModelColorSlot(row.model, colorSlots),
    }))
    const listedCost = rows.reduce((total, row) => total + row.costCny, 0)
    const listedUnpriced = rows.reduce((total, row) => total + row.unpricedRequests, 0)
    const listedTokens = rows.reduce((total, row) => total + row.tokens, 0)
    cell.models = rows
    cell.otherCostCny = Math.max(0, cell.costCny - listedCost)
    cell.otherUnpricedRequests = Math.max(0, cell.unpricedRequests - listedUnpriced)
    cell.otherTokens = Math.max(0, cell.tokens - listedTokens)
    cell.otherModelCount = allRows.length - rows.length
    return cell
  }

  // Pure 53x7 model for one selected account (or `all`): daily aggregation,
  // future cells, quarter levels and the annual totals of the completed range.
  // The annual totals only cover startDate..endDate; future cells keep the grid
  // shape but are never counted or colored. Costs are only meaningful when the
  // gateway advertised `costSupported`: the selected scope then sums the rows'
  // already-priced costCny/unpricedRequests, so an all-account view combines
  // every selected account while a single/archived scope never borrows another
  // account's money. An old gateway stays at zero costs with the flag false and
  // the UI omits the cost line instead of pretending ¥0.00. When the gateway
  // also advertises `modelBreakdownSupported`, each completed cell carries its
  // bounded `models` list plus the derived "other" remainder for the tooltip.
  function buildHeatmapModel(heatmap, accounts, selectedAccountId, colorSlots) {
    if (heatmap === undefined || heatmap === null) return null
    const startTime = parseIsoDateKey(heatmap.startDate)
    const endTime = parseIsoDateKey(heatmap.endDate)
    if (startTime === null || endTime === null) return null
    const accountList = Array.isArray(accounts)
      ? accounts.filter(account => isRecord(account) && typeof account.id === 'string')
      : []
    const requested = typeof selectedAccountId === 'string' && selectedAccountId !== 'all'
      ? selectedAccountId
      : 'all'
    // Any unknown selection falls back to the all-account total instead of
    // rendering an empty card.
    const selected = requested !== 'all' && accountList.some(account => account.id === requested)
      ? requested
      : 'all'
    const costSupported = heatmap.costSupported === true
    // Per-day per-model detail is a separate capability: without it the day
    // tooltip keeps today's exact shape (date/cost/tokens/requests) instead of
    // listing fabricated zero rows.
    const modelBreakdown = costSupported && heatmap.modelBreakdownSupported === true
    const totalsByDate = new Map()
    let totalTokens = 0
    let totalRequests = 0
    let totalCostCny = 0
    let totalUnpricedRequests = 0
    const entries = Array.isArray(heatmap.days) ? heatmap.days : []
    for (const entry of entries) {
      if (!isRecord(entry)) continue
      if (selected !== 'all' && entry.accountId !== selected) continue
      const time = parseIsoDateKey(entry.date)
      if (time === null || time < startTime || time > endTime) continue
      const tokens = isTokenCount(entry.tokens) ? entry.tokens : 0
      const requests = isTokenCount(entry.requests) ? entry.requests : 0
      const costCny = costSupported && isNonnegativeNumber(entry.costCny) ? entry.costCny : 0
      const unpricedRequests = costSupported && isTokenCount(entry.unpricedRequests)
        ? entry.unpricedRequests
        : 0
      totalTokens += tokens
      totalRequests += requests
      totalCostCny += costCny
      totalUnpricedRequests += unpricedRequests
      let aggregate = totalsByDate.get(entry.date)
      if (aggregate === undefined) {
        aggregate = { tokens, requests, costCny, unpricedRequests, models: new Map() }
        totalsByDate.set(entry.date, aggregate)
      } else {
        aggregate.tokens += tokens
        aggregate.requests += requests
        aggregate.costCny += costCny
        aggregate.unpricedRequests += unpricedRequests
      }
      if (!modelBreakdown || !Array.isArray(entry.models)) continue
      // The same model name from several accounts of one calendar day is one
      // tooltip row; the gateway's own twelve-model cap is per account row, so
      // the merged set is re-capped below.
      for (const row of entry.models) {
        if (!isRecord(row) || typeof row.model !== 'string') continue
        const modelCost = isNonnegativeNumber(row.costCny) ? row.costCny : 0
        const modelUnpriced = isTokenCount(row.unpricedRequests) ? row.unpricedRequests : 0
        const modelTokens = isTokenCount(row.tokens) ? row.tokens : 0
        const current = aggregate.models.get(row.model)
        if (current === undefined) {
          aggregate.models.set(row.model, {
            costCny: modelCost,
            unpricedRequests: modelUnpriced,
            tokens: modelTokens,
          })
        } else {
          current.costCny += modelCost
          current.unpricedRequests += modelUnpriced
          current.tokens += modelTokens
        }
      }
    }
    const cells = []
    let maxTokens = 0
    for (let index = 0; index < HEATMAP_DAYS; index++) {
      const time = startTime + index * MILLISECONDS_PER_DAY
      const date = formatIsoDateKey(time)
      const future = time > endTime
      const aggregate = future ? undefined : totalsByDate.get(date)
      const tokens = aggregate === undefined ? 0 : aggregate.tokens
      const requests = aggregate === undefined ? 0 : aggregate.requests
      const costCny = aggregate === undefined ? 0 : aggregate.costCny
      const unpricedRequests = aggregate === undefined ? 0 : aggregate.unpricedRequests
      if (!future && tokens > maxTokens) maxTokens = tokens
      const cell = {
        date,
        index,
        weekIndex: Math.floor(index / 7),
        weekday: index % 7,
        future,
        tokens,
        requests,
        costCny,
        unpricedRequests,
        level: 0,
      }
      if (modelBreakdown && !future) {
        attachHeatmapCellModels(cell, aggregate === undefined ? null : aggregate, colorSlots)
      }
      cells.push(cell)
    }
    for (const cell of cells) {
      cell.level = cell.future ? 0 : heatmapLevel(cell.tokens, maxTokens)
    }
    const weeks = []
    for (let week = 0; week < HEATMAP_WEEKS; week++) {
      weeks.push(cells.slice(week * 7, week * 7 + 7))
    }
    const gridEndTime = parseIsoDateKey(heatmap.gridEndDate)
    return {
      selectedAccountId: selected,
      startDate: formatIsoDateKey(startTime),
      endDate: formatIsoDateKey(endTime),
      gridEndDate: formatIsoDateKey(gridEndTime === null
        ? startTime + (HEATMAP_DAYS - 1) * MILLISECONDS_PER_DAY
        : gridEndTime),
      // Only true when the gateway sent priced cost fields; the tooltip uses
      // this flag to distinguish "old gateway, cost unknown" from a real ¥0.00.
      costSupported,
      // Only true when every day row also carried its bounded model list. The
      // tooltip then appends the per-model spending/tokens block; when false the
      // day detail keeps its exact old shape rather than fabricating zeros.
      modelBreakdownSupported: modelBreakdown,
      cells,
      weeks,
      monthSegments: buildHeatmapMonths(cells),
      weekdayRows: HEATMAP_WEEKDAY_KEYS.map((labelKey, weekday) => ({ weekday, labelKey })),
      totals: {
        tokens: totalTokens,
        requests: totalRequests,
        costCny: totalCostCny,
        unpricedRequests: totalUnpricedRequests,
        costKnown: totalUnpricedRequests === 0,
      },
      maxTokens,
      // Roving tab stop starts on the gateway's current day (endDate), which is
      // always a completed, non-future cell.
      focusDate: formatIsoDateKey(endTime),
    }
  }

  // Spending chart (docs/contracts/usage-spending-chart.md v1). The gateway
  // sends one 30-natural-day window plus today's hour buckets; the today/7d/30d
  // ranges are derived locally from that single payload, never refetched.
  const SPENDING_TIME_ZONE = 'Asia/Shanghai'
  const SPENDING_DAYS = 30
  const SPENDING_RANGES = Object.freeze(['today', '7d', '30d'])
  // The two bar metrics (usage-spending-chart contract v5 §5.4): bars scale by
  // the spending amount or by the very same bucket/model token totals the three
  // summary cards show. Both read one payload; there is no second aggregation.
  const SPENDING_METRICS = Object.freeze(['cost', 'tokens'])
  // Client-side stacked-model rules: per range/account scope, the five models
  // with the largest known spend get their own segment/legend entry and every
  // remaining model is merged into the neutral "other" segment. The gateway
  // caps each bucket at 12 distinct models, so this validator accepts a
  // slightly larger defensive bound and rejects anything bigger as malformed.
  const SPENDING_MODEL_TOP = 5
  const SPENDING_MODEL_LIMIT = 64
  const SPENDING_MODEL_NAME_MAX = 200
  // A fixed palette size keeps the deterministic model -> color mapping stable
  // across ranges, accounts and refreshes. The server caps a bucket at 12
  // distinct models, so twelve slots cover a full bucket without repeating a
  // color; the UI owns the actual tokens and always pairs a swatch with a name.
  const SPENDING_MODEL_COLOR_COUNT = 12
  // User-chosen brand overrides (contract §5.3): a model family stays
  // recognizable at a glance no matter where it ranks in the current scope.
  // `prefix` matches case-insensitively at the start of the model name; the
  // literal color replaces that model's palette slot. `border` marks a color
  // that would otherwise disappear into the dark theme, so its stacked segment
  // draws a 1px DSH border token inside itself.
  const MODEL_COLOR_OVERRIDES = Object.freeze([
    Object.freeze({ prefix: 'qwen4', color: '#a855f7', border: false }),
    Object.freeze({ prefix: 'kimi', color: '#6b7280', border: false }),
  ])

  // Literal override color for one model name, or null when the model keeps its
  // deterministic palette slot. Case-insensitive prefix match; first rule wins.
  function spendingModelColorOverride(model) {
    if (typeof model !== 'string' || model.length === 0) return null
    const name = model.toLowerCase()
    for (const override of MODEL_COLOR_OVERRIDES) {
      if (name.startsWith(override.prefix)) return override.color
    }
    return null
  }

  // Deterministic FNV-1a mapping used as the fallback color slot for a model
  // name that is not part of the current payload's assigned palette.
  // Same model name always maps to the same palette slot, regardless of its
  // rank in the current scope, so switching range/account never repaints a
  // model with a different color just because the ordering changed.
  function spendingModelColorIndex(model, paletteSize = SPENDING_MODEL_COLOR_COUNT) {
    if (typeof model !== 'string' || model.length === 0) return 0
    const count = Number.isSafeInteger(paletteSize) && paletteSize > 0
      ? paletteSize : SPENDING_MODEL_COLOR_COUNT
    let hash = 0x811c9dc5
    for (let index = 0; index < model.length; index++) {
      hash ^= model.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return hash % count
  }

  // Scope-independent palette assignment for one dashboard payload: every
  // distinct model name in the complete 30-day/hour payload is sorted by name
  // and receives one fixed palette slot. Sorting by name (never by spend rank)
  // means changing today/7d/30d or all/single account cannot repaint a model;
  // only a payload that introduces/removes model names can shift later slots.
  // The returned Map is bounded by the payload's model count (each bucket is
  // capped by the gateway), never by request count.
  function assignSpendingModelColors(models, paletteSize = SPENDING_MODEL_COLOR_COUNT) {
    const count = Number.isSafeInteger(paletteSize) && paletteSize > 0
      ? paletteSize : SPENDING_MODEL_COLOR_COUNT
    const source = Array.isArray(models)
      ? models
      : models !== null && models !== undefined && typeof models[Symbol.iterator] === 'function'
        ? [...models] : []
    const names = [...new Set(source)]
      .filter(model => typeof model === 'string' && model.length > 0)
      .sort()
    const colors = new Map()
    for (let index = 0; index < names.length; index++) {
      // An override replaces only the hit model's value. The hit still consumes
      // its own position in the sorted list, so every non-hit model keeps
      // exactly the palette slot it had before the override existed.
      colors.set(names[index], spendingModelColorOverride(names[index]) || index % count)
    }
    return colors
  }

  // Model color slots shared by the spending chart and the annual heatmap. The
  // same sorted payload model names + brand overrides are used by both, so a
  // model that appears in both charts always gets exactly the same color; a
  // model only present in the annual payload falls back to the deterministic
  // name-based slot. Scope-independent: changing range/account never repaints.
  function spendingModelColorSlots(spending) {
    const payloadModels = new Set()
    if (spending !== undefined && spending !== null && spending.modelBreakdownSupported === true) {
      for (const entry of spending.days || []) {
        if (!isRecord(entry) || !Array.isArray(entry.models)) continue
        for (const row of entry.models) {
          if (isRecord(row) && typeof row.model === 'string') payloadModels.add(row.model)
        }
      }
      for (const entry of spending.hours || []) {
        if (!isRecord(entry) || !Array.isArray(entry.models)) continue
        for (const row of entry.models) {
          if (isRecord(row) && typeof row.model === 'string') payloadModels.add(row.model)
        }
      }
    }
    return assignSpendingModelColors(payloadModels)
  }

  // Strict validation with the same old-gateway rule as the heatmap: an absent
  // field normalizes to null (status message in the chart card only); a present
  // but malformed field invalidates the whole dashboard instead of rendering
  // fabricated zero spending.
  function normalizeSpending(raw, accountIds) {
    if (raw === undefined) return null
    assertRecord(raw, 'usageSpending')
    if (raw.timeZone !== SPENDING_TIME_ZONE) {
      throw new DashboardDataError('usageSpending.timeZone must be ' + SPENDING_TIME_ZONE)
    }
    const endTime = parseIsoDateKey(raw.endDate)
    if (endTime === null) {
      throw new DashboardDataError('usageSpending.endDate must be a valid YYYY-MM-DD date')
    }
    const startTime = parseIsoDateKey(raw.startDate)
    if (startTime === null) {
      throw new DashboardDataError('usageSpending.startDate must be a valid YYYY-MM-DD date')
    }
    if (startTime !== endTime - (SPENDING_DAYS - 1) * MILLISECONDS_PER_DAY) {
      throw new DashboardDataError('usageSpending.startDate must be endDate minus ' + (SPENDING_DAYS - 1) + ' days')
    }
    if (!Number.isSafeInteger(raw.currentHour) || raw.currentHour < 0 || raw.currentHour > 23) {
      throw new DashboardDataError('usageSpending.currentHour must be an integer hour 0-23')
    }
    const advertisedBreakdown = raw.modelBreakdownSupported === undefined
      ? false
      : raw.modelBreakdownSupported
    if (typeof advertisedBreakdown !== 'boolean') {
      throw new DashboardDataError('usageSpending.modelBreakdownSupported must be a boolean')
    }
    const futureTruncated = raw.futureTruncated === undefined ? false : raw.futureTruncated
    if (typeof futureTruncated !== 'boolean') {
      throw new DashboardDataError('usageSpending.futureTruncated must be a boolean')
    }
    // Per-model spending detail is an additive capability: an advertising gateway
    // carries `tokens` on every retained model row (the model's total tokens only
    // — the per-model prompt/completion/cache split was dropped, so no second
    // token breakdown is accepted or rendered). As with the cost breakdown, an
    // absent flag means an older or intermediate gateway and every token field is
    // ignored, while a present but non-boolean flag is bad data. The client never
    // guesses token detail from a partial row, so a cost-only model list cannot
    // be mistaken for a complete per-model token total.
    const advertisedTokenBreakdown = raw.modelTokenBreakdownSupported === undefined
      ? false
      : raw.modelTokenBreakdownSupported
    if (typeof advertisedTokenBreakdown !== 'boolean') {
      throw new DashboardDataError('usageSpending.modelTokenBreakdownSupported must be a boolean')
    }
    const tokenBreakdown = advertisedBreakdown && advertisedTokenBreakdown
    // A row either carries the complete bounded model breakdown or omits it.
    // Omission is an older/intermediate gateway and downgrades the whole payload
    // to the monochrome mode with an honest disabled note; a present but
    // malformed array/object is bad data and fails the dashboard instead.
    let everyRowHasModels = true
    const readModels = (entry, label) => {
      if (entry.models === undefined) {
        everyRowHasModels = false
        return null
      }
      if (!advertisedBreakdown) {
        // A gateway that does not advertise the capability cannot be trusted
        // to provide usable per-model data; ignore the extra field entirely.
        everyRowHasModels = false
        return null
      }
      if (!Array.isArray(entry.models)) {
        throw new DashboardDataError(label + ' models must be an array')
      }
      if (entry.models.length > SPENDING_MODEL_LIMIT) {
        throw new DashboardDataError(label + ' models exceeds the ' + SPENDING_MODEL_LIMIT + '-entry bound')
      }
      const models = []
      const seen = new Set()
      let previousCost = null
      let previousModel = null
      for (const modelEntry of entry.models) {
        assertRecord(modelEntry, label + ' model entry')
        if (typeof modelEntry.model !== 'string') {
          throw new DashboardDataError(label + ' model name must be a string')
        }
        const model = modelEntry.model.trim()
        if (model.length === 0 || model.length > SPENDING_MODEL_NAME_MAX) {
          throw new DashboardDataError(label + ' model name must be 1-' + SPENDING_MODEL_NAME_MAX + ' characters')
        }
        if (seen.has(model)) {
          throw new DashboardDataError(label + ' contains a duplicate model')
        }
        seen.add(model)
        const costCny = assertNonnegative(modelEntry.costCny, label + ' model costCny')
        const unpricedRequests = assertTokens(modelEntry.unpricedRequests, label + ' model unpricedRequests')
        if (costCny === 0 && unpricedRequests === 0) {
          throw new DashboardDataError(label + ' model entry must carry cost or unpriced requests')
        }
        // Gateway serialization is cost-desc/name-asc; rejecting a different
        // order keeps the payload deterministic instead of silently reordering.
        if (previousCost !== null
          && (costCny > previousCost || (costCny === previousCost && model < previousModel))) {
          throw new DashboardDataError(label + ' models must be sorted by costCny descending then model')
        }
        previousCost = costCny
        previousModel = model
        const row = { model, costCny, unpricedRequests }
        if (tokenBreakdown) {
          // Only the total matters: cache-hit prompt tokens are already inside
          // the record total, and the UI never shows a per-model split again.
          row.tokens = assertTokens(modelEntry.tokens, label + ' model tokens')
        }
        models.push(row)
      }
      return models
    }
    const readOverflow = (entry, label) => {
      if (entry.modelOverflow === undefined) return { costCny: 0, unpricedRequests: 0, records: 0 }
      assertRecord(entry.modelOverflow, label + ' modelOverflow')
      return {
        costCny: assertNonnegative(entry.modelOverflow.costCny, label + ' modelOverflow.costCny'),
        unpricedRequests: assertTokens(entry.modelOverflow.unpricedRequests, label + ' modelOverflow.unpricedRequests'),
        records: assertTokens(entry.modelOverflow.records, label + ' modelOverflow.records'),
      }
    }
    const readBucket = (entry, label) => {
      assertRecord(entry, label)
      let accountId
      try {
        accountId = assertAccountId(entry.accountId)
      } catch {
        throw new DashboardDataError(label + ' accountId must be a lowercase slug')
      }
      if (!accountIds.has(accountId)) {
        throw new DashboardDataError(label + ' accountId must exist in accounts')
      }
      const bucket = {
        accountId,
        tokens: assertTokens(entry.tokens, label + ' tokens'),
        requests: assertTokens(entry.requests, label + ' requests'),
        costCny: assertNonnegative(entry.costCny, label + ' costCny'),
        unpricedRequests: assertTokens(entry.unpricedRequests, label + ' unpricedRequests'),
      }
      const models = readModels(entry, label)
      if (models !== null) {
        bucket.models = models
        const overflow = readOverflow(entry, label)
        bucket.modelOverflow = overflow
        // Per-model known cost can be lower than the bucket total (residual is
        // shown as "other") but it must never exceed it; otherwise the stacked
        // segments would not fit the same y-axis as the monochrome bar.
        const modelCost = models.reduce((total, row) => total + row.costCny, 0) + overflow.costCny
        if (modelCost > bucket.costCny + 0.005) {
          throw new DashboardDataError(label + ' model costs must not exceed the bucket costCny')
        }
        if (tokenBreakdown) {
          // Retained model rows may cover less than the bucket (records without a
          // readable model name and zero-cost priced records are not retained),
          // but they can never claim more tokens than the bucket recorded; the
          // remainder is shown under "other" by subtracting the top models from
          // the bucket total.
          const modelTokens = models.reduce((total, row) => total + row.tokens, 0)
          if (modelTokens > bucket.tokens) {
            throw new DashboardDataError(label + ' model tokens must not exceed the bucket tokens')
          }
        }
      }
      return bucket
    }
    if (!Array.isArray(raw.days)) throw new DashboardDataError('usageSpending.days must be an array')
    const days = []
    const seenDays = new Set()
    let previousDate = null
    let previousDateAccount = null
    for (const entry of raw.days) {
      const bucket = readBucket(entry, 'usageSpending.days entry')
      const dateTime = parseIsoDateKey(entry.date)
      if (dateTime === null) {
        throw new DashboardDataError('usageSpending.days entry date must be a valid YYYY-MM-DD date')
      }
      if (dateTime < startTime || dateTime > endTime) {
        throw new DashboardDataError('usageSpending.days entry date must fall inside startDate..endDate')
      }
      if (previousDate !== null
        && (entry.date < previousDate || (entry.date === previousDate && bucket.accountId < previousDateAccount))) {
        throw new DashboardDataError('usageSpending.days must be sorted by date then accountId')
      }
      const key = entry.date + '\n' + bucket.accountId
      if (seenDays.has(key)) throw new DashboardDataError('usageSpending contains a duplicate date/account row')
      seenDays.add(key)
      previousDate = entry.date
      previousDateAccount = bucket.accountId
      days.push({ date: entry.date, ...bucket })
    }
    if (!Array.isArray(raw.hours)) throw new DashboardDataError('usageSpending.hours must be an array')
    const hours = []
    const seenHours = new Set()
    let previousHour = null
    let previousHourAccount = null
    for (const entry of raw.hours) {
      const bucket = readBucket(entry, 'usageSpending.hours entry')
      if (entry.date !== raw.endDate) {
        throw new DashboardDataError('usageSpending.hours entry date must equal endDate')
      }
      if (!Number.isSafeInteger(entry.hour) || entry.hour < 0 || entry.hour > 23) {
        throw new DashboardDataError('usageSpending.hours entry hour must be an integer 0-23')
      }
      if (previousHour !== null
        && (entry.hour < previousHour || (entry.hour === previousHour && bucket.accountId < previousHourAccount))) {
        throw new DashboardDataError('usageSpending.hours must be sorted by hour then accountId')
      }
      const key = entry.hour + '\n' + bucket.accountId
      if (seenHours.has(key)) throw new DashboardDataError('usageSpending contains a duplicate hour/account row')
      seenHours.add(key)
      previousHour = entry.hour
      previousHourAccount = bucket.accountId
      hours.push({ date: raw.endDate, hour: entry.hour, ...bucket })
    }
    return {
      timeZone: SPENDING_TIME_ZONE,
      startDate: raw.startDate,
      endDate: raw.endDate,
      currentHour: raw.currentHour,
      modelBreakdownSupported: advertisedBreakdown && everyRowHasModels,
      // Only true when the payload advertised token detail AND every row kept its
      // model array with token fields; otherwise the UI omits token detail
      // instead of rendering zeros.
      modelTokenBreakdownSupported: tokenBreakdown && everyRowHasModels,
      futureTruncated,
      days,
      hours,
    }
  }

  // Pure bucket model for one range + account scope. Today renders 24 hour
  // buckets (hours after currentHour are future: no bar, no zero, no totals);
  // 7d/30d render natural-day buckets where missing past days are honest zeros.
  // Totals and the bar-height maximum only ever cover non-future buckets.
  function buildSpendingModel(spending, accounts, range, selectedAccountId) {
    if (spending === undefined || spending === null) return null
    const endTime = parseIsoDateKey(spending.endDate)
    if (endTime === null) return null
    const accountList = Array.isArray(accounts)
      ? accounts.filter(account => isRecord(account) && typeof account.id === 'string')
      : []
    const requested = typeof selectedAccountId === 'string' && selectedAccountId !== 'all'
      ? selectedAccountId
      : 'all'
    const selected = requested !== 'all' && accountList.some(account => account.id === requested)
      ? requested
      : 'all'
    const resolvedRange = SPENDING_RANGES.includes(range) ? range : 'today'
    const modelBreakdown = spending.modelBreakdownSupported === true
    // Token detail is a separate capability: a payload can expose per-model
    // spend without token fields (intermediate gateway). In that case the model
    // rows keep their cost-only shape and the UI shows a short honest note rather
    // than fabricated zero token counts.
    const tokenBreakdown = modelBreakdown && spending.modelTokenBreakdownSupported === true
    // Color slots are assigned across the complete payload, not the current
    // range/account selection: a model cannot change color when the user
    // switches scope just because its rank changed. Shared with the annual
    // heatmap so both charts paint the same model family the same color.
    const modelColors = spendingModelColorSlots(spending)
    const matches = entry => selected === 'all' || entry.accountId === selected
    const addModel = (models, row) => {
      const current = models.get(row.model) || { costCny: 0, unpricedRequests: 0, tokens: 0 }
      current.costCny += row.costCny
      current.unpricedRequests += row.unpricedRequests
      if (tokenBreakdown) current.tokens += row.tokens
      models.set(row.model, current)
    }
    const emptyModelOverflow = () => ({ costCny: 0, unpricedRequests: 0, records: 0 })
    const addInto = (aggregate, entry) => {
      aggregate.tokens += entry.tokens
      aggregate.requests += entry.requests
      aggregate.costCny += entry.costCny
      aggregate.unpricedRequests += entry.unpricedRequests
      if (modelBreakdown) {
        for (const row of entry.models || []) {
          addModel(aggregate.models, row)
        }
        aggregate.modelOverflow.costCny += entry.modelOverflow.costCny
        aggregate.modelOverflow.unpricedRequests += entry.modelOverflow.unpricedRequests
        aggregate.modelOverflow.records += entry.modelOverflow.records
      }
      return aggregate
    }
    const emptyAggregate = () => ({
      tokens: 0,
      requests: 0,
      costCny: 0,
      unpricedRequests: 0,
      models: new Map(),
      modelOverflow: emptyModelOverflow(),
    })
    const modelRowsOf = models => [...models]
      .map(([model, entry]) => {
        const row = { model, costCny: entry.costCny, unpricedRequests: entry.unpricedRequests }
        if (tokenBreakdown) row.tokens = entry.tokens
        return row
      })
      .sort((a, b) => (a.costCny === b.costCny
        ? (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
        : b.costCny - a.costCny))
    const attachModels = (bucket, values) => {
      if (!modelBreakdown) return bucket
      bucket.models = modelRowsOf(values.models)
      bucket.modelOverflow = { ...values.modelOverflow }
      return bucket
    }
    const buckets = []
    if (resolvedRange === 'today') {
      const byHour = new Map()
      for (const entry of spending.hours) {
        if (!matches(entry)) continue
        byHour.set(entry.hour, addInto(byHour.get(entry.hour) || emptyAggregate(), entry))
      }
      for (let hour = 0; hour < 24; hour++) {
        const future = hour > spending.currentHour
        const aggregate = future ? undefined : byHour.get(hour)
        const values = aggregate === undefined ? emptyAggregate() : aggregate
        const bucket = {
          key: 'hour-' + hour,
          hour,
          date: spending.endDate,
          label: String(hour).padStart(2, '0') + ':00',
          tokens: values.tokens,
          requests: values.requests,
          costCny: values.costCny,
          unpricedRequests: values.unpricedRequests,
          future,
        }
        buckets.push(attachModels(bucket, values))
      }
    } else {
      const dayCount = resolvedRange === '7d' ? 7 : SPENDING_DAYS
      const startTime = endTime - (dayCount - 1) * MILLISECONDS_PER_DAY
      const byDate = new Map()
      for (const entry of spending.days) {
        if (!matches(entry)) continue
        const time = parseIsoDateKey(entry.date)
        if (time === null || time < startTime || time > endTime) continue
        byDate.set(entry.date, addInto(byDate.get(entry.date) || emptyAggregate(), entry))
      }
      for (let index = 0; index < dayCount; index++) {
        const date = formatIsoDateKey(startTime + index * MILLISECONDS_PER_DAY)
        const values = byDate.get(date) || emptyAggregate()
        const bucket = {
          key: date,
          hour: null,
          date,
          label: date.slice(5),
          tokens: values.tokens,
          requests: values.requests,
          costCny: values.costCny,
          unpricedRequests: values.unpricedRequests,
          future: false,
        }
        buckets.push(attachModels(bucket, values))
      }
    }
    let costCny = 0
    let tokens = 0
    let requests = 0
    let unpricedRequests = 0
    let maxCostCny = 0
    let maxTokens = 0
    const modelTotals = new Map()
    const overflowTotals = emptyModelOverflow()
    for (const bucket of buckets) {
      if (bucket.future) continue
      costCny += bucket.costCny
      tokens += bucket.tokens
      requests += bucket.requests
      unpricedRequests += bucket.unpricedRequests
      if (bucket.costCny > maxCostCny) maxCostCny = bucket.costCny
      // Symmetric with maxCostCny: the token-mode bar height divides by this,
      // and every bucket is zero-height when no bucket has any tokens. Future
      // buckets never contribute (they are not painted and never counted).
      if (bucket.tokens > maxTokens) maxTokens = bucket.tokens
      if (modelBreakdown) {
        for (const row of bucket.models) {
          addModel(modelTotals, row)
        }
        overflowTotals.costCny += bucket.modelOverflow.costCny
        overflowTotals.unpricedRequests += bucket.modelOverflow.unpricedRequests
        overflowTotals.records += bucket.modelOverflow.records
      }
    }
    // Rank by the known spend inside the selected range + account scope. Ties fall
    // back to the model name so the top-five order is deterministic; colors are
    // additionally scope-independent, assigned over the whole payload above.
    // A brand override yields its literal color here; every other model keeps
    // its payload palette slot (hash only for a payload the palette missed).
    const colorSlotOf = model => {
      const override = spendingModelColorOverride(model)
      if (override !== null) return override
      return modelColors.has(model)
        ? modelColors.get(model)
        : spendingModelColorIndex(model)
    }
    const allModels = [...modelTotals]
      .map(([model, entry]) => {
        const row = { model, costCny: entry.costCny, unpricedRequests: entry.unpricedRequests }
        if (tokenBreakdown) row.tokens = entry.tokens
        return row
      })
      .sort((a, b) => (a.costCny === b.costCny
        ? (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
        : b.costCny - a.costCny))
    const topModels = allModels.slice(0, SPENDING_MODEL_TOP).map(row => ({
      ...row,
      colorIndex: colorSlotOf(row.model),
    }))
    const topSet = new Set(topModels.map(row => row.model))
    for (const bucket of buckets) {
      if (!modelBreakdown || bucket.future) continue
      let topCost = 0
      let topUnpriced = 0
      let topTokens = 0
      for (const row of bucket.models) {
        if (!topSet.has(row.model)) continue
        topCost += row.costCny
        topUnpriced += row.unpricedRequests
        if (tokenBreakdown) topTokens += row.tokens
      }
      const bucketOtherCost = Math.max(0, bucket.costCny - topCost)
      const bucketOtherUnpriced = Math.max(0, bucket.unpricedRequests - topUnpriced)
      bucket.otherCostCny = bucketOtherCost
      bucket.otherUnpricedRequests = bucketOtherUnpriced
      // Mirror the cost remainder for tokens: everything not represented by a
      // named top-five segment (other retained models, gateway overflow, records
      // without a readable model identity and any residual) is "other". Top
      // tokens are a subset of the bucket total, so the subtraction is never
      // negative in a valid payload.
      bucket.otherTokens = tokenBreakdown ? Math.max(0, bucket.tokens - topTokens) : 0
      bucket.otherModelCount = bucket.models.filter(row => !topSet.has(row.model)).length
      bucket.overflowRecords = bucket.modelOverflow.records
    }
    const topCostCny = topModels.reduce((sum, row) => sum + row.costCny, 0)
    const topUnpriced = topModels.reduce((sum, row) => sum + row.unpricedRequests, 0)
    const topTokens = tokenBreakdown ? topModels.reduce((sum, row) => sum + row.tokens, 0) : 0
    const other = modelBreakdown
      ? {
        costCny: Math.max(0, costCny - topCostCny),
        unpricedRequests: Math.max(0, unpricedRequests - topUnpriced),
        tokens: tokenBreakdown ? Math.max(0, tokens - topTokens) : 0,
        modelCount: allModels.length - topModels.length,
        overflowRecords: overflowTotals.records,
        hasAny: false,
      }
      : {
        costCny: 0,
        unpricedRequests: 0,
        tokens: 0,
        modelCount: 0,
        overflowRecords: 0,
        hasAny: false,
      }
    other.hasAny = other.costCny > 0 || other.unpricedRequests > 0
      || other.tokens > 0 || other.modelCount > 0 || other.overflowRecords > 0
    return {
      selectedAccountId: selected,
      range: resolvedRange,
      endDate: spending.endDate,
      currentHour: spending.currentHour,
      modelBreakdownSupported: modelBreakdown,
      modelTokenBreakdownSupported: tokenBreakdown,
      futureTruncated: spending.futureTruncated === true,
      buckets,
      topModels,
      other,
      maxCostCny,
      maxTokens,
      // Roving tab stop: the current hour for today, the latest day otherwise.
      focusIndex: resolvedRange === 'today' ? Math.min(Math.max(spending.currentHour, 0), 23) : buckets.length - 1,
      totals: { costCny, tokens, requests, unpricedRequests, costKnown: unpricedRequests === 0 },
    }
  }

  /**
   * Optional `retiredAccounts` (contract account-management §3.1): cumulative
   * spend/tokens of accounts the user deleted. They are deliberately NOT
   * normalized into `accounts` — they have no queue, status, balance or usage
   * rows any more — and they are never selectable in either chart. Absent field
   * means "no deleted accounts", so an older gateway keeps working unchanged.
   */
  function normalizeRetiredAccounts(raw, accountIds) {
    if (raw === undefined) return []
    if (!Array.isArray(raw)) throw new DashboardDataError('retiredAccounts must be an array')
    const retired = []
    const seen = new Set()
    for (const entry of raw) {
      assertRecord(entry, 'retiredAccounts entry')
      let id
      try {
        id = assertAccountId(entry.id)
      } catch {
        throw new DashboardDataError('retiredAccounts id must be a lowercase slug')
      }
      if (seen.has(id)) throw new DashboardDataError('duplicate retired account ' + id)
      // A deleted account must never shadow a live one; that would double count.
      if (accountIds !== undefined && accountIds !== null && accountIds.has(id)) {
        throw new DashboardDataError('retiredAccounts entry ' + id + ' is also a live account')
      }
      seen.add(id)
      let name = id
      if (entry.name !== undefined) {
        if (typeof entry.name !== 'string' || entry.name.length > MAX_ACCOUNT_NAME_LENGTH) {
          throw new DashboardDataError('retiredAccounts name must be a short string')
        }
        const trimmed = entry.name.trim()
        if (CONTROL_CHARACTERS.test(trimmed)) {
          throw new DashboardDataError('retiredAccounts name must not contain control characters')
        }
        name = trimmed === '' ? id : trimmed
      }
      const totalCostCny = entry.totalCostCny === null || entry.totalCostCny === undefined
        ? null
        : assertNonnegative(entry.totalCostCny, 'retiredAccounts totalCostCny')
      const totalTokens = assertTokens(entry.totalTokens, 'retiredAccounts totalTokens')
      retired.push({ id, name, totalCostCny, totalTokens })
    }
    return retired
  }

  function normalizeDashboard(payload, calibrations) {
    assertRecord(payload, 'dashboard')
    if (!isIsoTimestamp(payload.asOf)) throw new DashboardDataError('asOf must be a valid timestamp')
    if (!Array.isArray(payload.accounts)) throw new DashboardDataError('accounts must be an array')
    const prices = normalizePrices(payload.modelPrices)
    const records = calibrations === undefined || calibrations === null ? {} : calibrations
    const definitionsById = new Map(ACCOUNT_DEFINITIONS.map(definition => [definition.id, definition]))
    const accounts = []
    const byId = new Map()
    let hasExplicitActive = false
    let hasExplicitPreferred = false
    for (const raw of payload.accounts) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '') {
        throw new DashboardDataError('every account needs an id')
      }
      if (byId.has(raw.id)) throw new DashboardDataError('duplicate account ' + raw.id)
      if (raw.active !== undefined) hasExplicitActive = true
      if (raw.preferred !== undefined) hasExplicitPreferred = true
      byId.set(raw.id, raw)
      accounts.push(normalizeAccount(raw, prices, records[raw.id], definitionsById.get(raw.id)))
    }
    const routable = accounts.filter(isRoutableAccount)
    // Old gateways predate `active`/`preferred`; derive the same queue-position
    // labels locally: the first selectable account is active and the second is
    // preferred. A gateway that sends a field stays authoritative for it,
    // including "no selectable account".
    if (!hasExplicitActive && routable.length > 0) routable[0].active = true
    if (!hasExplicitPreferred) {
      const head = hasExplicitActive ? accounts.find(account => account.active) : routable[0]
      const candidate = routable.find(account => account !== head)
      if (candidate !== undefined) candidate.preferred = true
    }
    if (accounts.filter(account => account.active).length > 1) {
      throw new DashboardDataError('only one account may be active')
    }
    if (accounts.filter(account => account.preferred).length > 1) {
      throw new DashboardDataError('only one account may be preferred')
    }
    // The optional annual heatmap is validated against the normalized account
    // ids plus the deleted (retired) ids so it can reference historical rows
    // without ever referencing an account this page does not know at all.
    const accountIdSet = new Set(accounts.map(account => account.id))
    const retiredAccounts = normalizeRetiredAccounts(payload.retiredAccounts, accountIdSet)
    for (const retired of retiredAccounts) accountIdSet.add(retired.id)
    const heatmap = normalizeHeatmap(payload.usageHeatmap, accountIdSet)
    // The spending chart validates against the same id set so a deleted
    // account's historical buckets survive without becoming selectable.
    const spending = normalizeSpending(payload.usageSpending, accountIdSet)
    // The optional persisted view state (contract v1.1). An older gateway omits
    // the field entirely (`null` = unsupported, the page keeps its defaults and
    // never writes); a present but unusable document answers `view: null` so the
    // page still starts from defaults and the next user change repairs the file.
    // `includesSpendingMetric` is the write capability: an older gateway echoes
    // only the four legacy keys, and this plugin then keeps its metric write out
    // of the body instead of having the whole document rejected.
    const parsedViewPreferences = payload.viewPreferences === undefined
      ? null
      : parseViewPreferencesDocument(payload.viewPreferences)
    const viewPreferences = payload.viewPreferences === undefined
      ? null
      : {
        supported: true,
        view: parsedViewPreferences === null ? null : parsedViewPreferences.view,
        includesSpendingMetric: parsedViewPreferences !== null
          && parsedViewPreferences.includesSpendingMetric,
      }
    return {
      asOf: new Date(payload.asOf).toISOString(),
      // Gateway array order is the persisted priority order. It is never
      // filtered down to the three legacy ids.
      accounts,
      // Deleted accounts: totals only, never queue members and never selectable.
      retiredAccounts,
      heatmap,
      spending,
      viewPreferences,
    }
  }

  // ---- two-partition model (contract §1/§4.3/§4.8/§6) ----------------------
  // The gateway exposes exactly one derived `enabled` flag per account, so the
  // client can partition without guessing: the usable queue is
  // `enabled && !archived`, the archived view holds everything else (disabled or
  // exhausted rows, which share one order). Unknown placeholders carry no
  // `enabled` flag at all while the gateway is unreachable; they keep their queue
  // slot instead of being misfiled as parked rows.
  function isUsableAccount(account) {
    if (!isRecord(account)) return false
    return account.archived !== true && account.enabled !== false
  }

  function isParkedAccount(account) {
    return !isUsableAccount(account)
  }

  // Split a dashboard account array into the two views. Array order is preserved
  // inside each partition (usable queue order first, then parked order).
  function partitionAccounts(accounts) {
    const list = Array.isArray(accounts) ? accounts : []
    const usable = []
    const parked = []
    for (const account of list) {
      if (isUsableAccount(account)) usable.push(account)
      else parked.push(account)
    }
    return { usable, parked }
  }

  // Main page and top summary only cover the usable queue; disabled and
  // exhausted accounts are excluded here and shown on the archived view.
  function summarize(accounts) {
    const visible = Array.isArray(accounts) ? accounts.filter(isUsableAccount) : []
    const sum = field => visible.every(account => typeof account[field] === 'number')
      ? visible.reduce((total, account) => total + account[field], 0)
      : null
    return {
      availableCount: visible.every(account => account.status !== 'unknown')
        ? visible.filter(account => account.status === 'available').length
        : null,
      concurrency: sum('concurrency'),
      todayTokens: sum('todayTokens'),
      totalTokens: sum('totalTokens'),
      estimatedBalanceCny: sum('estimatedBalanceCny'),
    }
  }

  // Global top cards. Balance and the available/total account count keep the
  // existing non-archived summarize() semantics unchanged; cumulative spend
  // and cumulative tokens cover every account including archived history and
  // deleted accounts (that money was really spent). Any account - live,
  // archived or deleted - with an unknown price makes the spend total null so a
  // partial sum is never presented as complete.
  function summarizeGlobal(accounts, retiredAccounts) {
    const base = summarize(accounts)
    const list = Array.isArray(accounts) ? accounts : []
    const retired = Array.isArray(retiredAccounts) ? retiredAccounts : []
    const costKnown = list.every(account => typeof account.totalCostCny === 'number')
      && retired.every(account => typeof account.totalCostCny === 'number')
    const tokensKnown = list.every(account => typeof account.totalTokens === 'number')
      && retired.every(account => typeof account.totalTokens === 'number')
    return {
      availableCount: base.availableCount,
      accountCount: list.filter(isUsableAccount).length,
      estimatedBalanceCny: base.estimatedBalanceCny,
      totalCostCny: costKnown
        ? list.reduce((total, account) => total + account.totalCostCny, 0)
          + retired.reduce((total, account) => total + account.totalCostCny, 0)
        : null,
      totalTokens: tokensKnown
        ? list.reduce((total, account) => total + account.totalTokens, 0)
          + retired.reduce((total, account) => total + account.totalTokens, 0)
        : null,
    }
  }

  // Usable-queue ids, exactly the set `PUT /api/admin/accounts/order` accepts.
  function activeAccountIds(accounts) {
    return (Array.isArray(accounts) ? accounts.filter(isUsableAccount) : []).map(account => account.id)
  }

  function sameIds(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => value === right[index])
  }

  // Reordering keeps the parked partition untouched and in its relative order
  // (contract §4.3).
  function applyActiveOrder(accounts, ids) {
    const byId = new Map(accounts.map(account => [account.id, account]))
    const ordered = ids.map(id => byId.get(id))
      .filter(account => account !== undefined && isUsableAccount(account))
    const orderedIds = new Set(ordered.map(account => account.id))
    const rest = accounts.filter(account => isUsableAccount(account) && !orderedIds.has(account.id))
    const parked = accounts.filter(isParkedAccount)
    return [...ordered, ...rest, ...parked]
  }

  // Archived-view reordering rewrites only the parked partition (disabled and
  // exhausted rows share it); the usable prefix keeps its order and its
  // queue-position markers (contract §4.8).
  function applyArchivedOrder(accounts, ids) {
    const byId = new Map(accounts.map(account => [account.id, account]))
    const ordered = ids.map(id => byId.get(id))
      .filter(account => account !== undefined && isParkedAccount(account))
    const orderedIds = new Set(ordered.map(account => account.id))
    const usable = accounts.filter(isUsableAccount)
    const rest = accounts.filter(account => isParkedAccount(account) && !orderedIds.has(account.id))
    return [...usable, ...ordered, ...rest]
  }

  // Shared local eligibility rule: an account the gateway could select right
  // now. Reused by the old-gateway marker fallback and the optimistic reorder
  // update instead of duplicating the condition.
  function isRoutableAccount(account) {
    return account.archived !== true && account.enabled === true && account.status === 'available'
  }

  // Recompute the pure queue-position markers after a local reorder: the first
  // selectable account is active (使用中) and the second is preferred (优先).
  // This only bridges the gap until the next dashboard read, which stays
  // authoritative; archived or otherwise ineligible accounts lose both markers.
  function applyQueueMarkers(accounts) {
    const selectable = accounts.filter(isRoutableAccount)
    const activeId = selectable.length > 0 ? selectable[0].id : null
    const preferredId = selectable.length > 1 ? selectable[1].id : null
    return accounts.map(account => ({
      ...account,
      active: account.id === activeId,
      preferred: account.id === preferredId,
    }))
  }

  // Keyboard/touch fallback for drag reordering: move one slot in `ids`.
  function moveAccountBy(ids, id, offset) {
    if (!Array.isArray(ids) || !Number.isSafeInteger(offset) || offset === 0) return null
    const index = ids.indexOf(id)
    const target = index + offset
    if (index < 0 || target < 0 || target >= ids.length) return null
    const next = ids.slice()
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    return next
  }

  // Drop reordering: insert the dragged id before/after the drop target.
  function reorderAccounts(ids, draggedId, targetId, place) {
    if (!Array.isArray(ids)) return null
    const from = ids.indexOf(draggedId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0 || draggedId === targetId) return null
    const next = ids.slice()
    next.splice(from, 1)
    const target = next.indexOf(targetId)
    next.splice(place === 'after' ? target + 1 : target, 0, draggedId)
    return next
  }

  return Object.freeze({
    ADMIN_BASE,
    ADMIN_HEADERS,
    DEFAULT_INITIAL_COUPON_CNY,
    ENDPOINT,
    HEATMAP_DAYS,
    HEATMAP_MODEL_LIMIT,
    HEATMAP_MODEL_NAME_MAX,
    HEATMAP_MODEL_TOP,
    HEATMAP_TIME_ZONE,
    HEATMAP_WEEKS,
    SPENDING_DAYS,
    SPENDING_METRICS,
    SPENDING_RANGES,
    SPENDING_TIME_ZONE,
    SPENDING_MODEL_COLOR_COUNT,
    SPENDING_MODEL_LIMIT,
    SPENDING_MODEL_NAME_MAX,
    SPENDING_MODEL_TOP,
    MAX_ACCOUNT_KEY_LENGTH,
    MAX_ACCOUNT_NAME_LENGTH,
    MODEL_COLOR_OVERRIDES,
    PACKAGE_NAME,
    STORAGE_KEY,
    VIEW_PREFERENCES_PATH,
    VIEW_PREFERENCES_VERSION,
    ACCOUNT_DEFINITIONS,
    DashboardDataError,
    activeAccountIds,
    addIsoDays,
    applyActiveOrder,
    applyArchivedOrder,
    applyQueueMarkers,
    assignSpendingModelColors,
    buildCreateAccountRequest,
    buildArchiveAccountRequest,
    buildDeleteAccountRequest,
    buildDashboardUrl,
    buildEditAccountRequest,
    buildHeatmapModel,
    buildArchivedOrderRequest,
    buildOrderRequest,
    buildRestoreAccountRequest,
    buildSpendingModel,
    buildToggleAccountRequest,
    buildViewPreferencesRequest,
    createCalibration,
    createUnknownAccounts,
    defaultViewPreferences,
    heatmapLevel,
    isCalibrationBalance,
    isParkedAccount,
    isRoutableAccount,
    isUsableAccount,
    moveAccountBy,
    normalizeAccountKey,
    normalizeAccountName,
    normalizeCalibrations,
    normalizeDashboard,
    normalizeSpending,
    normalizeViewPreferencesView,
    parseCalibrations,
    parseIsoDateKey,
    parseViewPreferencesDocument,
    partitionAccounts,
    reorderAccounts,
    sameIds,
    serializeCalibrations,
    spendingModelColorIndex,
    spendingModelColorSlots,
    spendingModelColorOverride,
    summarize,
    summarizeGlobal,
    toLocalInputValue,
    viewPreferencesKey,
  })
}