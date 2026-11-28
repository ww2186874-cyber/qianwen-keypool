# 千问号池年度 Tokens 热力图契约 v2（每日按模型消费金额 + 总 Tokens，v1 向后兼容）

本契约扩展 `docs/contracts/keypool.md` 与 `docs/contracts/account-management.md`，是本轮热力图数据/界面的唯一契约来源；当前由同一实现子代理维护（早期并行分工已结束）。未涉及的选号、计价、校准、安全和管理写操作不变。

v2 在 v1（每日 tokens/请求数/消费金额）之上新增**每日按模型拆分**：悬浮/键盘详情在既有日合计之后追加一份紧凑模型列表，每个模型只给【消费金额 + 总 Tokens】（不再给输入/输出/缓存明细）。所有 v1 字段、顺序、几何与交互保持不变；旧客户端忽略新增字段仍得到原来的每日详情，新客户端对未声明该能力的网关只省略模型列表，绝不把缺失渲染成 0。

## 1. 已确认需求与边界

- 数据：**Tokens 用量**；悬浮/聚焦时可查看当日 tokens 与请求记录数；网关支持时同时显示当日消费金额（未定价记录明确标注）。
- 时间：**近一年、按自然日**，GitHub 风格 7 行星期 × 53 列周，共 371 个日期格子。
- 账号：默认全部账号合计，可用紧凑选择器切换任一账号；归档账号历史也可选，不因归档抹除历史。
- 位置：汇总卡与账号队列工具行之间；仍沿用 DSH 卡片、字体、圆角、间距和主题 token。
- 不新增页面或后台轮询，不发起额外业务请求，不增加第三方运行时依赖，不改变真实账号顺序/配置，不读取或输出完整 key、Authorization 或真实 usage 台账内容。
- 继续使用现有 `GET /api/admin/dashboard` 与原有重复 `calibration` 查询参数；不得为热力图新增高频请求或绕过现有 Origin/CORS 边界。
- 2026-11-25 增量：每日详情按模型拆分，只展示每个模型的**消费金额 + 总 Tokens**；不复述服务端内部字段名，不在 tooltip/aria 中出现输入/输出/缓存明细。该增量的数据与年度热力图同源同一次计价，不重读台账、不二次计价、不改变既有日合计。

## 2. Dashboard 增量字段

响应在现有 `asOf/modelPrices/accounts` 之外增加顶层字段：

```json
{
  "asOf": "2026-11-21T05:00:00.000Z",
  "usageHeatmap": {
    "timeZone": "Asia/Shanghai",
    "startDate": "2025-11-16",
    "endDate": "2026-11-21",
    "gridEndDate": "2026-11-21",
    "costSupported": true,
    "modelBreakdownSupported": true,
    "days": [
      {
        "date": "2026-11-21",
        "accountId": "account-c",
        "tokens": 80261684,
        "requests": 12,
        "costCny": 12.34,
        "unpricedRequests": 0,
        "models": [
          { "model": "qwen-max", "costCny": 9.5, "unpricedRequests": 0, "tokens": 51200000 },
          { "model": "qwen-plus", "costCny": 2.84, "unpricedRequests": 0, "tokens": 29061684 }
        ]
      }
    ]
  },
  "modelPrices": [],
  "accounts": [
    {
      "id": "account-c",
      "name": "账号C",
      "keySuffix": "a1b2",
      "enabled": true,
      "active": true,
      "preferred": false,
      "archived": false,
      "archiveReason": null,
      "archivedAt": null,
      "status": "available",
      "concurrency": 0,
      "totalCostCny": 0,
      "usage": []
    }
  ]
}
```

### 2.1 日期网格

- `timeZone` 固定为 `Asia/Shanghai`，与现有 `shanghaiDateKey` 和今日汇总使用同一自然日口径。
- `endDate` 是网关处理该次 dashboard 请求时的上海自然日；不得使用浏览器本地日期另算一套数据。
- 先求 `endDate` 所在周的周日，再向前 52 个完整周得到 `startDate`；`gridEndDate` 是 `endDate` 所在周的周六。
- 网格固定 53 周 × 7 日，周日为每周第一天。`startDate <= endDate <= gridEndDate`；`gridEndDate` 之后的日期不属于网格。
- `endDate` 与 `gridEndDate` 之间的日期是未来日期，只用于保持网格形状，必须显示为空白/弱化状态，不能当作“已确认零用量”。
- 日期字符串一律严格为 `YYYY-MM-DD`，使用 UTC 日期运算增减自然日，避免宿主机时区和 DST 影响；实际日界仍由 `shanghaiDateKey` 决定。
- 上例 2026-11-21 为周六，因此 `startDate=2025-11-16`、`gridEndDate=2026-11-21`，恰好 371 格；其他日期 `gridEndDate` 可晚于 `endDate`。

