window.__ModuleLoader__.load({
  id: '@dsh-local/view-9159115b-fb67-434d-b0b2-24e3a9731747',
  factory(require) {
    const React = require('react')
    /*__KEYPOOL_CORE__*/
    const core = createKeypoolCore()
    const h = React.createElement
    const NS = 'qianwenKeypool'
    const PANEL_ID = '@dsh-local/view-9159115b-fb67-434d-b0b2-24e3a9731747:dashboard'
    const REQUEST_TIMEOUT_MS = 5000
    // A preference write is a tiny loopback PUT; it gets the same 5s budget as a
    // dashboard read and is aborted past it so the serialized write queue can
    // never be pinned by a hung gateway.
    const VIEW_PREFERENCES_TIMEOUT_MS = 5000
    // Fixed-size context menu: the position is clamped against these numbers
    // before the DOM exists, so the menu can never leave the viewport.
    const MENU_WIDTH = 200
    const MENU_ITEM_HEIGHT = 32
    const MENU_PADDING = 12
    const MENU_EDGE_GAP = 8
    // Operation feedback is a non-blocking in-plugin toast: it stays fully
    // visible for 2000ms, then fades for 240ms before it is removed.
    const TOAST_VISIBLE_MS = 2000
    const TOAST_FADE_MS = 240
    // The day tooltip's CSS box is fixed at 200x71 border-box: 3 lines x 18px
    // line-height + 16px vertical padding + 1px border. Clamping against that
    // exact size keeps the fixed-position tooltip inside the viewport even when
    // the pointer sits on the last row/column. The future-day variant is 53px
    // tall and uses its own exact height for clamping. When the gateway
    // supports daily cost, the tooltip grows one line (89px) and, if the day
    // contains unpriced usage, one more note line (107px); each variant is
    // clamped with its real size.
    const HEATMAP_TIP_WIDTH = 200
    const HEATMAP_TIP_HEIGHT = 71
    const HEATMAP_TIP_FUTURE_HEIGHT = 53
    const HEATMAP_TIP_COST_HEIGHT = 89
    const HEATMAP_TIP_COST_UNPRICED_HEIGHT = 107
    const HEATMAP_TIP_OFFSET = 14
    const HEATMAP_TIP_EDGE = 8
    const HEATMAP_TIP_FOCUS_GAP = 8
    // The per-day model list appends the day's bounded model rows (the core
    // keeps at most twelve by known spend) plus one neutral "other" row under
    // the day totals. Each model uses an 18px name + spending line and the
    // spending chart's 16px Tokens detail line. The section reuses that chart's
    // 4px margin + 0.5px border + 4px padding, so height accounting includes
    // another 8.5px beyond its 18px text line. The fixed overlay is capped
    // against the viewport with its own scroll container and never changes the
    // annual card's height.
    const HEATMAP_TIP_LINE_HEIGHT = 18
    const HEATMAP_TIP_CHROME = 17
    const HEATMAP_TIP_MODELS_WIDTH = 256
    const HEATMAP_TIP_MODELS_MAX_HEIGHT = 400
    const HEATMAP_TIP_MODEL_DETAIL_HEIGHT = 16
    const HEATMAP_TIP_SECTION_EXTRA_HEIGHT = 8.5
    // The annual-usage account scope is a custom listbox, never a native
    // <select>: the OS popup it opens is an opaque white system surface that no
    // CSS can theme, so it would break out of the DSH dark menu language. The
    // fixed popup is clamped against these numbers before its DOM exists, so
    // the card and the heatmap's internal scroller can never clip it; the CSS
    // box mirrors them (208-240px wide, 34px options, 6px padding, 320px cap).
    // Spending chart (docs/contracts/usage-spending-chart.md): the monochrome bar
    // tooltip box is fixed at 220x89 border-box (4 lines x 18px + 16px padding
    // + 1px border); the future variant is 2 lines (53px). The stacked-by-model
    // variant is wider (280px), grows with its model list and caps its height
    // against the viewport, so long model names and the "other" detail list
    // stay readable without escaping the screen. The account listbox reuses
    // the heatmap picker geometry constants but owns its own id/classes so the
    // two popups can never be open at the same time.
    const SPENDING_PICKER_ID = 'qwh-spending-account-listbox'
    const SPENDING_TIP_WIDTH = 220
    const SPENDING_TIP_STACKED_WIDTH = 280
    const SPENDING_TIP_HEIGHT = 89
    const SPENDING_TIP_STACKED_MAX_HEIGHT = 360
    const SPENDING_TIP_FUTURE_HEIGHT = 53
    const SPENDING_TIP_OFFSET = 14
    const SPENDING_TIP_EDGE = 8
    const SPENDING_TIP_FOCUS_GAP = 8
    const HEATMAP_PICKER_ID = 'qwh-heatmap-account-listbox'
    const HEATMAP_PICKER_WIDTH_MIN = 208
    const HEATMAP_PICKER_WIDTH_MAX = 240
    const HEATMAP_PICKER_ITEM_HEIGHT = 34
    const HEATMAP_PICKER_PADDING = 6
    const HEATMAP_PICKER_BORDER = 1
    const HEATMAP_PICKER_MAX_HEIGHT = 320
    const HEATMAP_PICKER_EDGE = 8
    const HEATMAP_PICKER_GAP = 6
    // Pointer-driven account reordering. The handle only becomes a drag source
    // after DRAG_THRESHOLD pixels; the floating copy in `.qwh-pool-drag-float`
    // follows the pointer by writing its transform directly, while the real
    // row order stays stable and sibling rows preview the new order with a
    // short vertical translate transition. Only the drop commits the order.
    // The preview and return durations are skipped under reduced motion.
    const DRAG_THRESHOLD = 4
    const DRAG_PREVIEW_MS = 150
    const DRAG_RETURN_MS = 170
    const DRAG_EDGE_ZONE = 48
    const DRAG_EDGE_STEP = 12
    const ACCOUNT_LIST_GAP = 8
    const NOOP = () => {}

    const ADMIN_ERROR_KEYS = Object.freeze({
      DUPLICATE_ACCOUNT_NAME: 'admin.duplicateName',
      DUPLICATE_ACCOUNT_KEY: 'admin.duplicateKey',
      INVALID_ACCOUNT: 'admin.invalidAccount',
      INVALID_ID: 'admin.invalidAccount',
      UNKNOWN_ACCOUNT: 'admin.unknownAccount',
      ARCHIVED_ACCOUNT: 'admin.archivedAccount',
      INVALID_ORDER: 'admin.invalidOrder',
      FORBIDDEN: 'admin.forbidden',
      CONFIG_WRITE_FAILED: 'admin.configWriteFailed',
    })

    class AdminRequestError extends Error {
      constructor(code, status) {
        super('admin request failed')
        this.name = 'AdminRequestError'
        this.code = code
        this.status = status
      }
    }

    function adminErrorKey(error) {
      if (error instanceof AdminRequestError && typeof error.code === 'string') {
        const key = ADMIN_ERROR_KEYS[error.code]
        if (key !== undefined) return key
      }
      return 'admin.failed'
    }

    // The pointer drag path never uses the native HTML5 drag image: that image
    // is a browser-painted snapshot that cannot follow the pointer or animate
    // between slots. These helpers keep every DOM access defensive so the same
    // component also runs in the minimal test host (no layout, no rAF).
    function prefersReducedMotion() {
      try {
        return typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
      } catch {
        return false
      }
    }

    function rectOf(node) {
      if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') return null
      try {
        const rect = node.getBoundingClientRect()
        if (rect === null || typeof rect !== 'object') return null
        const { top, left, width, height } = rect
        if (![top, left, width, height].every(value => typeof value === 'number' && Number.isFinite(value))) {
          return null
        }
        const bottom = typeof rect.bottom === 'number' ? rect.bottom : top + height
        return { top, left, width, height, bottom }
      } catch {
        return null
      }
    }

    function pointerNumber(value, fallback) {
      return typeof value === 'number' && Number.isFinite(value) ? value : fallback
    }

    // Right-clicking inside a text/number field must keep the browser's native
    // edit menu (paste/select), so the custom account menu ignores those targets.
    function isEditableEventTarget(event) {
      const target = event && event.target
      if (target === null || target === undefined || typeof target !== 'object') return false
      if (typeof target.closest === 'function') {
        try {
          if (target.closest('input, textarea, select, [contenteditable="true"]') !== null) return true
        } catch {
          // A minimal synthetic target may not implement a full DOM; fall through
          // to the tag-name check instead of failing the row action.
        }
      }
      const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : ''
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
        || target.isContentEditable === true
    }

    // The in-place editor accepts a finite balance that may be negative (a
    // platform balance can already be in debt); only empty, nonnumeric, NaN,
    // Infinity and out-of-range values are rejected (contract §6).
    function parseBalanceText(text) {
      if (typeof text !== 'string') return null
      const trimmed = text.trim()
      if (trimmed === '') return null
      const value = Number(trimmed)
      if (!core.isCalibrationBalance(value)) return null
      return value
    }

    const zh = {
      panelTitle: '千问号池',
      title: '千问号池',
      back: '返回对话',
      refresh: '刷新',
      refreshing: '刷新中',
      'connection.loading': '连接中',
      'connection.ready': '已连接',
      'connection.disconnected': '未连接',
      'connection.invalid': '数据异常',
      endpoint: '本机网关 127.0.0.1:8788',
      disconnectedNotice: '未连接到本机 keypool 管理接口。状态、并发、tokens 和估算余额暂不可用。',
      invalidNotice: '网关已响应，但数据不符合仪表盘契约。请检查管理接口；本页不会用不完整数据填造余额。',
      'summary.available': '当前可用账号',
      'summary.totalTokens': '累计 tokens',
      'summary.estimatedBalance': '总估算余额',
      'summary.estimateTag': '估算',
      'summary.totalCost': '累计消费金额',
      'summary.costUnknown': '缺少模型单价，不可完整估算',
      'summary.availableUnknown': '有账号数据缺失，可用总数不可确定',
      'view.accounts': '账号队列',
      'view.archived': '已归档',
      'accounts.empty': '还没有账号，先添加一个。',
      'archived.empty': '没有已归档的账号。',
      'add.open': '添加账号',
      'add.title': '添加账号',
      'add.name': '账号名称',
      'add.key': 'API key',
      'add.showKey': '显示 key',
      'add.hideKey': '隐藏 key',
      'add.submit': '添加',
      'add.cancel': '取消',
      'add.saving': '添加中',
      'add.success': '账号已添加',
      'add.invalidName': '请输入 1–80 个字符且不含控制字符的账号名称',
      'add.invalidKey': '请输入 1–4096 个字符且不含控制字符的 API key',
      'status.available': '可用',
      'status.cooldown': '冷却',
      'status.disabled': '禁用',
      'status.unknown': '未知',
      'account.active': '使用中',
      'account.preferred': '优先',
      'account.archived': '余额用尽',
      'account.concurrency': '并发',
      'account.todayTokens': '今日 tokens',
      'account.totalTokens': '累计 tokens',
      'account.estimatedBalance': '估算余额',
      'account.estimateTag': '估算',
      'account.calibrate': '校准余额',
      'account.enable': '启用',
      'account.disable': '停用',
      'account.restore': '恢复到号池',
      'account.archive': '标记用尽',
      'account.actions': '账号操作',
      'account.dragHandle': '拖动排序',
      'account.priority': '优先级',
      'account.enabledSaved': '账号已启用',
      'account.disabledSaved': '账号已停用',
      'account.edit': '编辑账号',
      'account.delete': '删除账号',
      'account.deleteConfirm': '确认删除',
      'account.deleteCancel': '取消',
      'account.deletedSaved': '账号已删除，历史用量仍保留在统计中',
      'edit.title': '编辑账号',
      'edit.save': '保存',
      'edit.saving': '保存中',
      'edit.saved': '账号已更新',
      'edit.keyKeep': '留空表示不修改当前 key',
      'edit.noChange': '名称和 API key 都没有改动',
      'account.missingPrice': '缺少一个或多个模型单价，无法估算；请在 keys.json 的 modelPrices 填写模型单价并重启网关',
      'account.missingCalibrationCost': '网关未返回保存校准时的累计费用基准',
      'account.inconsistentCalibration': '校准费用基准大于当前累计费用，请检查数据',
      'account.missingData': '网关未返回此账号的数据',
      'account.estimateDisconnected': '连接网关并取得完整数据后才能估算',
      'form.clear': '清除校准',
      'form.invalidBalance': '请输入 -1,000,000 到 1,000,000 之间的有效余额（允许负数）',
      'form.invalidTime': '请输入有效的校准时间',
      'form.futureTime': '校准时间不能晚于当前时间',
      'form.storageError': '校准信息未能保存到浏览器存储',
      'form.saved': '校准已保存，当前估算余额已更新',
      'form.cleared': '校准已清除，当前估算余额已更新',
      'admin.failed': '管理操作失败，请检查本机网关',
      'admin.duplicateName': '账号名称已存在',
      'admin.duplicateKey': '该 API key 已存在',
      'admin.invalidAccount': '账号信息不合法',
      'admin.unknownAccount': '账号不存在',
      'admin.archivedAccount': '账号已归档，请先恢复',
      'admin.invalidOrder': '排序不完整，已恢复服务器顺序',
      'admin.forbidden': '管理操作被拒绝',
      'admin.configWriteFailed': '配置保存失败，更改未应用',
      'order.saved': '顺序已保存',
      'order.saveFailed': '顺序保存失败，已恢复服务器顺序',
      // One quiet, non-blocking notice per panel when the gateway rejects the
      // view-preference write. Nothing else in the page depends on it.
      'prefs.saveFailed': '视图偏好未能保存，本次页面内仍按当前选择显示',
      'restore.saved': '账号已恢复到号池',
      'archive.saved': '已移到已归档视图',
      'archive.failed': '标记用尽失败，账号仍在当前队列',
      'heatmap.title': '年度用量',
      'heatmap.selectLabel': '选择年度用量账号',
      'heatmap.allAccounts': '全部账号',
      'heatmap.tokensUnit': 'tokens',
      'heatmap.requestsUnit': '次请求',
      'heatmap.cost': '消费金额',
      // A day with token-bearing records that had no configured model price is
      // only partially priced; the trailing "+" and this note keep it from
      // reading as a complete amount.
      'heatmap.costUnknown': '含未知价格',
      // The day tooltip's model list directly reuses the spending chart's
      // section and Tokens-detail presentation. The neutral remainder reuses
      // `spending.other` so both charts name the same group the same way.
      'heatmap.modelsTitle': '模型消费金额',
      'heatmap.legendLess': '少',
      'heatmap.legendMore': '多',
      'heatmap.future': '未来日期，暂无用量',
      'heatmap.gridLabel': '近一年每日 tokens 热力图',
      'heatmap.emptyOldGateway': '当前网关未提供年度用量',
      'heatmap.emptyDisconnected': '未连接，年度用量暂不可用',
      'heatmap.emptyInvalid': '数据异常，年度用量暂不可用',
      'heatmap.emptyLoading': '正在读取年度用量',
      'heatmap.weekday.mon': '周一',
      'heatmap.weekday.wed': '周三',
      'heatmap.weekday.fri': '周五',
      'heatmap.month.1': '1月',
      'heatmap.month.2': '2月',
      'heatmap.month.3': '3月',
      'heatmap.month.4': '4月',
      'heatmap.month.5': '5月',
      'heatmap.month.6': '6月',
      'heatmap.month.7': '7月',
      'heatmap.month.8': '8月',
      'heatmap.month.9': '9月',
      'heatmap.month.10': '10月',
      'heatmap.month.11': '11月',
      'heatmap.month.12': '12月',
      'spending.title': '消费金额',
      'spending.rangeLabel': '消费金额统计范围',
      'spending.range.today': '今日',
      'spending.range.7d': '近7天',
      'spending.range.30d': '近30天',
      'spending.selectLabel': '选择消费金额统计账号',
      'spending.cost': '消费金额',
      'spending.tokens': 'Tokens',
      'spending.requests': 'API 请求次数',
      'spending.unpricedTag': '含未知价格',
      'spending.stackToggle': '按模型',
      'spending.stackLabel': '按模型拆分消费金额',
      'spending.stackHint': '切换为按实际计费模型堆叠的消费金额柱',
      'spending.stackUnsupported': '当前网关未提供模型明细，仅显示消费金额总额',
      // Bar metric switch (usage-spending-chart contract v5 §5.4): the token mode
      // reuses the existing `spending.tokens` copy for its button.
      'spending.metricLabel': '柱状图度量',
      'spending.metric.cost': '消费金额',
      'spending.metric.tokens': 'Tokens',
      'spending.metric.hint': '切换柱状图按消费金额或 Tokens 用量显示比例',
      'spending.title.tokens': 'Tokens 用量',
      'spending.chartLabel.tokens': 'Tokens 用量柱状图',
      'spending.stackTokensUnsupported': '当前网关未提供各模型 Token 明细，按模型堆叠仅在金额度量下可用',
      'spending.futureTruncated': '部分未来时间记录超出小时保留窗口，今日小时与模型明细可能不完整',
      'spending.modelsTitle': '模型消费金额',
      'spending.modelsLabel': '模型',
      'spending.modelTokens': 'Tokens',
      'spending.modelTokensUnsupported': '当前网关未提供各模型 Token 明细',
      'spending.other': '其他',
      'spending.otherContains': '其他含',
      'spending.modelEmpty': '该时段无已计价模型消费金额',
      'spending.unpricedShort': '未计价',
      'spending.listSeparator': '、',
      'spending.overflowNotePrefix': '另有 ',
      'spending.overflowNoteSuffix': ' 条模型记录未展开',
      // Standalone range-summary cards above the chart: label + big value +
      // unit, mirroring the global big cards. Tokens carry no unit of their own.
      'spending.summary.label': '所选范围摘要',
      'spending.summary.cost': '消费金额',
      'spending.summary.requests': 'API 请求次数',
      'spending.summary.tokens': 'Tokens',
      'spending.summary.costUnit': 'CNY',
      'spending.summary.requestsUnit': '次',
      'spending.chartLabel': '消费金额柱状图',
      'spending.future': '未来时间，暂无数据',
      'spending.emptyOldGateway': '当前网关不支持消费金额图表',
      'spending.emptyDisconnected': '未连接，消费金额图表暂不可用',
      'spending.emptyInvalid': '数据异常，消费金额图表暂不可用',
      'spending.emptyLoading': '正在读取消费金额数据',
      unknown: '—',
    }

    const en = {
      panelTitle: 'Qianwen key pool',
      title: 'Qianwen key pool',
      back: 'Back to conversation',
      refresh: 'Refresh',
      refreshing: 'Refreshing',
      'connection.loading': 'Connecting',
      'connection.ready': 'Connected',
      'connection.disconnected': 'Disconnected',
      'connection.invalid': 'Invalid data',
      endpoint: 'Local gateway 127.0.0.1:8788',
      disconnectedNotice: 'The local keypool management API is disconnected. Status, concurrency, tokens, and estimates are unavailable.',
      invalidNotice: 'The gateway responded with data outside the dashboard contract. Check the management API; incomplete data is never used to invent balances.',
      'summary.available': 'Available accounts',
      'summary.totalTokens': 'Total tokens',
      'summary.estimatedBalance': 'Total estimated balance',
      'summary.estimateTag': 'Estimate',
      'summary.totalCost': 'Total spending',
      'summary.costUnknown': 'Missing model prices; not fully estimable',
      'summary.availableUnknown': 'Some account data is missing; the available total cannot be determined',
      'view.accounts': 'Account queue',
      'view.archived': 'Archived',
      'accounts.empty': 'No accounts yet; add one first.',
      'archived.empty': 'No archived accounts.',
      'add.open': 'Add account',
      'add.title': 'Add account',
      'add.name': 'Account name',
      'add.key': 'API key',
      'add.showKey': 'Show key',
      'add.hideKey': 'Hide key',
      'add.submit': 'Add',
      'add.cancel': 'Cancel',
      'add.saving': 'Adding',
      'add.success': 'Account added',
      'add.invalidName': 'Enter an account name of 1-80 characters without control characters',
      'add.invalidKey': 'Enter an API key of 1-4096 characters without control characters',
      'status.available': 'Available',
      // The fixed pill is 56px wide with a 44px text budget at 10px, so the
      // English status copies stay short: "Cooldown" would be ~45px and is
      // rendered as "Cooling"; the archived pill uses "Empty" instead of the
      // long view label "Balance exhausted".
      'status.cooldown': 'Cooling',
      'status.disabled': 'Disabled',
      'status.unknown': 'Unknown',
      'account.active': 'In use',
      'account.preferred': 'Preferred',
      // The archived pill shares the compact fixed pill width with every other
      // status, so its English copy stays short: the full view label
      // "Balance exhausted" is far wider than the 44px text budget.
      'account.archived': 'Empty',
      'account.concurrency': 'Concurrency',
      'account.todayTokens': 'Tokens today',
      'account.totalTokens': 'Total tokens',
      'account.estimatedBalance': 'Estimated balance',
      'account.estimateTag': 'Estimate',
      'account.calibrate': 'Calibrate balance',
      'account.enable': 'Enable',
      'account.disable': 'Disable',
      'account.restore': 'Restore to pool',
      'account.archive': 'Mark exhausted',
      'account.actions': 'Account actions',
      'account.dragHandle': 'Drag to reorder',
      'account.priority': 'Priority',
      'account.enabledSaved': 'Account enabled',
      'account.disabledSaved': 'Account disabled',
      'account.edit': 'Edit account',
      'account.delete': 'Delete account',
      'account.deleteConfirm': 'Confirm delete',
      'account.deleteCancel': 'Cancel',
      'account.deletedSaved': 'Account deleted; its usage history is still counted',
      'edit.title': 'Edit account',
      'edit.save': 'Save',
      'edit.saving': 'Saving',
      'edit.saved': 'Account updated',
      'edit.keyKeep': 'Leave empty to keep the current key',
      'edit.noChange': 'Nothing changed yet',
      'account.missingPrice': 'One or more model prices are missing, so the estimate is unavailable; fill in the model prices under modelPrices in keys.json and restart the gateway',
      'account.missingCalibrationCost': 'The gateway did not return the cumulative cost baseline from when the calibration was saved',
      'account.inconsistentCalibration': 'Calibration cost exceeds current cumulative cost; check the data',
      'account.missingData': 'The gateway did not return this account',
      'account.estimateDisconnected': 'Connect to the gateway with complete data to calculate an estimate',
      'form.clear': 'Clear calibration',
      'form.invalidBalance': 'Enter a valid balance between -1,000,000 and 1,000,000 (negative values are allowed)',
      'form.invalidTime': 'Enter a valid calibration time',
      'form.futureTime': 'Calibration time cannot be in the future',
      'form.storageError': 'Calibration details could not be saved to browser storage',
      'form.saved': 'Calibration saved; the current estimated balance has been updated',
      'form.cleared': 'Calibration cleared; the current estimated balance has been updated',
      'admin.failed': 'The management request failed; check the local gateway',
      'admin.duplicateName': 'That account name already exists',
      'admin.duplicateKey': 'That API key already exists',
      'admin.invalidAccount': 'The account details are invalid',
      'admin.unknownAccount': 'Account not found',
      'admin.archivedAccount': 'The account is archived; restore it first',
      'admin.invalidOrder': 'The order was incomplete; the server order was restored',
      'admin.forbidden': 'The management request was rejected',
      'admin.configWriteFailed': 'Saving the configuration failed; nothing was applied',
      'order.saved': 'Order saved',
      'order.saveFailed': 'Saving the order failed; the server order was restored',
      'prefs.saveFailed': 'View preferences were not saved; this page keeps the current selection',
      'restore.saved': 'Account restored to the pool',
      'archive.saved': 'Moved to Archived',
      'archive.failed': 'Marking exhausted failed; the account is still in the queue',
      'heatmap.title': 'Annual usage',
      'heatmap.selectLabel': 'Account for annual usage',
      'heatmap.allAccounts': 'All accounts',
      'heatmap.tokensUnit': 'tokens',
      'heatmap.requestsUnit': 'requests',
      'heatmap.cost': 'Spending',
      'heatmap.costUnknown': 'includes unpriced usage',
      'heatmap.modelsTitle': 'Spending by model',
      'heatmap.legendLess': 'Less',
      'heatmap.legendMore': 'More',
      'heatmap.future': 'Future date, no usage yet',
      'heatmap.gridLabel': 'Daily tokens heatmap for the last 12 months',
      'heatmap.emptyOldGateway': 'This gateway does not provide annual usage yet',
      'heatmap.emptyDisconnected': 'Disconnected; annual usage is unavailable',
      'heatmap.emptyInvalid': 'Invalid data; annual usage is unavailable',
      'heatmap.emptyLoading': 'Loading annual usage',
      'heatmap.weekday.mon': 'Mon',
      'heatmap.weekday.wed': 'Wed',
      'heatmap.weekday.fri': 'Fri',
      'heatmap.month.1': 'Jan',
      'heatmap.month.2': 'Feb',
      'heatmap.month.3': 'Mar',
      'heatmap.month.4': 'Apr',
      'heatmap.month.5': 'May',
      'heatmap.month.6': 'Jun',
      'heatmap.month.7': 'Jul',
      'heatmap.month.8': 'Aug',
      'heatmap.month.9': 'Sep',
      'heatmap.month.10': 'Oct',
      'heatmap.month.11': 'Nov',
      'heatmap.month.12': 'Dec',
      'spending.title': 'Spending',
      'spending.rangeLabel': 'Spending range',
      'spending.range.today': 'Today',
      'spending.range.7d': '7 days',
      'spending.range.30d': '30 days',
      'spending.selectLabel': 'Account for spending',
      'spending.cost': 'Spending',
      'spending.tokens': 'Tokens',
      'spending.requests': 'API requests',
      'spending.unpricedTag': 'Unpriced included',
      'spending.stackToggle': 'By model',
      'spending.stackLabel': 'Split spending by model',
      'spending.stackHint': 'Stack spending bars by the actual billed model',
      'spending.stackUnsupported': 'This gateway does not provide model details; showing the spending total only',
      'spending.metricLabel': 'Chart metric',
      'spending.metric.cost': 'Spending',
      'spending.metric.tokens': 'Tokens',
      'spending.metric.hint': 'Scale the bars by spending amount or token usage',
      'spending.title.tokens': 'Token usage',
      'spending.chartLabel.tokens': 'Token usage bar chart',
      'spending.stackTokensUnsupported': 'This gateway does not provide per-model tokens; the by-model view is only available with spending',
      'spending.futureTruncated': 'Some future-dated records exceed the hourly retention window; today’s hourly/model detail may be incomplete',
      'spending.modelsTitle': 'Spending by model',
      'spending.modelsLabel': 'Models',
      'spending.modelTokens': 'Tokens',
      'spending.modelTokensUnsupported': 'This gateway does not provide per-model token details',
      'spending.other': 'Other',
      'spending.otherContains': 'Other includes',
      'spending.modelEmpty': 'No priced model spending in this period',
      'spending.unpricedShort': 'Unpriced',
      'spending.listSeparator': ', ',
      'spending.overflowNotePrefix': 'Also ',
      'spending.overflowNoteSuffix': ' model record(s) not expanded',
      'spending.summary.label': 'Selected range summary',
      'spending.summary.cost': 'Spending',
      'spending.summary.requests': 'API requests',
      'spending.summary.tokens': 'Tokens',
      'spending.summary.costUnit': 'CNY',
      'spending.summary.requestsUnit': 'requests',
      'spending.chartLabel': 'Spending bar chart',
      'spending.future': 'Future period, no data yet',
      'spending.emptyOldGateway': 'This gateway does not provide the spending chart yet',
      'spending.emptyDisconnected': 'Disconnected; spending chart unavailable',
      'spending.emptyInvalid': 'Invalid data; spending chart unavailable',
      'spending.emptyLoading': 'Loading spending data',
      unknown: '—',
    }

    const CSS_TEXT = `
.qwh-pool-page{position:relative;display:flex;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px;line-height:1.6}
.qwh-pool-scroll{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px}
.qwh-pool-content{max-width:1180px;margin:0 auto;padding:0 clamp(20px,4vw,48px) 48px;box-sizing:border-box}
.qwh-pool-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding-top:28px;margin-bottom:18px}
[data-platform='darwin'] .qwh-pool-heading{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.qwh-pool-heading-main{display:flex;flex-direction:column;gap:8px;min-width:0}
.qwh-pool-heading h1{margin:0;font-size:20px;line-height:28px;font-weight:500}
.qwh-pool-actions{display:flex;flex:none;align-items:center;gap:8px}
.qwh-pool-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;box-sizing:border-box;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:16px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-button-elevated-fill);font:inherit;font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer}
.qwh-pool-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-button:focus-visible,.qwh-pool-icon-button:focus-visible,.qwh-pool-tab:focus-visible,.qwh-pool-menu-item:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.qwh-pool-button:disabled{opacity:.55;cursor:default}
.qwh-pool-button-primary{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.qwh-pool-button-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.qwh-pool-refresh{width:120px;min-width:120px;flex:none}
.qwh-pool-icon-button{display:inline-flex;flex:none;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:0;border-radius:16px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.qwh-pool-icon-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.qwh-pool-icon-button:disabled{opacity:.35;cursor:default}
.qwh-pool-connection{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.qwh-pool-dot{display:inline-block;flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.qwh-pool-dot-ready{background:var(--dsw-alias-state-success-primary)}
.qwh-pool-dot-disconnected,.qwh-pool-dot-invalid{background:var(--dsw-alias-state-error-primary)}
.qwh-pool-dot-loading{background:var(--dsw-alias-state-warn-primary)}
.qwh-pool-notice{box-sizing:border-box;margin:0 0 16px;padding:12px 14px;border:0.5px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-secondary);font-size:13px}
.qwh-pool-notice-warn{border-left-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-label)}
.qwh-pool-notice-error{border-left-color:var(--dsw-alias-state-error-primary)}
/* Lightweight operation toast: absolute inside the page so it never shifts the
   layout, above the fixed context menu (1000), and click-through. */
.qwh-pool-toast{position:absolute;top:16px;left:50%;z-index:1200;box-sizing:border-box;max-width:min(560px,calc(100% - 32px));padding:8px 14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-specific-menu);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-align:center;overflow-wrap:anywhere;pointer-events:none;transform:translateX(-50%);transition:opacity 240ms ease}
.qwh-pool-toast-error{color:var(--dsw-alias-state-error-primary)}
.qwh-pool-toast-leaving{opacity:0}
/* Top global cards: two large summary cards (estimated balance left, cumulative
   spend right), side by side on wide screens and stacked below 640px. They are
   global totals and never react to the spending chart's account filter. */
.qwh-pool-summary{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:0 0 16px}
.qwh-pool-bigcard{min-width:0;box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:20px 24px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg,var(--dsw-radius-md));background:var(--dsw-alias-card-fill)}
.qwh-pool-bigcard-label{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.qwh-pool-bigcard-value{display:block;margin-top:2px;overflow-wrap:anywhere;font-size:32px;line-height:40px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.qwh-pool-bigcard-sub{display:block;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.qwh-pool-metric-hint{display:block;margin-top:2px;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px}
.qwh-pool-tag{display:inline-flex;align-items:center;box-sizing:border-box;height:20px;padding:0 7px;border-radius:10px;background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary);font-size:11px;font-weight:600;line-height:20px;vertical-align:middle}
/* Annual usage heatmap. The card sits between the summary and the toolbar and
   keeps the page's visual language: one DSH card and token-only colors (the
   five usage steps are business-primary/card-fill color-mix values). The cells
   share the card's full available width through equal 1fr columns with a 12px
   minimum, a 4px gap and a 3px radius, so the grid reads as a deliberately
   large annual chart instead of a cramped 10px strip. Only
   .qwh-pool-heatmap-scroll may scroll horizontally, so a narrow viewport keeps
   the page itself from overflowing. Month bands and the weekday gutter reuse
   the exact same 53-column geometry and gutter variables as the grid, and the
   legend is indented by the same gutter, so labels, grid and legend line up. */
.qwh-pool-heatmap{--qwh-heatmap-gap:4px;--qwh-heatmap-gutter:32px;--qwh-heatmap-gutter-gap:10px;--qwh-heatmap-cell-min:12px;--qwh-heatmap-cell-radius:3px;box-sizing:border-box;min-width:0;margin:0 0 20px;padding:18px 20px 16px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-card-fill)}
.qwh-pool-heatmap-head{display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:0}
.qwh-pool-heatmap-title{margin:0;min-width:0;font-size:14px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary)}
/* Account selector: a compact DSH pill trigger using the same 32px height, l3
   border, 16px radius and elevated fill as .qwh-pool-button, with a
   token-colored chevron. It is a real button that opens the custom listbox
   below; there is no native <select>/<option> and therefore no opaque system
   menu, no browser-default option row and no native popup geometry to fight. */
.qwh-pool-heatmap-select-wrap{position:relative;display:inline-flex;flex:none;align-items:center;min-width:0}
.qwh-pool-heatmap-select{display:inline-flex;align-items:center;box-sizing:border-box;height:32px;min-width:132px;max-width:240px;padding:0 30px 0 14px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:16px;background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:20px;text-align:left;cursor:pointer}
.qwh-pool-heatmap-select:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover)}
/* Two classes so the open state (0,2,0) beats :hover (0,2,0) by source order;
   a lone .qwh-pool-heatmap-select-open (0,1,0) would silently lose the
   business border while the pointer still hovers the trigger. */
.qwh-pool-heatmap-select.qwh-pool-heatmap-select-open{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-heatmap-select:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.qwh-pool-heatmap-select-label{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwh-pool-heatmap-select-icon{position:absolute;right:10px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-caption);pointer-events:none}
.qwh-pool-heatmap-select-icon-open{transform:rotate(180deg)}
/* Custom account listbox: fixed so neither the heatmap card nor its internal
   scroller can clip it; the menu surface + prominent elevation tokens, a
   medium radius and 6px padding keep it rounded and DSH-native instead of the
   square opaque OS popup. Width and top/left arrive inline from heatmapPickerBox;
   the long-list cap and internal scrolling live in CSS and are mirrored there. */
.qwh-pool-heatmap-picker{position:fixed;z-index:1000;box-sizing:border-box;max-height:min(320px,calc(100vh - 16px));padding:6px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-specific-menu);box-shadow:var(--dsw-elevation-prominent);outline:none;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain}
.qwh-pool-heatmap-picker-option{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-height:34px;padding:0 8px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer}
.qwh-pool-heatmap-picker-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-heatmap-picker-option-active{background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-heatmap-picker-option-selected,.qwh-pool-heatmap-picker-option-selected.qwh-pool-heatmap-picker-option-active{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.qwh-pool-heatmap-picker-option-selected.qwh-pool-heatmap-picker-option-active{box-shadow:inset 0 0 0 0.5px var(--dsw-alias-state-business-primary)}
.qwh-pool-heatmap-picker-check{display:inline-flex;flex:none;align-items:center;justify-content:center;width:14px;height:14px;color:var(--dsw-alias-state-business-primary)}
.qwh-pool-heatmap-picker-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
/* Outset highlight rings are ink overflow: the 1.5px hover box-shadow and the
   3px focus outline (1px offset + 2px width) never extend the scrollable area,
   so without padding this scroller clips the bottom ring edge of the last row
   and the right ring edge of the last column at its padding box. A 4px
   right/bottom paint gutter (3px ring + 1px anti-aliasing slack) keeps every
   ring closed, also when scrolled to the far right; top/left need none (the
   month row leaves 6px above the grid, the weekday gutter 42px to its left).
   The legend's 8px top margin compensates the 4px bottom padding, so the
   visible grid-to-legend gap stays 12px and the card height is unchanged. */
.qwh-pool-heatmap-scroll{max-width:100%;margin-top:14px;padding:0 4px 4px 0;overflow-x:auto;overflow-y:hidden}
/* The chart claims the card's width; below the 12px-per-cell floor it keeps a
   fixed minimum and the scroll container above becomes scrollable instead. */
.qwh-pool-heatmap-chart{width:100%;min-width:calc(var(--qwh-heatmap-gutter) + var(--qwh-heatmap-gutter-gap) + 53 * var(--qwh-heatmap-cell-min) + 52 * var(--qwh-heatmap-gap));box-sizing:border-box}
.qwh-pool-heatmap-months-row{display:grid;grid-template-columns:var(--qwh-heatmap-gutter) minmax(0,1fr);column-gap:var(--qwh-heatmap-gutter-gap);align-items:end}
.qwh-pool-heatmap-weekday-spacer{display:block}
.qwh-pool-heatmap-months{display:grid;grid-template-columns:repeat(53,minmax(0,1fr));column-gap:var(--qwh-heatmap-gap);min-width:0;color:var(--dsw-alias-label-caption);font-size:10px;line-height:14px}
.qwh-pool-heatmap-month{min-width:0;overflow:hidden;white-space:nowrap}
.qwh-pool-heatmap-main{display:grid;grid-template-columns:var(--qwh-heatmap-gutter) minmax(0,1fr);column-gap:var(--qwh-heatmap-gutter-gap);align-items:stretch;margin-top:6px}
.qwh-pool-heatmap-weekdays{display:grid;grid-template-rows:repeat(7,minmax(0,1fr));row-gap:var(--qwh-heatmap-gap);min-width:0;color:var(--dsw-alias-label-caption);font-size:10px;line-height:1;text-align:right}
.qwh-pool-heatmap-weekday{display:flex;align-items:center;justify-content:flex-end;min-width:0;overflow:hidden;white-space:nowrap}
.qwh-pool-heatmap-grid{display:grid;grid-template-columns:repeat(53,minmax(0,1fr));grid-template-rows:repeat(7,auto);grid-auto-flow:column;gap:var(--qwh-heatmap-gap);min-width:0}
.qwh-pool-heatmap-cell{display:block;box-sizing:border-box;width:100%;aspect-ratio:1;border-radius:var(--qwh-heatmap-cell-radius);background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-heatmap-cell:not(.qwh-pool-heatmap-cell-future):hover{box-shadow:0 0 0 1.5px var(--dsw-alias-label-secondary)}
.qwh-pool-heatmap-level-0{background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-heatmap-level-1{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,var(--dsw-alias-card-fill))}
.qwh-pool-heatmap-level-2{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 42%,var(--dsw-alias-card-fill))}
.qwh-pool-heatmap-level-3{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 64%,var(--dsw-alias-card-fill))}
.qwh-pool-heatmap-level-4{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 100%,var(--dsw-alias-card-fill))}
.qwh-pool-heatmap-cell-future{background:transparent;box-shadow:inset 0 0 0 0.5px var(--dsw-alias-border-l2)}
.qwh-pool-heatmap-cell:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;box-shadow:none}
.qwh-pool-heatmap-swatch{display:block;box-sizing:border-box;border-radius:var(--qwh-heatmap-cell-radius)}
.qwh-pool-heatmap-legend{display:flex;align-items:center;gap:8px;margin:8px 0 0 calc(var(--qwh-heatmap-gutter) + var(--qwh-heatmap-gutter-gap));color:var(--dsw-alias-label-caption);font-size:10px;line-height:16px}
.qwh-pool-heatmap-legend-label{white-space:nowrap}
.qwh-pool-heatmap-legend-swatches{display:grid;grid-template-columns:repeat(5,12px);gap:4px}
.qwh-pool-heatmap-legend .qwh-pool-heatmap-swatch{width:12px;height:12px}
/* Non-modal day tooltip: fixed so the internal heatmap scroller can never clip
   it, click-through, and positioned next to the cursor (or the focused cell).
   The completed-day box is exactly 200x71 (3 x 18px lines + 16px padding + 1px
   border), matching HEATMAP_TIP_HEIGHT; the future-day variant is exactly
   2 lines (53px) and clamps against HEATMAP_TIP_FUTURE_HEIGHT. When the gateway
   sends daily cost the box grows one line (89px) and, for a day with unpriced
   usage, one note line (107px); each size mirrors its own clamp constant. */
.qwh-pool-heatmap-tip{position:fixed;z-index:1100;box-sizing:border-box;width:200px;height:71px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background-color:var(--dsw-alias-bg-base);background-image:linear-gradient(var(--dsw-alias-card-fill),var(--dsw-alias-card-fill));box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;pointer-events:none}
.qwh-pool-heatmap-tip-future{height:53px}
.qwh-pool-heatmap-tip-cost{height:89px}
.qwh-pool-heatmap-tip-cost-unpriced{height:107px}
.qwh-pool-heatmap-tip-date{display:block;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}
.qwh-pool-heatmap-tip-future-label{display:block;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.qwh-pool-heatmap-tip-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.qwh-pool-heatmap-tip-value{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.qwh-pool-heatmap-tip-note{display:block;color:var(--dsw-alias-label-caption);white-space:nowrap}
/* Per-model day detail. The section directly reuses the spending chart's
   section class (margin + 0.5px top border + padding), and each Tokens line
   directly reuses its 11px/16px detail class; there is no second heatmap-only
   typography or a fictitious bottom divider. Model names keep their existing
   ellipsis while spending stays on the first line. */
.qwh-pool-heatmap-tip-models{width:min(256px,calc(100vw - 16px));height:auto;max-height:min(400px,calc(100vh - 16px));overflow-x:hidden;overflow-y:hidden;overscroll-behavior:contain}
.qwh-pool-heatmap-tip-scroll{overflow-y:auto;pointer-events:auto}
.qwh-pool-heatmap-tip-model-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-secondary)}
.qwh-pool-heatmap-tip-label{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.qwh-pool-spending-tip-label{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.qwh-pool-heatmap-tip-model-name{display:flex;flex:1 1 auto;align-items:flex-start;gap:5px;min-width:0}
.qwh-pool-heatmap-tip-model-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwh-pool-heatmap-tip-model-value{flex:none;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;white-space:nowrap}
.qwh-pool-heatmap-tip-model-other{color:var(--dsw-alias-label-caption)}
.qwh-pool-heatmap-tip-model-other .qwh-pool-heatmap-tip-model-value{color:var(--dsw-alias-label-secondary)}
.qwh-pool-heatmap-empty{margin:12px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
/* end annual usage heatmap */
/* Spending chart (docs/contracts/usage-spending-chart.md). Below the two global
   cards and above the annual heatmap: a 1px section divider, then one
   independent filter row (the range switch plus the chart account scope),
   then three standalone range-summary cards for the selected range + chart
   account scope, then one DSH card with only the chart title and the
   token-colored bar chart. The chart card carries neither the filters nor an
   inline summary row of its own, so the totals exist once and the controls
   exist once. Bars use the business-primary token so light/dark themes adapt;
   only .qwh-pool-spending-scroll may scroll horizontally on narrow viewports.
   The 4px paint gutter keeps the slot focus ring closed at every scroll edge,
   mirroring the heatmap scroller. */
/* Section divider: one 1px hairline in the DSH l1 border token, spanning the
   content column, so light and dark themes both read it as a quiet separator
   instead of a hard rule. The global summary above and the filter row below
   each keep 16px, which is the page's normal gap for this section. */
.qwh-pool-divider{height:1px;margin:0 0 16px;border:0;background:var(--dsw-alias-border-l1)}
/* Independent filter row, split across the row's two edges: the range switch
   stays flush left, the account scope is pushed to the right edge by the auto
   start margin on its wrapper. Moved out of the chart head so the chart card no
   longer repeats them. It wraps at narrow widths instead of overflowing; when
   it wraps, the auto margin still pins the account scope to the end of its own
   line; the three range cards below keep their own responsive stacking. */
.qwh-pool-spending-filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;min-width:0;margin:0 0 16px}
/* Range summary cards: same card language as .qwh-pool-bigcard (l1 border,
   large radius, card fill) with one label line and one big value + unit line.
   Wide screens divide into three equal columns; below 640px they stack in the
   same order. Values are tabular and wrap rather than overflow, so a long token
   count never pushes the unit or the card edge out of the panel. */
.qwh-pool-spending-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:0 0 20px}
.qwh-pool-spending-summary-card{display:flex;flex-direction:column;gap:6px;box-sizing:border-box;min-width:0;padding:18px 22px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg,var(--dsw-radius-md));background:var(--dsw-alias-card-fill)}
.qwh-pool-spending-summary-label{display:flex;align-items:center;gap:8px;min-width:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.qwh-pool-spending-summary-figure{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;min-width:0;margin-top:2px}
.qwh-pool-spending-summary-value{min-width:0;color:var(--dsw-alias-label-primary);font-size:28px;line-height:36px;font-weight:600;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.qwh-pool-spending-summary-unit{flex:none;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.qwh-pool-spending{box-sizing:border-box;min-width:0;margin:0 0 20px;padding:18px 20px 16px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-card-fill)}
/* Finite, theme-adaptive categorical palette for the stacked-by-model chart and
   every model color swatch. The custom properties live on the page root, not on
   one card: the spending tooltip and the heatmap tooltip are rendered inside
   different cards, and both must resolve var(--qwh-spending-model-N). Every
   swatch/segment uses one of these DSH-token or color-mix values; the mapping is
   a deterministic hash of the actual billing model name, so a model keeps its
   color when the range or account scope changes. "Other" is a quiet neutral
   because it is not a real model. */
.qwh-pool-page{--qwh-spending-model-0:color-mix(in srgb,var(--dsw-alias-state-business-primary) 88%,var(--dsw-alias-card-fill));--qwh-spending-model-1:color-mix(in srgb,var(--dsw-alias-state-success-primary) 70%,var(--dsw-alias-card-fill));--qwh-spending-model-2:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 68%,var(--dsw-alias-card-fill));--qwh-spending-model-3:color-mix(in srgb,var(--dsw-alias-state-error-primary) 62%,var(--dsw-alias-card-fill));--qwh-spending-model-4:color-mix(in srgb,var(--dsw-alias-state-idle-primary) 78%,var(--dsw-alias-card-fill));--qwh-spending-model-5:color-mix(in srgb,var(--dsw-alias-state-business-primary) 48%,var(--dsw-alias-state-success-primary));--qwh-spending-model-6:color-mix(in srgb,var(--dsw-alias-state-success-primary) 55%,var(--dsw-alias-state-warn-primary));--qwh-spending-model-7:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 55%,var(--dsw-alias-state-error-primary));--qwh-spending-model-8:color-mix(in srgb,var(--dsw-alias-state-business-primary) 42%,var(--dsw-alias-state-idle-primary));--qwh-spending-model-9:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,var(--dsw-alias-state-idle-primary));--qwh-spending-model-10:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,var(--dsw-alias-state-idle-primary));--qwh-spending-model-11:color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,var(--dsw-alias-state-warn-primary));--qwh-spending-model-other:color-mix(in srgb,var(--dsw-alias-label-caption) 45%,var(--dsw-alias-card-fill))}
.qwh-pool-spending-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.qwh-pool-spending-title{margin:0;min-width:0;font-size:14px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary)}
.qwh-pool-spending-head-actions{display:inline-flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;margin-inline-start:auto}
.qwh-pool-spending-mode{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:26px;padding:0 11px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:13px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.qwh-pool-spending-mode:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.qwh-pool-spending-mode[aria-pressed="true"]:not(:disabled){border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.qwh-pool-spending-mode:disabled{opacity:0.55;cursor:not-allowed}
.qwh-pool-spending-mode:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
/* Bar metric switch: a two-key segmented group inside the chart head, visually
   the same pill language as the range switch (26px tall, card fill, primary
   fill on the selected key). It sits left of the by-model toggle and shares the
   same flex-wrapping row, so the chart geometry never moves when it changes. */
.qwh-pool-spending-metrics{display:inline-flex;align-items:center;gap:2px;padding:2px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-card-fill)}
.qwh-pool-spending-metric{min-height:26px;padding:0 12px;border:0;border-radius:13px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.qwh-pool-spending-metric:hover:not(.qwh-pool-spending-metric-active){color:var(--dsw-alias-label-primary)}
.qwh-pool-spending-metric-active{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.qwh-pool-spending-metric:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.qwh-pool-spending-mode-note{min-width:0;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.qwh-pool-spending-truncated{margin:8px 0 0;color:var(--dsw-alias-state-warn-label);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.qwh-pool-spending-ranges{display:inline-flex;align-items:center;gap:2px;padding:2px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-card-fill)}
.qwh-pool-spending-range{min-height:26px;padding:0 12px;border:0;border-radius:13px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
.qwh-pool-spending-range:hover:not(.qwh-pool-spending-range-active){color:var(--dsw-alias-label-primary)}
.qwh-pool-spending-range-active{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.qwh-pool-spending-range:focus-visible,.qwh-pool-spending-select:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.qwh-pool-spending-select-wrap{position:relative;display:inline-flex;flex:none;align-items:center;min-width:0;margin-inline-start:auto}
.qwh-pool-spending-select{display:inline-flex;align-items:center;box-sizing:border-box;height:32px;min-width:132px;max-width:240px;padding:0 30px 0 14px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:16px;background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:20px;text-align:left;cursor:pointer}
.qwh-pool-spending-select:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-spending-select.qwh-pool-spending-select-open{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-spending-select-label{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwh-pool-spending-select-icon{position:absolute;right:10px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-caption);pointer-events:none}
.qwh-pool-spending-select-icon-open{transform:rotate(180deg)}
.qwh-pool-spending-picker{position:fixed;z-index:1000;box-sizing:border-box;max-height:min(320px,calc(100vh - 16px));padding:6px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-specific-menu);box-shadow:var(--dsw-elevation-prominent);outline:none;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain}
.qwh-pool-spending-picker-option{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-height:34px;padding:0 8px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer}
.qwh-pool-spending-picker-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-spending-picker-option-active{background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-spending-picker-option-selected,.qwh-pool-spending-picker-option-selected.qwh-pool-spending-picker-option-active{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.qwh-pool-spending-picker-option-selected.qwh-pool-spending-picker-option-active{box-shadow:inset 0 0 0 0.5px var(--dsw-alias-state-business-primary)}
.qwh-pool-spending-picker-check{display:inline-flex;flex:none;align-items:center;justify-content:center;width:14px;height:14px;color:var(--dsw-alias-state-business-primary)}
.qwh-pool-spending-picker-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.qwh-pool-spending-chart{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:6px;margin-top:12px;min-width:0}
.qwh-pool-spending-yaxis{display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;height:180px;margin-top:4px;color:var(--dsw-alias-label-caption);font-size:10px;line-height:14px;font-variant-numeric:tabular-nums}
.qwh-pool-spending-scroll{max-width:100%;box-sizing:border-box;padding:4px;overflow-x:auto;overflow-y:hidden}
.qwh-pool-spending-plot{position:relative;width:100%;box-sizing:border-box}
.qwh-pool-spending-gridlines{position:absolute;top:0;left:0;right:0;height:180px;display:flex;flex-direction:column;justify-content:space-between;pointer-events:none}
.qwh-pool-spending-gridline{display:block;height:0;border-top:0.5px solid var(--dsw-alias-border-l2)}
.qwh-pool-spending-bars{position:relative;display:flex;align-items:stretch;gap:4px}
.qwh-pool-spending-slot{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:stretch;gap:4px;border-radius:var(--dsw-radius-sm)}
.qwh-pool-spending-slot:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.qwh-pool-spending-slot:not(.qwh-pool-spending-slot-future):hover .qwh-pool-spending-bar{filter:brightness(1.08)}
.qwh-pool-spending-bar-area{display:flex;align-items:flex-end;justify-content:center;height:180px}
.qwh-pool-spending-bar{width:100%;max-width:28px;border-radius:3px 3px 0 0;background:var(--dsw-alias-state-business-primary)}
/* Stacked mode: the outer bar keeps the monochrome bar's exact height (and the
   7-day width cap), while its children split that height by known cost. Each
   segment gets its deterministic model color; the neutral "other" segment
   absorbs every remaining known-cost model and the gateway overflow residual,
   so the stack top always coincides with the monochrome total. A hairline on
   interior boundaries keeps adjacent colors distinguishable without a new
   palette, but the cap stays line-free: column-reverse renders the last DOM
   segment at the top, so the hairline is scoped to :not(:last-child). Painting
   it on every segment (the previous rule) sliced the rounded cap of the
   tallest bars, and a single-segment bucket has no boundary to separate. */
.qwh-pool-spending-bar-stacked{display:flex;flex-direction:column-reverse;overflow:hidden;background:transparent}
.qwh-pool-spending-segment{display:block;width:100%;min-height:0}
.qwh-pool-spending-segment:not(:last-child){box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dsw-alias-card-fill) 70%,transparent)}
/* Seven slots are far wider than the 28px paint cap, so the 7-day range alone
   would read as needle-thin bars on a desktop panel. This week-only cap lets a
   bar take half of its slot (the share the 30-day range already paints), never
   drops below the shared 28px cap, and stops at 128px so an ultra-wide panel
   stays proportionate. width:100% above still caps the paint at the slot width,
   so narrow panels cannot overlap or introduce new overflow. The 24 hourly bars
   and the 30-day bars keep the unchanged 28px cap. */
.qwh-pool-spending-bars-week .qwh-pool-spending-bar{max-width:min(128px,max(28px,50%))}
.qwh-pool-spending-xlabel{display:block;height:14px;color:var(--dsw-alias-label-caption);font-size:10px;line-height:14px;text-align:center;white-space:nowrap;overflow:hidden}
.qwh-pool-spending-empty{margin:12px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.qwh-pool-spending-tip{position:fixed;z-index:1100;box-sizing:border-box;width:220px;height:89px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background-color:var(--dsw-alias-bg-base);background-image:linear-gradient(var(--dsw-alias-card-fill),var(--dsw-alias-card-fill));box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;pointer-events:none}
.qwh-pool-spending-tip-future{height:53px}
.qwh-pool-spending-tip-date{display:block;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}
.qwh-pool-spending-tip-future-label{display:block;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.qwh-pool-spending-tip-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.qwh-pool-spending-tip-value{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
/* Stacked tooltip: wider and content-height, with a viewport-aware cap and its
   own internal scroll for pathological model lists. Long model names wrap and
   are never ellipsized here, so the full actual billing model stays readable;
   this detail is the only place that carries model names next to their color. */
.qwh-pool-spending-tip-stacked{width:min(280px,calc(100vw - 16px));height:auto;max-height:min(360px,calc(100vh - 16px));overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;pointer-events:auto}
.qwh-pool-spending-tip-section{display:block;margin:4px 0 0;padding-top:4px;border-top:0.5px solid var(--dsw-alias-border-l2);font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}
.qwh-pool-spending-tip-model-row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-secondary)}
.qwh-pool-spending-tip-model-name{display:inline-flex;flex:1 1 auto;align-items:flex-start;gap:5px;min-width:0;overflow-wrap:anywhere;word-break:break-word}
.qwh-pool-spending-tip-model-swatch{display:inline-block;flex:none;width:8px;height:8px;margin-top:5px;border-radius:2px}
/* A brand swatch whose override is flagged border:true draws a 1px theme
   hairline inside itself so a very dark brand color stays visible on the dark
   tooltip surface. No override needs it today (kimi is mid-grey); the rule +
   class are retained for any future dark brand color. */
.qwh-pool-spending-tip-model-swatch-ink{box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2)}
.qwh-pool-spending-tip-model-value{flex:none;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;white-space:nowrap}
.qwh-pool-spending-tip-unpriced{flex:none;color:var(--dsw-alias-state-warn-label);font-size:10px;line-height:18px;white-space:nowrap}
.qwh-pool-spending-tip-detail{display:block;padding:0 0 0 13px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;font-weight:500;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.qwh-pool-spending-tip-note{display:block;padding:0 0 0 13px;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;overflow-wrap:anywhere}
/* end spending chart */
.qwh-pool-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin:0 0 16px}
.qwh-pool-tabs{display:inline-flex;align-items:center;gap:2px;padding:2px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:18px;background:var(--dsw-alias-card-fill)}
.qwh-pool-tab{min-height:28px;padding:0 14px;border:0;border-radius:14px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer}
.qwh-pool-tab:hover:not(.qwh-pool-tab-active){color:var(--dsw-alias-label-primary)}
.qwh-pool-tab-active{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.qwh-pool-add-button{min-width:104px}
.qwh-pool-accounts{display:flex;flex-direction:column;gap:8px}
/* The desktop state track stays 148px and the identity minimum stays 140px, so
   the first pill column and the stats column do not move. The fixed compact
   pills use only 56+6+56=118px of that track; the remaining 30px is trailing
   empty space, which keeps the first-pill origin identical without widening
   the labels. The stats track floor is 3 x 116px + 2 x 16px = 380px: a 15-16
   character token total with thousands separators never wraps, and the
   identity column absorbs the pressure (its name ellipsizes). That makes the
   documented row minimum 20+24+140+148+380+118 + 5x18 gaps + 32 padding =
   952px, still safely inside the unchanged 1160px stacking breakpoint. */
.qwh-pool-account{display:grid;grid-template-columns:20px 24px minmax(140px,1.5fr) minmax(148px,1fr) minmax(380px,1.25fr) minmax(118px,.8fr);grid-template-areas:"handle priority identity state stats balance";align-items:center;column-gap:18px;row-gap:6px;min-width:0;box-sizing:border-box;padding:12px 16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-card-fill)}
.qwh-pool-account:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.qwh-pool-account-active{border-color:var(--dsw-alias-state-business-primary)}
/* The source row stays in flow as a transparent placeholder while the
   floating copy follows the pointer. opacity (instead of visibility) keeps
   pointer capture stable on the stable page root; pointer-events:none keeps
   the invisible placeholder out of hit testing, and aria-hidden/tabIndex (set
   by AccountRow) keep it out of the accessibility and tab orders. */
.qwh-pool-account-dragging{opacity:0;pointer-events:none}
/* The floating copy is an exact-width duplicate of the source row. It is
   positioned only through its transform (written imperatively on pointermove),
   never through React state, so following the pointer cannot re-render the
   dashboard. It is pointer-events:none so it never intercepts the page. No
   scale is applied: the width must stay identical to the row. */
.qwh-pool-page-dragging,.qwh-pool-page-dragging *{cursor:grabbing!important}
.qwh-pool-drag-float{position:fixed;left:0;top:0;z-index:1100;box-sizing:border-box;pointer-events:none;transform:translate3d(-10000px,-10000px,0);will-change:transform}
.qwh-pool-drag-float>.qwh-pool-account{width:100%;height:100%;box-sizing:border-box;border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-card-fill);box-shadow:var(--dsw-elevation-prominent);cursor:grabbing}
@media (prefers-reduced-motion: reduce){.qwh-pool-drag-float{transition:none!important}}
.qwh-pool-account-archived{grid-template-columns:20px 24px minmax(140px,1.5fr) minmax(148px,1fr) minmax(380px,1.25fr) minmax(118px,.8fr);grid-template-areas:"handle priority identity state stats balance"}
.qwh-pool-handle{grid-area:handle;display:inline-flex;align-items:center;justify-content:center;justify-self:center;flex:none;width:20px;height:28px;color:var(--dsw-alias-label-caption);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}
.qwh-pool-handle:active{cursor:grabbing}
.qwh-pool-handle-disabled{opacity:.35;cursor:default}
.qwh-pool-priority{grid-area:priority;justify-self:end;min-width:16px;color:var(--dsw-alias-label-caption);font-size:12px;line-height:20px;font-variant-numeric:tabular-nums;text-align:right}
.qwh-pool-account-identity{grid-area:identity;display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;min-width:0}
.qwh-pool-account-name{min-width:0;margin:0;font-size:14px;line-height:22px;font-weight:500;white-space:nowrap;overflow-wrap:normal;overflow:hidden;text-overflow:ellipsis}
.qwh-pool-key{color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace)}
.qwh-pool-account-state{grid-area:state;display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-width:0}
/* Every active/preferred/status/archived pill is exactly the same compact box:
   56px wide, 20px tall, 10px text, centred. With the fixed 6px state gap the
   first pill starts at the state track origin and the second starts at
   56+6=62px, so rows line up without enlarging the shorter Chinese labels; the
   text budget inside 56px is 56-4(padding)-5(dot)-3(gap)=44px, and every known
   label fits it (English Available ~40px, Preferred ~41px, Cooling ~34px,
   Disabled ~38px, Empty ~28px, In use ~26px; Chinese 余额用尽 ~40px). The
   overflow guard is only for unexpected translations, never for known copy. */
.qwh-pool-status{display:inline-flex;justify-content:center;align-items:center;gap:3px;flex:none;box-sizing:border-box;width:56px;min-width:56px;height:20px;padding:0 2px;border-radius:10px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:16px;white-space:nowrap;overflow:hidden}
.qwh-pool-status .qwh-pool-dot{width:5px;height:5px}
.qwh-pool-status-available{color:var(--dsw-alias-state-success-primary)}
.qwh-pool-status-cooldown{color:var(--dsw-alias-state-warn-label)}
.qwh-pool-status-disabled{color:var(--dsw-alias-state-error-primary)}
.qwh-pool-status-active{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.qwh-pool-status-preferred{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-business-primary)}
.qwh-pool-status-archived{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-error-primary)}
.qwh-pool-account-stats{grid-area:stats;display:grid;grid-template-columns:repeat(3,minmax(116px,1fr));gap:16px;min-width:0}
.qwh-pool-account-stat{min-width:0}
.qwh-pool-account-stat span{display:block;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;white-space:nowrap}
/* Token totals stay on one line: no mid-number break, and the cell ellipsizes
   instead of overlapping its neighbours if an extreme value ever exceeds the
   reserved width. */
.qwh-pool-account-stat strong{display:block;font-size:13px;line-height:20px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;overflow-wrap:normal;overflow:hidden;text-overflow:ellipsis}
.qwh-pool-balance{grid-area:balance;display:flex;flex-direction:column;align-items:flex-end;min-width:0}
.qwh-pool-balance-label{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:2px 6px;min-width:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.qwh-pool-balance-value{display:block;font-size:20px;line-height:26px;font-weight:600;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.qwh-pool-balance-input{display:block;width:100%;min-width:0;height:26px;box-sizing:border-box;padding:0 6px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:20px;line-height:26px;font-weight:600;font-variant-numeric:tabular-nums;text-align:right;appearance:textfield;-moz-appearance:textfield}
.qwh-pool-balance-input::-webkit-outer-spin-button,.qwh-pool-balance-input::-webkit-inner-spin-button{-webkit-appearance:none;appearance:none;margin:0}
.qwh-pool-balance-input:focus{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;border-color:transparent}
.qwh-pool-balance-error{margin:2px 0 0;color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;text-align:right}
.qwh-pool-balance-hint{grid-column:1 / -1;margin:0;color:var(--dsw-alias-label-caption);font-size:11px;line-height:17px}
.qwh-pool-feedback{margin:6px 0 0;color:var(--dsw-alias-state-business-primary);font-size:12px;line-height:18px}
.qwh-pool-feedback-error{color:var(--dsw-alias-state-error-primary)}
.qwh-pool-add{box-sizing:border-box;margin:0 0 12px;padding:14px 16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-card-fill)}
.qwh-pool-form-title{margin:0;font-size:13px;font-weight:500}
.qwh-pool-add-fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:12px;margin-top:12px}
.qwh-pool-field{display:grid;gap:5px;color:var(--dsw-alias-label-secondary);font-size:12px}
.qwh-pool-input{width:100%;height:36px;box-sizing:border-box;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}
.qwh-pool-input:focus{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px;border-color:transparent}
.qwh-pool-input-wrap{display:flex;align-items:center;gap:8px}
.qwh-pool-input-wrap .qwh-pool-button{flex:none}
.qwh-pool-form-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;margin-top:16px}
.qwh-pool-empty{margin:16px 0;color:var(--dsw-alias-label-secondary);font-size:13px}
.qwh-pool-menu{position:fixed;z-index:1000;min-width:184px;max-width:calc(100vw - 16px);box-sizing:border-box;padding:6px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-specific-menu);box-shadow:var(--dsw-elevation-prominent);outline:none}
.qwh-pool-menu-item{display:flex;align-items:center;width:100%;min-height:32px;box-sizing:border-box;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;white-space:nowrap;cursor:pointer}
.qwh-pool-menu-item:hover:not(:disabled),.qwh-pool-menu-item-active{background:var(--dsw-alias-interactive-bg-hover)}
.qwh-pool-menu-item:disabled{opacity:.5;cursor:default}
.qwh-pool-menu-item-danger{color:var(--dsw-alias-state-error-primary)}
/* Responsive breakpoint for the six-column account row. The desktop tracks need
   20+24+140+148+380+118=830px, five 18px gaps plus 32px horizontal padding add
   122px, so the row content itself is 952px wide before the 1180px content
   clamp, the clamp(20px,4vw,48px) page padding and the stable scrollbar. The
   state track keeps 148px for the fixed 56px pill pair (56+6+56=118 used, 30px
   trailing blank) while the identity minimum stays 140px, so the total and
   this breakpoint stay the same. With the DSH sidebar expanded a 1024-1160
   viewport leaves the panel less than that, so the two-line row starts at
   1160px. This stays a plain viewport media query (no container query) on
   purpose: the row is the only wide element that needs the fallback, and the
   query cannot see the sidebar-adjusted panel width. */
@media(max-width:1160px){.qwh-pool-account{grid-template-columns:20px 24px minmax(0,1fr) minmax(0,auto);grid-template-areas:"handle priority identity state" "handle priority stats stats" "handle priority balance balance";align-items:start}.qwh-pool-handle,.qwh-pool-priority{align-self:center}.qwh-pool-account-archived{grid-template-columns:minmax(0,1fr) minmax(0,auto);grid-template-areas:"identity state" "stats stats" "balance balance"}}
@media(max-width:900px){.qwh-pool-summary{gap:10px}.qwh-pool-spending-summary{gap:10px}.qwh-pool-add-fields{grid-template-columns:1fr}}
@media(max-width:640px){.qwh-pool-account{grid-template-columns:20px 24px minmax(0,1fr);grid-template-areas:"handle priority identity" "state state state" "stats stats stats" "balance balance balance"}.qwh-pool-account-archived{grid-template-columns:minmax(0,1fr);grid-template-areas:"identity" "state" "stats" "balance"}.qwh-pool-summary{grid-template-columns:1fr}.qwh-pool-spending-summary{grid-template-columns:1fr}.qwh-pool-bigcard-value{font-size:28px;line-height:36px}.qwh-pool-content{padding-inline:20px}.qwh-pool-heading{gap:12px}}
@media(max-width:480px){.qwh-pool-heading{flex-direction:column}.qwh-pool-actions{justify-content:flex-start}.qwh-pool-account-stats{gap:10px}.qwh-pool-balance{align-items:flex-start}}
@media(prefers-reduced-motion:no-preference){.qwh-pool-button,.qwh-pool-icon-button,.qwh-pool-tab{transition:background-color .15s,color .15s}}
@media(prefers-reduced-motion:reduce){.qwh-pool-toast{transition:none}}
`

    // One shared formatter for every number rendered by the page (cells, aria
    // labels, tooltip, account stats). Building an Intl.NumberFormat per cell
    // on every render was measurable churn during pointer movement.
    const NUMBER_FORMATTER = new Intl.NumberFormat()

    function formatNumber(value) {
      return value === null || value === undefined ? '—' : NUMBER_FORMATTER.format(value)
    }

    function formatMoney(value) {
      if (value === null || value === undefined) return '—'
      const sign = value < 0 ? '-' : ''
      return sign + '¥' + Math.abs(value).toFixed(2)
    }

    // Compact magnitude for the Tokens y axis only (contract §5.2): a token
    // axis can reach hundreds of millions, where full thousands separators
    // would widen the auto-sized 10px gutter and squeeze the plot. Explicit
    // thousand-steps with at most one decimal (trailing zeros trimmed) are
    // deterministic in every runtime, unlike Intl's locale-dependent compact
    // notation; tooltips, summary cards and aria labels keep `formatNumber`.
    function formatCompactNumber(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
      if (value < 1000) return String(Math.round(value))
      const units = ['K', 'M', 'B']
      let scaled = value
      let unit = ''
      for (const next of units) {
        if (scaled < 1000) break
        scaled /= 1000
        unit = next
      }
      let text = scaled.toFixed(scaled >= 10 ? 0 : 1)
      if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '')
      return text + unit
    }

    // One aria-label string per day cell: the date, then the same field order as
    // the visible tooltip and the spending bars (cost, tokens, requests). When
    // the gateway advertises cost support it carries the day's already-priced
    // amount first and an unpriced day keeps the note right after that amount so
    // it is never announced as complete; tokens and the number of recorded
    // requests (zero-token request days included) follow. When the gateway also
    // advertises per-model detail, the same bounded model list as the visible
    // tooltip is appended in the same order (name, spending amount, total
    // tokens) so keyboard and pointer users are told exactly the same thing. The
    // native `title` is intentionally absent so it cannot fight the custom
    // tooltip.
    function heatmapCostValue(cell) {
      return formatMoney(cell.costCny) + (cell.unpricedRequests > 0 ? '+' : '')
    }

    function heatmapCellText(t, cell, costSupported, modelSupported) {
      if (cell.future) return t('heatmap.future') + ' · ' + cell.date
      let text = cell.date
      if (costSupported) {
        text += ' · ' + t('heatmap.cost') + ' ' + heatmapCostValue(cell)
        if (cell.unpricedRequests > 0) text += ' · ' + t('heatmap.costUnknown')
      }
      text += ' · ' + formatNumber(cell.tokens) + ' ' + t('heatmap.tokensUnit')
        + ' · ' + formatNumber(cell.requests) + ' ' + t('heatmap.requestsUnit')
      if (!modelSupported) return text
      const modelRows = heatmapModelTipRows(t, cell)
      if (modelRows.length === 0) return text
      text += ' · ' + t('heatmap.modelsTitle')
      for (const row of modelRows) {
        text += ' · ' + row.label + ' ' + row.value + ' ' + formatNumber(row.tokens)
          + ' ' + t('heatmap.tokensUnit')
      }
      return text
    }

    // One day's model rows for the tooltip: the models with the largest known
    // spend first (the core already sorted and capped the list), then a neutral
    // "other" row derived from the day totals minus those rows. "Other" also
    // covers records the gateway could not attribute to a readable model name, a
    // model over the twelve-model cap and any floating-point residual, so the
    // listed rows plus "other" always add back up to the day's exact spend and
    // token totals. A sub-cent residual is only arithmetic noise and is not
    // rendered as an empty row (see `otherCostVisible`); real remainders, tokens
    // and merged models still keep the row. A model whose price is unknown keeps
    // its tokens and shows ¥0.00 with the same trailing "+" as the day amount,
    // never a bare 0.
    function heatmapModelTipRows(t, cell) {
      const rows = []
      const models = Array.isArray(cell.models) ? cell.models : []
      for (const row of models) {
        const color = spendingModelColor(row)
        rows.push({
          key: 'model-' + row.model,
          kind: 'model',
          label: row.model,
          value: formatMoney(row.costCny) + (row.unpricedRequests > 0 ? '+' : ''),
          tokens: row.tokens,
          color,
          ink: MODEL_COLOR_BORDERED.has(color),
        })
      }
      const otherCost = cell.otherCostCny || 0
      const otherUnpriced = cell.otherUnpricedRequests || 0
      const otherTokens = cell.otherTokens || 0
      // Same display-aware rule as the spending chart: a pure sub-cent
      // floating-point residual is not an "other" amount. Any real remainder
      // (unpriced requests, unattributed tokens) or a merged-model count beyond
      // the top twelve still shows the row so nothing is silently dropped.
      if (otherCostVisible(otherCost) || otherUnpriced > 0 || otherTokens > 0
        || (cell.otherModelCount || 0) > 0) {
        rows.push({
          key: 'other',
          kind: 'model',
          label: t('spending.other'),
          value: formatMoney(otherCost) + (otherUnpriced > 0 ? '+' : ''),
          tokens: otherTokens,
          color: 'var(--qwh-spending-model-other)',
          ink: false,
          neutral: true,
        })
      }
      return rows
    }

    // The day tooltip is non-modal: it follows the pointer, or for keyboard
    // users it is anchored just below the focused cell. Completed days show
    // date, then cost when the gateway supports it, then tokens and requests
    // (explicit zeros included); a partially priced day keeps the "+" and a
    // dedicated note directly under the amount. Future days show only the date
    // and the future hint, never fabricated zero usage or zero cost. When the
    // gateway advertises per-model detail, a compact model list follows the day
    // totals: the shared spending-section heading has no right-side token
    // column label. Each model then has name + spending on one line and the
    // spending chart's exact `Tokens n` detail on the next. The neutral "other"
    // remainder uses the same shape; there is no invented bottom divider.
    function heatmapTipRows(t, cell, costSupported, modelSupported) {
      if (cell.future) {
        return [
          { key: 'date', kind: 'date', value: cell.date },
          { key: 'future', kind: 'future', value: t('heatmap.future') },
        ]
      }
      const rows = [{ key: 'date', kind: 'date', value: cell.date }]
      if (costSupported) {
        rows.push({ key: 'cost', kind: 'row', label: t('heatmap.cost'), value: heatmapCostValue(cell) })
        if (cell.unpricedRequests > 0) {
          rows.push({ key: 'costUnknown', kind: 'note', value: t('heatmap.costUnknown') })
        }
      }
      rows.push(
        { key: 'tokens', kind: 'row', label: t('heatmap.tokensUnit'), value: formatNumber(cell.tokens) },
        { key: 'requests', kind: 'row', label: t('heatmap.requestsUnit'), value: formatNumber(cell.requests) },
      )
      if (!modelSupported) return rows
      const modelRows = heatmapModelTipRows(t, cell)
      if (modelRows.length === 0) return rows
      rows.push({
        key: 'models-title',
        kind: 'section',
        label: t('heatmap.modelsTitle'),
      })
      for (const row of modelRows) {
        rows.push(row, {
          key: row.key + '-tokens',
          kind: 'model-tokens',
          value: spendingModelTokenText(t, row),
        })
      }
      return rows
    }

    // Exact CSS box height for one cell's tooltip: every row is one 18px line
    // and the border-box adds 16px vertical padding plus 1px of border, so a
    // line count always maps to the pixel height used for clamping. The variant
    // is only ever capped when it carries a model list (a long list keeps its
    // own scroll container instead of escaping the viewport).
    function heatmapTipNaturalHeight(rowCount) {
      return rowCount * HEATMAP_TIP_LINE_HEIGHT + HEATMAP_TIP_CHROME
    }

    // The shared spending detail is 16px rather than the inherited 18px, and
    // its section adds 4px margin + 0.5px border + 4px padding around the text.
    // Derive the natural height from those actual row kinds instead of treating
    // every DOM line as 18px; plain day variants keep their exact old heights.
    function heatmapTipRowsHeight(rows) {
      return rows.reduce((height, row) => {
        if (row.kind === 'model-tokens') return height + HEATMAP_TIP_MODEL_DETAIL_HEIGHT
        if (row.kind === 'section') {
          return height + HEATMAP_TIP_LINE_HEIGHT + HEATMAP_TIP_SECTION_EXTRA_HEIGHT
        }
        return height + HEATMAP_TIP_LINE_HEIGHT
      }, HEATMAP_TIP_CHROME)
    }

    // Size of the tooltip box for one cell: the exact row count, the wider model
    // variant, and the viewport cap that keeps a long model list inside the
    // screen. It never changes the annual card: the box is a fixed overlay.
    function heatmapTipBox(t, cell, costSupported, modelSupported) {
      const rows = heatmapTipRows(t, cell, costSupported, modelSupported)
      // Only a day that really lists models uses the wider, capped variant; a
      // zero-usage or cost-only day keeps the exact legacy box even when the
      // gateway advertises the capability.
      const withModels = rows.some(row => row.kind === 'section')
      const natural = heatmapTipRowsHeight(rows)
      const viewport = heatmapViewportSize()
      const maxHeight = Math.max(
        heatmapTipNaturalHeight(2),
        Math.min(HEATMAP_TIP_MODELS_MAX_HEIGHT, (viewport.height || 0) - HEATMAP_TIP_EDGE * 2),
      )
      const height = withModels ? Math.min(natural, maxHeight) : natural
      return {
        rows,
        width: withModels ? HEATMAP_TIP_MODELS_WIDTH : HEATMAP_TIP_WIDTH,
        height,
        scrolls: natural > height,
      }
    }

    // The tooltip box is a fixed overlay whose exact size is computed before
    // paint (200x71 for a plain day, 200x53 for future days, 200x89/107 with
    // cost, and the wider capped model variant), so the position can be clamped
    // without ever crossing a viewport edge.
    function heatmapViewportSize() {
      const width = typeof window !== 'undefined' && window !== null
        && typeof window.innerWidth === 'number' && window.innerWidth > 0 ? window.innerWidth : 0
      const height = typeof window !== 'undefined' && window !== null
        && typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : 0
      return { width, height }
    }

    function clampHeatmapTip(x, y, viewport, tipSize) {
      const size = tipSize !== null && tipSize !== undefined && typeof tipSize === 'object'
        ? tipSize : { width: HEATMAP_TIP_WIDTH, height: HEATMAP_TIP_HEIGHT }
      const width = typeof size.width === 'number' && size.width > 0 ? size.width : HEATMAP_TIP_WIDTH
      const height = typeof size.height === 'number' && size.height > 0 ? size.height : HEATMAP_TIP_HEIGHT
      const maxX = Math.max(HEATMAP_TIP_EDGE, viewport.width - width - HEATMAP_TIP_EDGE)
      const maxY = Math.max(HEATMAP_TIP_EDGE, viewport.height - height - HEATMAP_TIP_EDGE)
      return {
        x: Math.max(HEATMAP_TIP_EDGE, Math.min(x, maxX)),
        y: Math.max(HEATMAP_TIP_EDGE, Math.min(y, maxY)),
      }
    }

    // Pointer placement prefers the bottom-right quadrant and flips to the
    // left/above when that quadrant would overflow, then clamps both axes.
    function pointerHeatmapTip(event, tipSize) {
      const size = tipSize !== null && tipSize !== undefined && typeof tipSize === 'object'
        ? tipSize : { width: HEATMAP_TIP_WIDTH, height: HEATMAP_TIP_HEIGHT }
      const width = typeof size.width === 'number' && size.width > 0 ? size.width : HEATMAP_TIP_WIDTH
      const height = typeof size.height === 'number' && size.height > 0 ? size.height : HEATMAP_TIP_HEIGHT
      const viewport = heatmapViewportSize()
      const clientX = event !== null && event !== undefined
        && typeof event.clientX === 'number' && Number.isFinite(event.clientX) ? event.clientX : 0
      const clientY = event !== null && event !== undefined
        && typeof event.clientY === 'number' && Number.isFinite(event.clientY) ? event.clientY : 0
      let x = clientX + HEATMAP_TIP_OFFSET
      let y = clientY + HEATMAP_TIP_OFFSET
      if (x + width > viewport.width - HEATMAP_TIP_EDGE) {
        x = clientX - width - HEATMAP_TIP_OFFSET
      }
      if (y + height > viewport.height - HEATMAP_TIP_EDGE) {
        y = clientY - height - HEATMAP_TIP_OFFSET
      }
      return clampHeatmapTip(x, y, viewport, size)
    }

    // Keyboard placement anchors to the focused cell's viewport rect, so the
    // same detail appears next to the cell without any pointer involvement.
    function focusHeatmapTip(event, tipSize) {
      // Only completed days are keyboard focusable, but their tooltip size still
      // depends on cost support/pricing completeness and the model list, so the
      // caller passes the exact box size for the flip and clamp.
      const size = tipSize !== null && tipSize !== undefined && typeof tipSize === 'object'
        ? tipSize : { width: HEATMAP_TIP_WIDTH, height: HEATMAP_TIP_HEIGHT }
      const height = typeof size.height === 'number' && size.height > 0 ? size.height : HEATMAP_TIP_HEIGHT
      const viewport = heatmapViewportSize()
      const target = event !== null && event !== undefined ? event.currentTarget : null
      const rect = target !== null && target !== undefined
        && typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null
      if (rect === null || rect === undefined || !Number.isFinite(rect.left)
        || !Number.isFinite(rect.bottom) || !Number.isFinite(rect.top)) {
        return { x: HEATMAP_TIP_EDGE, y: HEATMAP_TIP_EDGE }
      }
      let x = rect.left
      let y = rect.bottom + HEATMAP_TIP_FOCUS_GAP
      if (y + height > viewport.height - HEATMAP_TIP_EDGE) {
        y = rect.top - height - HEATMAP_TIP_FOCUS_GAP
      }
      return clampHeatmapTip(x, y, viewport, size)
    }

    // Geometry for the fixed account-picker popup, computed from the trigger's
    // viewport rect before the DOM exists. It prefers the space below the
    // button, flips above when the lower half would overflow, is right-aligned
    // to the button, follows the button's width inside 208-240px and keeps an
    // 8px viewport margin on every edge. A long account list is capped at
    // 320px (and never taller than the viewport) and scrolls internally.
    function heatmapPickerBox(rect, itemCount) {
      const viewport = heatmapViewportSize()
      const viewportWidth = viewport.width > 0 ? viewport.width : 1280
      const viewportHeight = viewport.height > 0 ? viewport.height : 800
      const rectLeft = rect !== null && rect !== undefined && Number.isFinite(rect.left)
        ? rect.left : HEATMAP_PICKER_EDGE
      const rectRight = rect !== null && rect !== undefined && Number.isFinite(rect.right)
        ? rect.right : rectLeft + HEATMAP_PICKER_WIDTH_MIN
      const rectTop = rect !== null && rect !== undefined && Number.isFinite(rect.top)
        ? rect.top : HEATMAP_PICKER_EDGE
      const rectBottom = rect !== null && rect !== undefined && Number.isFinite(rect.bottom)
        ? rect.bottom : rectTop
      const rectWidth = rect !== null && rect !== undefined && Number.isFinite(rect.width)
        ? rect.width : HEATMAP_PICKER_WIDTH_MIN
      const width = Math.max(HEATMAP_PICKER_WIDTH_MIN,
        Math.min(HEATMAP_PICKER_WIDTH_MAX, rectWidth))
      const count = Number.isFinite(itemCount) && itemCount > 0 ? Math.floor(itemCount) : 1
      // Border-box: 34px options + 2 x 6px padding + the 1px total 0.5px border,
      // capped at 320px and never taller than the viewport minus both margins.
      const contentHeight = count * HEATMAP_PICKER_ITEM_HEIGHT
        + HEATMAP_PICKER_PADDING * 2 + HEATMAP_PICKER_BORDER
      const availableHeight = Math.max(1, viewportHeight - HEATMAP_PICKER_EDGE * 2)
      const maxHeight = Math.max(1,
        Math.min(HEATMAP_PICKER_MAX_HEIGHT, contentHeight, availableHeight))
      const maxLeft = Math.max(HEATMAP_PICKER_EDGE, viewportWidth - width - HEATMAP_PICKER_EDGE)
      const left = Math.max(HEATMAP_PICKER_EDGE, Math.min(rectRight - width, maxLeft))
      const below = rectBottom + HEATMAP_PICKER_GAP
      const above = rectTop - HEATMAP_PICKER_GAP - maxHeight
      const top = below + maxHeight <= viewportHeight - HEATMAP_PICKER_EDGE
        ? below
        : above >= HEATMAP_PICKER_EDGE ? above : below
      const maxTop = Math.max(HEATMAP_PICKER_EDGE, viewportHeight - maxHeight - HEATMAP_PICKER_EDGE)
      return {
        left: Math.round(left),
        top: Math.round(Math.max(HEATMAP_PICKER_EDGE, Math.min(top, maxTop))),
        width: Math.round(width),
        maxHeight: Math.round(maxHeight),
      }
    }

    // Spending bar detail text: one aria-label per bucket with the period,
    // spend (a trailing + marks buckets containing unpriced records), tokens
    // and request count. Future buckets never claim fabricated zeros.
    function spendingRangeLabel(bucket, range) {
      if (range === 'today') {
        return bucket.label + ' ~ ' + String(bucket.hour + 1).padStart(2, '0') + ':00'
      }
      return bucket.date
    }

    function spendingCostText(bucket) {
      return formatMoney(bucket.costCny) + (bucket.unpricedRequests > 0 ? '+' : '')
    }

    // Token detail for one retained model row. Only called when the payload
    // advertised `modelTokenBreakdownSupported`. The tooltip shows exactly the
    // model's spending amount and its total tokens: no prompt/completion/cache
    // split is shown (cache-hit prompt tokens are already inside the record's
    // total and are never added again).
    function spendingModelTokenText(t, row) {
      return t('spending.modelTokens') + ' ' + formatNumber(row.tokens)
    }

    function spendingTokenBreakdownOf(model) {
      return model !== null && model !== undefined
        && model.modelTokenBreakdownSupported === true
    }

    function spendingBarText(t, bucket, range, model, stacked) {
      const label = spendingRangeLabel(bucket, range)
      if (bucket.future) return t('spending.future') + ' · ' + label
      const base = label + ' · ' + t('spending.cost') + ' ' + spendingCostText(bucket)
        + ' · ' + formatNumber(bucket.tokens) + ' ' + t('heatmap.tokensUnit')
        + ' · ' + formatNumber(bucket.requests) + ' ' + t('heatmap.requestsUnit')
      if (!stacked || model === null || model === undefined || model.modelBreakdownSupported !== true) {
        return base
      }
      return base + ' · ' + spendingModelBreakdownText(t, bucket, model)
    }

    // Split one bucket's bounded model rows into the five scope-wide top models
    // and everything else. The gateway already caps the row at 12 models; the
    // client only decides which ones get their own segment.
    function spendingBucketModelRows(bucket, model) {
      const rows = Array.isArray(bucket.models) ? bucket.models : []
      const topSet = new Set(model.topModels.map(row => row.model))
      const topRows = model.topModels.map(top => {
        const row = rows.find(candidate => candidate.model === top.model)
        return {
          model: top.model,
          costCny: row === undefined ? 0 : row.costCny,
          unpricedRequests: row === undefined ? 0 : row.unpricedRequests,
          tokens: row === undefined ? 0 : row.tokens,
          colorIndex: top.colorIndex,
        }
      })
      return {
        topRows,
        otherModels: rows.filter(row => !topSet.has(row.model)),
      }
    }

    function spendingModelColor(row) {
      // A brand override (contract §5.3) arrives as a literal color; every other
      // model keeps its numeric deterministic palette slot.
      if (typeof row.colorIndex === 'string') return row.colorIndex
      const index = Number.isSafeInteger(row.colorIndex) && row.colorIndex >= 0
        ? row.colorIndex
        : core.spendingModelColorIndex(row.model)
      return 'var(--qwh-spending-model-' + index + ')'
    }

    // A brand segment whose override is flagged `border: true` would dissolve into
    // the dark theme card, so it draws a 1px DSH border token inside itself
    // (contract §5.3). The color list comes from the same core override table
    // that assigns the colors; no current override needs it.
    const MODEL_COLOR_BORDERED = Object.freeze(new Set(
      core.MODEL_COLOR_OVERRIDES
        .filter(override => override.border === true)
        .map(override => override.color),
    ))
    const MODEL_COLOR_BORDER_SHADOW = 'inset 0 0 0 1px var(--dsw-alias-border-l2)'

    // An "other" cost only exists for the user when it is visible at the rounding
    // precision the tooltip prints. A day/bucket amount is accumulated record by
    // record while the per-model rows are summed per model, so `total - listed`
    // can leave a positive floating-point residual far below ¥0.01 (observed live
    // on the spending chart: 243.31741004000017 - 243.31741004000014 = 2.8e-14).
    // `formatMoney` would print that as ¥0.00 while a stacked segment paints a
    // sub-pixel sliver, so neither chart may invent an empty "other" row for it.
    // A genuinely small remainder (<1 cent) that belongs to real models, tokens,
    // unpriced requests or overflow records is still announced through those
    // fields, never dropped. Shared by the spending chart and the annual heatmap.
    function otherCostVisible(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      return Math.round(value * 100) > 0
    }

    // Per-bucket stack segments in top-five order: visible top models first, the
    // neutral "other" remainder last. The weight is the segment's own value in
    // the active metric (`costCny` for the spending bars, `tokens` for the token
    // bars), so the children always fill the bar exactly; "other" is the bucket
    // total minus the top models, which absorbs every remaining model, the
    // gateway overflow aggregate and floating-point residual in one place. The
    // top-five model set always comes from the known-spend ranking: switching
    // the metric never re-ranks or repaints the segments (contract §5.3/§5.4).
    function spendingBucketSegments(t, bucket, model, metric) {
      if (bucket.future || model.modelBreakdownSupported !== true) return []
      const tokenMetric = metric === 'tokens'
      // Token-proportional stacking needs per-model token detail; without it the
      // caller disables the toggle and renders monochrome token bars instead of
      // inventing weights from spending.
      if (tokenMetric && model.modelTokenBreakdownSupported !== true) return []
      const { topRows } = spendingBucketModelRows(bucket, model)
      const visible = topRows.filter(row => (tokenMetric ? row.tokens : row.costCny) > 0)
      const segments = visible.map(row => {
        const background = spendingModelColor(row)
        return {
          key: 'model-' + row.model,
          label: row.model,
          weight: tokenMetric ? row.tokens : row.costCny,
          background,
          bordered: MODEL_COLOR_BORDERED.has(background),
          neutral: false,
        }
      })
      const otherCost = bucket.otherCostCny || 0
      const otherTokens = bucket.otherTokens || 0
      const otherWeight = tokenMetric ? otherTokens : otherCost
      // Same display-aware rule as the tooltip, so a floating-point residual can
      // never show up in only one of the two places.
      const otherVisible = tokenMetric ? otherTokens > 0 : otherCostVisible(otherCost)
      if (otherVisible) {
        segments.push({
          key: 'other',
          label: t('spending.other'),
          weight: otherWeight,
          background: 'var(--qwh-spending-model-other)',
          bordered: false,
          neutral: true,
        })
      }
      return segments
    }

    function spendingModelBreakdownText(t, bucket, model) {
      const { topRows, otherModels } = spendingBucketModelRows(bucket, model)
      const withTokens = spendingTokenBreakdownOf(model)
      const parts = []
      for (const row of topRows) {
        if (row.costCny === 0 && row.unpricedRequests === 0) continue
        parts.push(row.model + ' ' + formatMoney(row.costCny) + (row.unpricedRequests > 0 ? '+' : '')
          + (row.unpricedRequests > 0
            ? ' ' + t('spending.unpricedShort') + ' ' + formatNumber(row.unpricedRequests) : '')
          + (withTokens ? ' · ' + spendingModelTokenText(t, row) : ''))
      }
      const otherCost = bucket.otherCostCny || 0
      const otherUnpriced = bucket.otherUnpricedRequests || 0
      const otherTokens = bucket.otherTokens || 0
      const overflowRecords = bucket.overflowRecords || 0
      // A zero-priced model (or unreadable/overflowed records) can leave only
      // tokens in "other": that remainder must still be announced instead of
      // silently dropping the unattributed token count. A pure sub-cent
      // floating-point residual is not an "other" amount at all and is skipped.
      if (otherCostVisible(otherCost) || otherUnpriced > 0 || otherTokens > 0
        || otherModels.length > 0 || overflowRecords > 0) {
        parts.push(t('spending.other') + ' ' + formatMoney(otherCost) + (otherUnpriced > 0 ? '+' : '')
          + (withTokens
            ? ' · ' + t('spending.modelTokens') + ' ' + formatNumber(bucket.otherTokens || 0)
            : ''))
        if (otherModels.length > 0) {
          parts.push(t('spending.otherContains') + ' ' + otherModels.map(row =>
            row.model + ' ' + formatMoney(row.costCny) + (row.unpricedRequests > 0 ? '+' : '')
            + (withTokens ? ' · ' + t('spending.modelTokens') + ' ' + formatNumber(row.tokens) : ''))
            .join(t('spending.listSeparator')))
        }
        if (overflowRecords > 0) {
          parts.push(t('spending.overflowNotePrefix') + overflowRecords + t('spending.overflowNoteSuffix'))
        }
      }
      if (parts.length === 0) parts.push(t('spending.modelEmpty'))
      const detail = t('spending.modelsLabel') + ' ' + parts.join(' · ')
      return withTokens ? detail : detail + ' · ' + t('spending.modelTokensUnsupported')
    }

    function spendingTipRows(t, bucket, range, options) {
      const label = spendingRangeLabel(bucket, range)
      if (bucket.future) {
        return [
          { key: 'date', kind: 'date', value: label },
          { key: 'future', kind: 'future', value: t('spending.future') },
        ]
      }
      const rows = [
        { key: 'date', kind: 'date', value: label },
        { key: 'cost', kind: 'row', label: t('spending.cost'), value: spendingCostText(bucket) },
        { key: 'tokens', kind: 'row', label: t('heatmap.tokensUnit'), value: formatNumber(bucket.tokens) },
        { key: 'requests', kind: 'row', label: t('heatmap.requestsUnit'), value: formatNumber(bucket.requests) },
      ]
      const model = options === undefined || options === null ? null : options.model
      const stacked = options !== undefined && options !== null && options.stacked === true
        && model !== null && model !== undefined && model.modelBreakdownSupported === true
      if (!stacked) return rows
      rows.push({ key: 'models-title', kind: 'section', value: t('spending.modelsTitle') })
      const withTokens = spendingTokenBreakdownOf(model)
      const { topRows, otherModels } = spendingBucketModelRows(bucket, model)
      const visibleTop = topRows.filter(row => row.costCny > 0 || row.unpricedRequests > 0)
      for (const row of visibleTop) {
        rows.push({
          key: 'model-' + row.model,
          kind: 'model',
          label: row.model,
          color: spendingModelColor(row),
          value: formatMoney(row.costCny) + (row.unpricedRequests > 0 ? '+' : ''),
          unpricedRequests: row.unpricedRequests,
        })
        // One compact secondary line per model with only its total tokens;
        // prompt/completion/cache are not broken out any more. It follows the
        // model row so the cost stays the primary value and the tooltip order is
        // unchanged.
        if (withTokens) {
          rows.push({
            key: 'model-tokens-' + row.model,
            kind: 'detail',
            value: spendingModelTokenText(t, row),
          })
        }
      }
      const otherCost = bucket.otherCostCny || 0
      const otherUnpriced = bucket.otherUnpricedRequests || 0
      const otherTokens = bucket.otherTokens || 0
      const overflowRecords = bucket.overflowRecords || 0
      // The token remainder counts too: a legal zero-priced model can leave only
      // tokens under "other", and hiding that row would drop the unattributed
      // token count from the tooltip and the accessible name. A pure sub-cent
      // floating-point residual (prints as ¥0.00, paints a sub-pixel sliver) is
      // not an "other" amount: hide it here exactly like the stacked segment,
      // while every real remainder still shows through the model/overflow rows.
      const hasOther = otherCostVisible(otherCost) || otherUnpriced > 0
        || (withTokens && otherTokens > 0) || otherModels.length > 0 || overflowRecords > 0
      if (hasOther) {
        rows.push({
          key: 'other',
          kind: 'model',
          label: t('spending.other'),
          color: 'var(--qwh-spending-model-other)',
          value: formatMoney(otherCost) + (otherUnpriced > 0 ? '+' : ''),
          unpricedRequests: otherUnpriced,
        })
        if (withTokens) {
          rows.push({
            key: 'other-tokens',
            kind: 'detail',
            value: t('spending.modelTokens') + ' ' + formatNumber(bucket.otherTokens || 0),
          })
        }
        if (otherModels.length > 0) {
          rows.push({
            key: 'other-models',
            kind: 'detail',
            value: t('spending.otherContains') + ' ' + otherModels.map(row =>
              row.model + ' ' + formatMoney(row.costCny) + (row.unpricedRequests > 0 ? '+' : '')
              + (withTokens ? ' · ' + t('spending.modelTokens') + ' ' + formatNumber(row.tokens) : ''))
              .join(' · '),
          })
        }
        if (overflowRecords > 0) {
          rows.push({
            key: 'other-overflow',
            kind: 'note',
            value: t('spending.overflowNotePrefix') + overflowRecords + t('spending.overflowNoteSuffix'),
          })
        }
      }
      if (visibleTop.length === 0 && !hasOther) {
        rows.push({ key: 'models-empty', kind: 'note', value: t('spending.modelEmpty') })
      }
      if (!withTokens) {
        rows.push({ key: 'models-token-note', kind: 'note', value: t('spending.modelTokensUnsupported') })
      }
      return rows
    }

    // Sparse x labels that cannot overlap: today 00/06/12/18/23, 7d every day,
    // 30d every fifth day plus the last one.
    function spendingXLabel(range, bucket, index, count) {
      if (range === '7d') return bucket.label
      if (range === '30d') return index % 5 === 0 || index === count - 1 ? bucket.label : ''
      return bucket.hour % 6 === 0 || bucket.hour === 23 ? bucket.label : ''
    }

    function clampSpendingTip(x, y, viewport, tipHeight, tipWidth) {
      const rawHeight = typeof tipHeight === 'number' && tipHeight > 0 ? tipHeight : SPENDING_TIP_HEIGHT
      const requestedWidth = typeof tipWidth === 'number' && tipWidth > 0
        ? tipWidth : SPENDING_TIP_WIDTH
      const width = Math.min(requestedWidth, Math.max(1, viewport.width - SPENDING_TIP_EDGE * 2))
      const height = Math.min(rawHeight, Math.max(1, viewport.height - SPENDING_TIP_EDGE * 2))
      const maxX = Math.max(SPENDING_TIP_EDGE, viewport.width - width - SPENDING_TIP_EDGE)
      const maxY = Math.max(SPENDING_TIP_EDGE, viewport.height - height - SPENDING_TIP_EDGE)
      return {
        x: Math.max(SPENDING_TIP_EDGE, Math.min(x, maxX)),
        y: Math.max(SPENDING_TIP_EDGE, Math.min(y, maxY)),
      }
    }

    function pointerSpendingTip(event, tipHeight, tipWidth) {
      const viewport = heatmapViewportSize()
      const requestedWidth = typeof tipWidth === 'number' && tipWidth > 0
        ? tipWidth : SPENDING_TIP_WIDTH
      const width = Math.min(requestedWidth, Math.max(1, viewport.width - SPENDING_TIP_EDGE * 2))
      const height = Math.min(
        typeof tipHeight === 'number' && tipHeight > 0 ? tipHeight : SPENDING_TIP_HEIGHT,
        Math.max(1, viewport.height - SPENDING_TIP_EDGE * 2),
      )
      const clientX = event !== null && event !== undefined
        && typeof event.clientX === 'number' && Number.isFinite(event.clientX) ? event.clientX : 0
      const clientY = event !== null && event !== undefined
        && typeof event.clientY === 'number' && Number.isFinite(event.clientY) ? event.clientY : 0
      let x = clientX + SPENDING_TIP_OFFSET
      let y = clientY + SPENDING_TIP_OFFSET
      if (x + width > viewport.width - SPENDING_TIP_EDGE) {
        x = clientX - width - SPENDING_TIP_OFFSET
      }
      if (y + height > viewport.height - SPENDING_TIP_EDGE) {
        y = clientY - height - SPENDING_TIP_OFFSET
      }
      return clampSpendingTip(x, y, viewport, height, width)
    }

    function focusSpendingTip(event, tipHeight, tipWidth) {
      const viewport = heatmapViewportSize()
      const requestedWidth = typeof tipWidth === 'number' && tipWidth > 0
        ? tipWidth : SPENDING_TIP_WIDTH
      const width = Math.min(requestedWidth, Math.max(1, viewport.width - SPENDING_TIP_EDGE * 2))
      const height = typeof tipHeight === 'number' && tipHeight > 0 ? tipHeight : SPENDING_TIP_HEIGHT
      const target = event !== null && event !== undefined ? event.currentTarget : null
      const rect = target !== null && target !== undefined
        && typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null
      if (rect === null || rect === undefined || !Number.isFinite(rect.left)
        || !Number.isFinite(rect.bottom) || !Number.isFinite(rect.top)) {
        return { x: SPENDING_TIP_EDGE, y: SPENDING_TIP_EDGE }
      }
      let x = rect.left
      let y = rect.bottom + SPENDING_TIP_FOCUS_GAP
      if (y + height > viewport.height - SPENDING_TIP_EDGE) {
        y = rect.top - height - SPENDING_TIP_FOCUS_GAP
      }
      return clampSpendingTip(x, y, viewport, height, width)
    }

    // Stateless spending chart tree: y axis + gridlines + one focusable slot per
    // bucket. The whole column (not only the painted bar) is the hover/focus
    // target so zero-spend periods stay inspectable; future slots answer the
    // pointer with a future-only tooltip but never join the tab order.
    function buildSpendingChart(options) {
      const {
        model, t, activeKey, onBarMouseEnter, onBarMouseMove, onBarFocus,
        onBarKeyDown, onChartMouseLeave, onChartBlur, barRefOf, stacked, metric, tipNode,
      } = options
      const tokenMetric = metric === 'tokens'
      // Both bar height and stacked segments read the same metric; token
      // stacking additionally needs per-model token detail.
      const stackedActive = stacked === true && model.modelBreakdownSupported === true
        && (!tokenMetric || model.modelTokenBreakdownSupported === true)
      const max = tokenMetric ? model.maxTokens : model.maxCostCny
      const formatAxisValue = tokenMetric ? formatCompactNumber : formatMoney
      const yLabels = [max > 0 ? formatAxisValue(max) : '0', max > 0 ? formatAxisValue(max / 2) : '0', '0']
      const slotMin = model.range === 'today' ? 14 : 22
      const minWidth = model.buckets.length * slotMin + (model.buckets.length - 1) * 4
      const bars = model.buckets.map((bucket, index) => {
        const value = tokenMetric ? bucket.tokens : bucket.costCny
        const percent = max > 0 && !bucket.future
          ? Math.round((value / max) * 10000) / 100
          : 0
        const segments = stackedActive ? spendingBucketSegments(t, bucket, model, metric) : []
        const props = {
          key: bucket.key,
          className: 'qwh-pool-spending-slot'
            + (bucket.future ? ' qwh-pool-spending-slot-future' : ''),
          ref: barRefOf(bucket.key),
        }
        if (bucket.future) {
          props['aria-disabled'] = true
          props.onMouseEnter = event => { onBarMouseEnter(bucket, event) }
          props.onMouseMove = event => { onBarMouseMove(bucket, event) }
        } else {
          props.role = 'img'
          props.tabIndex = bucket.key === activeKey ? 0 : -1
          props['aria-label'] = spendingBarText(t, bucket, model.range, model, stackedActive)
          props.onMouseEnter = event => { onBarMouseEnter(bucket, event) }
          props.onMouseMove = event => { onBarMouseMove(bucket, event) }
          props.onFocus = event => { onBarFocus(bucket, event) }
          props.onKeyDown = event => { onBarKeyDown(bucket, index, event) }
        }
        return h('div', props,
          h('div', { className: 'qwh-pool-spending-bar-area', 'aria-hidden': true },
            bucket.future ? null : h('div', {
              className: 'qwh-pool-spending-bar'
                + (segments.length > 0 ? ' qwh-pool-spending-bar-stacked' : ''),
              style: { height: percent + '%' },
            }, segments.map(segment => h('span', {
              key: segment.key,
              className: 'qwh-pool-spending-segment',
              style: {
                flexGrow: segment.weight,
                flexBasis: '0px',
                flexShrink: 0,
                background: segment.background,
                ...(segment.bordered ? { boxShadow: MODEL_COLOR_BORDER_SHADOW } : {}),
              },
            }))),
          ),
          h('span', { className: 'qwh-pool-spending-xlabel', 'aria-hidden': true },
            spendingXLabel(model.range, bucket, index, model.buckets.length)),
        )
      })
      return h('div', { className: 'qwh-pool-spending-chart' },
        h('div', { className: 'qwh-pool-spending-yaxis', 'aria-hidden': true },
          yLabels.map((text, index) => h('span', { key: 'y-' + index }, text))),
        h('div', { className: 'qwh-pool-spending-scroll' },
          h('div', { className: 'qwh-pool-spending-plot', style: { minWidth: minWidth + 'px' } },
            h('div', { className: 'qwh-pool-spending-gridlines', 'aria-hidden': true },
              [0, 1, 2].map(index => h('span', { key: 'grid-' + index, className: 'qwh-pool-spending-gridline' }))),
            h('div', {
              className: 'qwh-pool-spending-bars'
                + (model.range === '7d' ? ' qwh-pool-spending-bars-week' : ''),
              role: 'group',
              'aria-label': t(tokenMetric ? 'spending.chartLabel.tokens' : 'spending.chartLabel'),
              onMouseLeave: () => { onChartMouseLeave() },
              onBlur: event => { onChartBlur(event) },
            }, bars, tipNode),
          ),
        ),
      )
    }

    // Stateless chart tree. All state and handlers live in Dashboard so hover,
    // focus and the roving tab stop update the real component instead of a
    // nested component instance.
    function buildHeatmapChart(options) {
      const {
        model, t, activeDate, onCellMouseEnter, onCellMouseMove, onCellFocus,
        onCellKeyDown, onGridMouseLeave, onGridBlur, cellRefOf,
      } = options
      const months = model.monthSegments.map(segment => h('span', {
        key: 'month-' + segment.weekIndex,
        className: 'qwh-pool-heatmap-month',
        style: { gridColumn: (segment.weekIndex + 1) + ' / span ' + segment.span },
        // A single-week band (~14px) cannot hold "11月"/"Nov" without clipping
        // it into a broken fragment, so it keeps its column slot but renders no
        // text. Bands of two or more columns are always wide enough.
      }, segment.span < 2 ? '' : t('heatmap.month.' + segment.month)))
      const weekdays = model.weekdayRows.map(row => h('span', {
        key: 'weekday-' + row.weekday,
        className: 'qwh-pool-heatmap-weekday',
        'aria-hidden': true,
      }, row.labelKey === null ? '' : t(row.labelKey)))
      const cells = model.cells.map(cell => {
        const className = 'qwh-pool-heatmap-cell'
          + (cell.future ? ' qwh-pool-heatmap-cell-future' : ' qwh-pool-heatmap-level-' + cell.level)
        const label = heatmapCellText(t, cell, model.costSupported, model.modelBreakdownSupported)
        const props = {
          key: cell.date,
          className,
          role: 'gridcell',
          dateTime: cell.date,
          // The custom tooltip owns the visible detail; a native `title`
          // tooltip would duplicate it a second later, so the accessible name
          // lives in aria-label only.
          'aria-label': label,
          'aria-rowindex': cell.weekday + 1,
          'aria-colindex': cell.weekIndex + 1,
          // Stable per-date callback: React re-runs a changed ref function on
          // every commit, so caching it by date avoids 742 ref detach/attach
          // calls per pointer-driven re-render.
          ref: cellRefOf(cell.date),
        }
        // Completed days open the shared tooltip and join the roving tab order;
        // future cells also answer the pointer (future-only tooltip) but are
        // never focusable and never claim the single tab stop.
        if (cell.future) {
          props['aria-disabled'] = true
          props.onMouseEnter = event => { onCellMouseEnter(cell, event) }
          props.onMouseMove = event => { onCellMouseMove(cell, event) }
        } else {
          props.tabIndex = cell.date === activeDate ? 0 : -1
          props.onMouseEnter = event => { onCellMouseEnter(cell, event) }
          props.onMouseMove = event => { onCellMouseMove(cell, event) }
          props.onFocus = event => { onCellFocus(cell, event) }
          props.onKeyDown = event => { onCellKeyDown(cell, event) }
        }
        return h('time', props)
      })
      return h('div', { className: 'qwh-pool-heatmap-chart' },
        h('div', { className: 'qwh-pool-heatmap-months-row' },
          h('span', { className: 'qwh-pool-heatmap-weekday-spacer', 'aria-hidden': true }),
          h('div', { className: 'qwh-pool-heatmap-months', 'aria-hidden': true }, months),
        ),
        h('div', { className: 'qwh-pool-heatmap-main' },
          h('div', { className: 'qwh-pool-heatmap-weekdays', 'aria-hidden': true }, weekdays),
          h('div', {
            className: 'qwh-pool-heatmap-grid',
            role: 'grid',
            'aria-label': t('heatmap.gridLabel'),
            'aria-rowcount': 7,
            'aria-colcount': 53,
            onMouseLeave: event => { onGridMouseLeave(event) },
            onBlur: event => { onGridBlur(event) },
          }, cells),
        ),
      )
    }

    function PoolIcon(props) {
      const size = props.size || 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('ellipse', { cx: 10, cy: 6, rx: 7, ry: 3 }),
        h('path', { d: 'M3 6v9c0 1.65 3.13 3 7 3 1.15 0 2.23-.13 3.16-.37M3 10.5c0 1.65 3.13 3 7 3 1.15 0 2.23-.13 3.16-.37M17 6v5' }),
        h('path', { d: 'M17.2 15.1c.2-1.25 1.15-2.1 2.45-2.1 1.35 0 2.35.9 2.35 2.1 0 1.65-1.75 1.55-1.75 3.1' }),
        h('path', { d: 'M18.25 20.75h.01', strokeWidth: 2.5 }),
      )
    }

    function RefreshIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4' }))
    }

    function BackIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M15 5l-7 7 7 7M8 12h12' }))
    }

    function GripIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true,
      },
        h('circle', { cx: 9, cy: 6, r: 1.4 }), h('circle', { cx: 15, cy: 6, r: 1.4 }),
        h('circle', { cx: 9, cy: 12, r: 1.4 }), h('circle', { cx: 15, cy: 12, r: 1.4 }),
        h('circle', { cx: 9, cy: 18, r: 1.4 }), h('circle', { cx: 15, cy: 18, r: 1.4 }),
      )
    }

    // Chevron for the custom account picker trigger, so the pill still reads as
    // a dropdown now that no native select arrow exists.
    function ChevronDownIcon() {
      return h('svg', {
        width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M6 9l6 6 6-6' }))
    }

    // Business-colored check for the selected row of the custom account picker.
    function CheckIcon() {
      return h('svg', {
        width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M5 12.5l4.5 4.5L19 7' }))
    }

    function StatusPill({ status, t }) {
      return h('span', { className: 'qwh-pool-status qwh-pool-status-' + status },
        h('span', { className: 'qwh-pool-dot', 'aria-hidden': true }),
        t('status.' + status),
      )
    }

    function ActivePill({ t }) {
      return h('span', { className: 'qwh-pool-status qwh-pool-status-active' },
        h('span', { className: 'qwh-pool-dot', 'aria-hidden': true }),
        t('account.active'),
      )
    }

    // Queue-position marker for the second selectable account. Current
    // gateways send active/preferred on different rows; a legacy response that
    // sets both on one account still renders only the 使用中 pill.
    function PreferredPill({ t }) {
      return h('span', { className: 'qwh-pool-status qwh-pool-status-preferred' },
        h('span', { className: 'qwh-pool-dot', 'aria-hidden': true }),
        t('account.preferred'),
      )
    }

    function ArchivedPill({ t }) {
      return h('span', { className: 'qwh-pool-status qwh-pool-status-archived' },
        h('span', { className: 'qwh-pool-dot', 'aria-hidden': true }),
        t('account.archived'),
      )
    }

    // One account row, laid out by CSS grid. It has no always-visible
    // management buttons: right-click, Shift+F10 / the ContextMenu key, or
    // Enter/Space on the focused card opens the account menu, Alt+ArrowUp/Down
    // reorders it, and calibration edits the balance in place.
    function AccountRow(props) {
      const {
        account, index, phase, canReorder, dragging, floating,
        editing, menuOpen, t, onContextMenu, onRowKeyDown, onRowRef,
        onEditChange, onEditCommit, onEditCancel, onEditBlur,
        onHandlePointerDown,
      } = props
      const connected = phase === 'ready'
      const archived = account.archived === true
      // Disabled and exhausted rows both live in the archived view and share its
      // layout (contract §1/§6); the reason is expressed by the pill only.
      const parked = core.isParkedAccount(account)
      // Only necessary warnings remain: estimation issues. A negative estimate
      // is shown as the number itself (plus the 估算 badge) and never as an
      // extra caption under the row.
      let estimateHint = null
      if (!connected) estimateHint = 'account.estimateDisconnected'
      else if (account.estimateIssue) estimateHint = 'account.' + account.estimateIssue
      const draggable = canReorder && !floating
      const inert = floating || dragging
      const className = 'qwh-pool-account'
        + (account.active ? ' qwh-pool-account-active' : '')
        + (parked ? ' qwh-pool-account-archived' : '')
        + (dragging ? ' qwh-pool-account-dragging' : '')
        + (floating ? ' qwh-pool-account-floating' : '')
      const inputError = editing && editing.error ? editing.error : null
      return h('article', {
        className,
        'aria-label': account.name,
        'aria-haspopup': inert ? undefined : 'menu',
        'aria-expanded': inert ? undefined : menuOpen === true,
        'aria-hidden': inert ? true : undefined,
        'data-qwh-account-id': floating ? undefined : account.id,
        tabIndex: inert ? -1 : 0,
        ref: floating ? undefined : node => { onRowRef(account.id, node) },
        onContextMenu: inert ? undefined : event => { onContextMenu(account, event) },
        onKeyDown: inert ? undefined : event => {
          // Keep the browser's native context menu for keys pressed inside the
          // in-place balance input, so paste and selection still work.
          if (isEditableEventTarget(event)) return
          onRowKeyDown(account, event)
        },
      },
        h('span', {
          className: 'qwh-pool-handle' + (draggable || floating ? '' : ' qwh-pool-handle-disabled'),
          title: t('account.dragHandle'),
          'aria-hidden': true,
          // Only the handle starts a pointer drag; the row article has no
          // native draggable attribute and never produces an HTML5 drag image.
          // Pointer capture lives on the stable page root instead of this
          // handle, because React reorders rows during the drag preview.
          onPointerDown: draggable
            ? event => { onHandlePointerDown(account, event) }
            : undefined,
        }, h(GripIcon)),
        !parked ? h('span', {
          className: 'qwh-pool-priority', title: t('account.priority'),
        }, String(index + 1)) : null,
        h('div', { className: 'qwh-pool-account-identity' },
          h('h3', { className: 'qwh-pool-account-name' }, account.name),
          h('span', { className: 'qwh-pool-key' }, account.keySuffix ? '…' + account.keySuffix : '—'),
        ),
        h('div', { className: 'qwh-pool-account-state' },
          archived ? h(ArchivedPill, { t }) : null,
          // Queue positions: the first selectable account shows 使用中, the
          // second shows 优先. Legacy responses that set both on one account
          // collapse to the single 使用中 pill.
          !archived && account.active ? h(ActivePill, { t }) : null,
          !archived && account.preferred && !account.active ? h(PreferredPill, { t }) : null,
          !archived ? h(StatusPill, { status: account.status, t }) : null,
        ),
        h('div', { className: 'qwh-pool-account-stats' },
          h('div', { className: 'qwh-pool-account-stat' },
            h('span', null, t('account.concurrency')), h('strong', null, formatNumber(account.concurrency))),
          h('div', { className: 'qwh-pool-account-stat' },
            h('span', null, t('account.todayTokens')), h('strong', null, formatNumber(account.todayTokens))),
          h('div', { className: 'qwh-pool-account-stat' },
            h('span', null, t('account.totalTokens')), h('strong', null, formatNumber(account.totalTokens))),
        ),
        h('section', { className: 'qwh-pool-balance' },
          h('div', { className: 'qwh-pool-balance-label' },
            t('account.estimatedBalance'), h('span', { className: 'qwh-pool-tag' }, t('account.estimateTag'))),
          editing
            ? h('input', {
              className: 'qwh-pool-balance-input',
              type: 'number', min: '-1000000', max: '1000000', step: '0.01', inputMode: 'decimal',
              value: editing.value,
              autoFocus: true,
              'aria-label': t('account.estimatedBalance'),
              'aria-invalid': inputError ? true : undefined,
              onFocus: event => {
                const target = event && event.target
                if (target && typeof target.select === 'function') target.select()
              },
              onChange: event => { onEditChange(account.id, event.target.value) },
              onKeyDown: event => {
                const key = event && event.key
                if (key === 'Enter') {
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  onEditCommit(account.id)
                } else if (key === 'Escape') {
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  onEditCancel(account.id)
                }
              },
              onBlur: () => { onEditBlur(account.id) },
            })
            : h('strong', { className: 'qwh-pool-balance-value' }, formatMoney(account.estimatedBalanceCny)),
          inputError ? h('span', {
            className: 'qwh-pool-balance-error', role: 'alert',
          }, t(inputError)) : null,
        ),
        estimateHint ? h('p', { className: 'qwh-pool-balance-hint' }, t(estimateHint)) : null,
      )
    }

    // One form for both "add" and "edit": the same two fields and the same visual
// language. In edit mode the name is prefilled, the key input starts empty and
// its placeholder says that empty means "keep the current key" — the gateway
// never returns a key, so it can never be prefilled or echoed. Only the fields
// the user actually changed are submitted.
    function AddAccountForm({ t, disabled, mode, initialName, onSubmit, onCancel }) {
      const editing = mode === 'edit'
      const [name, setName] = React.useState(editing && typeof initialName === 'string' ? initialName : '')
      const [key, setKey] = React.useState('')
      const [showKey, setShowKey] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const savingRef = React.useRef(false)
      const [error, setError] = React.useState(null)
      const submit = async event => {
        event.preventDefault()
        if (savingRef.current || disabled) return
        let values
        let invalidKey = false
        try {
          const normalizedName = core.normalizeAccountName(name)
          const trimmedKey = key.trim()
          if (editing) {
            const changes = {}
            if (normalizedName !== initialName) changes.name = normalizedName
            if (trimmedKey !== '') changes.key = core.normalizeAccountKey(trimmedKey)
            if (Object.keys(changes).length === 0) {
              setError('edit.noChange')
              return
            }
            values = changes
          } else {
            values = { name: normalizedName, key: core.normalizeAccountKey(key) }
          }
        } catch (rangeError) {
          invalidKey = rangeError instanceof RangeError && rangeError.message === 'invalidAccountKey'
          setError(invalidKey ? 'add.invalidKey' : 'add.invalidName')
          return
        }
        // The ref blocks a rapid double submit before the disabled state can
        // paint, so only one POST is ever issued.
        savingRef.current = true
        setSaving(true)
        setError(null)
        let result
        try {
          result = await onSubmit(values)
        } catch {
          result = { ok: false }
        }
        savingRef.current = false
        setSaving(false)
        if (result && result.ok) {
          // Never keep the plaintext key around after a successful write. The
          // parent reports the server result with a toast.
          setName('')
          setKey('')
          setShowKey(false)
        } else {
          // A local format error stays inline above; a server/network failure
          // is already reported by the parent's toast, so it must not be
          // duplicated in the form.
          setError(null)
        }
      }
      return h('section', { className: 'qwh-pool-add', 'aria-label': t(editing ? 'edit.title' : 'add.title') },
        h('h2', { className: 'qwh-pool-form-title' }, t(editing ? 'edit.title' : 'add.title')),
        h('form', { onSubmit: submit },
          h('div', { className: 'qwh-pool-add-fields' },
            h('div', { className: 'qwh-pool-field' },
              h('label', { htmlFor: 'qwh-add-name' }, t('add.name')),
              h('input', {
                id: 'qwh-add-name', className: 'qwh-pool-input', type: 'text', value: name,
                autoComplete: 'off', spellCheck: false,
                onChange: event => { setName(event.target.value); setError(null) },
              }),
            ),
            h('div', { className: 'qwh-pool-field' },
              h('label', { htmlFor: 'qwh-add-key' }, t('add.key')),
              h('div', { className: 'qwh-pool-input-wrap' },
                h('input', {
                  id: 'qwh-add-key',
                  className: 'qwh-pool-input',
                  type: showKey ? 'text' : 'password',
                  value: key,
                  placeholder: editing ? t('edit.keyKeep') : undefined,
                  autoComplete: 'off',
                  spellCheck: false,
                  onChange: event => { setKey(event.target.value); setError(null) },
                }),
                h('button', {
                  type: 'button', className: 'qwh-pool-button',
                  'aria-label': showKey ? t('add.hideKey') : t('add.showKey'),
                  onClick: () => { setShowKey(value => !value) },
                }, showKey ? t('add.hideKey') : t('add.showKey')),
              ),
            ),
          ),
          error ? h('p', { className: 'qwh-pool-feedback qwh-pool-feedback-error', role: 'alert' }, t(error)) : null,
          h('div', { className: 'qwh-pool-form-actions' },
            h('button', {
              type: 'button', className: 'qwh-pool-button', disabled: saving,
              onClick: onCancel,
            }, t('add.cancel')),
            h('button', {
              type: 'submit', className: 'qwh-pool-button qwh-pool-button-primary', disabled: saving || disabled,
            }, saving
              ? t(editing ? 'edit.saving' : 'add.saving')
              : t(editing ? 'edit.save' : 'add.submit')),
          ),
        ),
      )
    }

    function readStoredCalibrations() {
      try {
        return core.parseCalibrations(window.localStorage.getItem(core.STORAGE_KEY))
      } catch {
        return {}
      }
    }

    // The in-place editor starts from the number the row is already showing
    // (two decimals). Without a usable estimate it falls back to the saved
    // calibration balance, and otherwise starts empty. A negative estimate or a
    // negative saved calibration stays editable: only out-of-range values are
    // rejected.
    function initialBalanceText(account, calibration) {
      const estimate = account ? account.estimatedBalanceCny : null
      if (core.isCalibrationBalance(estimate)) {
        return estimate.toFixed(2)
      }
      if (calibration && core.isCalibrationBalance(calibration.balance)) {
        return String(calibration.balance)
      }
      return ''
    }

    function Dashboard({ t, onClose }) {
      const [calibrations, setCalibrations] = React.useState(readStoredCalibrations)
      const calibrationsRef = React.useRef(calibrations)
      const [state, setState] = React.useState({ phase: 'loading', data: null, refreshing: false })
      // Operation results are reported with a replaceable toast. A monotonically
      // increasing id lets the effect below own exactly one 2000ms/2240ms timer
      // pair per toast, so a newer toast always cancels the previous timers.
      const [toast, setToast] = React.useState(null)
      const toastSeqRef = React.useRef(0)
      const showToast = React.useCallback((textKey, kind) => {
        const id = toastSeqRef.current + 1
        toastSeqRef.current = id
        setToast({ id, textKey, kind: kind === 'error' ? 'error' : 'success', phase: 'visible' })
      }, [])
      React.useEffect(() => {
        if (toast === null) return undefined
        const id = toast.id
        // Phase only changes the fade class; the dependencies below stay on the
        // id, so entering `leaving` never restarts or clears the timers.
        const leaveTimer = setTimeout(() => {
          setToast(current => (current !== null && current.id === id
            ? { ...current, phase: 'leaving' }
            : current))
        }, TOAST_VISIBLE_MS)
        const removeTimer = setTimeout(() => {
          setToast(current => (current !== null && current.id === id ? null : current))
        }, TOAST_VISIBLE_MS + TOAST_FADE_MS)
        return () => {
          clearTimeout(leaveTimer)
          clearTimeout(removeTimer)
        }
      }, [toast === null ? null : toast.id])
      const [view, setView] = React.useState('accounts')
      // Annual heatmap UI state: the selected account is purely local, the roving
      // date is the single tab stop, and the pointer/focus tooltip state only
      // positions a non-modal day card. None of it touches the network.
      const [heatmapAccount, setHeatmapAccount] = React.useState('all')
      const [heatmapActiveDate, setHeatmapActiveDate] = React.useState(null)
      const [heatmapHoverTip, setHeatmapHoverTip] = React.useState(null)
      const [heatmapFocusTip, setHeatmapFocusTip] = React.useState(null)
      const heatmapTooltipOpen = heatmapHoverTip !== null || heatmapFocusTip !== null
      const heatmapCellNodesRef = React.useRef({})
      const heatmapFocusPendingRef = React.useRef(false)
      // The tooltip element and its latest pointer position live outside React
      // state: moving inside one day must not re-render the dashboard/371 cells.
      const heatmapTipElementRef = React.useRef(null)
      const heatmapHoverPointRef = React.useRef({
        date: null, x: HEATMAP_TIP_EDGE, y: HEATMAP_TIP_EDGE,
      })
      // True while the open pointer tooltip is the scrollable model-list variant.
      // That overlay freezes globally: entering or moving over any other cell must
      // neither re-anchor it nor replace its date/content, otherwise the pointer
      // could never leave the grid and reach the overlay to wheel through it. It
      // unfreezes only when the tooltip closes (grid leave, overlay leave, page
      // scroll, resize, refresh).
      const heatmapHoverFrozenRef = React.useRef(false)
      // Every close path goes through here so a frozen overlay can never outlive
      // its own dismissal (grid leave, overlay leave, page scroll, resize, data
      // refresh, menu/drag start, keyboard focus on the other chart).
      const clearHeatmapHoverTip = () => {
        heatmapHoverFrozenRef.current = false
        setHeatmapHoverTip(null)
      }
      const heatmapCellRefCacheRef = React.useRef(new Map())
      // Custom account-picker state: only the fixed listbox's open/active
      // position lives here. The trigger button keeps DOM focus and owns every
      // key, so opening, navigating and choosing never touch the network.
      const [heatmapPicker, setHeatmapPicker] = React.useState(null)
      const heatmapPickerOpen = heatmapPicker !== null
      const heatmapSelectButtonRef = React.useRef(null)
      const heatmapPickerElementRef = React.useRef(null)
      // Stable per-option DOM nodes and ref callbacks: scrollIntoView must see
      // the real option elements after keyboard navigation, and cached
      // callbacks avoid re-attaching every row on pointer-driven renders.
      const heatmapPickerOptionNodesRef = React.useRef(new Map())
      const heatmapPickerOptionRefCacheRef = React.useRef(new Map())
      // Spending chart UI state: range + account scope are purely local (no
      // request), the roving bucket key is the single tab stop, and the
      // pointer/focus tooltip state only positions a non-modal detail card.
      const [spendingRange, setSpendingRange] = React.useState('today')
      const [spendingAccount, setSpendingAccount] = React.useState('all')
      // Stacked-by-model mode is local UI state, like range/account: it never
      // triggers a request and never changes the totals the three summary cards
      // read. It only changes how each bar paints its known cost.
      const [spendingStacked, setSpendingStacked] = React.useState(false)
      // Bar metric: `cost` scales by the known spending amount, `tokens` by the
      // bucket/model token totals the summary cards already show. Presentation
      // only: the same payload feeds both modes, no request is issued.
      const [spendingMetric, setSpendingMetric] = React.useState('cost')
      const [spendingActiveKey, setSpendingActiveKey] = React.useState(null)
      const [spendingHoverTip, setSpendingHoverTip] = React.useState(null)
      const [spendingFocusTip, setSpendingFocusTip] = React.useState(null)
      const spendingTooltipOpen = spendingHoverTip !== null || spendingFocusTip !== null
      const spendingBarNodesRef = React.useRef({})
      const spendingFocusPendingRef = React.useRef(false)
      const spendingTipElementRef = React.useRef(null)
      const spendingHoverPointRef = React.useRef({
        key: null, x: SPENDING_TIP_EDGE, y: SPENDING_TIP_EDGE,
      })
      const spendingBarRefCacheRef = React.useRef(new Map())
      const [spendingPicker, setSpendingPicker] = React.useState(null)
      const spendingPickerOpen = spendingPicker !== null
      const spendingSelectButtonRef = React.useRef(null)
      const spendingPickerElementRef = React.useRef(null)
      const spendingPickerOptionNodesRef = React.useRef(new Map())
      const spendingPickerOptionRefCacheRef = React.useRef(new Map())
      const [busy, setBusy] = React.useState(null)
      const busyRef = React.useRef(null)
      const [draft, setDraft] = React.useState(null)
      // Pointer drag controller. React owns the floating row, but during the
      // active gesture the real row order stays stable (no draft/order state):
      // the preview order lives in a ref and sibling rows are only translated
      // by CSS transform. Only pointerdown/threshold (one overlay render) and
      // the drop commit re-render the dashboard, so crossing midpoints never
      // causes a reorder-before-compensate flash. Every listener, timer and
      // frame lives in a ref so Escape, pointercancel, lost pointer capture or
      // unmount can clear the whole gesture in one place.
      const [dragOverlay, setDragOverlay] = React.useState(null)
      const dragRef = React.useRef(null)
      const dragFloatRef = React.useRef(null)
      const dragListenersRef = React.useRef(null)
      const dragTimersRef = React.useRef(new Set())
      const dragFramesRef = React.useRef(new Set())
      const dragPreviewFrameRef = React.useRef(null)
      const dragEdgeFrameRef = React.useRef(null)
      const dragSaveRef = React.useRef(null)
      const viewOrderRef = React.useRef([])
      const accountsListRef = React.useRef(null)
      // Stable pointer-capture target: the page root is never moved or replaced
      // by React row reordering. Capturing on the handle/row is not safe in
      // Chromium because an ancestor insertBefore releases the pointer capture
      // and fires lostpointercapture mid-drag.
      const pageRootRef = React.useRef(null)
      const [addOpen, setAddOpen] = React.useState(false)
      // Which account the add-form is editing, or null for a brand-new account.
      // Only the account id is kept: the name is read from the live snapshot, and
      // the key is never available to prefill (the gateway returns none).
      const [editAccountId, setEditAccountId] = React.useState(null)
      // Calibration editing is coordinated here instead of inside the row, so a
      // blur, view switch, refresh, menu open or drag can never save twice or
      // leave a hidden form behind.
      const [editing, setEditing] = React.useState(null)
      const editingRef = React.useRef(null)
      const [menu, setMenu] = React.useState(null)
      const menuRef = React.useRef(null)
      const menuElementRef = React.useRef(null)
      // DOM nodes of the rendered rows, keyed by account id, so closing the menu
      // can hand focus back to the card that opened it.
      const rowNodesRef = React.useRef({})
      const mountedRef = React.useRef(false)
      const requestRef = React.useRef({ id: 0, controller: null, timeout: null })
      // Persisted view preferences (docs/contracts/view-preferences.md v1). The
      // durable copy belongs to the gateway, which is origin-independent: the
      // DSH Web GUI binds a fresh ephemeral loopback port on every restart, so
      // browser storage keyed by that origin would silently lose the selection.
      // `viewPrefsRestoredRef` makes the restore a one-shot decision from the
      // first successful snapshot, so a refresh that was already in flight can
      // never re-apply older values over a choice the user just made;
      // `viewPrefsSavedKeyRef` holds the canonical key of what the gateway is
      // known to store, which is also the "do not write" guard for an unchanged
      // selection and for a panel that never got a usable document.
      const viewPrefsRestoredRef = React.useRef(false)
      const viewPrefsSupportedRef = React.useRef(false)
      // Write-side capability for the fifth field (view-preferences contract
      // §4.2): an older gateway echoes only the four legacy keys, so this plugin
      // must leave `spendingMetric` out of its PUT body there instead of having
      // the whole document rejected.
      const viewPrefsMetricSupportedRef = React.useRef(false)
      const viewPrefsSavedKeyRef = React.useRef(core.viewPreferencesKey(null))
      const viewPrefsSaveQueueRef = React.useRef(Promise.resolve())
      const viewPrefsSaveFailedRef = React.useRef(false)
      // The by-model *preference* is tracked apart from the render state: an
      // existing effect below resets `spendingStacked` to false whenever the
      // payload cannot split models, and that reset must never leak into a write
      // (changing the range would otherwise silently store `spendingByModel:
      // false`). The ref keeps the stored choice and re-applies it as soon as a
      // capable gateway answers again.
      const spendingByModelPrefRef = React.useRef(false)

      // The current five preferences, in wire shape (`null` = all accounts). A
      // gateway that never echoed `spendingMetric` cannot store it, so the key
      // canonicalizes the metric to the default there: a session-only metric
      // switch then writes nothing instead of repeating an identical four-field
      // document.
      const currentViewPreferences = () => ({
        spendingRange,
        spendingByModel: spendingByModelPrefRef.current,
        spendingAccountId: spendingAccount === 'all' ? null : spendingAccount,
        heatmapAccountId: heatmapAccount === 'all' ? null : heatmapAccount,
        spendingMetric: viewPrefsMetricSupportedRef.current ? spendingMetric : 'cost',
      })

      // Applied with the very first snapshot, in the same commit as the data it
      // belongs to, so the page never paints today/all-accounts and then jumps.
      const restoreViewPreferences = restored => {
        if (viewPrefsRestoredRef.current) return
        viewPrefsRestoredRef.current = true
        viewPrefsSupportedRef.current = restored !== null
        viewPrefsMetricSupportedRef.current = restored !== null
          && restored.includesSpendingMetric === true
        const view = restored === null || restored.view === null ? null : restored.view
        viewPrefsSavedKeyRef.current = core.viewPreferencesKey(view)
        spendingByModelPrefRef.current = view === null ? false : view.spendingByModel
        if (view === null) return
        setSpendingRange(view.spendingRange)
        setSpendingStacked(view.spendingByModel)
        setSpendingMetric(view.spendingMetric)
        setSpendingAccount(view.spendingAccountId === null ? 'all' : view.spendingAccountId)
        setHeatmapAccount(view.heatmapAccountId === null ? 'all' : view.heatmapAccountId)
      }

      // One preference write, bounded in time. A local gateway answers in
// milliseconds; if it hangs, the request is aborted and the serialized queue is
// released so a later change can save again instead of waiting forever.
      const writeViewPreferences = async view => {
        const request = core.buildViewPreferencesRequest(view, {
          includeMetric: viewPrefsMetricSupportedRef.current,
        })
        const controller = new AbortController()
        let timer = null
        const timeout = new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            try {
              controller.abort()
            } catch {
              // An already-settled request needs no abort.
            }
            reject(new Error('view preferences timed out'))
          }, VIEW_PREFERENCES_TIMEOUT_MS)
        })
        try {
          const response = await Promise.race([
            fetch(request.url, { ...request.options, signal: controller.signal }),
            timeout,
          ])
          if (response === null || response === undefined || response.ok !== true) {
            throw new Error('view preferences HTTP ' + (response ? response.status : 'unknown'))
          }
        } finally {
          if (timer !== null) clearTimeout(timer)
        }
      }

      // Only a user change calls this. A gateway that does not advertise the
      // document is left alone (no doomed writes), an unchanged selection writes
      // nothing, and writes are serialized so the last choice always wins.
      const persistViewPreferences = patch => {
        if (viewPrefsRestoredRef.current !== true || viewPrefsSupportedRef.current !== true) return
        const next = { ...currentViewPreferences(), ...patch }
        // A gateway whose echo never carried the fifth key cannot store it: keep
        // the wire document at the four legacy fields so the metric stays a
        // session-local choice (and an unchanged value never triggers a write).
        if (viewPrefsMetricSupportedRef.current !== true) next.spendingMetric = 'cost'
        const key = core.viewPreferencesKey(next)
        if (key === viewPrefsSavedKeyRef.current) return
        const run = viewPrefsSaveQueueRef.current
          .then(() => writeViewPreferences(next))
          .then(() => {
            viewPrefsSavedKeyRef.current = key
          })
          .catch(() => {
            // A failed preference write must never block the dashboard or an
            // account operation, and it is reported at most once per panel.
            if (mountedRef.current !== true || viewPrefsSaveFailedRef.current) return
            viewPrefsSaveFailedRef.current = true
            showToast('prefs.saveFailed', 'error')
          })
        viewPrefsSaveQueueRef.current = run
      }

      const load = React.useCallback(nextRecords => {
        const records = nextRecords || calibrationsRef.current
        const previous = requestRef.current
        if (previous.controller) previous.controller.abort()
        if (previous.timeout !== null) clearTimeout(previous.timeout)
        const controller = new AbortController()
        const id = previous.id + 1
        const timeout = setTimeout(() => { controller.abort() }, REQUEST_TIMEOUT_MS)
        requestRef.current = { id, controller, timeout }
        if (mountedRef.current) setState(current => ({ ...current, refreshing: true }))
        void (async () => {
          try {
            const response = await fetch(core.buildDashboardUrl(records), {
              method: 'GET',
              headers: { Accept: 'application/json' },
              cache: 'no-store',
              credentials: 'omit',
              mode: 'cors',
              signal: controller.signal,
            })
            if (!response.ok) throw new Error('Gateway HTTP ' + response.status)
            const payload = await response.json()
            const data = core.normalizeDashboard(payload, records)
            if (!mountedRef.current || requestRef.current.id !== id) return
            // Restore before the snapshot commits: the first paint of the
            // spending/heatmap controls already carries the stored choices.
            restoreViewPreferences(data.viewPreferences)
            // A dashboard refresh is not an operation result: it never touches
            // the toast, so save/add feedback survives the follow-up read.
            setState({ phase: 'ready', data, refreshing: false })
          } catch (error) {
            if (!mountedRef.current || requestRef.current.id !== id) return
            const invalid = error instanceof core.DashboardDataError || error instanceof SyntaxError
            setState({ phase: invalid ? 'invalid' : 'disconnected', data: null, refreshing: false })
          } finally {
            clearTimeout(timeout)
            if (requestRef.current.id === id) requestRef.current = { id, controller: null, timeout: null }
            if (mountedRef.current && requestRef.current.id === id) {
              setState(current => ({ ...current, refreshing: false }))
            }
          }
        })()
      }, [])

      React.useEffect(() => {
        mountedRef.current = true
        load()
        return () => {
          mountedRef.current = false
          const request = requestRef.current
          if (request.controller) request.controller.abort()
          if (request.timeout !== null) clearTimeout(request.timeout)
        }
      }, [load])

      // Heatmap cell DOM nodes keyed by date, so a keyboard move can hand real
      // focus to the new roving stop without any document-level listener.
      const registerHeatmapCell = React.useCallback((date, node) => {
        if (node) heatmapCellNodesRef.current[date] = node
        else delete heatmapCellNodesRef.current[date]
      }, [])

      // One stable ref callback per date: React re-attaches refs whenever their
      // function identity changes, and pointer-driven re-renders must not churn
      // 742 ref calls. The cache lives for the component lifetime.
      const heatmapCellRefOf = React.useCallback(date => {
        const cache = heatmapCellRefCacheRef.current
        let callback = cache.get(date)
        if (callback === undefined) {
          callback = node => { registerHeatmapCell(date, node) }
          cache.set(date, callback)
        }
        return callback
      }, [registerHeatmapCell])

      // DOM nodes of the open picker's options, keyed by account id, so the
      // scroll effect can keep the selected/highlighted row visible. The stable
      // per-id ref callbacks follow the same cache pattern as the day cells.
      const registerHeatmapPickerOption = React.useCallback((id, node) => {
        const nodes = heatmapPickerOptionNodesRef.current
        if (node) nodes.set(id, node)
        else nodes.delete(id)
      }, [])
      const heatmapPickerOptionRefOf = React.useCallback(id => {
        const cache = heatmapPickerOptionRefCacheRef.current
        let callback = cache.get(id)
        if (callback === undefined) {
          callback = node => { registerHeatmapPickerOption(id, node) }
          cache.set(id, callback)
        }
        return callback
      }, [registerHeatmapPickerOption])

      // A dashboard refresh keeps the chosen heatmap account while it still
      // exists; once it disappears (or turns invalid) the selection falls back
      // to all accounts. A disconnected read keeps the choice for the reconnect.
      React.useEffect(() => {
        if (state.data === null || heatmapAccount === 'all') return
        if (!state.data.accounts.some(account => account.id === heatmapAccount)) {
          setHeatmapAccount('all')
        }
      }, [state.data, heatmapAccount])

      React.useEffect(() => {
        if (!heatmapFocusPendingRef.current) return
        heatmapFocusPendingRef.current = false
        const node = heatmapActiveDate === null ? undefined : heatmapCellNodesRef.current[heatmapActiveDate]
        if (node === undefined || node === null || typeof node.focus !== 'function') return
        try {
          node.focus()
        } catch {
          // A cell detached by a refresh still leaves the state consistent.
        }
      }, [heatmapActiveDate])

      // Focus and dismissal for the custom account picker. Closing with a
      // pointer elsewhere or a scroll must not steal focus back to the trigger;
      // keyboard dismissal and choosing an option do return focus to it.
      const focusHeatmapSelect = React.useCallback(() => {
        const node = heatmapSelectButtonRef.current
        if (node === null || node === undefined || typeof node.focus !== 'function') return
        try {
          node.focus()
        } catch {
          // A detached trigger ignores focus(); the popup still closes safely.
        }
      }, [])

      const closeHeatmapPicker = React.useCallback(options => {
        const restoreFocus = options === undefined || options === null || options.restoreFocus !== false
        setHeatmapPicker(null)
        if (restoreFocus) focusHeatmapSelect()
      }, [focusHeatmapSelect])

      // Spending chart DOM refs and picker focus, mirroring the heatmap
      // patterns: stable per-key ref callbacks, focus returns to the trigger
      // only for keyboard dismissal/selection.
      const registerSpendingBar = React.useCallback((key, node) => {
        if (node) spendingBarNodesRef.current[key] = node
        else delete spendingBarNodesRef.current[key]
      }, [])
      const spendingBarRefOf = React.useCallback(key => {
        const cache = spendingBarRefCacheRef.current
        let callback = cache.get(key)
        if (callback === undefined) {
          callback = node => { registerSpendingBar(key, node) }
          cache.set(key, callback)
        }
        return callback
      }, [registerSpendingBar])
      const registerSpendingPickerOption = React.useCallback((id, node) => {
        const nodes = spendingPickerOptionNodesRef.current
        if (node) nodes.set(id, node)
        else nodes.delete(id)
      }, [])
      const spendingPickerOptionRefOf = React.useCallback(id => {
        const cache = spendingPickerOptionRefCacheRef.current
        let callback = cache.get(id)
        if (callback === undefined) {
          callback = node => { registerSpendingPickerOption(id, node) }
          cache.set(id, callback)
        }
        return callback
      }, [registerSpendingPickerOption])
      const focusSpendingSelect = React.useCallback(() => {
        const node = spendingSelectButtonRef.current
        if (node === null || node === undefined || typeof node.focus !== 'function') return
        try {
          node.focus()
        } catch {
          // A detached trigger ignores focus(); the popup still closes safely.
        }
      }, [])
      const closeSpendingPicker = React.useCallback(options => {
        const restoreFocus = options === undefined || options === null || options.restoreFocus !== false
        setSpendingPicker(null)
        if (restoreFocus) focusSpendingSelect()
      }, [focusSpendingSelect])

      // A dashboard refresh replaces the payload the tooltip cells come from,
      // and switching the account changes every value under the old day; both
      // drop the tooltip layers instead of leaving a stale fixed overlay. A
      // refreshed payload also replaces every picker option, so an open listbox
      // must not survive with a vanished active account.
      React.useEffect(() => {
        clearHeatmapHoverTip()
        setHeatmapFocusTip(null)
        setHeatmapPicker(null)
      }, [state.data, heatmapAccount])

      // A fixed tooltip would hang over a scrolled-away cell, so any page or
// heatmap-internal scroll and any window resize dismisses both layers. The one
// exception is the tooltip's own internal scroll: a capped model list is
// scrollable, and scrolling it must not close the very overlay the user is
// reading (same rule as the spending tooltip and both account listboxes). The
// listener is registered in the capture phase on document, so the scroll event
// of a scrollable tooltip bubbles through it with the tooltip as `target`.
// This mirrors the context-menu listener pattern and is fully cleaned up.
React.useEffect(() => {
        if (!heatmapTooltipOpen) return undefined
        const dismissTooltips = event => {
          const target = event === null || event === undefined ? null : event.target
          const element = heatmapTipElementRef.current
          if (target !== null && target !== undefined && element !== null && element !== undefined) {
            try {
              if (target === element
                || (typeof element.contains === 'function' && element.contains(target))) return
            } catch {
              // Treat an unqueryable target as a page scroll.
            }
          }
          clearHeatmapHoverTip()
          setHeatmapFocusTip(null)
        }
        document.addEventListener('scroll', dismissTooltips, true)
        window.addEventListener('resize', dismissTooltips)
        return () => {
          document.removeEventListener('scroll', dismissTooltips, true)
          window.removeEventListener('resize', dismissTooltips)
        }
      }, [heatmapTooltipOpen])

      // The fixed picker cannot follow its trigger, so any pointer outside the
      // trigger/popup, any page or heatmap-internal scroll and any window resize
      // dismisses it. Mirrors the context-menu listener pattern and removes
      // every listener on close and unmount. A pointer elsewhere owns focus now,
      // so only keyboard dismissal/selection restores focus to the trigger.
      React.useEffect(() => {
        if (!heatmapPickerOpen) return undefined
        const onPointerDown = event => {
          const target = event && event.target
          if (target && typeof target.closest === 'function') {
            try {
              if (target.closest('.qwh-pool-heatmap-picker, .qwh-pool-heatmap-select') !== null) return
            } catch {
              // Treat an unqueryable target as outside the popup.
            }
          }
          closeHeatmapPicker({ restoreFocus: false })
        }
        const onScroll = event => {
          // Scrolling the popup's own option list is the one scroll that must
          // keep it open (a long account list is capped and scrolls inside);
          // any page or heatmap-internal scroll still dismisses it.
          const target = event && event.target
          const element = heatmapPickerElementRef.current
          if (target !== null && target !== undefined && element !== null && element !== undefined) {
            try {
              if (target === element
                || (typeof element.contains === 'function' && element.contains(target))) return
            } catch {
              // Treat an unqueryable target as a page scroll.
            }
          }
          closeHeatmapPicker({ restoreFocus: false })
        }
        const onResize = () => { closeHeatmapPicker({ restoreFocus: false }) }
        document.addEventListener('mousedown', onPointerDown, true)
        document.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('mousedown', onPointerDown, true)
          document.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onResize)
        }
      }, [heatmapPickerOpen, closeHeatmapPicker])

      // A dashboard refresh keeps the chosen spending account while it still
      // exists; once it disappears the selection falls back to all accounts.
      React.useEffect(() => {
        if (state.data === null || spendingAccount === 'all') return
        if (!state.data.accounts.some(account => account.id === spendingAccount)) {
          setSpendingAccount('all')
        }
      }, [state.data, spendingAccount])

      // Keyboard navigation hands real focus to the new roving bucket.
      React.useEffect(() => {
        if (!spendingFocusPendingRef.current) return
        spendingFocusPendingRef.current = false
        const node = spendingActiveKey === null ? undefined : spendingBarNodesRef.current[spendingActiveKey]
        if (node === undefined || node === null || typeof node.focus !== 'function') return
        try {
          node.focus()
        } catch {
          // A slot detached by a refresh still leaves the state consistent.
        }
      }, [spendingActiveKey])

      // Refreshed payload, account switch, range switch or a metric switch replace
      // every value under the open overlays: drop both tooltip layers and the
      // listbox so no stale fixed overlay survives (a tooltip positioned from the
      // previous bar ratios would otherwise float over repainted bars).
      React.useEffect(() => {
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        setSpendingPicker(null)
      }, [state.data, spendingAccount, spendingRange, spendingMetric])

      // A refreshed payload may lose the per-model capability (older gateway,
      // downgraded response), and the token metric additionally requires
      // per-model tokens for stacking. Never leave the stacked toggle visually
      // pressed over data that cannot be split; the chart falls back to the
      // monochrome total of the active metric and the disabled control explains
      // why. The stored preference is untouched (it lives in
      // `spendingByModelPrefRef`) and re-applies as soon as the combination is
      // capable again.
      React.useEffect(() => {
        const spendingPayload = state.data === null ? null : state.data.spending
        const supported = spendingPayload !== null && spendingPayload.modelBreakdownSupported === true
          && (spendingMetric !== 'tokens' || spendingPayload.modelTokenBreakdownSupported === true)
        setSpendingStacked(supported ? spendingByModelPrefRef.current : false)
      }, [state.data, spendingMetric])

      // Any page/internal scroll or window resize dismisses the bar tooltips.
      React.useEffect(() => {
        if (!spendingTooltipOpen) return undefined
        const dismissTooltips = event => {
          const target = event === null || event === undefined ? null : event.target
          const element = spendingTipElementRef.current
          if (target !== null && target !== undefined && element !== null && element !== undefined) {
            try {
              if (target === element || (typeof element.contains === 'function' && element.contains(target))) {
                return
              }
            } catch {
              // Treat an unqueryable target as a page scroll.
            }
          }
          setSpendingHoverTip(null)
          setSpendingFocusTip(null)
        }
        document.addEventListener('scroll', dismissTooltips, true)
        window.addEventListener('resize', dismissTooltips)
        return () => {
          document.removeEventListener('scroll', dismissTooltips, true)
          window.removeEventListener('resize', dismissTooltips)
        }
      }, [spendingTooltipOpen])

      // The fixed spending listbox dismisses on outside pointer, page scroll
      // (its own option list scrolling stays open) and resize; listeners are
      // removed on close and unmount exactly like the heatmap picker.
      React.useEffect(() => {
        if (!spendingPickerOpen) return undefined
        const onPointerDown = event => {
          const target = event && event.target
          if (target && typeof target.closest === 'function') {
            try {
              if (target.closest('.qwh-pool-spending-picker, .qwh-pool-spending-select') !== null) return
            } catch {
              // Treat an unqueryable target as outside the popup.
            }
          }
          closeSpendingPicker({ restoreFocus: false })
        }
        const onScroll = event => {
          const target = event && event.target
          const element = spendingPickerElementRef.current
          if (target !== null && target !== undefined && element !== null && element !== undefined) {
            try {
              if (target === element
                || (typeof element.contains === 'function' && element.contains(target))) return
            } catch {
              // Treat an unqueryable target as a page scroll.
            }
          }
          closeSpendingPicker({ restoreFocus: false })
        }
        const onResize = () => { closeSpendingPicker({ restoreFocus: false }) }
        document.addEventListener('mousedown', onPointerDown, true)
        document.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('mousedown', onPointerDown, true)
          document.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onResize)
        }
      }, [spendingPickerOpen, closeSpendingPicker])

      const persist = React.useCallback(records => {
        try {
          window.localStorage.setItem(core.STORAGE_KEY, core.serializeCalibrations(records))
          return true
        } catch {
          return false
        }
      }, [])

      const saveCalibration = React.useCallback((accountId, balance, time) => {
        let calibration
        try {
          calibration = core.createCalibration(balance, time, new Date())
        } catch (error) {
          const key = error instanceof RangeError ? error.message : 'invalidTime'
          return 'form.' + key
        }
        const next = { ...calibrationsRef.current, [accountId]: calibration }
        if (!persist(next)) return 'form.storageError'
        calibrationsRef.current = next
        setCalibrations(next)
        showToast('form.saved', 'success')
        load(next)
        return null
      }, [load, persist, showToast])

      const clearCalibration = React.useCallback(accountId => {
        const next = { ...calibrationsRef.current }
        delete next[accountId]
        if (!persist(next)) return 'form.storageError'
        calibrationsRef.current = next
        setCalibrations(next)
        showToast('form.cleared', 'success')
        load(next)
        return null
      }, [load, persist, showToast])

      // Delete the stored calibration of an account that no longer exists without
      // triggering its own refresh (the caller reloads once with the deletion).
      // An id is never reused, so this only removes orphaned local data.
      const dropCalibration = React.useCallback(accountId => {
        if (calibrationsRef.current[accountId] === undefined) return
        const next = { ...calibrationsRef.current }
        delete next[accountId]
        if (!persist(next)) return
        calibrationsRef.current = next
        setCalibrations(next)
      }, [persist])

      const adminFetch = React.useCallback(async buildRequest => {
        const built = buildRequest()
        const controller = new AbortController()
        const timeout = setTimeout(() => { controller.abort() }, REQUEST_TIMEOUT_MS)
        try {
          const response = await fetch(built.url, { ...built.options, signal: controller.signal })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (!response.ok) {
            const error = payload && typeof payload === 'object' ? payload.error : null
            const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : null
            throw new AdminRequestError(code, response.status)
          }
          return payload
        } finally {
          clearTimeout(timeout)
        }
      }, [])

      const setDraftValue = value => {
        setDraft(value)
      }

      const setDragOverlayValue = value => {
        setDragOverlay(value)
      }

      const setEditingValue = value => {
        editingRef.current = value
        setEditing(value)
      }

      const setMenuValue = value => {
        menuRef.current = value
        setMenu(value)
      }

      const registerRowNode = React.useCallback((accountId, node) => {
        if (node) rowNodesRef.current[accountId] = node
        else delete rowNodesRef.current[accountId]
      }, [])

      const focusRow = React.useCallback(accountId => {
        const node = rowNodesRef.current[accountId]
        if (node === undefined || node === null || typeof node.focus !== 'function') return
        try {
          node.focus()
        } catch {
          // A detached row ignores focus(); the menu still closes safely.
        }
      }, [])

      // Closing with a pointer elsewhere must not steal focus back to the card;
      // keyboard dismissal and menu actions do return focus to the trigger row.
      const closeMenu = React.useCallback(options => {
        const current = menuRef.current
        if (current === null) return
        menuRef.current = null
        setMenu(null)
        const restoreFocus = options === undefined || options === null || options.restoreFocus !== false
        if (restoreFocus) focusRow(current.accountId)
      }, [focusRow])

      const beginBusy = value => {
        if (busyRef.current !== null) return false
        busyRef.current = value
        setBusy(value)
        return true
      }

      const endBusy = () => {
        busyRef.current = null
        setBusy(null)
      }

      // Commit the visible inline edit exactly once. `keepOnError` keeps the
      // editor open for an explicit Enter, while an action elsewhere discards an
      // invalid draft and reports why nothing was written.
      const saveEditing = options => {
        const current = editingRef.current
        if (current === null) return false
        const keepOnError = options !== undefined && options !== null && options.keepOnError === true
        if (parseBalanceText(current.value) === null) {
          if (keepOnError) {
            const next = { ...current, error: 'form.invalidBalance' }
            setEditingValue(next)
          } else {
            // A different action ends the edit: report the discarded draft with
            // the toast instead of leaving a row-level notice behind.
            setEditingValue(null)
            showToast('form.invalidBalance', 'error')
          }
          return false
        }
        const accountId = current.accountId
        const value = current.value
        // Close synchronously first: a follow-up blur or button click then sees
        // an empty editor and cannot issue a second save.
        setEditingValue(null)
        const errorKey = saveCalibration(accountId, value, new Date())
        if (errorKey !== null) {
          // The value parsed but the save itself failed (for example browser
          // storage is not writable). This is an operation result, so report it
          // with the error toast; keep the editor open with the draft so the
          // user can retry, but do not leave a sticky inline error behind.
          setEditingValue({ accountId, value, error: null })
          showToast(errorKey, 'error')
          return false
        }
        return true
      }

      const commitEditingForAction = () => {
        if (editingRef.current === null) return false
        return saveEditing({ keepOnError: false })
      }

      const changeEditing = (accountId, value) => {
        const current = editingRef.current
        if (current === null || current.accountId !== accountId) return
        setEditingValue({ ...current, value, error: null })
      }

      const cancelEditing = accountId => {
        const current = editingRef.current
        if (current === null || current.accountId !== accountId) return
        setEditingValue(null)
      }

      const blurEditing = accountId => {
        const current = editingRef.current
        if (current === null || current.accountId !== accountId) return
        saveEditing({ keepOnError: true })
      }

      const saveOrder = async ids => {
        if (!beginBusy('order')) return
        // Keep the optimistic order visible, but disabled, until the server
        // confirms it; a failure drops it and reloads the server order.
        setDraftValue({ order: ids, draggingId: null, overId: null, place: null })
        try {
          await adminFetch(() => core.buildOrderRequest(ids))
          // Optimistic update before the refresh resolves: besides the rows, the
          // queue-position markers (使用中 / 优先) and the active row highlight
          // must move with the new order immediately, never keeping stale flags.
          setState(current => current.data === null
            ? current
            : {
              ...current,
              data: {
                ...current.data,
                accounts: core.applyQueueMarkers(core.applyActiveOrder(current.data.accounts, ids)),
              },
            })
          setDraftValue(null)
          showToast('order.saved', 'success')
          load()
        } catch (error) {
          setDraftValue(null)
          const textKey = error instanceof AdminRequestError ? adminErrorKey(error) : 'order.saveFailed'
          showToast(textKey, 'error')
          // Re-read so the visible order is always the server's order again.
          load()
        } finally {
          endBusy()
        }
      }
      // Archived-view ordering (contract §4.8). Same optimistic/busy/toast shape
      // as saveOrder, but it never recomputes the queue markers: the archived
      // order must not move "使用中" / "优先".
      const saveArchivedOrder = async ids => {
        if (!beginBusy('order')) return
        setDraftValue({ order: ids, draggingId: null, overId: null, place: null })
        try {
          await adminFetch(() => core.buildArchivedOrderRequest(ids))
          setState(current => current.data === null
            ? current
            : {
              ...current,
              data: {
                ...current.data,
                accounts: core.applyArchivedOrder(current.data.accounts, ids),
              },
            })
          setDraftValue(null)
          showToast('order.saved', 'success')
          load()
        } catch (error) {
          setDraftValue(null)
          const textKey = error instanceof AdminRequestError ? adminErrorKey(error) : 'order.saveFailed'
          showToast(textKey, 'error')
          load()
        } finally {
          endBusy()
        }
      }
      // The drop animation timer finishes after a few renders; keep it calling
      // the latest order saver instead of a closure captured at pointerdown.
      dragSaveRef.current = view === 'archived' ? saveArchivedOrder : saveOrder

      const toggleAccount = async account => {
        if (!beginBusy('toggle:' + account.id)) return
        try {
          await adminFetch(() => core.buildToggleAccountRequest(account.id, !account.enabled))
          showToast(account.enabled ? 'account.disabledSaved' : 'account.enabledSaved', 'success')
          load()
        } catch (error) {
          showToast(adminErrorKey(error), 'error')
        } finally {
          endBusy()
        }
      }

      const restoreAccount = async account => {
        if (!beginBusy('restore:' + account.id)) return
        try {
          await adminFetch(() => core.buildRestoreAccountRequest(account.id))
          // Restore is page-level feedback like archive: the row leaves the
          // archive view during the refresh, so the toast must live in the page.
          showToast('restore.saved', 'success')
          load()
        } catch (error) {
          showToast(adminErrorKey(error), 'error')
        } finally {
          endBusy()
        }
      }

      // Manual exhaustion is reversible: the account moves to the archive view,
      // where it can be restored after a top-up. There is no delete affordance.
      const archiveAccount = async account => {
        if (!beginBusy('archive:' + account.id)) return
        try {
          await adminFetch(() => core.buildArchiveAccountRequest(account.id))
          // Global success feedback, then refresh so the row leaves the queue.
          showToast('archive.saved', 'success')
          load()
        } catch (error) {
          // A failure keeps the account in the current queue and reports why.
          const textKey = error instanceof AdminRequestError ? adminErrorKey(error) : 'archive.failed'
          showToast(textKey, 'error')
        } finally {
          endBusy()
        }
      }

      const submitNewAccount = async values => {
        if (!beginBusy('add')) return { ok: false }
        try {
          await adminFetch(() => core.buildCreateAccountRequest(values.name, values.key))
          showToast('add.success', 'success')
          load()
          return { ok: true }
        } catch (error) {
          // The server/network result is an operation outcome, so the parent's
          // toast reports it; the form only keeps local format errors inline.
          showToast(adminErrorKey(error), 'error')
          return { ok: false }
        } finally {
          endBusy()
        }
      }

      // Saving an edit sends only the changed fields: a renamed account keeps its
      // key, a re-keyed account keeps its name, and the key itself is never read
      // back from the gateway.
      const submitAccountEdit = async (account, changes) => {
        if (!beginBusy('edit:' + account.id)) return { ok: false }
        try {
          await adminFetch(() => core.buildEditAccountRequest(account.id, changes))
          setEditAccountId(null)
          showToast('edit.saved', 'success')
          load()
          return { ok: true }
        } catch (error) {
          showToast(adminErrorKey(error), 'error')
          return { ok: false }
        } finally {
          endBusy()
        }
      }

      // Permanent removal. The two-step confirmation lives in the account menu,
      // so this runs only after the user confirmed; the gateway keeps the paid
      // usage history while the account leaves the queue for good.
      const deleteAccount = async account => {
        if (!beginBusy('delete:' + account.id)) return
        try {
          await adminFetch(() => core.buildDeleteAccountRequest(account.id))
          // The account is gone for good, so its browser calibration is orphaned data;
          // drop it instead of leaving it to attach to nothing.
          dropCalibration(account.id)
          if (editAccountId === account.id) setEditAccountId(null)
          showToast('account.deletedSaved', 'success')
          load()
        } catch (error) {
          showToast(adminErrorKey(error), 'error')
        } finally {
          endBusy()
        }
      }

      const accounts = state.data ? state.data.accounts : core.createUnknownAccounts()
      // Deleted accounts only carry cumulative totals now; they are never rows,
      // never selectable and never archived-page entries.
      const retiredAccounts = state.data !== null && Array.isArray(state.data.retiredAccounts)
        ? state.data.retiredAccounts
        : []
      // The account whose edit form is open (re-read every render so a rename or a
      // refresh is reflected immediately); a vanished account closes the form.
      const editAccount = editAccountId === null
        ? null
        : accounts.find(account => account.id === editAccountId) || null
      // Two views, two partitions (contract §1/§6): the queue lists
      // `enabled && !archived`, the archived view lists every other row
      // (disabled or exhausted), both in gateway order.
      const partitions = core.partitionAccounts(accounts)
      const activeAccounts = partitions.usable
      const archivedAccounts = partitions.parked
      // Latest server order for a drop: a dashboard refresh may land mid-drag,
      // and the persisted order must still be the complete current id set.
      viewOrderRef.current = (view === 'archived' ? archivedAccounts : activeAccounts).map(account => account.id)
      // Global top cards: never filtered by the spending chart's account scope.
      const globalSummary = core.summarizeGlobal(accounts, retiredAccounts)
      const phase = state.phase
      // Annual heatmap model: rebuilt locally for the selected account (no
      // request). The selection is resolved by the core so a vanished or
      // malformed id always falls back to the all-account total.
      const heatmap = state.data === null ? null : state.data.heatmap
      // Use the spending chart's model color slots, so a model visible in both
      // charts is always painted the same color (brand overrides included). A
      // model outside the 30-day spending payload falls back to the
      // deterministic name slot inside the core.
      const heatmapColorSlots = state.data === null || state.data.spending === null
        ? null
        : core.spendingModelColorSlots(state.data.spending)
      const heatmapModel = heatmap === null ? null
        : core.buildHeatmapModel(heatmap, state.data.accounts, heatmapAccount, heatmapColorSlots)
      const heatmapCellsByDate = heatmapModel === null ? null
        : new Map(heatmapModel.cells.map(cell => [cell.date, cell]))
      const heatmapResolvedAccount = heatmapModel === null ? 'all' : heatmapModel.selectedAccountId
      // Every account (dynamic and archived history included) stays selectable;
      // the synthetic "all" entry is first and is also the fallback label when a
      // refreshed payload no longer contains the old selection.
      const heatmapPickerItems = [{ id: 'all', label: t('heatmap.allAccounts') }]
        .concat(accounts.map(account => ({ id: account.id, label: account.name })))
      const heatmapPickerActiveId = heatmapPicker === null ? 'all' : heatmapPicker.activeId
      const heatmapPickerActiveIndex = Math.max(0,
        heatmapPickerItems.findIndex(item => item.id === heatmapPickerActiveId))
      const heatmapSelectLabel = (heatmapPickerItems.find(
        item => item.id === heatmapResolvedAccount) || heatmapPickerItems[0]).label
      const heatmapPickerOptionId = id => HEATMAP_PICKER_ID + '-option-' + id
      // Consume a key that the picker owns so it can never bubble into a card
      // menu or another keyboard handler.
      const consumeHeatmapSelectKey = event => {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
      }
      const heatmapSelectRect = event => {
        const current = event !== null && event !== undefined ? event.currentTarget : null
        if (current !== null && current !== undefined
          && typeof current.getBoundingClientRect === 'function') {
          return current.getBoundingClientRect()
        }
        const node = heatmapSelectButtonRef.current
        if (node !== null && node !== undefined
          && typeof node.getBoundingClientRect === 'function') {
          return node.getBoundingClientRect()
        }
        return null
      }
      const openHeatmapPicker = event => {
        // Opening the scope picker is "another action": flush a pending inline
        // edit, close the account context menu and drop the day tooltip so two
        // overlays never compete for input. The spending chart's listbox and
        // tooltips are dismissed too: only one overlay layer may own input.
        commitEditingForAction()
        closeMenu({ restoreFocus: false })
        clearHeatmapHoverTip()
        setHeatmapFocusTip(null)
        setSpendingPicker(null)
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        const activeId = heatmapPickerItems.some(item => item.id === heatmapResolvedAccount)
          ? heatmapResolvedAccount : 'all'
        setHeatmapPicker({
          activeId,
          ...heatmapPickerBox(heatmapSelectRect(event), heatmapPickerItems.length),
        })
      }
      const toggleHeatmapPicker = event => {
        if (heatmapPicker !== null) {
          closeHeatmapPicker({ restoreFocus: false })
          return
        }
        openHeatmapPicker(event)
      }
      const chooseHeatmapAccount = id => {
        // Purely local: replace the selected scope, close the popup and hand
        // focus back to the trigger. No dashboard read is issued.
        const next = id === 'all' ? 'all' : id
        setHeatmapAccount(next)
        closeHeatmapPicker()
        persistViewPreferences({ heatmapAccountId: next === 'all' ? null : next })
      }
      const heatmapSelectKeyDown = event => {
        if (event === null || event === undefined || typeof event !== 'object') return
        const key = event.key
        const open = heatmapPicker !== null
        if (key === 'Tab') {
          // Tab leaves the control naturally: closing must never trap focus.
          if (open) closeHeatmapPicker({ restoreFocus: false })
          return
        }
        if (key === 'Escape') {
          if (!open) return
          consumeHeatmapSelectKey(event)
          closeHeatmapPicker()
          return
        }
        const activatesOption = key === 'Enter' || key === ' ' || key === 'Spacebar'
        const opensWithKey = activatesOption || key === 'ArrowDown' || key === 'ArrowUp'
        if (!open) {
          if (!opensWithKey) return
          consumeHeatmapSelectKey(event)
          openHeatmapPicker(event)
          return
        }
        if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
          consumeHeatmapSelectKey(event)
          const count = heatmapPickerItems.length
          let index = heatmapPickerActiveIndex
          if (key === 'ArrowDown') index = (index + 1) % count
          else if (key === 'ArrowUp') index = (index - 1 + count) % count
          else if (key === 'Home') index = 0
          else index = count - 1
          const item = heatmapPickerItems[index]
          setHeatmapPicker(current => (current === null ? current : { ...current, activeId: item.id }))
          return
        }
        if (activatesOption) {
          consumeHeatmapSelectKey(event)
          const item = heatmapPickerItems[heatmapPickerActiveIndex]
          if (item !== undefined) chooseHeatmapAccount(item.id)
        }
      }
      // Keep the selected/highlighted row visible for long account lists: the
      // popup scrolls internally, so opening at the end or pressing Up/Down/
      // Home/End must bring the active option into view. Guarded for fake
      // DOMs without scrollIntoView and for a detached/throwing option; this
      // only runs on open or an active-id change and adds no timer or rAF.
      React.useEffect(() => {
        if (!heatmapPickerOpen) return
        const node = heatmapPickerOptionNodesRef.current.get(heatmapPickerActiveId)
        if (node === null || node === undefined || typeof node.scrollIntoView !== 'function') return
        try {
          node.scrollIntoView({ block: 'nearest' })
        } catch {
          // A detached option cannot scroll; navigation state stays consistent.
        }
      }, [heatmapPickerOpen, heatmapPickerActiveId])

      // ---- spending chart: local range/scope, overlays and roving focus ----
      const spending = state.data === null ? null : state.data.spending
      const spendingModel = spending === null ? null
        : core.buildSpendingModel(spending, state.data.accounts, spendingRange, spendingAccount)
      const spendingTokenMetric = spendingMetric === 'tokens'
      // Stacking is only meaningful when the gateway advertised the bounded
      // per-model breakdown on this payload, and the token metric additionally
      // needs per-model token detail to split a bar by tokens; an
      // older/intermediate gateway keeps the monochrome bars with a disabled
      // button and a visible explanation.
      const spendingStackedAvailable = spendingModel !== null
        && spendingModel.modelBreakdownSupported === true
        && (!spendingTokenMetric || spendingModel.modelTokenBreakdownSupported === true)
      const spendingStackedActive = spendingStackedAvailable && spendingStacked === true
      // The visible reason for a disabled toggle: no model detail at all, or
      // model spend without per-model tokens while the token metric is active.
      const spendingStackNoteKey = spendingStackedAvailable
        ? null
        : spendingModel === null || spendingModel.modelBreakdownSupported !== true
          ? 'spending.stackUnsupported'
          : 'spending.stackTokensUnsupported'
      const spendingResolvedAccount = spendingModel === null ? 'all' : spendingModel.selectedAccountId
      const spendingPickerItems = [{ id: 'all', label: t('heatmap.allAccounts') }]
        .concat(accounts.map(account => ({ id: account.id, label: account.name })))
      const spendingPickerActiveId = spendingPicker === null ? 'all' : spendingPicker.activeId
      const spendingPickerActiveIndex = Math.max(0,
        spendingPickerItems.findIndex(item => item.id === spendingPickerActiveId))
      const spendingSelectLabel = (spendingPickerItems.find(
        item => item.id === spendingResolvedAccount) || spendingPickerItems[0]).label
      const spendingPickerOptionId = id => SPENDING_PICKER_ID + '-option-' + id
      const consumeSpendingSelectKey = event => {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
      }
      const spendingSelectRect = event => {
        const current = event !== null && event !== undefined ? event.currentTarget : null
        if (current !== null && current !== undefined
          && typeof current.getBoundingClientRect === 'function') {
          return current.getBoundingClientRect()
        }
        const node = spendingSelectButtonRef.current
        if (node !== null && node !== undefined
          && typeof node.getBoundingClientRect === 'function') {
          return node.getBoundingClientRect()
        }
        return null
      }
      const openSpendingPicker = event => {
        // Same single-overlay rule as the heatmap picker: flush edits, close
        // the context menu and every other popup/tooltip layer first.
        commitEditingForAction()
        closeMenu({ restoreFocus: false })
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        clearHeatmapHoverTip()
        setHeatmapFocusTip(null)
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        const activeId = spendingPickerItems.some(item => item.id === spendingResolvedAccount)
          ? spendingResolvedAccount : 'all'
        setSpendingPicker({
          activeId,
          ...heatmapPickerBox(spendingSelectRect(event), spendingPickerItems.length),
        })
      }
      const toggleSpendingPicker = event => {
        if (spendingPicker !== null) {
          closeSpendingPicker({ restoreFocus: false })
          return
        }
        openSpendingPicker(event)
      }
      const chooseSpendingAccount = id => {
        // Purely local: the two global cards and the heatmap never read this.
        const next = id === 'all' ? 'all' : id
        setSpendingAccount(next)
        closeSpendingPicker()
        // The two account scopes are independent preferences: only the chart
        // scope is written here, never the heatmap's.
        persistViewPreferences({ spendingAccountId: next === 'all' ? null : next })
      }
      const spendingSelectKeyDown = event => {
        if (event === null || event === undefined || typeof event !== 'object') return
        const key = event.key
        const open = spendingPicker !== null
        if (key === 'Tab') {
          if (open) closeSpendingPicker({ restoreFocus: false })
          return
        }
        if (key === 'Escape') {
          if (!open) return
          consumeSpendingSelectKey(event)
          closeSpendingPicker()
          return
        }
        const activatesOption = key === 'Enter' || key === ' ' || key === 'Spacebar'
        const opensWithKey = activatesOption || key === 'ArrowDown' || key === 'ArrowUp'
        if (!open) {
          if (!opensWithKey) return
          consumeSpendingSelectKey(event)
          openSpendingPicker(event)
          return
        }
        if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
          consumeSpendingSelectKey(event)
          const count = spendingPickerItems.length
          let index = spendingPickerActiveIndex
          if (key === 'ArrowDown') index = (index + 1) % count
          else if (key === 'ArrowUp') index = (index - 1 + count) % count
          else if (key === 'Home') index = 0
          else index = count - 1
          const item = spendingPickerItems[index]
          setSpendingPicker(current => (current === null ? current : { ...current, activeId: item.id }))
          return
        }
        if (activatesOption) {
          consumeSpendingSelectKey(event)
          const item = spendingPickerItems[spendingPickerActiveIndex]
          if (item !== undefined) chooseSpendingAccount(item.id)
        }
      }
      React.useEffect(() => {
        if (!spendingPickerOpen) return
        const node = spendingPickerOptionNodesRef.current.get(spendingPickerActiveId)
        if (node === null || node === undefined || typeof node.scrollIntoView !== 'function') return
        try {
          node.scrollIntoView({ block: 'nearest' })
        } catch {
          // A detached option cannot scroll; navigation state stays consistent.
        }
      }, [spendingPickerOpen, spendingPickerActiveId])
      const changeSpendingRange = range => {
        if (range === spendingRange) return
        setSpendingRange(range)
        setSpendingActiveKey(null)
        // Only a real user change is persisted; the restore path never writes.
        persistViewPreferences({ spendingRange: range })
      }
      // Metric switch: presentation only, so the range, account scope and the
      // by-model preference all survive. The open tooltip is dropped by the
      // overlay-clearing effect above, because its position came from the old
      // bar ratios. Only a real user change is persisted (same rule as range).
      const changeSpendingMetric = metric => {
        if (metric === spendingMetric) return
        if (!core.SPENDING_METRICS.includes(metric)) return
        setSpendingMetric(metric)
        persistViewPreferences({ spendingMetric: metric })
      }
      // The toggle only changes the local paint mode: range, account scope and
      // the three summary cards stay untouched, so switching back always shows
      // exactly the same total. Clearing the open tooltip avoids a stale fixed
      // overlay painted from the previous bar structure.
      const toggleSpendingStacked = () => {
        if (!spendingStackedAvailable) return
        const next = !spendingStacked
        setSpendingStacked(next)
        spendingByModelPrefRef.current = next
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        persistViewPreferences({ spendingByModel: next })
      }
      const spendingTipSize = bucket => {
        if (bucket.future) return { height: SPENDING_TIP_FUTURE_HEIGHT, width: SPENDING_TIP_WIDTH }
        if (!spendingStackedActive) return { height: SPENDING_TIP_HEIGHT, width: SPENDING_TIP_WIDTH }
        // Clamp against the CSS max-height rather than an estimate: the box can
        // grow with wrapped model names but its real height never exceeds this,
        // so the fixed overlay can never spill out of the viewport.
        return {
          height: SPENDING_TIP_STACKED_MAX_HEIGHT,
          width: SPENDING_TIP_STACKED_WIDTH,
        }
      }
      const spendingTipOptions = {
        stacked: spendingStackedActive,
        model: spendingModel,
      }
      const spendingBucketsByKey = spendingModel === null ? null
        : new Map(spendingModel.buckets.map(bucket => [bucket.key, bucket]))
      const spendingActiveBucket = spendingModel === null ? undefined : spendingBucketsByKey.get(
        spendingActiveKey !== null && spendingBucketsByKey.has(spendingActiveKey)
          && spendingBucketsByKey.get(spendingActiveKey).future === false
          ? spendingActiveKey
          : spendingModel.buckets[spendingModel.focusIndex].key,
      )
      const spendingActive = spendingActiveBucket === undefined ? null : spendingActiveBucket.key
      const spendingHoverBucket = spendingModel === null || spendingHoverTip === null
        ? undefined
        : spendingBucketsByKey.get(spendingHoverTip.key)
      const spendingFocusBucket = spendingModel === null || spendingFocusTip === null
        ? undefined
        : spendingBucketsByKey.get(spendingFocusTip.key)
      const spendingHoverPoint = spendingHoverPointRef.current
      const spendingHoverPointCurrent = spendingHoverTip !== null
        && spendingHoverPoint !== null && spendingHoverPoint.key === spendingHoverTip.key
      const spendingTip = spendingHoverBucket !== undefined && spendingHoverTip !== null
        ? {
          bucket: spendingHoverBucket,
          x: spendingHoverPointCurrent ? spendingHoverPoint.x : spendingHoverTip.x,
          y: spendingHoverPointCurrent ? spendingHoverPoint.y : spendingHoverTip.y,
        }
        : spendingFocusBucket !== undefined && spendingFocusTip !== null
          ? { bucket: spendingFocusBucket, x: spendingFocusTip.x, y: spendingFocusTip.y }
          : null
      const moveSpendingFocus = targetIndex => {
        if (spendingModel === null || !Number.isInteger(targetIndex)) return
        if (targetIndex < 0 || targetIndex >= spendingModel.buckets.length) return
        const target = spendingModel.buckets[targetIndex]
        if (target.future || target.key === spendingActive) return
        spendingFocusPendingRef.current = true
        setSpendingActiveKey(target.key)
      }
      const spendingKeyDown = (bucket, index, event) => {
        if (event === null || event === undefined || typeof event !== 'object') return
        const key = event.key
        let targetIndex = null
        if (key === 'ArrowLeft') targetIndex = index - 1
        else if (key === 'ArrowRight') targetIndex = index + 1
        else if (key === 'Home') targetIndex = 0
        else if (key === 'End') targetIndex = spendingModel === null ? null : spendingModel.focusIndex
        else return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (targetIndex === null) return
        moveSpendingFocus(targetIndex)
      }
      const enterSpendingBar = (bucket, event) => {
        // Either open listbox owns the overlay layer; suppress the bar tooltip
        // while a popup is open so the two never stack.
        if (spendingPicker !== null || heatmapPicker !== null) return
        const size = spendingTipSize(bucket)
        const point = pointerSpendingTip(event, size.height, size.width)
        spendingHoverPointRef.current = { key: bucket.key, x: point.x, y: point.y }
        setSpendingFocusTip(null)
        setSpendingHoverTip({ key: bucket.key, x: point.x, y: point.y })
      }
      const moveSpendingBar = (bucket, event) => {
        if (spendingPicker !== null || heatmapPicker !== null) return
        const size = spendingTipSize(bucket)
        const point = pointerSpendingTip(event, size.height, size.width)
        spendingHoverPointRef.current = { key: bucket.key, x: point.x, y: point.y }
        if (spendingFocusTip !== null) setSpendingFocusTip(null)
        const current = spendingHoverTip
        if (current === null || current.key !== bucket.key) {
          setSpendingHoverTip({ key: bucket.key, x: point.x, y: point.y })
          return
        }
        // Same bucket: write the position straight to the fixed tooltip DOM so
        // pointer movement never re-renders the dashboard or the bar tree.
        const node = spendingTipElementRef.current
        if (node !== null && node !== undefined && node.style) {
          node.style.left = point.x + 'px'
          node.style.top = point.y + 'px'
          return
        }
        setSpendingHoverTip({ key: bucket.key, x: point.x, y: point.y })
      }
      const leaveSpendingChart = () => {
        spendingHoverPointRef.current = { key: null, x: SPENDING_TIP_EDGE, y: SPENDING_TIP_EDGE }
        setSpendingHoverTip(null)
      }
      const focusSpendingBar = (bucket, event) => {
        // Only one keyboard detail overlay may exist across both charts.
        clearHeatmapHoverTip()
        setHeatmapFocusTip(null)
        setSpendingActiveKey(bucket.key)
        const target = event !== null && event !== undefined ? event.currentTarget : null
        let keyboardFocus = true
        if (target !== null && target !== undefined && typeof target.matches === 'function') {
          try {
            keyboardFocus = target.matches(':focus-visible')
          } catch {
            keyboardFocus = true
          }
        }
        if (!keyboardFocus) {
          setSpendingFocusTip(null)
          return
        }
        const size = spendingTipSize(bucket)
        const point = focusSpendingTip(event, size.height, size.width)
        setSpendingFocusTip({ key: bucket.key, x: point.x, y: point.y })
      }
      const blurSpendingChart = event => {
        const related = event === null || event === undefined ? null : event.relatedTarget
        const current = event === null || event === undefined ? null : event.currentTarget
        if (related !== null && related !== undefined && current !== null && current !== undefined
          && typeof current.contains === 'function' && current.contains(related)) {
          return
        }
        setSpendingFocusTip(null)
      }
      const spendingPlaceholderKey = phase === 'ready'
        ? (spending === null ? 'spending.emptyOldGateway' : 'spending.emptyInvalid')
        : phase === 'disconnected' ? 'spending.emptyDisconnected'
          : phase === 'invalid' ? 'spending.emptyInvalid' : 'spending.emptyLoading'
      const spendingTipNode = spendingTip === null ? null : h('div', {
        className: 'qwh-pool-spending-tip'
          + (spendingTip.bucket.future ? ' qwh-pool-spending-tip-future' : '')
          + (!spendingTip.bucket.future && spendingStackedActive ? ' qwh-pool-spending-tip-stacked' : ''),
        role: 'tooltip',
        style: { left: spendingTip.x + 'px', top: spendingTip.y + 'px' },
        ref: node => {
          spendingTipElementRef.current = node
          if (node !== null && node !== undefined && node.style) {
            node.style.left = spendingTip.x + 'px'
            node.style.top = spendingTip.y + 'px'
          }
        },
      }, spendingTipRows(t, spendingTip.bucket, spendingModel.range, spendingTipOptions).map(row => {
        if (row.kind === 'date') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-date' }, row.value)
        }
        if (row.kind === 'future') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-future-label' }, row.value)
        }
        if (row.kind === 'section') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-section' }, row.value)
        }
        if (row.kind === 'model') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-model-row' },
            h('span', { className: 'qwh-pool-spending-tip-model-name' },
              h('span', {
                className: 'qwh-pool-spending-tip-model-swatch'
                  + (MODEL_COLOR_BORDERED.has(row.color) ? ' qwh-pool-spending-tip-model-swatch-ink' : ''),
                style: { background: row.color },
                'aria-hidden': true,
              }),
              row.label),
            h('span', { className: 'qwh-pool-spending-tip-model-value' }, row.value),
            row.unpricedRequests > 0
              ? h('span', { className: 'qwh-pool-spending-tip-unpriced' },
                t('spending.unpricedShort') + ' ' + formatNumber(row.unpricedRequests))
              : null,
          )
        }
        if (row.kind === 'detail') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-detail' }, row.value)
        }
        if (row.kind === 'note') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-note' }, row.value)
        }
        return h('span', { key: row.key, className: 'qwh-pool-spending-tip-row' },
          h('span', { className: 'qwh-pool-spending-tip-label' }, row.label),
          h('span', { className: 'qwh-pool-spending-tip-value' }, row.value),
        )
      }))
      // Range summary cards: the selected range + chart account scope as three
      // standalone cards above the chart (cost, requests, tokens). They read the
      // very same spendingModel as the bars, so a range or scope change updates
      // cards and chart together and no second aggregation can drift. Without
      // range data (old gateway, disconnected, invalid, loading) no card is
      // rendered at all instead of fabricating a zero total. The cost card keeps
      // the clear "unpriced included" tag; the amount itself never grows a
      // trailing + here.
      const spendingSummaryCards = spendingModel === null ? null : h('div', {
        className: 'qwh-pool-spending-summary',
        role: 'group',
        'aria-label': t('spending.summary.label'),
      },
      h('section', {
        className: 'qwh-pool-spending-summary-card qwh-pool-spending-summary-card-cost',
        'aria-label': t('spending.summary.cost'),
      },
      h('span', { className: 'qwh-pool-spending-summary-label' },
        t('spending.summary.cost'),
        spendingModel.totals.costKnown ? null
          : h('span', { className: 'qwh-pool-tag' }, t('spending.unpricedTag')),
      ),
      h('span', { className: 'qwh-pool-spending-summary-figure' },
        h('strong', { className: 'qwh-pool-spending-summary-value' },
          formatMoney(spendingModel.totals.costCny)),
        h('span', { className: 'qwh-pool-spending-summary-unit' },
          t('spending.summary.costUnit')),
      ),
      ),
      h('section', {
        className: 'qwh-pool-spending-summary-card qwh-pool-spending-summary-card-requests',
        'aria-label': t('spending.summary.requests'),
      },
      h('span', { className: 'qwh-pool-spending-summary-label' }, t('spending.summary.requests')),
      h('span', { className: 'qwh-pool-spending-summary-figure' },
        h('strong', { className: 'qwh-pool-spending-summary-value' },
          formatNumber(spendingModel.totals.requests)),
        h('span', { className: 'qwh-pool-spending-summary-unit' },
          t('spending.summary.requestsUnit')),
      ),
      ),
      h('section', {
        className: 'qwh-pool-spending-summary-card qwh-pool-spending-summary-card-tokens',
        'aria-label': t('spending.summary.tokens'),
      },
      h('span', { className: 'qwh-pool-spending-summary-label' }, t('spending.summary.tokens')),
      h('span', { className: 'qwh-pool-spending-summary-figure' },
        h('strong', { className: 'qwh-pool-spending-summary-value' },
          formatNumber(spendingModel.totals.tokens)),
      ),
      ),
      )
      const spendingTitleKey = spendingTokenMetric ? 'spending.title.tokens' : 'spending.title'
      const spendingTitle = h('h2', { className: 'qwh-pool-spending-title' }, t(spendingTitleKey))
      // The metric switch and the stacked-by-model toggle are the only in-card
      // controls; they share the chart head's top-right area. The metric group
      // comes first (left of the toggle) because it changes what the whole chart
      // measures, while "by model" is a paint mode on top of it. The range switch
      // and account scope stay in the independent filter row above. When the
      // payload has no usable per-model breakdown (or, in token mode, no
      // per-model token detail), the native toggle is disabled and a visible
      // caption explains why, so the chart never pretends a monochrome total is
      // a model breakdown.
      const spendingMetricControl = h('div', {
        className: 'qwh-pool-spending-metrics',
        role: 'group',
        'aria-label': t('spending.metricLabel'),
      }, core.SPENDING_METRICS.map(metric => h('button', {
        key: metric,
        type: 'button',
        className: 'qwh-pool-spending-metric'
          + (spendingMetric === metric ? ' qwh-pool-spending-metric-active' : ''),
        'aria-pressed': spendingMetric === metric,
        title: t('spending.metric.hint'),
        onClick: () => { changeSpendingMetric(metric) },
      }, t('spending.metric.' + metric))))
      const spendingModeControl = spendingModel === null ? null : h('div', {
        className: 'qwh-pool-spending-head-actions',
      },
      spendingMetricControl,
      spendingStackNoteKey === null ? null : h('span', {
        className: 'qwh-pool-spending-mode-note',
      }, t(spendingStackNoteKey)),
      h('button', {
        type: 'button',
        className: 'qwh-pool-spending-mode',
        'aria-pressed': spendingStackedActive,
        'aria-label': t('spending.stackLabel'),
        title: spendingStackedAvailable ? t('spending.stackHint') : t(spendingStackNoteKey),
        disabled: !spendingStackedAvailable,
        onClick: toggleSpendingStacked,
      }, t('spending.stackToggle')),
      )
      const spendingHead = h('div', { className: 'qwh-pool-spending-head' },
        spendingTitle, spendingModeControl)
      // Deliberately no inline color legend above the bars in either mode: the
      // only content between the head and the chart would appear/disappear with
      // the toggle and change the card height. Model identity stays in the bar
      // aria-label and in the hover/focus tooltip, which lists every top model
      // with its swatch, spend, unpriced state and the models merged into "other".
      const spendingFutureNotice = spendingModel !== null && spendingModel.futureTruncated === true
        ? h('p', { className: 'qwh-pool-spending-truncated' }, t('spending.futureTruncated'))
        : null
      // The range switch and the chart account scope live in one independent
      // filter row between the section divider and the three range cards. Time
      // ranges stay flush left, the account scope sits on the row's right edge
      // (CSS auto start margin on its wrapper). The chart card below keeps only
      // its title, so every control exists once and nothing repeats inside the
      // card head. Without range data the row is absent together with the
      // three cards (like the old in-card controls) instead of offering a
      // filter over unavailable data.
      const spendingFilterRow = spendingModel === null ? null : h('div', {
        className: 'qwh-pool-spending-filters',
      },
      h('div', {
        className: 'qwh-pool-spending-ranges',
        role: 'group',
        'aria-label': t('spending.rangeLabel'),
      }, core.SPENDING_RANGES.map(range => h('button', {
        key: range,
        type: 'button',
        className: 'qwh-pool-spending-range'
          + (spendingRange === range ? ' qwh-pool-spending-range-active' : ''),
        'aria-pressed': spendingRange === range,
        onClick: () => { changeSpendingRange(range) },
      }, t('spending.range.' + range)))),
      h('div', { className: 'qwh-pool-spending-select-wrap' },
        h('button', {
          type: 'button',
          className: 'qwh-pool-spending-select'
            + (spendingPickerOpen ? ' qwh-pool-spending-select-open' : ''),
          role: 'combobox',
          'aria-label': t('spending.selectLabel'),
          'aria-haspopup': 'listbox',
          'aria-expanded': spendingPickerOpen,
          'aria-controls': spendingPickerOpen ? SPENDING_PICKER_ID : undefined,
          'aria-activedescendant': spendingPickerOpen
            ? spendingPickerOptionId(spendingPickerActiveId) : undefined,
          ref: node => { spendingSelectButtonRef.current = node },
          onClick: toggleSpendingPicker,
          onKeyDown: spendingSelectKeyDown,
        },
        h('span', { className: 'qwh-pool-spending-select-label' }, spendingSelectLabel),
        h('span', {
          className: 'qwh-pool-spending-select-icon'
            + (spendingPickerOpen ? ' qwh-pool-spending-select-icon-open' : ''),
          'aria-hidden': true,
        }, h(ChevronDownIcon)),
        ),
      ),
      )
      const spendingCard = spendingModel === null
        ? h('section', { className: 'qwh-pool-spending', 'aria-label': t(spendingTitleKey) },
          h('div', { className: 'qwh-pool-spending-head' }, spendingTitle),
          h('p', { className: 'qwh-pool-spending-empty' }, t(spendingPlaceholderKey)),
        )
        : h('section', { className: 'qwh-pool-spending', 'aria-label': t(spendingTitleKey) },
          spendingHead,
          spendingFutureNotice,
          buildSpendingChart({
            model: spendingModel,
            t,
            activeKey: spendingActive,
            onBarMouseEnter: enterSpendingBar,
            onBarMouseMove: moveSpendingBar,
            onBarFocus: focusSpendingBar,
            onBarKeyDown: spendingKeyDown,
            onChartMouseLeave: leaveSpendingChart,
            onChartBlur: blurSpendingChart,
            barRefOf: spendingBarRefOf,
            stacked: spendingStackedActive,
            metric: spendingMetric,
            // The fixed tooltip is rendered inside the bar row so a pointer
            // moving onto the scrollable stacked tooltip stays inside the
            // chart subtree and does not trigger the bar row's mouseleave.
            tipNode: spendingTipNode,
          }),
        )

      const heatmapActiveCell = heatmapModel === null ? undefined : heatmapCellsByDate.get(
        heatmapActiveDate !== null && heatmapCellsByDate.has(heatmapActiveDate)
          && heatmapCellsByDate.get(heatmapActiveDate).future === false
          ? heatmapActiveDate
          : heatmapModel.focusDate,
      )
      const heatmapActive = heatmapActiveCell === undefined ? null : heatmapActiveCell.date
      const heatmapHoverCell = heatmapModel === null || heatmapHoverTip === null
        ? undefined
        : heatmapCellsByDate.get(heatmapHoverTip.date)
      const heatmapFocusCell = heatmapModel === null || heatmapFocusTip === null
        ? undefined
        : heatmapCellsByDate.get(heatmapFocusTip.date)
      const heatmapHoverPoint = heatmapHoverPointRef.current
      // Pointer hover wins over the keyboard tooltip; both render the same day
      // details, the only difference is where the fixed box is anchored. The
      // latest pointer position is kept in a ref because same-day moves only
      // write the tooltip DOM style and never re-render.
      const heatmapHoverPointCurrent = heatmapHoverTip !== null
        && heatmapHoverPoint !== null && heatmapHoverPoint.date === heatmapHoverTip.date
      const heatmapTip = heatmapHoverCell !== undefined && heatmapHoverTip !== null
        ? {
          cell: heatmapHoverCell,
          x: heatmapHoverPointCurrent ? heatmapHoverPoint.x : heatmapHoverTip.x,
          y: heatmapHoverPointCurrent ? heatmapHoverPoint.y : heatmapHoverTip.y,
        }
        : heatmapFocusCell !== undefined && heatmapFocusTip !== null
          ? { cell: heatmapFocusCell, x: heatmapFocusTip.x, y: heatmapFocusTip.y }
          : null

      const moveHeatmapFocus = targetIndex => {
        if (heatmapModel === null || !Number.isInteger(targetIndex)) return
        if (targetIndex < 0 || targetIndex >= heatmapModel.cells.length) return
        const target = heatmapModel.cells[targetIndex]
        // Future cells keep the grid shape but are never focusable.
        if (target.future || target.date === heatmapActive) return
        heatmapFocusPendingRef.current = true
        setHeatmapActiveDate(target.date)
      }

      const heatmapKeyDown = (cell, event) => {
        if (event === null || event === undefined || typeof event !== 'object') return
        const key = event.key
        // The grid is built with grid-auto-flow:column and index%7 = weekday,
        // so one row up/down is -1/+1 and one week left/right is -7/+7.
        // Sunday never wraps up to the previous Saturday and Saturday never
        // wraps down to the next Sunday; left/right keep the same weekday.
        let targetIndex = null
        if (key === 'ArrowLeft') targetIndex = cell.index - 7
        else if (key === 'ArrowRight') targetIndex = cell.index + 7
        else if (key === 'ArrowUp') targetIndex = cell.weekday === 0 ? null : cell.index - 1
        else if (key === 'ArrowDown') targetIndex = cell.weekday === 6 ? null : cell.index + 1
        else if (key === 'Home') targetIndex = 0
        else if (key === 'End') targetIndex = heatmapModel === null
          ? null
          : heatmapModel.cells.findIndex(entry => entry.date === heatmapModel.endDate)
        else return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (targetIndex === null || targetIndex < 0) return
        moveHeatmapFocus(targetIndex)
      }

      // Pointer and keyboard share one non-modal tooltip. Pointer movement inside
      // one day updates only the tooltip DOM style (no React state, no re-render);
      // date changes / enter / leave / focus are the only state transitions. A
      // tooltip that had to grow its own scroll container freezes **globally**
      // once opened: entering or moving over any other cell neither re-anchors it
      // nor replaces its date/content, because following the pointer with the
      // usual 14px offset would keep the overlay just out of reach and the pointer
      // could never move onto it to wheel through the model list. It unfreezes only
      // when the tooltip closes (grid/overlay leave, page scroll, resize, refresh).
      // Every short tooltip keeps following the pointer and switching days.
      const enterHeatmapCell = (cell, event) => {
        // An open account listbox (either scope) owns the overlay layer; a
        // pointer moving across cells underneath must not raise a z-index-1100
        // tooltip over it.
        if (heatmapPicker !== null || spendingPicker !== null) return
        // A frozen scrollable list keeps its own day and position until closed, so
        // the pointer can travel across neighbouring cells (and into the overlay)
        // without the overlay being replaced or chased away.
        if (heatmapHoverFrozenRef.current) return
        const box = heatmapTipBox(t, cell, heatmapModel.costSupported,
          heatmapModel.modelBreakdownSupported)
        const point = pointerHeatmapTip(event, box)
        heatmapHoverPointRef.current = { date: cell.date, x: point.x, y: point.y }
        heatmapHoverFrozenRef.current = box.scrolls
        // The pointer owns the tooltip now; a keyboard tooltip must not linger.
        setHeatmapFocusTip(null)
        setHeatmapHoverTip({ date: cell.date, x: point.x, y: point.y })
      }
      const moveHeatmapCell = (cell, event) => {
        // Same overlay exclusion as enter: while either picker is open, moving
        // over the grid (for example when the popup overlays it) keeps the day
        // tooltip suppressed instead of stacking it above the listbox.
        if (heatmapPicker !== null || spendingPicker !== null) return
        // Frozen scrollable list: it stays exactly where it opened for every
        // pointer event on the grid, whatever cell the pointer is over now.
        if (heatmapHoverFrozenRef.current) return
        const current = heatmapHoverTip
        const box = heatmapTipBox(t, cell, heatmapModel.costSupported,
          heatmapModel.modelBreakdownSupported)
        const point = pointerHeatmapTip(event, box)
        heatmapHoverPointRef.current = { date: cell.date, x: point.x, y: point.y }
        if (heatmapFocusTip !== null) setHeatmapFocusTip(null)
        if (current === null || current.date !== cell.date) {
          heatmapHoverFrozenRef.current = box.scrolls
          setHeatmapHoverTip({ date: cell.date, x: point.x, y: point.y })
          return
        }
        // Same day: write the position directly to the fixed tooltip. If the
        // node is not mounted yet, fall back to state so the next paint follows.
        const node = heatmapTipElementRef.current
        if (node !== null && node !== undefined && node.style) {
          node.style.left = point.x + 'px'
          node.style.top = point.y + 'px'
          return
        }
        setHeatmapHoverTip({ date: cell.date, x: point.x, y: point.y })
      }
      const leaveHeatmapGrid = event => {
        // A capped model list grows its own scroll container and accepts the
        // wheel; moving the pointer from the grid into that overlay is not
        // "leaving the day", so the tooltip (and its internal scroll) survives
        // until the pointer leaves the overlay as well.
        const related = event === null || event === undefined ? null : event.relatedTarget
        const node = heatmapTipElementRef.current
        if (related !== null && related !== undefined && node !== null && node !== undefined
          && typeof node.contains === 'function' && node.contains(related)) {
          return
        }
        heatmapHoverPointRef.current = { date: null, x: HEATMAP_TIP_EDGE, y: HEATMAP_TIP_EDGE }
        clearHeatmapHoverTip()
      }
      const focusHeatmapCell = (cell, event) => {
        // Only one keyboard detail overlay may exist across both charts.
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        setHeatmapActiveDate(cell.date)
        // Only a keyboard focus ring (:focus-visible) opens the keyboard
        // tooltip. A mouse click focuses the cell too but must not leave a
        // tooltip behind after the pointer moves away. Mocks without matches()
        // fall back to treating the focus as keyboard for accessibility.
        const target = event !== null && event !== undefined ? event.currentTarget : null
        let keyboardFocus = true
        if (target !== null && target !== undefined && typeof target.matches === 'function') {
          try {
            keyboardFocus = target.matches(':focus-visible')
          } catch {
            keyboardFocus = true
          }
        }
        if (!keyboardFocus) {
          setHeatmapFocusTip(null)
          return
        }
        const point = focusHeatmapTip(event,
          heatmapTipBox(t, cell, heatmapModel.costSupported, heatmapModel.modelBreakdownSupported))
        setHeatmapFocusTip({ date: cell.date, x: point.x, y: point.y })
      }
      const blurHeatmapGrid = event => {
        const related = event === null || event === undefined ? null : event.relatedTarget
        const current = event === null || event === undefined ? null : event.currentTarget
        // Focus moving between cells stays inside the grid; only leaving it
        // hides the keyboard tooltip.
        if (related !== null && related !== undefined && current !== null && current !== undefined
          && typeof current.contains === 'function' && current.contains(related)) {
          return
        }
        setHeatmapFocusTip(null)
      }

      const heatmapPlaceholderKey = phase === 'ready'
        ? (heatmap === null ? 'heatmap.emptyOldGateway' : 'heatmap.emptyInvalid')
        : phase === 'disconnected' ? 'heatmap.emptyDisconnected'
          : phase === 'invalid' ? 'heatmap.emptyInvalid' : 'heatmap.emptyLoading'
      const heatmapTitle = h('h2', { className: 'qwh-pool-heatmap-title' }, t('heatmap.title'))
      // The card head is deliberately title + selector only: neither a pinned
      // day detail nor an annual-total line may sit above the grid, so the
      // whole card width belongs to the heatmap. Day values live in the tooltip.
      const heatmapSwatches = [0, 1, 2, 3, 4].map(level => h('span', {
        key: 'legend-' + level,
        className: 'qwh-pool-heatmap-swatch qwh-pool-heatmap-level-' + level,
        'aria-hidden': true,
      }))
      // Fixed-position tooltip: the CSS box is exactly 200x71 (future variant 53),
      // 200x89 when the day carries a cost and 200x107 when part of that cost is
      // unknown, so its height is a pure function of the rendered row count; the
      // position is clamped with that exact size before render, so neither the
      // internal heatmap scroller nor the page scroll container can clip it.
      // When the gateway also provides per-model detail the same box grows a
      // compact model list (wider, capped height, own scroll container); its size
      // is computed the same way and never changes the annual card layout. The
      // ref also re-applies the latest pointer position on commit because
      // same-day moves bypass React state entirely.
      const heatmapTipCostSupported = heatmapModel !== null && heatmapModel.costSupported === true
      const heatmapTipModelSupported = heatmapModel !== null
        && heatmapModel.modelBreakdownSupported === true
      const heatmapTipBoxSize = heatmapTip === null ? null
        : heatmapTipBox(t, heatmapTip.cell, heatmapTipCostSupported, heatmapTipModelSupported)
      const heatmapTipRowsCurrent = heatmapTipBoxSize === null ? [] : heatmapTipBoxSize.rows
      const heatmapTipHasModels = heatmapTipRowsCurrent.some(row => row.kind === 'section')
      const heatmapTipClassName = heatmapTip === null
        ? ''
        : 'qwh-pool-heatmap-tip'
          + (heatmapTip.cell.future
            ? ' qwh-pool-heatmap-tip-future'
            : !heatmapTipCostSupported
              ? ''
              : heatmapTip.cell.unpricedRequests > 0
                ? ' qwh-pool-heatmap-tip-cost-unpriced'
                : ' qwh-pool-heatmap-tip-cost')
          + (heatmapTipHasModels ? ' qwh-pool-heatmap-tip-models' : '')
          + (heatmapTipBoxSize !== null && heatmapTipBoxSize.scrolls
            ? ' qwh-pool-heatmap-tip-scroll'
            : '')
      const heatmapTipNode = heatmapTip === null ? null : h('div', {
        className: heatmapTipClassName,
        role: 'tooltip',
        style: { left: heatmapTip.x + 'px', top: heatmapTip.y + 'px' },
        ref: node => {
          heatmapTipElementRef.current = node
          if (node !== null && node !== undefined && node.style) {
            node.style.left = heatmapTip.x + 'px'
            node.style.top = heatmapTip.y + 'px'
          }
        },
        // A capped model list can only be scrolled if the overlay accepts the
        // wheel; that class only exists when the list really overflows, so the
        // normal pointer-following tooltip stays pointer-events:none and never
        // intercepts a cell. Moving into the scrollable overlay must not be
        // treated as leaving the grid.
        onMouseLeave: heatmapTipBoxSize !== null && heatmapTipBoxSize.scrolls
          ? () => { leaveHeatmapGrid() }
          : undefined,
      }, heatmapTipRowsCurrent.map(row => {
        if (row.kind === 'date') {
          return h('span', { key: row.key, className: 'qwh-pool-heatmap-tip-date' }, row.value)
        }
        if (row.kind === 'future') {
          return h('span', { key: row.key, className: 'qwh-pool-heatmap-tip-future-label' }, row.value)
        }
        if (row.kind === 'note') {
          return h('span', { key: row.key, className: 'qwh-pool-heatmap-tip-note' }, row.value)
        }
        if (row.kind === 'section') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-section' }, row.label)
        }
        if (row.kind === 'model') {
          return h('span', {
            key: row.key,
            className: 'qwh-pool-heatmap-tip-model-row'
              + (row.neutral === true ? ' qwh-pool-heatmap-tip-model-other' : ''),
          },
          // The swatch reuses the spending tooltip's exact element and class, so
          // the same model keeps one color and one look across both charts.
          h('span', { className: 'qwh-pool-heatmap-tip-model-name' },
            h('span', {
              className: 'qwh-pool-spending-tip-model-swatch'
                + (row.ink === true ? ' qwh-pool-spending-tip-model-swatch-ink' : ''),
              style: { background: row.color },
              'aria-hidden': true,
            }),
            h('span', { className: 'qwh-pool-heatmap-tip-model-text' }, row.label)),
          h('span', { className: 'qwh-pool-heatmap-tip-model-value' }, row.value),
          )
        }
        if (row.kind === 'model-tokens') {
          return h('span', { key: row.key, className: 'qwh-pool-spending-tip-detail' }, row.value)
        }
        return h('span', { key: row.key, className: 'qwh-pool-heatmap-tip-row qwh-pool-spending-tip-row' },
          h('span', { className: 'qwh-pool-heatmap-tip-label' }, row.label),
          h('span', { className: 'qwh-pool-heatmap-tip-value qwh-pool-spending-tip-value' }, row.value),
        )
      }))
      const heatmapCard = heatmapModel === null
        ? h('section', { className: 'qwh-pool-heatmap', 'aria-label': t('heatmap.title') },
          h('div', { className: 'qwh-pool-heatmap-head' }, heatmapTitle),
          h('p', { className: 'qwh-pool-heatmap-empty' }, t(heatmapPlaceholderKey)),
        )
        : h('section', { className: 'qwh-pool-heatmap', 'aria-label': t('heatmap.title') },
          h('div', { className: 'qwh-pool-heatmap-head' },
            heatmapTitle,
            h('div', { className: 'qwh-pool-heatmap-select-wrap' },
              h('button', {
                type: 'button',
                className: 'qwh-pool-heatmap-select'
                  + (heatmapPickerOpen ? ' qwh-pool-heatmap-select-open' : ''),
                // Select-only combobox: the button keeps focus, owns the keyboard
                // and announces the open listbox plus its active option. The
                // listbox is rendered at the page root and positioned fixed.
                role: 'combobox',
                'aria-label': t('heatmap.selectLabel'),
                'aria-haspopup': 'listbox',
                'aria-expanded': heatmapPickerOpen,
                'aria-controls': heatmapPickerOpen ? HEATMAP_PICKER_ID : undefined,
                'aria-activedescendant': heatmapPickerOpen
                  ? heatmapPickerOptionId(heatmapPickerActiveId) : undefined,
                ref: node => { heatmapSelectButtonRef.current = node },
                onClick: toggleHeatmapPicker,
                onKeyDown: heatmapSelectKeyDown,
              },
              h('span', { className: 'qwh-pool-heatmap-select-label' }, heatmapSelectLabel),
              h('span', {
                className: 'qwh-pool-heatmap-select-icon'
                  + (heatmapPickerOpen ? ' qwh-pool-heatmap-select-icon-open' : ''),
                'aria-hidden': true,
              }, h(ChevronDownIcon)),
              ),
            ),
          ),
          h('div', { className: 'qwh-pool-heatmap-scroll' },
            buildHeatmapChart({
              model: heatmapModel,
              t,
              activeDate: heatmapActive,
              onCellMouseEnter: enterHeatmapCell,
              onCellMouseMove: moveHeatmapCell,
              onCellFocus: focusHeatmapCell,
              onCellKeyDown: heatmapKeyDown,
              onGridMouseLeave: leaveHeatmapGrid,
              onGridBlur: blurHeatmapGrid,
              cellRefOf: heatmapCellRefOf,
            }),
          ),
          h('div', { className: 'qwh-pool-heatmap-legend' },
            h('span', { className: 'qwh-pool-heatmap-legend-label' }, t('heatmap.legendLess')),
            h('span', { className: 'qwh-pool-heatmap-legend-swatches' }, heatmapSwatches),
            h('span', { className: 'qwh-pool-heatmap-legend-label' }, t('heatmap.legendMore')),
          ),
          heatmapTipNode,
        )
      const viewAccounts = view === 'archived' ? archivedAccounts : activeAccounts
      const serverOrder = viewAccounts.map(account => account.id)
      const activeOrderKey = serverOrder.join('|')
      const displayIds = draft === null
        ? serverOrder
        : [
          ...draft.order.filter(id => viewAccounts.some(account => account.id === id)),
          ...serverOrder.filter(id => !draft.order.includes(id)),
        ]
      const orderedAccounts = displayIds
        .map(id => viewAccounts.find(account => account.id === id))
        .filter(account => account !== undefined)
      const dragAccount = dragOverlay === null
        ? null
        : orderedAccounts.find(account => account.id === dragOverlay.accountId) || null
      const dragIndex = dragAccount === null ? 0 : orderedAccounts.indexOf(dragAccount)
      const phaseText = state.refreshing && phase === 'ready' ? t('refreshing') : t('connection.' + phase)
      const connectionNoticeKey = phase === 'disconnected' ? 'disconnectedNotice'
        : phase === 'invalid' ? 'invalidNotice' : null
      const readyForWrites = phase === 'ready'
      const canWrite = readyForWrites && busy === null
      const canReorder = readyForWrites && busy === null && dragOverlay === null
      const addDisabled = !readyForWrites || busy !== null
      const menuOpen = menu !== null
      const menuAccount = menu === null ? null : accounts.find(account => account.id === menu.accountId) || null

      const startCalibrationEdit = account => {
        commitEditingForAction()
        const calibration = calibrationsRef.current[account.id]
        const value = initialBalanceText(account, calibration)
        setEditingValue({ accountId: account.id, value, error: null })
      }

      const clearCalibrationForAction = account => {
        const errorKey = clearCalibration(account.id)
        if (errorKey !== null) showToast(errorKey, 'error')
      }

      const menuActions = menuAccount === null ? [] : (() => {
        // Delete is destructive, so the first click never issues a request: it
        // replaces the menu with "confirm delete" plus a way back. The styling and
        // the keyboard model stay exactly the same menu, so no second visual
        // language (or native dialog) is introduced.
        if (menu !== null && menu.confirmDelete === true) {
          return [
            {
              key: 'delete-confirm', labelKey: 'account.deleteConfirm', danger: true,
              disabled: !canWrite,
              run: () => { closeMenu(); void deleteAccount(menuAccount) },
            },
            {
              key: 'delete-cancel', labelKey: 'account.deleteCancel', disabled: false,
              run: () => {
                if (menu === null) return
                setMenuValue({
                  ...menu,
                  confirmDelete: false,
                  index: 0,
                })
              },
            },
          ]
        }
        const archived = menuAccount.archived === true
        // A disabled row is parked (`archived === false && enabled === false`):
        // it offers 启用 (back to the queue tail) instead of the queue's
        // 停用/标记用尽 pair (contract §6). Unknown placeholders keep the queue
        // menu but every gateway write stays disabled.
        const unknown = menuAccount.status === 'unknown'
        const disabled = !archived && !unknown && menuAccount.enabled === false
        const hasCalibration = calibrations[menuAccount.id] !== undefined
        const items = []
        if (archived) {
          items.push({
            key: 'restore', labelKey: 'account.restore', disabled: !canWrite,
            run: () => { closeMenu(); void restoreAccount(menuAccount) },
          })
        } else if (disabled) {
          items.push({
            key: 'toggle', labelKey: 'account.enable', disabled: !canWrite,
            run: () => { closeMenu(); void toggleAccount(menuAccount) },
          })
        } else {
          items.push({
            key: 'toggle', labelKey: menuAccount.enabled ? 'account.disable' : 'account.enable',
            disabled: !canWrite || unknown,
            run: () => { closeMenu(); void toggleAccount(menuAccount) },
          })
          items.push({
            key: 'archive', labelKey: 'account.archive', disabled: !canWrite,
            run: () => { closeMenu(); void archiveAccount(menuAccount) },
          })
        }
        items.push({
          // Renaming or re-keying happens in the same form the add flow uses, so
          // the two paths cannot drift apart visually or in validation.
          key: 'edit', labelKey: 'account.edit', disabled: !canWrite,
          run: () => { closeMenu(); openEditForm(menuAccount) },
        })
        items.push({
          // Calibration and clearing it only touch localStorage, so they stay
          // available when the gateway is disconnected, the data is invalid or
          // writes are otherwise blocked. Only an in-flight write disables them.
          key: 'calibrate', labelKey: 'account.calibrate', disabled: busy !== null,
          run: () => { closeMenu(); startCalibrationEdit(menuAccount) },
        })
        if (hasCalibration) {
          items.push({
            key: 'clear', labelKey: 'form.clear', disabled: busy !== null, danger: true,
            run: () => { closeMenu(); clearCalibrationForAction(menuAccount) },
          })
        }
        items.push({
          key: 'delete', labelKey: 'account.delete', disabled: !canWrite, danger: true,
          run: () => {
            if (menu === null) return
            setMenuValue({ ...menu, confirmDelete: true, index: 0 })
          },
        })
        return items
      })()
      const activeMenuIndex = menu !== null && menuActions.length > 0
        ? Math.min(menu.index, menuActions.length - 1)
        : 0

      const selectView = next => {
        // Clicking the already-selected tab is still "another action": a
        // pending in-place edit is flushed explicitly instead of relying on the
        // browser delivering a blur before the click.
        commitEditingForAction()
        if (view === next) return
        // The trigger row may be removed by the view switch, so do not try to
        // return focus to it here.
        closeMenu({ restoreFocus: false })
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        setDraftValue(null)
        setView(next)
      }

      // --- Pointer drag ---------------------------------------------------
      // A gesture is `pending` until the pointer moves DRAG_THRESHOLD pixels,
      // `active` while the floating copy follows the pointer and rows preview
      // the order, and `returning` for the short drop animation. Only `active`
      // can persist an order, and only on drop.

      const clearDragRowStyles = () => {
        const nodes = rowNodesRef.current
        for (const id of Object.keys(nodes)) {
          const node = nodes[id]
          if (node === null || node === undefined || node.style === undefined || node.style === null) continue
          node.style.transition = ''
          node.style.transform = ''
          node.style.willChange = ''
        }
      }

      const removeDragListeners = () => {
        const listeners = dragListenersRef.current
        if (listeners === null) return
        document.removeEventListener('pointermove', listeners.move)
        document.removeEventListener('pointerup', listeners.up)
        document.removeEventListener('pointercancel', listeners.cancel)
        document.removeEventListener('keydown', listeners.key)
        document.removeEventListener('scroll', listeners.scroll, true)
        window.removeEventListener('blur', listeners.blur)
        dragListenersRef.current = null
      }

      // One teardown for every exit: drop, Escape, pointercancel, a lost
      // pointer capture, a disconnect or unmount. It never saves by itself.
      // `keepRowStyles` lets the drop commit keep the preview transforms until
      // React has adopted the real order and the layout effect clears them
      // before the next paint.
      const clearDragRuntime = options => {
        removeDragListeners()
        for (const frame of dragFramesRef.current) {
          if (typeof window.cancelAnimationFrame === 'function') {
            try { window.cancelAnimationFrame(frame) } catch { /* frame already gone */ }
          }
        }
        dragFramesRef.current.clear()
        dragPreviewFrameRef.current = null
        if (dragEdgeFrameRef.current !== null) {
          if (typeof window.cancelAnimationFrame === 'function') {
            try { window.cancelAnimationFrame(dragEdgeFrameRef.current) } catch { /* frame already gone */ }
          }
          dragEdgeFrameRef.current = null
        }
        for (const timer of dragTimersRef.current) clearTimeout(timer)
        dragTimersRef.current.clear()
        const current = dragRef.current
        // Clear the ref before releasing capture: a synchronous
        // lostpointercapture handler then sees an already-finished gesture.
        dragRef.current = null
        if (current !== null && current.captureNode !== null && current.pointerId !== null) {
          const captureNode = current.captureNode
          if (typeof captureNode.releasePointerCapture === 'function') {
            try {
              // Idempotent: the browser may already have released capture on
              // pointerup or after an abnormal loss.
              if (typeof captureNode.hasPointerCapture !== 'function'
                || captureNode.hasPointerCapture(current.pointerId)) {
                captureNode.releasePointerCapture(current.pointerId)
              }
            } catch { /* a detached capture target ignores release */ }
          }
        }
        if (options === undefined || options === null || options.keepRowStyles !== true) {
          clearDragRowStyles()
        }
      }

      const scheduleDragTimer = (fn, ms) => {
        const id = setTimeout(() => {
          dragTimersRef.current.delete(id)
          fn()
        }, ms)
        dragTimersRef.current.add(id)
        return id
      }

      // rAF coalesces preview transform writes: multiple midpoint crossings inside
      // one frame update the row targets once, before paint. The minimal test
      // host has no rAF and applies them inline.
      const scheduleDragFrame = fn => {
        if (typeof window.requestAnimationFrame !== 'function') {
          fn()
          return null
        }
        let frame = null
        frame = window.requestAnimationFrame(() => {
          dragFramesRef.current.delete(frame)
          fn()
        })
        dragFramesRef.current.add(frame)
        return frame
      }

      const setFloatPosition = (node, x, y) => {
        if (node === null || node === undefined || node.style === undefined || node.style === null) return
        node.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)'
      }

      const positionDragFloat = current => {
        setFloatPosition(dragFloatRef.current, current.lastX - current.offsetX, current.lastY - current.offsetY)
      }

      // Stable callback so a preview re-render never detaches/reattaches the
      // floating node; on mount it immediately takes the latest pointer
      // position instead of flashing at its offscreen default.
      const setDragFloatNode = React.useCallback(node => {
        dragFloatRef.current = node
        const current = dragRef.current
        if (node !== null && node !== undefined && node.style !== undefined && node.style !== null
          && current !== null && current.phase === 'active') {
          setFloatPosition(node, current.lastX - current.offsetX, current.lastY - current.offsetY)
        }
      }, [])

      const setAccountsListNode = React.useCallback(node => {
        accountsListRef.current = node
      }, [])

      const setPageRootNode = React.useCallback(node => {
        pageRootRef.current = node
      }, [])

      // Layout metrics for the visual preview come only from offsetTop/offsetHeight
      // (never getBoundingClientRect), so in-flight transforms can never feed
      // back into the next preview calculation and cause jitter.
      const measurePreviewGeometry = current => {
        const ids = current.baseOrder
        if (!Array.isArray(ids) || ids.length === 0) return null
        const heights = new Map()
        const tops = new Map()
        let baseTop = null
        for (const id of ids) {
          const node = rowNodesRef.current[id]
          if (node === null || node === undefined) return null
          const hasLayout = typeof node.offsetHeight === 'number' && Number.isFinite(node.offsetHeight)
            && node.offsetHeight > 0 && typeof node.offsetTop === 'number' && Number.isFinite(node.offsetTop)
          const rect = hasLayout ? null : rectOf(node)
          const height = hasLayout
            ? node.offsetHeight
            : rect === null ? null : rect.height
          const top = hasLayout
            ? node.offsetTop
            : rect === null ? null : rect.top
          if (height === null || top === null) return null
          if (baseTop === null) baseTop = top
          heights.set(id, height)
          tops.set(id, top - baseTop)
        }
        let gap = ACCOUNT_LIST_GAP
        if (ids.length > 1) {
          const measured = tops.get(ids[1]) - tops.get(ids[0]) - heights.get(ids[0])
          if (Number.isFinite(measured) && measured >= 0) gap = measured
        }
        return { heights, tops, gap }
      }

      const previewTransformValue = delta => (Math.abs(delta) < 0.5
        ? ''
        : 'translate3d(0,' + delta + 'px,0)')

      // Resolve the row under the pointer from the stable layout slots and the
      // preview order, never from a transformed row rect. While rows animate,
      // getBoundingClientRect would report an interpolated position and feeding
      // that back into the next insertion decision causes jitter.
      const hitFromStableGeometry = (current, x, y) => {
        const listRect = rectOf(accountsListRef.current)
        if (listRect === null) return null
        if (x < listRect.left || x > listRect.left + listRect.width) return null
        const geometry = measurePreviewGeometry(current)
        if (geometry === null) return null
        const slots = []
        let cursor = 0
        for (const id of current.previewOrder) {
          const height = geometry.heights.get(id)
          if (height === undefined) return null
          slots.push({ id, top: cursor, height })
          cursor += height + geometry.gap
        }
        if (slots.length === 0) return null
        const localY = y - listRect.top
        const contentBottom = cursor - geometry.gap
        if (localY < 0 || localY > contentBottom) return null
        const first = slots[0]
        if (localY < first.top + first.height / 2) return { id: first.id, place: 'before' }
        for (let index = 0; index < slots.length; index += 1) {
          const slot = slots[index]
          if (localY >= slot.top && localY < slot.top + slot.height) {
            return { id: slot.id, place: localY > slot.top + slot.height / 2 ? 'after' : 'before' }
          }
          const next = slots[index + 1]
          if (next !== undefined && localY >= slot.top + slot.height && localY < next.top) {
            return { id: slot.id, place: 'after' }
          }
        }
        const last = slots[slots.length - 1]
        return { id: last.id, place: 'after' }
      }

      // The real row order stays untouched during the gesture. Each row is
      // translated to the slot it would occupy in the preview order; CSS
      // transitions interpolate absolute targets, so a reverse crossing
      // retargets from the current visual position without accumulating
      // transforms. The dragged row is translated too (it is transparent), so
      // exactly one gap opens at the target slot.
      const applyPreviewTransforms = current => {
        const geometry = measurePreviewGeometry(current)
        if (geometry === null) return
        const reducedMotion = prefersReducedMotion()
        let cursor = 0
        const targetTops = new Map()
        for (const id of current.previewOrder) {
          if (!geometry.heights.has(id)) continue
          targetTops.set(id, cursor)
          cursor += geometry.heights.get(id) + geometry.gap
        }
        for (const id of current.baseOrder) {
          const node = rowNodesRef.current[id]
          const targetTop = targetTops.get(id)
          const layoutTop = geometry.tops.get(id)
          if (node === null || node === undefined || node.style === undefined || node.style === null
            || targetTop === undefined || layoutTop === undefined) continue
          const value = previewTransformValue(targetTop - layoutTop)
          if (node.style.transform !== value) node.style.transform = value
          node.style.transition = reducedMotion
            ? 'none'
            : 'transform ' + DRAG_PREVIEW_MS + 'ms cubic-bezier(.2,.8,.2,1)'
          node.style.willChange = 'transform'
        }
        current.previewTops = targetTops
      }

      const preparePreviewRows = () => {
        const reducedMotion = prefersReducedMotion()
        for (const id of Object.keys(rowNodesRef.current)) {
          const node = rowNodesRef.current[id]
          if (node === null || node === undefined || node.style === undefined || node.style === null) continue
          node.style.transition = reducedMotion
            ? 'none'
            : 'transform ' + DRAG_PREVIEW_MS + 'ms cubic-bezier(.2,.8,.2,1)'
          node.style.willChange = 'transform'
        }
      }

      const schedulePreviewTransforms = current => {
        if (dragPreviewFrameRef.current !== null) return
        dragPreviewFrameRef.current = scheduleDragFrame(() => {
          dragPreviewFrameRef.current = null
          const active = dragRef.current
          if (active !== current || active.phase !== 'active') return
          applyPreviewTransforms(active)
        })
      }

      // Settle the current visual target synchronously before the landing
      // animation, even when a preview frame is still queued.
      const flushPreviewTransforms = current => {
        if (dragPreviewFrameRef.current !== null) {
          if (typeof window.cancelAnimationFrame === 'function') {
            try { window.cancelAnimationFrame(dragPreviewFrameRef.current) } catch { /* frame already gone */ }
          }
          dragFramesRef.current.delete(dragPreviewFrameRef.current)
          dragPreviewFrameRef.current = null
        }
        applyPreviewTransforms(current)
      }

      const previewFromHit = hit => {
        const current = dragRef.current
        if (current === null || current.phase !== 'active' || hit === null) return
        if (hit.id === current.accountId) return
        if (current.lastHitId === hit.id && current.lastHitPlace === hit.place) return
        current.lastHitId = hit.id
        current.lastHitPlace = hit.place
        const next = core.reorderAccounts(current.previewOrder, current.accountId, hit.id, hit.place)
        if (next === null || core.sameIds(next, current.previewOrder)) return
        // Visual-only preview: no draft/state change, no DOM reorder, no
        // dashboard render. The transform frame applies the new targets.
        current.previewOrder = next
        schedulePreviewTransforms(current)
      }

      const previewFromPoint = (x, y, force) => {
        const current = dragRef.current
        if (current === null || current.phase !== 'active') return
        // A tiny dead band stops two neighbouring midpoints from flip-flopping
        // when the pointer jitters on the boundary.
        if (force !== true && Math.abs(y - current.lastPreviewY) < 2) return
        current.lastPreviewY = y
        previewFromHit(hitFromStableGeometry(current, x, y))
      }

      const stopDragEdgeScroll = () => {
        if (dragEdgeFrameRef.current === null) return
        if (typeof window.cancelAnimationFrame === 'function') {
          try { window.cancelAnimationFrame(dragEdgeFrameRef.current) } catch { /* frame already gone */ }
        }
        dragEdgeFrameRef.current = null
      }

      // Minimal edge scrolling for long queues: while the pointer stays inside
      // the top/bottom 48px of the page scroller, scroll a little each frame
      // and re-evaluate the row under the pointer. No complex scroll framework.
      const updateDragEdgeScroll = (current, x, y) => {
        const list = accountsListRef.current
        if (list === null || list === undefined || typeof list.closest !== 'function') return
        let scroller = null
        try {
          scroller = list.closest('.qwh-pool-scroll')
        } catch {
          scroller = null
        }
        if (scroller === null || scroller === undefined || typeof scroller.scrollTop !== 'number') return
        const rect = rectOf(scroller)
        if (rect === null) return
        let direction = 0
        if (y < rect.top + DRAG_EDGE_ZONE) direction = -1
        else if (y > rect.top + rect.height - DRAG_EDGE_ZONE) direction = 1
        current.edgeDirection = direction
        if (direction === 0) {
          stopDragEdgeScroll()
          return
        }
        if (dragEdgeFrameRef.current !== null || typeof window.requestAnimationFrame !== 'function') return
        const step = () => {
          dragEdgeFrameRef.current = null
          const active = dragRef.current
          if (active === null || active.phase !== 'active' || active.edgeDirection === 0) return
          const before = scroller.scrollTop
          scroller.scrollTop = before + active.edgeDirection * DRAG_EDGE_STEP
          if (scroller.scrollTop === before) {
            active.edgeDirection = 0
            return
          }
          previewFromPoint(active.lastX, active.lastY, true)
          dragEdgeFrameRef.current = window.requestAnimationFrame(step)
        }
        dragEdgeFrameRef.current = window.requestAnimationFrame(step)
      }

      const dragScroll = () => {
        const current = dragRef.current
        if (current === null || current.phase !== 'active') return
        // A wheel/user scroll moves the rows under a stationary pointer.
        previewFromPoint(current.lastX, current.lastY, true)
      }

      // Losing window focus (Alt+Tab, DevTools, another window) must not leave
      // a hidden gesture running. A drop animation (`returning`) is already
      // committed to its one write and is never cancelled by blur.
      const dragWindowBlur = () => {
        const current = dragRef.current
        if (current === null) return
        if (current.phase === 'pending' || current.phase === 'active') cancelDrag()
      }

      const cancelDrag = () => {
        if (dragRef.current === null) return
        clearDragRuntime()
        if (mountedRef.current) {
          setDragOverlayValue(null)
          setDraftValue(null)
        }
      }

      const startActiveDrag = current => {
        if (busyRef.current !== null || phase !== 'ready' || !canReorder) {
          clearDragRuntime()
          return
        }
        const rect = rectOf(rowNodesRef.current[current.accountId])
        if (rect === null || rect.width <= 0 || rect.height <= 0) {
          clearDragRuntime()
          return
        }
        // A pending in-place calibration save is the same "another action"
        // rule as the keyboard reorder and the context menu.
        commitEditingForAction()
        closeMenu({ restoreFocus: false })
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        if (spendingPicker !== null) closeSpendingPicker({ restoreFocus: false })
        clearHeatmapHoverTip()
        setHeatmapFocusTip(null)
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        current.phase = 'active'
        current.width = rect.width
        current.height = rect.height
        current.startRect = rect
        current.offsetX = Math.max(0, Math.min(current.startX - rect.left, rect.width))
        current.offsetY = Math.max(0, Math.min(current.startY - rect.top, rect.height))
        // Refresh the base from the latest render: a dashboard read may have
        // landed between pointerdown and the threshold.
        current.baseOrder = viewOrderRef.current.slice()
        current.baseOrderKey = current.baseOrder.join('|')
        current.previewOrder = current.baseOrder.slice()
        current.previewTops = new Map()
        current.lastHitId = null
        current.lastHitPlace = null
        current.lastPreviewY = current.lastY
        current.edgeDirection = 0
        preparePreviewRows()
        // The real row order stays untouched: no draft/order state here. Only
        // the overlay render (float + transparent source row) is React state.
        setDragOverlayValue({
          accountId: current.accountId,
          width: rect.width,
          height: rect.height,
        })
      }

      const dragPointerMove = event => {
        const current = dragRef.current
        if (current === null) return
        if (current.pointerId !== null && event !== null && event !== undefined
          && typeof event.pointerId === 'number' && event.pointerId !== current.pointerId) return
        // A release outside the window can arrive without pointerup (or its
        // pointerup can be swallowed). buttons === 0 means the primary button
        // is no longer down: a pending click is dropped, an active drag finishes
        // at the last preview like a normal drop instead of becoming a ghost.
        if (event !== null && event !== undefined && typeof event.buttons === 'number'
          && event.buttons === 0) {
          if (current.phase === 'pending') {
            clearDragRuntime()
            return
          }
          if (current.phase === 'active') {
            dropDrag()
            return
          }
          return
        }
        const x = pointerNumber(event === null || event === undefined ? null : event.clientX, current.lastX)
        const y = pointerNumber(event === null || event === undefined ? null : event.clientY, current.lastY)
        current.lastX = x
        current.lastY = y
        if (current.phase === 'pending') {
          if (Math.hypot(x - current.startX, y - current.startY) < DRAG_THRESHOLD) return
          startActiveDrag(current)
          if (dragRef.current !== current || current.phase !== 'active') return
        }
        if (current.phase !== 'active') return
        positionDragFloat(current)
        previewFromPoint(x, y, false)
        updateDragEdgeScroll(current, x, y)
      }

      // The landing slot is computed from the stable layout geometry and the