### 2.2 每日账号记录

- 网关直接读取每个 `KeyRuntime.daily` 中已有的 `{ requests, totalTokens, costCny, unpricedRequests }`，不得重读真实 `usage.jsonl`、修改台账格式或另建数据库。`costCny`/`unpricedRequests` 是 `recordUsage` 用**同一次** `computeCostCny(input, output, price, cache, tsMs)` 结果累加的日均值，与校准费用时间线和消费柱状图同源；网关不得重新计价、新增价格系数或改动余额/校准公式。
- 每条 `days[]` 字段：
  - `date`：该账号 daily map 的上海日期键，必须落在 `startDate...endDate`（含边界），不得返回未来记录。
  - `accountId`：当前配置中存在的动态账号 id；活动、禁用、冷却、归档账号均可有历史。
  - `tokens`：该日 `totalTokens`，非负安全整数；cache tokens 已包含在 input 中，不得重复相加。
  - `requests`：该日写入有效 usage 聚合的请求/尝试记录数，非负安全整数；包括零 tokens 记录，不宣称等于上游成功账单笔数。
  - `costCny`：该日已计价消费金额，非负有限 number，**不预先舍入**（客户端显示时舍入）。有 tokens 且模型有配置价格时累加该次 `computeCostCny` 结果；零 tokens 请求、有价格但结果为 0 的记录也保留真实 `0`。该金额与消费柱状图使用同一术语“消费金额”（英文 `Spending`），不得在标题/摘要/tooltip/aria 中改称“费用”或 `Cost`。
  - `unpricedRequests`：该日**无法完整计价但有 tokens** 的记录数，非负安全整数；包含「模型没有配置价格」以及「只拿到 `total_tokens`、缺少 prompt/completion 拆分而无法按两侧价格可靠计价」两类记录。它使金额成为部分已知，不能当作完整消费；这些记录的 `tokens` 仍计入当日总量，绝不因无法计价而被丢弃，也绝不被当成完整 ¥0.00。
- 顶层 `costSupported`：新网关必须为 `true`，表示每一行都带 `costCny` 与 `unpricedRequests`。`false` 或缺省表示旧网关/未提供消费金额，插件不得把缺省解释为 ¥0；两种状态必须可区分（有消费金额的真实零消费显示 `¥0.00`，旧网关省略消费金额行）。该字段只能为 boolean，其他类型属于结构非法。
- 顶层 `modelBreakdownSupported`：每日按模型明细能力标志，新网关恒为 `true`。`true` 时**每一行**都必须带完整 `models[]`（见 2.4）；缺省或 `false` 表示旧网关/中间版本，插件忽略行内任何 `models` 字段、不渲染模型列表，**绝不伪造 0 元/0 Tokens 的模型行**。存在时必须为 boolean，其他类型属于结构非法。该能力只在 `costSupported === true` 时有意义（模型行本身带金额），两者同时为真才启用。
- 只输出有台账记录的账号/日期组合；没有记录的日期由插件补零。零 tokens 但 requests>0 的记录仍必须返回。
- 同一 `(date,accountId)` 最多一行，按 `date`、`accountId` 字典序排序，保证响应稳定。
- 仅保留当前年度范围内的数据，旧于 `startDate` 的记录忽略。最大返回量为 `账号数 × 371`，不得返回全历史。
- 没有用量时 `days: []`，不得省略 `usageHeatmap` 或伪造数据；`costSupported` 与 `modelBreakdownSupported` 仍必须存在。
- 响应仍只含账号 id/name/keySuffix 等既有公开字段，不新增完整 key、模型请求内容或任何 secret。

### 2.3 每日模型明细 `models[]`

- 来源：`KeyRuntime.daily[date].modelCosts` —— `recordUsage` 在**同一次** `computeCostCny` 结果上累积的**有界**“实际计费模型 → `{ costCny, unpricedRequests, records, tokens }`”累加器（模型名经 `normalizeSpendingModelName` 归一化：去控制字符/折叠空白/超 160 字符截断）。与消费柱状图的按模型拆分是同一份累加器、同一次计价；不重读台账、不二次计价、不改变日合计。
- 形状：`{ model, costCny, unpricedRequests, tokens }`，按 `costCny` 降序、同额按 `model` 字典序升序；每行 `costCny ≥ 0` 有限浮点（不预先舍入），`unpricedRequests`/`tokens` 为非负安全整数。`tokens` 是该模型这些记录归一化 `totalTokens` 的合计；**cache 命中已包含在记录总量内，绝不重复相加**。
- 上限：每个 `(date, accountId)` 行最多保留 12 个模型（服务端按当前已知消费金额做费用优先替换：新模型金额高于当前最低项才替换，被替换项连同金额/未计价数/记录数/tokens 一并计入该行的余额，不丢钱）。超出 12 个模型、模型名不可读（空/非字符串）或“已配置价格但金额为 0 且无未计价请求”的记录不产生模型行，其金额与 Tokens 仍留在日合计里，由插件端“其他”以 `日合计 − 已列模型` 精确补齐。
- 一致性（硬约束）：任一行的 `Σ models[].costCny ≤ 行 costCny`、`Σ models[].tokens ≤ 行 tokens`、`Σ models[].unpricedRequests ≤ 行 unpricedRequests`；`日合计 − Σ 已列模型` 即“其他”的金额/未计价数/Tokens（含网关 overflow 与浮点残差）。因此“已列模型 + 其他”恒等于日合计，任何缓存输入都不会被二次计入总量。
- 未定价语义：无法完整计价（无配置价格，或只有 `total_tokens` 而无 prompt/completion 拆分）的模型保留自身模型行（`costCny: 0`、`unpricedRequests: n`、`tokens: n`），插件显示 `¥0.00+` 与 Tokens，不显示成完整 0 元。整行 `models: []` 只表示“没有可归属到具名模型的明细”（例如全部记录模型名不可读、超窗未保留），不等于“这一天没有消费”；插件此时把整日金额与 Tokens 归入“其他”，不编造模型。
- 今日行与消费柱状图 `usageSpending.days` 的今日行**同源**：两者都来自 `recordUsage` 同一份 `daily` 计价累加器。但消费图的今日行是从**可见小时桶**（`hour <= currentHour`）重新聚合得到的，因此 **未来小时记录不计入、达到 12 个模型上限时保留集也可能不同**；契约只保证同一计价源与同一 top-K 规则，不要求两处今日行逐行相等（也不允许为了逐行相等把未来小时并入消费图）。非今日日期两处读同一个日桶，模型明细与合计完全一致。
- 保留窗口：`daily[*].modelCosts` 与年度网格同寿命——保留 `USAGE_MODEL_DETAIL_DAYS = USAGE_HEATMAP_WEEKS * 7 + 1`（372）个自然日到网关时钟的今日 + `USAGE_SPENDING_FUTURE_DAYS`（7）天未来窗口；超窗历史日期的 `daily` 行仍在（热力图色阶与合计不受影响），但其模型子表被裁剪，该日 `models: []`，插件把整日金额放入“其他”。重放多年台账后该结构仍按日历窗口有界，不随历史长度增长。

### 2.4 错误与兼容

- 不新增路由和错误码；dashboard 原有 400 `INVALID_CALIBRATION`、405 及 Origin/CORS 行为不变。
- 新网关必须始终返回合法的 `usageHeatmap`。插件对**字段存在但结构非法**的响应按 `DashboardDataError` 处理，不能把坏数据渲染成零用量或零消费金额；`costSupported: true` 时行内缺少/非法 `costCny` 或 `unpricedRequests` 也按非法处理。`modelBreakdownSupported: true` 时行内 `models` 缺省视为中间版本（整包降级为 `modelBreakdownSupported: false` 并丢弃所有行内模型数组，绝不半信半疑地只显示部分日期），而 `models` 存在但结构非法（非数组、超 64 条防御上限、模型名空/超 200 字符/重复、金额或 Tokens 非法、金额或 Tokens 合计超过该行合计、排序不是金额降序+名称升序）按 `DashboardDataError` 处理。
- 为兼容尚未重启的旧网关，插件允许 `usageHeatmap === undefined`，归一化为 `heatmap: null`，仅在热力图卡片内显示“当前网关未提供年度用量”；原有汇总、账号管理、校准不能因此失效。
- 旧网关的合法 `usageHeatmap` 可以没有 `costSupported` 及行内消费金额字段；插件归一化为 `costSupported: false`，悬浮/聚焦内容省略消费金额行（或明确提示不支持），**不得显示伪造的 ¥0.00**，也不得让热力图其余内容或页面失效。若旧/部分网关在未声明 `costSupported` 时仍发送行内消费金额字段，插件忽略这些字段，不做半信半疑的展示。未声明 `modelBreakdownSupported` 时同样忽略行内 `models`，详情保持“日期、消费金额、Tokens、API 请求次数”的 v1 形状，不新增说明性小字。
- 未连接/响应非法时不得绘制 371 个“零用量”格子；显示必要的连接/数据状态占位即可。