// preview target, never from a rect that may still be mid-transition.
      const landingTargetFor = current => {
        const listRect = rectOf(accountsListRef.current)
        const targetTop = current.previewTops === null || current.previewTops === undefined
          ? undefined
          : current.previewTops.get(current.accountId)
        if (listRect !== null && targetTop !== undefined) {
          const left = current.startRect === null ? listRect.left : current.startRect.left
          return { left, top: listRect.top + targetTop }
        }
        if (current.startRect !== null) return { left: current.startRect.left, top: current.startRect.top }
        return null
      }

      const dropDrag = () => {
        const current = dragRef.current
        if (current === null) return
        if (current.phase === 'pending') {
          // A plain click on the handle never enters a drag and never writes.
          clearDragRuntime()
          return
        }
        if (current.phase !== 'active') return
        // Settle the visual target before starting the return animation.
        flushPreviewTransforms(current)
        current.phase = 'returning'
        current.edgeDirection = 0
        stopDragEdgeScroll()
        removeDragListeners()
        const order = []
        const latestIds = viewOrderRef.current
        const latestSet = new Set(latestIds)
        const seen = new Set()
        for (const id of current.previewOrder) {
          if (latestSet.has(id) && !seen.has(id)) {
            order.push(id)
            seen.add(id)
          }
        }
        for (const id of latestIds) {
          if (!seen.has(id)) order.push(id)
        }
        const changed = !core.sameIds(order, latestIds)
        const finish = () => {
          if (dragRef.current !== current) return
          const save = dragSaveRef.current
          const commitThroughSave = changed && typeof save === 'function' && busyRef.current === null
          if (commitThroughSave) {
            // Keep the preview transforms until React has adopted the real
            // order; the layout effect below clears them before the next paint
            // so the row DOM reorder is visually seamless.
            clearDragRuntime({ keepRowStyles: true })
            if (mountedRef.current) setDragOverlayValue(null)
            void save(order)
            return
          }
          clearDragRuntime()
          if (mountedRef.current) {
            setDragOverlayValue(null)
            setDraftValue(null)
          }
        }
        const float = dragFloatRef.current
        const target = landingTargetFor(current)
        if (prefersReducedMotion() || float === null || float === undefined
          || float.style === undefined || float.style === null || target === null) {
          finish()
          return
        }
        float.style.transition = 'transform ' + DRAG_RETURN_MS
          + 'ms cubic-bezier(.2,.8,.2,1), opacity ' + DRAG_RETURN_MS + 'ms ease'
        setFloatPosition(float, target.left, target.top)
        scheduleDragTimer(finish, DRAG_RETURN_MS + 30)
      }

      const dragPointerUp = event => {
        const current = dragRef.current
        if (current === null) return
        if (current.pointerId !== null && event !== null && event !== undefined
          && typeof event.pointerId === 'number' && event.pointerId !== current.pointerId) return
        dropDrag()
      }

      const dragPointerCancel = event => {
        const current = dragRef.current
        if (current === null) return
        if (current.pointerId !== null && event !== null && event !== undefined
          && typeof event.pointerId === 'number' && event.pointerId !== current.pointerId) return
        cancelDrag()
      }

      const dragKeyDown = event => {
        if (event === null || event === undefined || event.key !== 'Escape') return
        if (dragRef.current === null) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        cancelDrag()
      }

      const startDragCandidate = (account, event) => {
        if (!canReorder || busyRef.current !== null || phase !== 'ready') return
        if (dragRef.current !== null) return
        if (event === null || event === undefined || typeof event !== 'object') return
        // Primary button only: right-click keeps opening the account menu and
        // middle-click keeps its browser behaviour.
        if (typeof event.button === 'number' && event.button !== 0) return
        if (event.isPrimary === false) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null
        const x = pointerNumber(event.clientX, 0)
        const y = pointerNumber(event.clientY, 0)
        const candidate = {
          phase: 'pending',
          accountId: account.id,
          pointerId,
          // Capture target is the stable page root, never the handle or row:
          // React moves rows with insertBefore when the preview order changes,
          // and Chromium releases a capture whose element (or captured element)
          // is moved/replaced in the DOM.
          captureNode: null,
          startX: x,
          startY: y,
          lastX: x,
          lastY: y,
          lastPreviewY: y,
          baseOrder: viewAccounts.map(entry => entry.id),
          baseOrderKey: null,
          previewOrder: null,
          previewTops: null,
          startRect: null,
          offsetX: 0,
          offsetY: 0,
          lastHitId: null,
          lastHitPlace: null,
          edgeDirection: 0,
        }
        dragRef.current = candidate
        const listeners = {
          move: event => { dragPointerMove(event) },
          up: event => { dragPointerUp(event) },
          cancel: event => { dragPointerCancel(event) },
          key: event => { dragKeyDown(event) },
          scroll: () => { dragScroll() },
          blur: () => { dragWindowBlur() },
        }
        dragListenersRef.current = listeners
        document.addEventListener('pointermove', listeners.move)
        document.addEventListener('pointerup', listeners.up)
        document.addEventListener('pointercancel', listeners.cancel)
        document.addEventListener('keydown', listeners.key)
        document.addEventListener('scroll', listeners.scroll, true)
        window.addEventListener('blur', listeners.blur)
        // Capture immediately in `pending`: a quick click stays a click, but a
        // drag that starts near the window edge still receives pointerup even
        // when the pointer leaves the window. The root is stable across the
        // whole gesture, so the downward reorder preview cannot lose capture.
        const captureNode = pageRootRef.current
        if (captureNode !== null && captureNode !== undefined && pointerId !== null
          && typeof captureNode.setPointerCapture === 'function') {
          try {
            captureNode.setPointerCapture(pointerId)
            candidate.captureNode = captureNode
          } catch {
            candidate.captureNode = null
          }
        }
      }

      // A normal pointerup releases capture implicitly after `dropDrag` has
      // moved the gesture to `returning`; that must not cancel the landing or
      // the pending save. Only an unexpected loss while still pending/active
      // (the stable root was detached or capture was taken away) cancels.
      const lostPagePointerCapture = event => {
        const current = dragRef.current
        if (current === null) return
        if (current.pointerId !== null && event !== null && event !== undefined
          && typeof event.pointerId === 'number' && event.pointerId !== current.pointerId) return
        if (current.phase !== 'pending' && current.phase !== 'active') return
        cancelDrag()
      }

      React.useEffect(() => () => {
        // Removing the listeners here also guarantees no drag gesture survives
        // switching panels, even if React never delivers pointercancel.
        clearDragRuntime()
      }, [])

      React.useEffect(() => {
        if (phase !== 'ready' && dragRef.current !== null) cancelDrag()
      }, [phase])

      React.useEffect(() => {
        // A dashboard refresh can remove the dragged account; a gesture with no
        // visible source must not survive into a drop.
        if (dragOverlay !== null && dragAccount === null) cancelDrag()
      }, [dragOverlay, dragAccount])

      React.useLayoutEffect(() => {
        // A refresh that changes the active id order invalidates the geometric
        // base and preview order. Cancel before paint rather than committing a
        // mixed order.
        const current = dragRef.current
        if (current === null) return
        if (current.phase !== 'pending' && current.phase !== 'active') return
        if (current.baseOrderKey !== activeOrderKey) cancelDrag()
      }, [activeOrderKey])

      React.useLayoutEffect(() => {
        // A refresh with a stable id order may still change row heights (for
        // example wrapped text). Recompute the preview targets before paint;
        // an order change is handled by the effect above (cancel).
        const current = dragRef.current
        if (current !== null && current.phase === 'active') applyPreviewTransforms(current)
      }, [state.data])

      // The drop commit adopts the preview order in React state while the row
      // transforms are still applied. This layout effect clears them after the
      // DOM reorder and before the next paint, so the visual positions do not
      // jump or flash.
      React.useLayoutEffect(() => {
        if (draft !== null && draft.draggingId === null) clearDragRowStyles()
      }, [draft])

      // Keyboard ordering: Alt+ArrowUp/Down on a focused card moves it one slot
      // and saves the complete active order, exactly like a drag. It respects
      // canReorder/busy/view/boundary rules and reuses saveOrder's optimistic
      // draft markers.
      const moveAccountWithKeyboard = (account, offset) => {
        if (!canReorder || busyRef.current !== null || phase !== 'ready') return
        if (account.status === 'unknown') return
        // Keyboard ordering moves a row inside its own view's partition only.
        if (view === 'archived' ? !core.isParkedAccount(account) : core.isParkedAccount(account)) return
        commitEditingForAction()
        const next = core.moveAccountBy(serverOrder, account.id, offset)
        if (next === null || core.sameIds(next, serverOrder)) return
        void (view === 'archived' ? saveArchivedOrder(next) : saveOrder(next))
      }

      const clampMenuPosition = (x, y, itemCount) => {
        const viewportWidth = typeof window.innerWidth === 'number' && window.innerWidth > 0
          ? window.innerWidth : 1280
        const viewportHeight = typeof window.innerHeight === 'number' && window.innerHeight > 0
          ? window.innerHeight : 800
        const height = itemCount * MENU_ITEM_HEIGHT + MENU_PADDING
        const maxLeft = Math.max(MENU_EDGE_GAP, viewportWidth - MENU_WIDTH - MENU_EDGE_GAP)
        const maxTop = Math.max(MENU_EDGE_GAP, viewportHeight - height - MENU_EDGE_GAP)
        return {
          x: Math.max(MENU_EDGE_GAP, Math.min(typeof x === 'number' ? x : MENU_EDGE_GAP, maxLeft)),
          y: Math.max(MENU_EDGE_GAP, Math.min(typeof y === 'number' ? y : MENU_EDGE_GAP, maxTop)),
        }
      }

      const showMenuAt = (account, x, y) => {
        // Only one overlay may own input: opening the account context menu
        // dismisses both scope pickers and the spending tooltips first.
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        if (spendingPicker !== null) closeSpendingPicker({ restoreFocus: false })
        setSpendingHoverTip(null)
        setSpendingFocusTip(null)
        const hasCalibration = calibrationsRef.current[account.id] !== undefined
        const itemCount = (account.archived === true ? 2 : 3) + (hasCalibration ? 1 : 0)
        const position = clampMenuPosition(x, y, itemCount)
        setMenuValue({ accountId: account.id, x: position.x, y: position.y, index: 0 })
      }

      const openContextMenu = (account, event) => {
        if (event === null || event === undefined || typeof event.preventDefault !== 'function') return
        if (isEditableEventTarget(event)) return
        event.preventDefault()
        commitEditingForAction()
        const x = typeof event.clientX === 'number' ? event.clientX : MENU_EDGE_GAP
        const y = typeof event.clientY === 'number' ? event.clientY : MENU_EDGE_GAP
        showMenuAt(account, x, y)
      }

      const rowKeyDown = (account, event) => {
        if (event === null || event === undefined || typeof event !== 'object') return
        const key = event.key
        // Alt+ArrowUp/Down is the no-visible-button equivalent of a drag and is
        // handled before the menu keys so it never opens the menu.
        if (event.altKey === true && (key === 'ArrowUp' || key === 'ArrowDown')) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          moveAccountWithKeyboard(account, key === 'ArrowUp' ? -1 : 1)
          return
        }
        // Enter/Space on the focused card opens the same context menu as a
        // right-click. Editable targets are filtered out by the row handler.
        const isMenuKey = key === 'ContextMenu' || (key === 'F10' && event.shiftKey === true)
        const isOpenKey = key === 'Enter' || key === ' ' || key === 'Spacebar'
        if (!isMenuKey && !isOpenKey) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        commitEditingForAction()
        const current = event.currentTarget
        const rect = current && typeof current.getBoundingClientRect === 'function'
          ? current.getBoundingClientRect()
          : null
        showMenuAt(account, rect ? rect.left + 24 : MENU_EDGE_GAP, rect ? rect.bottom + 4 : MENU_EDGE_GAP)
      }

      const refresh = () => {
        // A pending edit is saved first; that save already reloads, so the
        // refresh click must not issue a second dashboard read.
        if (commitEditingForAction()) return
        closeMenu()
        // A fixed picker would hang over the replaced payload, and the refresh
        // may remove the selected account; dismiss it before the data changes.
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        if (spendingPicker !== null) closeSpendingPicker({ restoreFocus: false })
        // A just-flushed blur save may already be reloading the dashboard;
        // honour that in-flight read instead of duplicating it.
        if (state.refreshing) return
        load()
      }

      const openAddForm = () => {
        commitEditingForAction()
        closeMenu()
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        if (spendingPicker !== null) closeSpendingPicker({ restoreFocus: false })
        // The add form and the edit form share one slot; opening one closes the
        // other so only one form can ever hold a plaintext key.
        setEditAccountId(null)
        setAddOpen(value => !value)
      }

      // Editing reuses the add form in place of the queue top so it can never be
      // confused with adding a second account.
      const openEditForm = account => {
        commitEditingForAction()
        closeMenu()
        if (heatmapPicker !== null) closeHeatmapPicker({ restoreFocus: false })
        if (spendingPicker !== null) closeSpendingPicker({ restoreFocus: false })
        setAddOpen(false)
        setEditAccountId(account.id)
      }

      // Leaving the panel is "another action" too: a pending in-place edit is
      // committed once before onClose, so typed balances are never dropped.
      const closePanel = () => {
        commitEditingForAction()
        onClose()
      }

      const menuItemId = index => 'qwh-menu-' + menuAccount.id + '-' + index

      const handleMenuKeyDown = event => {
        if (menu === null || event === null || event === undefined) return
        const key = event.key
        if (key === 'Escape') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          closeMenu()
          return
        }
        const count = menuActions.length
        if (count === 0) return
        if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          let index = activeMenuIndex
          if (key === 'ArrowDown') index = (index + 1) % count
          else if (key === 'ArrowUp') index = (index - 1 + count) % count
          else if (key === 'Home') index = 0
          else index = count - 1
          setMenuValue({ ...menu, index })
          return
        }
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const item = menuActions[activeMenuIndex]
          if (item && !item.disabled) item.run()
          return
        }
        // Tab moves focus onward naturally; pulling it back to the row would trap it.
        if (key === 'Tab') closeMenu({ restoreFocus: false })
      }

      React.useEffect(() => {
        if (!menuOpen) return undefined
        const onPointerDown = event => {
          const target = event && event.target
          if (target && typeof target.closest === 'function') {
            try {
              if (target.closest('.qwh-pool-menu') !== null) return
            } catch {
              // Treat an unqueryable target as outside the menu.
            }
          }
          // A pointer elsewhere owns focus now; do not pull it back to the row.
          closeMenu({ restoreFocus: false })
        }
        // A fixed menu would otherwise hang over a scrolled-away row, so page
        // scroll and window resize simply dismiss it.
        const onScroll = () => { closeMenu({ restoreFocus: false }) }
        const onResize = () => { closeMenu({ restoreFocus: false }) }
        const onKeyDown = event => {
          if (event && event.key === 'Escape') {
            if (typeof event.preventDefault === 'function') event.preventDefault()
            closeMenu()
          }
        }
        document.addEventListener('mousedown', onPointerDown, true)
        document.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onResize)
        window.addEventListener('keydown', onKeyDown)
        const element = menuElementRef.current
        if (element && typeof element.focus === 'function') element.focus()
        return () => {
          document.removeEventListener('mousedown', onPointerDown, true)
          document.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onResize)
          window.removeEventListener('keydown', onKeyDown)
        }
      }, [menuOpen, closeMenu])

      React.useEffect(() => {
        if (menu !== null && menuAccount === null) closeMenu()
      }, [menu, menuAccount, closeMenu])

      const renderRows = (list, archivedView) => h('div', {
        className: 'qwh-pool-accounts',
        ref: setAccountsListNode,
      },
        list.map((account, index) => h(AccountRow, {
          key: account.id,
          account,
          index,
          phase,
          canReorder: canReorder && account.status !== 'unknown'
            && (archivedView ? core.isParkedAccount(account) : !core.isParkedAccount(account)),
          dragging: dragOverlay !== null && dragOverlay.accountId === account.id,
          editing: editing !== null && editing.accountId === account.id ? editing : null,
          menuOpen: menu !== null && menu.accountId === account.id,
          t,
          onContextMenu: openContextMenu,
          onRowKeyDown: rowKeyDown,
          onRowRef: registerRowNode,
          onEditChange: changeEditing,
          onEditCommit: accountId => {
            const current = editingRef.current
            if (current !== null && current.accountId === accountId) saveEditing({ keepOnError: true })
          },
          onEditCancel: cancelEditing,
          onEditBlur: blurEditing,
          onHandlePointerDown: startDragCandidate,
        })),
      )

      const accountsView = h('div', { className: 'qwh-pool-view' },
        editAccount !== null && !core.isParkedAccount(editAccount) ? h(AddAccountForm, {
          t,
          disabled: addDisabled,
          mode: 'edit',
          initialName: editAccount.name,
          onSubmit: values => submitAccountEdit(editAccount, values),
          onCancel: () => { setEditAccountId(null) },
        }) : null,
        addOpen && editAccount === null ? h(AddAccountForm, {
          t, disabled: addDisabled, onSubmit: submitNewAccount,
          onCancel: () => { setAddOpen(false) },
        }) : null,
        orderedAccounts.length === 0 ? h('p', { className: 'qwh-pool-empty' }, t('accounts.empty')) : null,
        orderedAccounts.length === 0 ? null : renderRows(orderedAccounts, false),
      )

      const archivedView = h('div', { className: 'qwh-pool-view' },
        editAccount !== null && core.isParkedAccount(editAccount) ? h(AddAccountForm, {
          t,
          disabled: addDisabled,
          mode: 'edit',
          initialName: editAccount.name,
          onSubmit: values => submitAccountEdit(editAccount, values),
          onCancel: () => { setEditAccountId(null) },
        }) : null,
        orderedAccounts.length === 0 ? h('p', { className: 'qwh-pool-empty' }, t('archived.empty')) : null,
        orderedAccounts.length === 0 ? null : renderRows(orderedAccounts, true),
      )

      const toastNode = toast === null ? null : h('div', {
        className: 'qwh-pool-toast qwh-pool-toast-' + toast.kind
          + (toast.phase === 'leaving' ? ' qwh-pool-toast-leaving' : ''),
        // Successes are polite status updates; failures are assertive alerts.
        role: toast.kind === 'error' ? 'alert' : 'status',
        'aria-live': toast.kind === 'error' ? 'assertive' : 'polite',
        'aria-atomic': 'true',
      }, t(toast.textKey))

      // The high-fidelity floating copy of the source row. It shares the real
      // AccountRow rendering (same grid, pills, numbers and width), is hidden
      // from the accessibility tree and only receives its transform through the
      // imperative pointer path above.
      const dragFloatNode = dragOverlay === null || dragAccount === null ? null : h('div', {
        className: 'qwh-pool-drag-float',
        'aria-hidden': true,
        style: { width: dragOverlay.width + 'px', height: dragOverlay.height + 'px' },
        ref: setDragFloatNode,
      }, h(AccountRow, {
        account: dragAccount,
        index: dragIndex,
        phase,
        canReorder: false,
        dragging: false,
        floating: true,
        editing: null,
        menuOpen: false,
        t,
        onContextMenu: NOOP,
        onRowKeyDown: NOOP,
        onRowRef: NOOP,
        onEditChange: NOOP,
        onEditCommit: NOOP,
        onEditCancel: NOOP,
        onEditBlur: NOOP,
        onHandlePointerDown: NOOP,
      }))

      const menuNode = menu === null || menuAccount === null ? null : h('div', {
        className: 'qwh-pool-menu',
        role: 'menu',
        'aria-label': t('account.actions'),
        'aria-activedescendant': menuActions.length > 0 ? menuItemId(activeMenuIndex) : undefined,
        tabIndex: -1,
        style: { left: menu.x + 'px', top: menu.y + 'px' },
        ref: node => { menuElementRef.current = node },
        onKeyDown: handleMenuKeyDown,
      }, menuActions.map((item, index) => h('button', {
        key: item.key,
        id: menuItemId(index),
        type: 'button',
        role: 'menuitem',
        tabIndex: -1,
        className: 'qwh-pool-menu-item'
          + (index === activeMenuIndex ? ' qwh-pool-menu-item-active' : '')
          + (item.danger ? ' qwh-pool-menu-item-danger' : ''),
        disabled: item.disabled,
        onMouseEnter: () => {
          if (menu.index !== index) setMenuValue({ ...menu, index })
        },
        onClick: item.run,
      }, t(item.labelKey))))

      // The custom account listbox is fixed-positioned and rendered at the page
      // root, outside the heatmap card and its internal scroller, so neither can
      // clip it. Focus stays on the trigger: options are pure visual rows and
      // the combobox's aria-activedescendant reports the highlighted one.
      const heatmapPickerNode = heatmapPicker === null ? null : h('div', {
        id: HEATMAP_PICKER_ID,
        className: 'qwh-pool-heatmap-picker',
        role: 'listbox',
        'aria-label': t('heatmap.selectLabel'),
        style: {
          left: heatmapPicker.left + 'px',
          top: heatmapPicker.top + 'px',
          width: heatmapPicker.width + 'px',
          maxHeight: heatmapPicker.maxHeight + 'px',
        },
        ref: node => { heatmapPickerElementRef.current = node },
        // Keep DOM focus on the trigger: without this, pressing inside the
        // padding/scroll area would focus the body and silently kill the
        // keyboard while the listbox stayed open. Clicks still fire normally.
        onMouseDown: event => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
        },
      }, heatmapPickerItems.map(item => {
        const selected = item.id === heatmapResolvedAccount
        const active = item.id === heatmapPickerActiveId
        return h('div', {
          key: item.id,
          id: heatmapPickerOptionId(item.id),
          role: 'option',
          'aria-selected': selected,
          // Stable per-id DOM ref for the scroll-into-view effect.
          ref: heatmapPickerOptionRefOf(item.id),
          // Pointer hover moves the active row exactly like the keyboard does;
          // the selected row keeps its business tertiary/primary check styling.
          className: 'qwh-pool-heatmap-picker-option'
            + (active ? ' qwh-pool-heatmap-picker-option-active' : '')
            + (selected ? ' qwh-pool-heatmap-picker-option-selected' : ''),
          onMouseEnter: () => {
            setHeatmapPicker(current => (current === null ? current : { ...current, activeId: item.id }))
          },
          onClick: () => { chooseHeatmapAccount(item.id) },
        },
        h('span', { className: 'qwh-pool-heatmap-picker-check', 'aria-hidden': true },
          selected ? h(CheckIcon) : null),
        h('span', { className: 'qwh-pool-heatmap-picker-label' }, item.label),
        )
      }))

      // The spending account listbox mirrors the heatmap one: fixed at the page
      // root, focus stays on its trigger, options are pure visual rows.
      const spendingPickerNode = spendingPicker === null ? null : h('div', {
        id: SPENDING_PICKER_ID,
        className: 'qwh-pool-spending-picker',
        role: 'listbox',
        'aria-label': t('spending.selectLabel'),
        style: {
          left: spendingPicker.left + 'px',
          top: spendingPicker.top + 'px',
          width: spendingPicker.width + 'px',
          maxHeight: spendingPicker.maxHeight + 'px',
        },
        ref: node => { spendingPickerElementRef.current = node },
        onMouseDown: event => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
        },
      }, spendingPickerItems.map(item => {
        const selected = item.id === spendingResolvedAccount
        const active = item.id === spendingPickerActiveId
        return h('div', {
          key: item.id,
          id: spendingPickerOptionId(item.id),
          role: 'option',
          'aria-selected': selected,
          ref: spendingPickerOptionRefOf(item.id),
          className: 'qwh-pool-spending-picker-option'
            + (active ? ' qwh-pool-spending-picker-option-active' : '')
            + (selected ? ' qwh-pool-spending-picker-option-selected' : ''),
          onMouseEnter: () => {
            setSpendingPicker(current => (current === null ? current : { ...current, activeId: item.id }))
          },
          onClick: () => { chooseSpendingAccount(item.id) },
        },
        h('span', { className: 'qwh-pool-spending-picker-check', 'aria-hidden': true },
          selected ? h(CheckIcon) : null),
        h('span', { className: 'qwh-pool-spending-picker-label' }, item.label),
        )
      }))

      return h('section', {
        className: 'qwh-pool-page' + (dragOverlay === null ? '' : ' qwh-pool-page-dragging'),
        'aria-label': t('title'),
        'aria-busy': state.refreshing || busy !== null,
        ref: setPageRootNode,
        onLostPointerCapture: lostPagePointerCapture,
      },
        h('style', null, CSS_TEXT),
        h('div', { className: 'qwh-pool-scroll' },
          h('div', { className: 'qwh-pool-content' },
            h('header', { className: 'qwh-pool-heading', 'data-window-drag': '' },
              h('div', { className: 'qwh-pool-heading-main' },
                h('h1', null, t('title')),
                h('div', { className: 'qwh-pool-connection', role: 'status', 'aria-live': 'polite' },
                  h('span', { className: 'qwh-pool-dot qwh-pool-dot-' + phase, 'aria-hidden': true }),
                  h('span', null, phaseText + ' · ' + t('endpoint')),
                ),
              ),
              h('div', { className: 'qwh-pool-actions' },
                h('button', {
                  type: 'button',
                  className: 'qwh-pool-button qwh-pool-refresh',
                  disabled: state.refreshing || busy !== null,
                  onClick: refresh,
                }, h(RefreshIcon), state.refreshing ? t('refreshing') : t('refresh')),
                h('button', {
                  type: 'button', className: 'qwh-pool-icon-button',
                  'aria-label': t('back'), title: t('back'), onClick: closePanel,
                }, h(BackIcon)),
              ),
            ),
            connectionNoticeKey ? h('p', {
              className: 'qwh-pool-notice ' + (phase === 'invalid' ? 'qwh-pool-notice-error' : 'qwh-pool-notice-warn'),
              role: 'alert',
            }, t(connectionNoticeKey)) : null,
            h('div', { className: 'qwh-pool-summary', 'aria-label': t('title') },
              h('section', {
                className: 'qwh-pool-bigcard qwh-pool-bigcard-balance',
                'aria-label': t('summary.estimatedBalance'),
              },
              h('span', { className: 'qwh-pool-bigcard-label' },
                t('summary.estimatedBalance'),
                h('span', { className: 'qwh-pool-tag' }, t('summary.estimateTag')),
              ),
              h('strong', { className: 'qwh-pool-bigcard-value' },
                formatMoney(globalSummary.estimatedBalanceCny)),
              h('span', { className: 'qwh-pool-bigcard-sub' },
                t('summary.available') + ' '
                + (globalSummary.availableCount === null ? '—'
                  : globalSummary.availableCount + ' / ' + globalSummary.accountCount)),
              phase === 'ready' && globalSummary.availableCount === null
                ? h('span', { className: 'qwh-pool-metric-hint' }, t('summary.availableUnknown'))
                : null,
              ),
              h('section', {
                className: 'qwh-pool-bigcard qwh-pool-bigcard-cost',
                'aria-label': t('summary.totalCost'),
              },
              h('span', { className: 'qwh-pool-bigcard-label' }, t('summary.totalCost')),
              h('strong', { className: 'qwh-pool-bigcard-value' },
                formatMoney(globalSummary.totalCostCny)),
              h('span', { className: 'qwh-pool-bigcard-sub' },
                t('summary.totalTokens') + ' ' + formatNumber(globalSummary.totalTokens)),
              phase === 'ready' && globalSummary.totalCostCny === null
                ? h('span', { className: 'qwh-pool-metric-hint' }, t('summary.costUnknown'))
                : null,
              ),
            ),
            h('hr', { className: 'qwh-pool-divider' }),
            spendingFilterRow,
            spendingSummaryCards,
            spendingCard,
            heatmapCard,
            h('div', { className: 'qwh-pool-toolbar' },
              h('div', { className: 'qwh-pool-tabs', role: 'tablist', 'aria-label': t('title') },
                h('button', {
                  type: 'button', role: 'tab', 'aria-selected': view === 'accounts',
                  className: 'qwh-pool-tab' + (view === 'accounts' ? ' qwh-pool-tab-active' : ''),
                  onClick: () => { selectView('accounts') },
                }, t('view.accounts')),
                h('button', {
                  type: 'button', role: 'tab', 'aria-selected': view === 'archived',
                  className: 'qwh-pool-tab' + (view === 'archived' ? ' qwh-pool-tab-active' : ''),
                  onClick: () => { selectView('archived') },
                }, t('view.archived')),
              ),
              view === 'accounts' ? h('button', {
                type: 'button', className: 'qwh-pool-button qwh-pool-button-primary qwh-pool-add-button',
                disabled: addDisabled, 'aria-expanded': addOpen,
                onClick: openAddForm,
              }, t('add.open')) : null,
            ),
            view === 'accounts' ? accountsView : archivedView,
          ),
        ),
        toastNode,
        dragFloatNode,
        menuNode,
        heatmapPickerNode,
        spendingPickerNode,
      )
    }

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), NS + ': dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('main', function* () {
          yield ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ onClose: () => { ctx.layout.selectPanel(null) } }),
          }, Dashboard)
          yield () => {
            if (ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID) {
              ctx.layout.selectPanel(null)
            }
          }
        })
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => t('panelTitle'),
          locale: NS,
        }, PoolIcon))
      },
    }
  },
})