## 3. 插件归一化与计算

`src/core.js` 负责纯数据校验和可测试的网格计算，至少提供以下语义（函数名可实现时确定并导出）：

1. 校验 `usageHeatmap` 的时区、三个日期、`costSupported`、`modelBreakdownSupported`、记录 id/date/tokens/requests、排序边界和重复组合；账号 id 必须存在于 dashboard `accounts`，不得伪造第四套固定账号。`costSupported: true` 时逐行校验并保留 `costCny`（非负有限 number）与 `unpricedRequests`（非负安全整数）；缺省/false 时不要求行内消费金额字段，也不信任未声明能力标志的消费金额字段。`modelBreakdownSupported` 仅在 `costSupported: true` 时生效：为真且每行都有 `models` 时逐行校验并保留 `{ model, costCny, unpricedRequests, tokens }`（bound 64、名称 ≤200、金额降序+名称升序、金额/未计价/Tokens 合计 ≤ 行合计、`tokens` 非负安全整数、每行至少带金额或未计价请求）；任一行缺 `models` 则整包降级为 false 并删除所有已读模型数组。
2. 返回 `normalizeDashboard(...).heatmap`：合法对象或旧网关的 `null`。合法对象始终带 `costSupported` boolean、`modelBreakdownSupported` boolean 与 `days`。
3. 根据 `heatmap + accounts + selectedAccountId` 生成 53×7 模型：
   - `selectedAccountId === 'all'` 时按日期合计所有账号；单账号只取该 id；归档账号只取自己的历史，不串其他账号数据。同一天同一模型名跨账号合并为一行（金额/未计价/Tokens 相加），合并后再应用 12 条上限。
   - 每日 `{ date,tokens,requests,costCny,unpricedRequests,future,level }`；未来日期 tokens/requests/cost/unpriced 一律为 0 且不用于合计或色阶。
   - 全部合计和单账号合计都只统计 `startDate...endDate`，不包含未来格子。`costSupported: true` 时 `totals` 增加 `costCny`、`unpricedRequests`、`costKnown`（`unpricedRequests === 0`）；`false` 时消费金额保持 0 且模型 `costSupported` 为 false，供 UI 区分旧网关与真实零消费。
   - 色阶基于当前所选范围**非未来日期最大日 tokens**：0 为 level 0；大于 0 且 ≤25%/50%/75% 最大值分别为 level 1/2/3，其余为 level 4。最大值 0 时所有已发生日期均为 level 0。切换账号后重新计算。
   - 生成月份分段（起始周、跨度、月份）和星期行信息，标签不得重叠；周日起始，星期标签只显示周一/周三/周五。
4. 按模型明细（`modelBreakdownSupported: true` 时）：每个已完成格子附
   - `models[]`：当日已知消费金额前 12 的模型，按金额降序、同额按名称升序，行形状 `{ model, costCny, unpricedRequests, tokens }`，构建时另附派生 `colorIndex`（与消费图同一模型颜色映射，见 §4 tooltip；该字段只在插件内派生，不下发网关）；
   - `otherCostCny`/`otherUnpricedRequests`/`otherTokens` = `当日合计 − 已列模型合计`（下限 0，含网关 overflow、模型名不可读的记录与浮点残差）；
   - `otherModelCount` = 未进入前 12 的具名模型数；
   - 未来格子不带任何模型字段；能力为 false 时格子保持 v1 形状且 `modelBreakdownSupported: false`。
5. 任何求和不得因空数组变成 `null`，不得把 cache 再加一次，不得修改余额估算公式或现有 `summarize`；消费金额只累加热力图行内已有的 `costCny`，不在插件端重新计价；模型行的 Tokens 只累加网关给出的 `tokens`，不把金额反推成 Tokens。

## 4. 界面契约

### 4.1 卡片与布局

- 新卡片位于 `.qwh-pool-summary` 后、`.qwh-pool-toolbar` 前，保持 16–20px 的区块间距，不放在账号行内，不新增标签页。
- 页头：左侧标题“年度用量”（英文“Annual usage”）；右侧为插件内自定义账号选择器，选项“全部账号”及全部动态账号（含归档账号）。触发按钮沿用 32px DSH 药丸风格；弹层不得继续使用会产生系统白底且无法可靠定制圆角/选项的原生 `select/option`，必须使用 DSH menu、label、border、radius、elevation、hover/business token，带选中标记和清晰活动项。
- 不再设置常驻左上角的固定详情行，也不把年度合计或悬浮日期直接挤在网格上方；当日详情改为第 4.2 节的跟随浮层，卡片布局不能随 hover 跳动。
- 月份标签置于网格上方，星期标签置于左侧，三者与图例必须共用同一网格起点和列宽计算，保持横向对齐。格子应在原 10px 基础上明显放大并提高圆角/文字可读性，宽屏充分利用卡片可用宽度，整体舒展而非缩在卡片左侧；窄屏设置合理最小格子尺寸，仅热力图内部横向滚动，不能让整个页面横向溢出。
- 颜色只由 DSH token 混色：空格用交互 hover/card fill，1–4 级用 business primary 与 card fill 的递增 `color-mix`；不得写死蓝色/绿色 hex 或 rgb，不引入刺眼渐变。浅/深主题继承现有 token。
- 图例仅保留必要“少/多”（Less/More）与五级样例，与网格边缘协调对齐，不添加规则说明小字、重复标题或另一张统计卡。

### 4.2 交互与可访问性

- 选择器变更只切换本地计算，不发送新的 dashboard 请求；后续 dashboard 刷新若账号仍存在则保留选择，否则回退 `all`。选中项作为热力图账号偏好按 [view-preferences.md](view-preferences.md) 由网关持久化（网关声明该能力时每个选择一次 PUT，不读 dashboard），重开面板/刷新/重启 DSH 后恢复，且与消费柱状图账号筛选互不串联。按钮提供 `aria-haspopup=listbox`、`aria-expanded/controls`；弹层使用 listbox/option 与 `aria-selected`，打开时活动项对应当前账号。
- 弹层采用 fixed 定位，优先按钮下方，空间不足向上，按 viewport 夹紧并限制最大高度；账号很多时仅选项列表内部纵向滚动，不被热力图横向滚动容器裁剪。鼠标点击选择后关闭并回焦按钮；支持 Enter/Space/方向键打开，Up/Down、Home/End、Enter/Space 选择、Escape 取消，Tab 不得困住焦点。打开及键盘改变活动项时须将其 `scrollIntoView({ block: 'nearest' })`，长列表中当前选项和高亮不得停留在可视区外。
- 点击外部、页面/内部滚动、window resize、组件卸载时关闭弹层并清理监听；与热力图 tooltip 和账号右键菜单不得同时争夺输入。不得新增请求、计时器或 rAF。
- 日期格使用 `time` 或等价语义元素，`dateTime=date`，提供包含日期、消费金额（网关支持日消费金额时）、tokens、requests 的 `aria-label`，字段顺序与浮层一致：日期、消费、Tokens、请求次数，未定价记录明确标注“含未知价格”且紧附金额；旧网关缺字段时不得省略成伪造零值再补上。网关声明按模型能力时，`aria-label` 在请求次数之后追加与可见浮层完全相同的模型区（区头 + 每个模型的名称/金额与紧随其后的 Tokens 明细 + 其他行），顺序与鼠标内容等价。不使用与自定义浮层重复的原生 `title`。未来日期明确标识且不可聚焦。
- 网格采用**单一 roving tab stop**，默认当前日（若当前日未来逻辑不适用则最近已发生日期）；左右键移动一周、上下键移动一天，Sunday 向上与 Saturday 向下不跨周包裹，Home/End 到网格起止已发生日期，不得产生 371 个连续 Tab 停靠点。聚焦格有 business primary focus-visible outline。
- 鼠标进入日期格后，在指针附近显示一个小型详情浮层，字段顺序统一为日期、消费金额（网关 `costSupported: true` 时）、Tokens、API 请求次数，与消费柱状图一致：完整计价显示金额（如 `¥12.34`），`unpricedRequests > 0` 时金额带尾随 `+` 并紧附“含未知价格”说明，不能让人误以为完整；真实零消费显示 `¥0.00`。旧网关省略消费金额行，其余字段顺序不变。零用量日期也显示真实零值，未来日期明确标识且不显示伪造零用量/零消费金额。浮层随指针移动更新，使用 `pointer-events:none`，不抢焦点、不拦截格子事件，不得被网格的横向滚动容器裁剪。
- 每日模型列表（`modelBreakdownSupported: true` 时）：在日合计之后追加一个紧凑模型区，**直接复用消费金额柱状图的分区与明细类**，不新增第二套排版——一行区头复用 `.qwh-pool-spending-tip-section`（中文「模型消费金额」/ 英文 `Spending by model`，上边 0.5px `--dsw-alias-border-l2` 分隔线、4px 上外边距 + 4px 上内边距、字重 600，**没有右侧 tokens 列标签**、也没有伪造的底部分隔线）；随后每个模型**占两行**：第一行为模型名（单行、超长省略号，完整名称仍在 aria-label 与悬浮内容中）与消费金额（未计价模型显示 `¥0.00+`），第二行复用消费图的 `.qwh-pool-spending-tip-detail`（11px/16px、左缩进 13px、caption 色、tabular-nums）显示 `Tokens n`；最后是中性「其他」行，形状与普通模型行完全一致（金额/未计价/Tokens 为当日余量，模型名不可读或超 12 条并入口径相同）。模型行的名称/金额仍用热力图自身的 `.qwh-pool-heatmap-tip-model-row` / `-model-name` / `-model-text` / `-model-value`（名称单行省略），但名称前**复用消费图 tooltip 的 `.qwh-pool-spending-tip-model-swatch` 色块**（8×8、2px 圆角、5px 间距；「其他」行用中性色块）：颜色来自消费图同一模型颜色映射（`assignSpendingModelColors` + 品牌覆盖），同一模型在两图同色（kimi 中灰 `#6b7280`、qwen4 紫 `#a855f7` 等），日合计普通行同时带上消费图的行/值类以统一文本样式。**不再展示输入/输出/缓存明细**。日合计的四行顺序（日期、消费金额、Tokens、请求次数）与既有非模型变体高度不变；模型区只在有可展示行时出现，零用量/旧网关日保持原样。已删除仅热力图自用的 `.qwh-pool-heatmap-tip-section`、`.qwh-pool-heatmap-tip-section-units`、`.qwh-pool-heatmap-tip-model-tokens`。「其他」行按**可显示金额**判断：`otherCostCny` 按分舍入后为 0、且无未计价请求／其余 Tokens／未进前 12 的具名模型时**不渲染该行**（仅由日合计与已列模型合计的累加顺序差产生的浮点残差，例如 `2.8e-14`，不得显示成 `¥0.00 / Tokens 0`）；只要存在任一真实余量（未计价、Tokens 或并入模型）就必须显示，不得静默丢弃；`aria-label` 与可见浮层使用同一判据，不得一处显示另一处隐藏。此判据与 [usage-spending-chart.md](usage-spending-chart.md) §5.3 同口径。
- 模型浮层几何：模型列表变体固定宽 `min(256px, 100vw-16px)`，**高度按实际行种类累加**而不是按 DOM 行数乘 18px——`heatmapTipRowsHeight(rows)` 以基准 `HEATMAP_TIP_CHROME = 17px` 起算，普通行（日期/消费金额/含未知价格说明/Tokens/请求次数）每行 18px，Tokens 明细行（`kind: 'model-tokens'`，复用消费图 11px/16px 明细）每行 `HEATMAP_TIP_MODEL_DETAIL_HEIGHT = 16px`，模型区头（`kind: 'section'`）为 18px + `HEATMAP_TIP_SECTION_EXTRA_HEIGHT = 8.5px`（4px 上外边距 + 0.5px 分隔线 + 4px 上内边距），因此每个模型行 34px。`max-height: min(400px, calc(100vh - 16px))` 且不低于 53px；自然高度未超上限时盒子按自然高度显示（例如 4 行日合计 + 8 行模型 = 387.5px 仍不滚动），超过则加内部纵向滚动并把 `pointer-events` 切到 auto——**满量数据（12 模型 + 其他 = 13 行模型）自然高 557.5px、9 行模型起即 421.5px，都会超过 400px 上限，所以多模型日默认就是可滚动浮层**；日金额含未计价说明行（5 行日合计）时 8 行模型（405.5px）已进入滚动。指针移入浮层不被视为离开网格，移出后再关闭；这种可滚动浮层打开后**全局冻结**：固定位置、不再跟随指针（否则 14px 跟随偏移会让指针始终追不上浮层，无法移入滚动），且**跨相邻格的 enter/move 都不重锚、不替换日期/内容**——指针可以先横穿格子再移入浮层滚动；只有浮层被关闭（离开网格且未进入浮层、浮层自身离开、页面滚动、resize、数据刷新）后才解除冻结，之后进入另一天正常打开。非滚动小浮层不冻结，仍按格切换并跟随指针，绝不撑出视口、绝不改变年度卡片高度（浮层是卡片外的 fixed 覆盖层）。非模型变体仍沿用原有固定高度换算 `heatmapTipNaturalHeight(rows.length) = 行数 × 18px + 17px`（日合计 89px、含未知价格 107px、未来日 53px、无消费金额 71px）。格子尺寸、53×7 网格、tooltip 跟随、roving tabindex、窄屏内部滚动均不因模型列表变化。
- 浮层采用 DSH menu/elevation token，限制在 viewport 内，靠近右侧/底部时翻转或夹紧，不能溢出；离开网格立即隐藏。页面或内部横向滚动、窗口 resize、账号切换、数据刷新、组件卸载后不得留下过期浮层、全局监听器或计时器，悬浮/移动不新增 fetch。同一格内随指针逐像素移动不得反复重建 371 格或整张 Dashboard。
- 键盘聚焦仍显示同一日详情，可在聚焦格附近定位；左右键移动一周、上下键移动一天，Sunday 向上与 Saturday 向下不跨周包裹，方向键移动时详情同步更新，焦点离开网格后隐藏。鼠标点击不得留下与指针脱离的焦点浮层。无点击跳转、无 modal、无自动轮询。
- 网格本身有可读名称，例如“近一年每日 tokens 热力图”；格式化数字沿用 `Intl.NumberFormat`，tokens 单位明确。
- 旧网关/断线状态只显示必要提示；新网关且无用量时正常显示完整空网格。

## 5. 测试与验收

### 5.1 网关测试要求

本节要求是网关侧（`server.mjs` 与根 `test.mjs`）必须覆盖的最小集合；当前由同一实现子代理同时维护服务端、插件与文档。

- 同一账号同日多条记录聚合 tokens/requests；多账号不串行合计；归档账号历史保留。
- 日消费金额来自 `recordUsage` 同一次 `computeCostCny` 累加：已知价格行的 `costCny` 与独立重算一致，零 tokens 记录贡献 0 且不增加 `unpricedRequests`，未知 alias 只增加 `unpricedRequests` 且不伪造金额；同一 `(date,accountId)` 的 heatmap 消费金额与 `usageSpending.days` 同源一致；`costSupported` 恒为 true。
- 每日模型明细：`models[]` 的模型身份/金额/未计价数/总 Tokens 与 fake 台账逐条独立重算一致（跨天、跨账号、归档账号），cache 命中已在记录总量内不重复相加，零 tokens 记录不产生模型行，未知 alias 保留 `costCny: 0` + 未计价 + Tokens；`Σ models ≤ 日合计`（金额/Tokens/未计价）且 `日合计 − Σ models` 即客户端“其他”余额；一次聚合最多 12 条、按金额降序+名称升序，超出部分金额与 Tokens 仍留在日合计（客户端“其他”）；`modelBreakdownSupported` 恒为 true，同一 `(date,accountId)` 的 heatmap 行与 `usageSpending` 同源（非今日逐行相等；今日消费图仅聚合可见小时、top-K 可能不同，不要求模型数组逐行相等）；重启 replay 输出完全一致。
- 保留窗口：`USAGE_MODEL_DETAIL_DAYS`（372 天）内的历史日保留模型子表（含 45 天前），超窗只失去模型子表而 `daily` 行仍在。
- replay 的范围内历史、范围外剔除、空台账、零 tokens 记录。
- 上海日界（UTC 前一日 16:00 跨日）、53×7 日期边界、未来记录不返回、稳定排序与无重复键。
- live usage 与重启 replay 输出一致；cache 不重复计数。
- 全部既有网关回归（含原 139 项及后续各项）继续通过，响应/日志 secret 扫描继续通过。

### 5.2 插件测试要求

本节要求是插件目录内（`src/core.js`、`src/client.js`、`scripts/test.mjs`）必须覆盖的最小集合；文档、契约与验收记录同样由该实现维护。必须覆盖：

- 缺失字段兼容、非法字段拒绝、371 格、周日开始、未来格、闰年/月份分段、合计与单账号、零 tokens 请求、色阶切换。
- `normalizeHeatmap` 的 `costSupported` 旧/新字段兼容与畸形拒绝（缺消费金额、负数/非数/字符串、缺/非法 `unpricedRequests`、非 boolean 能力标志）；旧网关未声明消费金额时忽略行内消费金额字段。
- `normalizeHeatmap` 的 `modelBreakdownSupported`：缺省/false 时不信任行内 `models`；为真但缺行数组时整包降级且丢弃已读模型数组；非 boolean、非数组、超 64 条、名称空/超长/重复、金额或 Tokens 负数/非整数、金额合计超行合计、Tokens 合计超行 Tokens、排序错误、零值且无未计价的模型行均按 `DashboardDataError` 拒绝；`costSupported: false` 时即便声明模型能力也不启用。
- `buildHeatmapModel` 全部账号/单账号/归档账号消费金额合计互不串数据，真实零消费与未来日期消费金额为 0，`totals.costKnown` 正确；旧网关模型 `costSupported=false` 且不伪造消费金额；模型能力开启时：跨账号同名模型合并、12 条上限+其他余量精确（金额/未计价/Tokens）、`otherModelCount`、`model: []` 的日子整日归入“其他”、未来格无模型字段、单账号/归档账号不串模型、能力关闭时格子保持 v1 形状。
- tooltip/aria-label 的消费金额行、尾随 `+` 与“含未知价格”、真实 `¥0.00`、未来仅提示、旧网关省略消费金额行；消费金额变体的 89/107px 高度与视口夹紧；消费金额行文案与消费柱状图统一为“消费金额”（英文 `Spending`），不得显示 `Cost`/“费用”。
- 模型列表 UI：模型变体类与 256px 宽度、**每个模型严格两行**（第一行 `.qwh-pool-heatmap-tip-model-row` 含名称 + 金额且 Tokens 不得作为第三个子节点，第二行 `.qwh-pool-spending-tip-detail` 只含 `Tokens n`）、区头复用 `.qwh-pool-spending-tip-section` 且只出现一次、没有右侧 tokens 列标签、没有底部分隔线；未计价模型 `¥0.00+`、`其他` 行同样两行、`top12+其他` 行序、键盘浮层内容与鼠标完全一致、aria-label 与可见内容同序、旧/中间网关不出现模型区；盒子高度按行种类换算（基准 17 + 普通行 18 + Tokens 明细 16 + 区头 26.5，因此每模型 34px），并覆盖“自然高度超过 `min(400px, 100vh-16px)` 才出现内部滚动 + pointer-events:auto”的降级（含满 12 模型 + 其他 = 557.5px 的常规滚动路径）与“短浮层不滚动、非模型变体仍用 71/53/89/107px”、指针移入可滚动浮层不关闭；可滚动浮层打开后**全局冻结**（跨相邻格的 enter/move 不重锚、不替换日期/内容），关闭后再进入另一天可正常打开。
- 卡片实际位于 summary 与 toolbar 之间；自定义选择器包含动态/归档账号，token-only 弹层无系统白底，选中/活动样式完整；鼠标与完整键盘流程、焦点返回、外部点击、滚动/resize/卸载清理、上下翻转与边缘夹紧均有回归；切换不新增 fetch。
- 371 格但只有一个 Tab 停靠点；方向键/Home/End、聚焦详情、刷新保留选择。
- 格子明显放大且月份/星期/网格/图例对齐，宽屏利用可用空间；断线/旧网关不伪造零网格；空用量显示真空网格；内部横向滚动与 900/640px 响应式不破坏现有布局。
- 鼠标进入/移动显示并更新跟随浮层，右侧/底部不溢出，离开隐藏；键盘焦点可查看同一详情；切换账号/卸载无过期浮层。
- 所有文字中英文完整；主题 token、无外部依赖、无额外 dashboard 请求、卸载无新计时器/监听器泄漏。
- 既有等宽标签、toast、校准、菜单、拖拽等回归全部通过；生成 client.js 与源码严格一致。

## 6. 集成

主会话负责最终 diff 审查、网关与插件完整测试、根 README/acceptance、插件安装和必要时的受控网关重启。不得把 mock 测试或安装状态冒充真实视觉验收；最终热力图密度、月份标签和键盘/鼠标手感由用户刷新后人工确认。未经用户明确要求不 push。
