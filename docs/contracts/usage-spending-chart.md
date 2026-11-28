# 千问号池顶部汇总卡与消费柱状图契约 v5（柱状图度量切换：消费金额 / Tokens，v1–v4 向后兼容）

本契约在 v4（每个保留模型只展示消费金额 + 总 Tokens）基础上新增**柱状图度量切换**：图表卡头新增「消费金额 | Tokens」segmented 开关，切换后柱高与堆叠段比例改按 Tokens 用量计算。v5 **不新增任何服务端字段**：日/小时桶的 `tokens` 与 `models[].tokens` 自 v1/v3 起已在 dashboard 中，比例完全由插件侧推导；服务端唯一相关改动是视图偏好新增第 5 项（见 [view-preferences.md](view-preferences.md)）。所有 v1–v4 顶层字段、capability 标志、行为与边界保持不变；旧客户端不看该开关仍得到原来的金额柱，新客户端在缺模型 Token 能力的中间网关上只把「按模型 + Tokens」组合降级为禁用并给出诚实说明。v1 由原实现子代理 `agent-7` 独占维护；v5 由主协调 lead 持有，本轮 server/client 两侧由同一执行者实现，无并行 owner。未涉及的选号、计价系数、校准、402 归档、账号管理写操作、年度热力图几何与交互一律不变。

## 1. 已确认需求与边界

- 顶部信息区重做为两张全局大卡：左「估算总余额」（次要信息：可用账号 / 总账号数），右「累计消费金额」（次要信息：累计 Tokens）。不新增充值按钮、余额预警、重复余额卡或描述性小字。
- 两卡下方、年度热力图上方新增消费柱状图区块：两卡之后先是一条 1px 细分隔线，其下为独立筛选行（两端分布：今日/近7天/近30天 segmented 按钮组固定在行首，只显示「全部账号/账号名」的账号触发按钮推到行尾），再下为所选范围的三张独立摘要卡（消费 / API 请求次数 / Tokens），最后是「消费金额」面板（图表头只保留标题，图表内不重复显示摘要，也不重复范围/账号控件）；范围切换 今日/近7天/近30天；今日按小时、7/30 按自然日，全部使用 Asia/Shanghai 边界；柱只表示消费金额；三卡随范围与账号筛选联动；独立账号筛选（全部账号/单个账号，含归档账号历史）只影响本区块。
- 两卡为全局汇总，不受图表账号筛选影响，也不影响年度热力图的账号选择；热力图、账号队列、右键菜单、排序、校准、归档恢复保持现状。
- 不新增路由、不新增轮询/额外业务请求、不引入第三方运行时依赖；继续使用现有 `GET /api/admin/dashboard` 与原有 `calibration` 查询参数、Origin/CORS 边界。
- 2026-11-24 增量（不改上一行对图表数据的要求）：范围、按模型与两个账号筛选的选择作为**视图偏好**按 [view-preferences.md](view-preferences.md) 由网关持久化——dashboard 增加可选附带字段 `viewPreferences`，并新增 `GET/PUT /api/admin/view-preferences`。图表数据本身仍只来自现有 `GET /api/admin/dashboard`，没有新增业务读取、轮询或第三方依赖；消费图账号与热力图账号各自独立恢复，不串联。
- 新增图表卡右上角“按模型”切换（`aria-pressed` 原生 toggle）：关闭为现有单色总消费柱；开启为每个时段一根按实际计费模型拆分的堆叠柱。范围、独立账号筛选与三张摘要卡行为不变，三卡永远合计全部模型（不随堆叠模式变化）。
- 按模型模式下，每个被保留模型的悬浮/聚焦明细除该模型消费金额外，还给出该模型的**总 Tokens**（不展示输入/输出/缓存分解）。桶顶部 Tokens 行仍是整桶总量；顶部前 5 段逐模型显示“消费金额 + 总 Tokens”；合并进“其他”的模型在“其他含 …”中至少显示各自消费金额（额度足够时附总 Tokens），“其他”组显示由桶总量减去前 5 模型后得到的其余金额与 Tokens。未声明模型 Token 能力的中间版本不伪造 0，只显示“当前网关未提供各模型 Token 明细”的说明。
- 面向用户统一使用“消费金额”（英文 `Spending`）指代本图表与年度热力图共同展示的金额：图表标题、三张范围摘要卡、tooltip 字段、aria-label、空态/说明与相关文档保持一致；不把服务端内部字段 `costCny` 等强行改名，也不机械替换账号余额、校准等其它“费用/成本”语境。
- 拆分依据是 `recordUsage` 收到的**实际计费 model**（live 为上游响应 model，缺失才回退请求 model；replay 使用台账记录的同一 model），与价格查表、`computeCostCny` 完全同一次结果；客户端不按请求 alias 重新估价，不新增计价系数，不改余额/校准/路由。
- 2026-11-28 增量：消费柱状图新增**度量切换**开关，可在「按消费金额」与「按 Tokens 用量」之间切换柱高与堆叠段比例。默认「消费金额」，即现状行为；切换只改变绘图比例与轴标签，不改数据来源、不改三张范围摘要卡、不改全局两卡、不新增请求或轮询。
- 度量只有两种取值 `cost`（消费金额）与 `tokens`（Tokens 用量），不接受第三态、不做插值。切换是纯展示行为：同一时刻两种度量读的是**同一份** `usageSpending`，不存在第二套聚合。
- Token 口径固定为桶 `tokens` / 模型 `models[].tokens`，即 `recordUsage` 累加的归一化 `totalTokens`（`max(total_tokens, prompt+completion)`，cache 命中已含于 prompt 内不重复相加）；不得引入 prompt/output/cache 拆分，不得新造第二套计数。该口径必须与「模型总 Tokens」明细、三卡中的 Tokens 卡、顶部右卡「累计 Tokens」完全一致。
- 桶 `tokens` 自 v1 起无条件存在，因此**单色（非堆叠）的 Tokens 比例不依赖任何能力标志**；只有「按模型堆叠 + Tokens 比例」额外要求 `modelTokenBreakdownSupported === true`。
- 「当前度量的比例」是唯一比例来源：柱高、堆叠段、y 轴刻度必须同时来自同一度量，禁止「柱高按金额、段按 Tokens」这类混用。
- 不读取/输出真实 keys.json、usage.jsonl、keypool.log 内容；测试只用临时台账/临时目录/随机端口/mock。

## 2. 现状数据能力与最小扩展

现有运行时聚合（`KeyRuntime`，live 记录与启动 replay 共用 `recordUsage`）：

- `daily: Map<YYYY-MM-DD, { requests, totalTokens, byModel }>`：自然日粒度，**无小时粒度、无日粒度费用**。
- `costTimes/costDeltas/costUnpricedDeltas/costCum/costUnpricedCum`：按 ts 排序的完整费用时间线，支持任意时刻累计费用与「是否全部已计价」，但**不含 tokens/requests**。

因此今日小时级 消费/Tokens/请求数 无法由现有字段直接推出。本轮做最小运行时扩展（不重读台账、不新增存储文件）：

1. `daily` 的每日对象追加 `costCny`（number，≥0）与 `unpricedRequests`（非负安全整数）：在 `recordUsage` 内复用**同一次** `computeCostCny(input, output, price, cache, tsMs)` 的结果累加，不新增价格系数、不二次计价。
2. 新增 `hourly: Map<YYYY-MM-DD, Map<hour(0-23), { requests, totalTokens, costCny, unpricedRequests }>>`，同样在 `recordUsage` 内累加；小时键用现有 `pricingLocalHour(tsMs, 'Asia/Shanghai')`。
3. `hourly` 有界：保留窗口**钳制到网关当前 Asia/Shanghai 今日**，即只保留「今日及其前一日」两个日期键（插入新日期键时机会式裁剪，dashboard 构建时再裁剪一次）。不得以「台账最新日期」为裁剪基准：台账 ts 超前网关时钟 ≥2 天时，latest-date cutoff 会把今日 map 裁掉并使后续今日记录写入脱离 map 的孤立桶（今日小时空、daily 合计≠小时和）。超前日期（≥明日）的桶图表从不读取，插入即裁掉；晚到的旧日期记录同样脱离 hourly（daily 行仍保留历史）。replay 全历史时小时桶不会无界增长。`daily` 沿用现有全历史行为（热力图/校准需要），不新增无界结构。
4. 零 tokens 记录：requests +1、tokens +0、cost +0、unpriced +0（不产生模型费用/Token 条目）；有 tokens 但无配置价格：cost +0、unpriced +1（模型仍保留其 Token 明细）；**只有 `total_tokens`、缺少 prompt/completion 拆分（两侧均为 0 或缺失）**：tokens 照常累加、cost +0、unpriced +1（两侧单价与缓存折扣不同，无法可靠计价，因此不得当作完整 ¥0.00；模型保留总 Tokens 与未计价标记）；有价格：cost += 该次 `computeCostCny` 结果（可为 0）。与 `costTimes` 时间线的「known」语义完全一致。
5. 每个 `daily` 日桶与 `hourly` 小时桶再带一个**有界**的模型费用累加器（内部字段，不直接序列化）：实际计费 model → `{ costCny, unpricedRequests, records, tokens }`，另加 `modelOverflow = { costCny, unpricedRequests, records }`。`recordUsage` 在得到 `deltaCost`/`deltaUnpriced` 的同一处调用 `recordSpendingModelCost`，并把该条记录的 `totalTokens` 一并累加，不重新计价、不重复加 cache。每个桶最多保留 12 个模型，按**当前已知消费金额**维护：新模型消费金额高于当前最低项时替换它，被替换项整体进入 overflow；金额、未计价数、记录数与 Token 均不丢失（Token 可由桶总量减保留模型得到）。这样单桶的保留集始终是消费金额优先的 top-12（同额按模型名升序），高消费模型不会因到达晚而被静默埋入 overflow；超过 12 个不同模型时仍可能有模型只存在于 overflow，此时响应通过 `modelOverflow` 显式暴露该降级，客户端“其他/未展开”会提示。模型显示名最长 `USAGE_SPENDING_MODEL_NAME_MAX = 160`，控制字符折成空格、连续空白折叠、超长截断并加省略号；空名/非字符串进入 overflow。`daily[*].modelCosts` 保留窗口与年度热力图网格同寿命（`USAGE_MODEL_DETAIL_DAYS = USAGE_HEATMAP_WEEKS * 7 + 1` 天历史 + `USAGE_SPENDING_FUTURE_DAYS` 天未来），因为热力图每日 tooltip 读同一累加器。
6. 小时桶保留窗口钳制到网关时钟的 `[昨日, 今日 + USAGE_SPENDING_FUTURE_DAYS(=7)]`（键数 ≤9 × 24 × 12 项）。领先网关时钟 1～7 天的台账日期会保留，等日期真正成为今日/昨日后仍完整输出小时与模型明细；超过未来窗口的日期不进小时桶，并在账户上标记 `spendingFutureTruncated`，dashboard 顶层输出 `futureTruncated: true`，客户端显示“部分未来时间记录超出小时保留窗口，今日小时/模型明细可能不完整”。`daily` 的模型费用子映射保留窗口与年度热力图网格同寿命：`today - USAGE_MODEL_DETAIL_DAYS(=USAGE_HEATMAP_WEEKS*7+1=372)` 到 `today + USAGE_SPENDING_FUTURE_DAYS(=7)`（在插入新日期键时裁剪），因此日期从未来进入 7d/30d 可见范围时模型明细仍在，年度热力图每日 tooltip 也能读到同一份模型明细；`daily` 行本身仍保留全部历史供热力图。今日日桶不再通过“日桶减未来”得到，而是从 `hour <= currentHour` 的小时桶**用同一 top-K 规则重新聚合**，避免两个 capped 结构身份不一致导致 models+overflow 超过 cost。

浮点一致性：桶内累加顺序为记录到达顺序，`costCum` 为 ts 排序顺序；同一自然日内两者通常同序。跨顺序的末位 ulp 差异用 `roundCny`（现有 2 位小数舍入）消除；测试以 ≤0.005 CNY 容差断言「桶合计 ≈ 时间线区间差」。

## 3. Dashboard 增量字段 `usageSpending`

响应在现有 `asOf/usageHeatmap/modelPrices/accounts` 之外增加顶层字段：

```json
{
  "asOf": "2026-11-23T00:52:11.000Z",
  "usageSpending": {
    "timeZone": "Asia/Shanghai",
    "endDate": "2026-11-23",
    "currentHour": 0,
    "startDate": "2026-10-25",
    "modelBreakdownSupported": true,
    "modelTokenBreakdownSupported": true,
    "futureTruncated": false,
    "days": [
      {
        "date": "2026-11-22",
        "accountId": "account-c",
        "tokens": 80261684,
        "requests": 12,
        "costCny": 12.34,
        "unpricedRequests": 0,
        "models": [
          {
            "model": "qwen-max",
            "costCny": 9.5,
            "unpricedRequests": 0,
            "tokens": 51200000
          },
          {
            "model": "qwen-plus",
            "costCny": 2.84,
            "unpricedRequests": 0,
            "tokens": 29061684
          }
        ],
        "modelOverflow": { "costCny": 0, "unpricedRequests": 0, "records": 0 }
      }
    ],
    "hours": [
      {
        "date": "2026-11-23",
        "hour": 0,
        "accountId": "account-c",
        "tokens": 1000,
        "requests": 2,
        "costCny": 0.01,
        "unpricedRequests": 0,
        "models": [
          {
            "model": "qwen-max",
            "costCny": 0.01,
            "unpricedRequests": 0,
            "tokens": 1000
          }
        ],
        "modelOverflow": { "costCny": 0, "unpricedRequests": 0, "records": 0 }
      }
    ]
  }
}
```


### 3.1 窗口与桶边界

- `timeZone` 固定 `Asia/Shanghai`；`endDate` 为网关处理该请求时的上海自然日（`shanghaiDateKey(now)`），`currentHour` 为同一时刻的上海小时（`pricingLocalHour(now, 'Asia/Shanghai')`，0–23）。客户端不得用浏览器本地日期/小时另算一套。
- `startDate = endDate - 29 天`（UTC 日键运算，复用 `shiftUtcDateKey`），即 `days` 窗口固定 30 个自然日含今日。近7天 = `endDate-6 .. endDate`，由客户端在 30 天窗口内截取。
- `days[]`：每账号每日最多一行，仅输出窗口内**有台账记录**的日期（含零 tokens 但 requests>0 的真实记录）；无记录日期由客户端补「真实零」（已过去的自然日）。按 `date`、`accountId` 字典序排序，`(date,accountId)` 唯一。最大返回量 `账号数 × 30`。
- `hours[]`：仅 `date === endDate` 且 `hour <= currentHour` 的小时桶，仅输出有记录的小时；按 `hour`、`accountId` 排序，`(hour,accountId)` 唯一。最大返回量 `账号数 × 24`。
- 今日 `hour > currentHour` 为**未来桶**：服务端不返回，客户端标记 future，不画柱、不补零、不计入合计。`hour <= currentHour` 无记录 = 已过去时间的真实零消费，补零画 0 高柱（可悬浮显示真实 0）。
- 时钟漂移保护：若台账 ts 超前网关时钟而落入今日未来小时，服务端只从**可见小时桶**重新聚合今日日行（含模型 top-K/overflow），不把未来小时计入 today 合计；未来日期在 7 天窗口内保留，超过窗口时 `futureTruncated: true`。这些记录仍保留在校准时间线与年度热力图中（既有口径不变）。
- 7/30 天范围的未来日不存在（窗口止于 endDate）；今日行是「截至当前」的部分日合计，属于真实数据。
- 字段语义：`tokens` 非负安全整数（cache 已含于 input，不重复加）；`requests` 非负安全整数（写入有效 usage 聚合的记录数，含零 tokens 记录，不宣称等于上游成功账单笔数）；`costCny` 非负有限 number，**不预先舍入**（保留浮点全精度，客户端显示时舍入）；`unpricedRequests` 非负安全整数 = 该桶内无法完整计价但有 tokens 的记录数（包含「无配置价格」与「只有 `total_tokens`、缺少 prompt/completion 拆分」两类；两者都不伪造完整 ¥0.00，Tokens 仍保留）。
- 账号 id 必须是当前配置中存在的动态 id；活动、禁用、冷却、归档账号均可有历史。归档不抹除历史。
- 空台账：`days: []`、`hours: []`，字段不得省略、不得伪造。
- 响应仍只含公开字段，不新增完整 key/secret。

### 3.2 模型明细字段

- `modelBreakdownSupported`：顶层能力标志。新网关恒为 `true`；旧网关（无 `usageSpending`）或中间版本缺该字段时为 `false`（客户端归一化为单色模式，不禁用整页）。
- `modelTokenBreakdownSupported`：顶层模型 Token 能力标志。新网关恒为 `true`；缺省或 `false` 表示中间/旧网关，客户端忽略模型行内任何 Token 字段、隐藏逐模型 Token 行并显示“当前网关未提供各模型 Token 明细”，绝不把缺失渲染成 0。存在时必须为 boolean；为 `true` 时每一条保留模型行都必须带非负安全整数 `tokens`（总 Tokens，不含任何输入/输出/缓存分解），但 `modelOverflow` 不带 Token 字段。
- `futureTruncated`：顶层布尔标记：存在超出 7 天未来保留窗口的记录时 `true`；这些记录仍保留在日桶/热力图/校准口径，但当日成为今日时小时/模型明细无法完整表达，客户端必须显示可见说明，不能把缺失静默呈现为完整或“真实零”。
- `models[]`：该桶内**已知消费额最高且被保留**的模型明细，按 `costCny` 降序、同额按 `model` 字典序升序排序；每个 `{ model, costCny, unpricedRequests, tokens }` 中 `costCny` 非负有限浮点（不预先舍入），`unpricedRequests` 非负安全整数。仅保留 `costCny > 0` 或有未计价请求的条目；最多 12 条。超出 12 个不同模型时，保留集按费用替换最低项，被替换项进入 `modelOverflow`；因此前 5 在“保留集”内严格按已知消费排序，极端超过 12 个模型时可能仍有高累计模型只落在 overflow，但会以 overflow 金额/记录数和 UI“其他/未展开”显式暴露，不会静默丢失金额。
  - `tokens`（仅在 `modelTokenBreakdownSupported: true` 时出现）：该模型这些记录的归一化 `totalTokens` 合计，非负安全整数；cache 命中已含在记录总量内，不得重复相加。v3 曾同时提供的 `inputTokens`/`outputTokens`/`cacheTokens` 已在 v4 删除（未发布、无消费者），客户端与服务端都不再产生或接受这三个字段。被 top-K 替换或未保留的记录（含无可读模型名的记录、零价且无未计价请求的记录）的 Token 仍计入桶 `tokens` 与客户端“其他”余额，不会丢失总量。
- `modelOverflow`：桶内未能进入 `models[]` 的记录聚合：`costCny` 为这些记录的已知消费，`unpricedRequests` 为未计价请求数，`records` 为记录条数（不是去重模型数）。这些金额仍计入桶的 `costCny`，客户端在“其他”中显示；`models` 的金额合计 + overflow 的金额 ≤ 桶 `costCny`（仅浮点容差），差额（如有）也由客户端归入“其他”。`modelOverflow` 不新增 Token 字段，客户端用“桶 `tokens` − 前 5 模型 `tokens`”得到“其他”Token，包含 overflow、未归属模型与浮点残差。
- 无价格但 model 名可读：`costCny: 0`、`unpricedRequests: n`，绝不把未知价格当零成本模型丢弃；model 名为空/不可读时只能进 overflow。
- 今日日桶由 `hour <= currentHour` 的小时桶重新聚合（同一 top-K/overflow 规则），不再对日桶与未来小时桶做两套 capped 结构相减；`days[]` 今日行因此与 `hours[]` 的费用、模型明细严格对账，未来小时记录不会留下孤立 overflow。
- 服务端始终返回 `models` 与 `modelOverflow`；若客户端收到的行缺少 `models`（中间版本），整包降级为单色并禁用按模型按钮；若字段存在但结构非法（数组/对象/数值/排序/重复/超界），按 `DashboardDataError` 处理，不渲染成零。

### 3.3 错误与旧网关兼容

- 不新增路由和错误码；400 `INVALID_CALIBRATION`、405、Origin/CORS 行为不变。
- 新网关必须始终返回合法 `usageSpending`。插件对**字段存在但结构非法**按 `DashboardDataError` 处理（整页「数据异常」），不得把坏数据渲染成零消费。
- 旧网关 `usageSpending === undefined` → 归一化为 `spending: null`，仅消费金额图表面板内显示「当前网关不支持消费金额图表/暂不可用」；两张大卡、热力图、账号管理、校准不受影响。
- 未连接/响应非法：不画假柱，显示连接/数据状态占位。

## 4. 插件归一化与纯计算（src/core.js）

1. `normalizeSpending(raw, accountIds)`：`undefined → null`；存在则严格校验 timeZone、endDate/startDate（startDate 必须 = endDate-29）、currentHour（0–23 整数）、`modelBreakdownSupported`（缺省 false，存在必须 boolean）、`modelTokenBreakdownSupported`（缺省 false，存在必须 boolean）、`futureTruncated`（缺省 false，存在必须 boolean）、days/hours 每行字段、窗口边界、排序、唯一性、账号 id 存在于 accounts。畸形 → `DashboardDataError`。模型明细的附加校验：`models` 缺省 → 该包 `modelBreakdownSupported=false`（单色降级）；存在则必须为数组、最多 `SPENDING_MODEL_LIMIT=64`（防御上限，网关实际 12）、每项 model 非空且 ≤200 字符、无重复、按 `costCny` 降序/同额 model 升序、每项有 cost>0 或 unpriced>0、`costCny ≥ 0`、`unpricedRequests` 非负安全整数，`models + modelOverflow.costCny` 不得超过桶 `costCny + 0.005`；`modelOverflow` 缺省按全零，存在则严格校验 `costCny/unpricedRequests/records`。Token 字段附加校验：仅当顶层 `modelTokenBreakdownSupported === true` 且每行都有 `models` 时才要求并保留；每项必须有非负安全整数 `tokens`（总 Tokens）；保留模型 `tokens` 合计不得超过桶 `tokens`；任一行缺模型数组则整包 Token 能力降级为 false，token 字段不采用。客户端不读取也不渲染任何输入/输出/缓存分解字段（v4 已删除）。
2. `normalizeDashboard(...)` 增加返回 `spending`（合法对象或 null），其中顶层 `modelBreakdownSupported`/`modelTokenBreakdownSupported`/`futureTruncated` 为能力与完整性标志。
3. `buildSpendingModel(spending, accounts, range, selectedAccountId)`，range ∈ `'today' | '7d' | '30d'`：
   - 账号解析与热力图同规则：未知 id 回退 `'all'`；`'all'` 合计所有账号（含归档）。模型合计在账号过滤**之后**进行，绝不串账号。
   - `today`：24 个小时桶 `{ hour, label, tokens, requests, costCny, unpricedRequests, future }`；`future = hour > currentHour`；非未来桶无记录补真实零。
   - `7d`/`30d`：7/30 个自然日桶 `{ date, tokens, requests, costCny, unpricedRequests, future:false }`，无记录补真实零。
   - `totals = { costCny, tokens, requests, unpricedRequests, costKnown }`：仅统计非未来桶；`costKnown = unpricedRequests === 0`。`costCny` 为浮点合计，显示层舍入。三张摘要卡只使用该 `totals`，与堆叠开关无关。
   - `maxCostCny`：非未来桶最大 costCny（用于柱高比例；全 0 时为 0，所有柱 0 高）。
   - 按模型能力开启时：每桶附 `models[]`（跨账号按 model 合并，继续按 top-K/费用替换规则保留最有价值模型）与 `otherCostCny`/`otherUnpricedRequests`/`otherModelCount`/`overflowRecords`；`otherCostCny = max(0, 桶 costCny - 桶内 top5 模型费用)`，因此 **top5 段 + other 段 = 桶总已知消费**，与单色柱/ y 轴一致。范围级 `topModels` 按**所选范围+账号内已知消费额**降序、同额按 model 升序取前 5；`other = { costCny, unpricedRequests, tokens, modelCount, overflowRecords, hasAny }` 汇总其余全部（含网关 overflow 与浮点残差）。未知价格模型保留 cost=0 条目，不当作零消费删除。若桶内不同模型超过 12 个，保留集本身是费用优先的 top-12，范围 top5 在保留集上真实排序；overflow 的金额与记录数在“其他/未展开”中显式可见。
    - 模型 Token：`modelTokenBreakdownSupported === true` 时，`buildSpendingModel` 返回 `modelTokenBreakdownSupported: true`，每个 `bucket.models[]` 行与范围 `topModels[]` 行附 `tokens`（总 Tokens，跨桶、跨账号按 model 合并）；每桶 `otherTokens = max(0, 桶 tokens - 桶内 top5 模型 tokens)`，范围 `other.tokens = max(0, totals.tokens - topModels tokens 合计)`，与前 5 模型 Token 相加等于桶/范围总量。能力为 false 时模型行保持原 cost-only shape，`other.tokens` 为 0，UI 不展示逐模型 Token。
   - `futureTruncated` 原样带入模型对象，客户端在图表卡显示可见提示。
   - 颜色：`assignSpendingModelColors` 对**整包** 30 天 + 今日小时中出现过的全部模型名排序后分配 12 色有限色板槽位（与消费排名无关），因此切换范围/账号不改变同一模型的颜色；`other` 固定中性色。`topModels[].colorIndex` 随模型数据返回，客户端只用该索引与 DSH token 色板（命中 §5.3「颜色覆盖」的模型改为返回固定颜色字面值，其余模型仍得到与覆盖前逐一致的色板槽位）。
   - 不修改 `summarize`、余额公式、热力图模型。
4. `buildSpendingModel` 为度量切换增加一个纯派生量：
   - `maxTokens`：非未来桶中最大桶 `tokens`（整数；全部为 0 时为 0）。与既有 `maxCostCny` 并列返回，语义对称：柱高比例 = `桶 tokens / maxTokens`（`maxTokens === 0` → 全部 0 高）。
   - 既有 `maxCostCny`、`totals`、`topModels`、`other.*`、`focusIndex`、`modelBreakdownSupported`、`modelTokenBreakdownSupported`、`futureTruncated` 的取值与算法**一律不变**；尤其 `topModels` 仍按所选范围+账号内**已知消费额**降序（同额按模型名升序），不因度量切换重排。
   - 每桶已有的 `otherTokens = max(0, 桶 tokens − top5 模型 tokens)`（现有条款）即为 Tokens 模式「其他」段的权重来源，不新增字段、不重算。
   - 本契约不引入任何「按 Tokens 排序的 top-N」；若未来需要，必须另立条款并同步 overflow/other 的 Token 语义。
5. 顶部两卡纯计算 `summarizeGlobal(accounts)`（或等价导出）：
   - 左卡余额沿用 `summarize(accounts).estimatedBalanceCny` 口径（非归档可见账号；任一缺失 → null → 显示「—」+ 既有缺失语义），可用账号/总账号数沿用 `availableCount / activeAccounts.length`。
   - 右卡累计消费 = **全部账号（含归档历史）** `totalCostCny` 合计；任一账号 `totalCostCny === null` → 合计 null（不可完整估算，显示「—」并沿用 missingPrice 语义提示），不得把部分计价当完整。累计 Tokens = 全部账号 `totalTokens` 合计（含归档）。
   - 说明：现有 `summarize` 只覆盖非归档账号且不含消费字段；右卡需要含归档的全局口径，故新增纯函数，不改动 `summarize` 本身（其既有消费者与测试保持不变）。

## 5. 界面契约（src/client.js）

### 5.1 顶部两卡

- 替换现有 `.qwh-pool-summary` 五指标布局为两张大卡（宽屏左右、≤640px 上下），沿用 DSH card/border/radius token，大圆角、大号金额（≥28px）、次要信息行。
- 左卡：标题「估算总余额」+ 既有「估算」tag；大号 `formatMoney(estimatedBalanceCny)`；次要行「可用账号 x / y」。null 时显示「—」，不新增预警/充值/描述小字。
- 右卡：标题「累计消费金额」；大号金额；次要行「累计 Tokens N」。null（未知价格）时显示「—」+ 既有 missingPrice 语义的简短提示（沿用账号行文案键，不发明新口径）。
- 两卡数据只来自全局 accounts，不读图表筛选 state。

### 5.2 消费图表面板

- 位置：两卡之后、`heatmapCard` 之前；区块自上而下为 1px 分隔线 → 独立筛选行 → 三张范围摘要卡 → 消费图表卡（DSH 卡片）。
- 分隔线：`hr.qwh-pool-divider`，`height:1px`、`border:0`、背景 `var(--dsw-alias-border-l1)`，横向占满内容区；上下各 16px 间距，明暗主题都不显突兀。
- 筛选行：`div.qwh-pool-spending-filters`，两端分布（时间在左、账号在右）、`flex-wrap:wrap`，窄屏换行不溢出；时间范围组固定在行首，账号筛选 wrapper 用 `margin-inline-start:auto` 推到行尾，不新增 media query；换行后账号仍贴自身行尾（今日/近7天/近30天，segmented **toggle 按钮组：`role=group` + 每按钮 `aria-pressed`**，原生 button 语义保证 Tab/Enter/Space 可达；不使用 tablist/radiogroup，因为三个范围不是视图标签也不是互斥 radio 焦点模型）后接账号筛选触发按钮（复用热力图自定义 listbox 模式：32px 药丸、chevron、fixed 弹层、listbox/option、aria-*、完整键盘、scrollIntoView、外部点击/滚动/resize 关闭），按钮文案只显示「全部账号/账号名」，不加 API Key 标签。**不引入原生 select**，不加导出/三点菜单/充值/预警。
- 图表卡头部：保留标题（随度量切换，见 §5.4），右上角放置「消费金额 | Tokens」度量组与“按模型”切换；范围与账号控件仍只在独立筛选行，不重复进卡片。
- 范围摘要三卡：位于筛选行下方、图表上方的三张独立卡片（不是图表内联行），顺序为 消费（大号金额＋CNY 单位）/ API 请求次数（大号次数＋次单位）/ Tokens（大号数量，无单位）；只合计当前所选范围＋当前面板账号筛选，随二者联动；**始终合计全部模型，与按模型开关无关**；无范围数据（旧网关/未连接/非法/加载）时不渲染筛选行与三卡，不伪造零值。`costKnown === false` 时**仅用独立 tag「含未知价格」标记消费卡**（金额不附加尾随「+」，避免与 tag 重复）；桶级 tooltip 与 aria-label 的金额以尾随「+」标记该桶含未定价记录（该处无 tag，不重复）。测试断言合计不被当作完整值。
- 柱状图：纯 DOM/CSS（div 柱 + flex/grid），不引第三方图表库。柱高按**当前度量**计算：`消费金额` 模式 = `costCny / maxCostCny`，`Tokens` 模式 = `tokens / maxTokens`（对应最大值为 0 → 0 高）；单色模式 = `var(--dsw-alias-state-business-primary)`（DSH token，明暗主题自适应），不写死 hex。
  - 今日 24 柱：未来小时不渲染柱体（保留空槽 + 弱化刻度），不补零；已过去小时 0 消费渲染 0 高可聚焦槽。
  - 7/30 天：7/30 柱，窄屏内部横向滚动（仅图表内部），不破坏页面/热力图几何。
  - Y 轴 0 / 半 / 最大 刻度标签：`消费金额` 模式为金额舍入 2 位；`Tokens` 模式为紧凑数量级标签（如 `80M` / `40M` / `0`），只用于轴标签，tooltip、摘要卡与 aria-label 继续使用全精度千分位数字。X 轴刻度：今日 00:00/06:00/12:00/18:00/23:00 或等间隔稀疏标签；7/30 天稀疏日期标签（MM-DD），不重叠。
- 悬浮/聚焦 tooltip：时间段（今日 `HH:00 ~ HH+1:00`；日 `YYYY-MM-DD`）、消费、Tokens、API 请求次数；复用热力图 fixed tooltip 模式（单色 tooltip `pointer-events:none`、viewport 夹紧、随指针移动只写 DOM style、离开隐藏、滚动/resize/刷新/卸载清理）。未来桶 tooltip 只显示「未来时间，暂无数据」。
- 键盘：图表单一 roving tab stop（默认当前小时/今日），Left/Right 移一桶、Home/End 首末非未来桶，聚焦显示同一 tooltip；范围按钮为原生 button（Tab 逐个可达、Enter/Space 切换、aria-pressed 播报）；“按模型”也是原生 button（`aria-pressed`，Tab/Enter/Space）；账号弹层完整键盘（Enter/Space/方向/Home/End/Escape、Tab 不困焦）。
- 互斥：账号弹层打开时压制柱 tooltip（同热力图规则）；打开弹层/范围切换关闭账号右键菜单与热力图 tooltip 的残留由既有全局互斥逻辑覆盖（右键菜单打开时关闭本面板弹层，反之亦然）。
- 空态：旧网关 `spending === null` → 面板内「当前网关不支持消费图表」；未连接/非法 → 对应占位；新网关空数据 → 真实零柱 + 合计 0，不伪造。
- 中英文文案完整；不新增 fetch/计时器/rAF（tooltip 移动沿用直接 DOM 写样式模式）。

### 5.3 按模型堆叠模式

- 开关：图表卡标题行右侧原生 toggle「按模型」；`aria-pressed` 反映开启状态。`spending.modelBreakdownSupported === false`（中间版本）或某行缺模型数组时，按钮禁用并在卡头显示诚实说明“当前网关未提供模型明细，仅显示消费金额总额”；`spending === null`（旧网关）时按钮不渲染，只保留占位。任何情况下单色模式都可完整使用，不崩溃、不伪造模型。
- 堆叠：开启后每根柱仍与单色柱同高（同一度量的 `值/最大值`），内部按**所选范围+账号内**已知消费前 5 的模型分段，每个 top 模型一个颜色，其余全部合并为中性色「其他」。各段高度按该桶 top 模型在**当前度量**下的值与该桶总量成比例（`消费金额` 模式用 `costCny`，`Tokens` 模式用 `tokens`）；`Tokens` 模式仅在 `modelTokenBreakdownSupported === true` 时可用，否则按 §5.4 禁用并降级。`other` 段吸收非 top 模型、网关 overflow 与浮点残差，保证堆叠总高与单色/y 轴一致。单桶超过 12 个不同模型时，保留的是消费金额优先的 top-12；top5 是保留集上的真实消费排序（**不因度量切换重排**），overflow 中的金额/记录数在「其他／未展开」中显式提示，不静默丢弃金额。`futureTruncated` 为真时卡头显示“部分未来时间记录超出小时保留窗口，今日小时/模型明细可能不完整”。
- 排序与颜色：top5 按范围+账号内已知消费额降序、同额按模型名升序；颜色来自整包模型名排序分配的 12 色 DSH token/`color-mix` 有限色板（不按消费排名随机换色），切换范围/账号保持稳定；“其他”固定中性色。图表内**不设内联颜色图例**（单色与按模型两种模式都不渲染图例节点，避免图例出现/消失改变卡片高度）；模型名与颜色只在悬浮/键盘详情中成对呈现，不得只靠颜色传达。卡头标题行到图表的间距固定，切换模式不改变标题行、y 轴、柱区高度、柱高与间距，卡片高度一致。模型数量超过色板时允许复用颜色，但 top5 + 其他在常规单桶（≤12 模型）内颜色不重复。
- 模型颜色覆盖：模型名（不区分大小写）以 `qwen4` 开头者固定紫色 `#a855f7`；以 `kimi` 开头者固定中灰 `#6b7280`；其余模型沿用按名确定性色板分配，**颜色不因本覆盖而改变**。
- tooltip：鼠标、键盘共用同一浮层。主信息顺序固定为 时间段标题 → 消费金额（含未计价时尾随 `+`）→ Tokens → API 请求次数；其下再列“模型消费金额”标题、各 top 模型名（名称前带与堆叠段同一颜色映射的色块）+ 金额（有未计价时 `+` 和“未计价 n”），每个 top 模型行后紧随一行 Token 明细（只有 `Tokens n`，不再有输入/输出/缓存分解）；再列中性“其他”金额与 Token 总量、`其他含 …` 的具体模型明细（其中每个模型附其 Token 总量）、网关 overflow 的“另有 n 条模型记录未展开”说明。模型 Token 能力缺失时保留模型金额行，追加“当前网关未提供各模型 Token 明细”，不显示伪造 0。未来桶仍只显示未来提示，不画假零。浮层宽 `min(280px, 100vw-16px)`、内容自适应、`max-height: min(360px, 100vh-16px)`、内部 `overflow-y:auto`、视口四边夹紧；堆叠浮层 `pointer-events:auto` 且渲染在柱图行 DOM 子树内，指针移入浮层不会触发柱行 `mouseleave`，因此用户可实际滚轮滚动内部明细；滚动浮层自身不会关闭，页面/图表滚动仍关闭。长模型名与长 Token 明细在浮层内换行可读、不截断。鼠标、键盘 `aria-label` 主信息顺序一致，模型金额与 Token 明细追加在主信息之后；“其他”模型名按语言分隔（中文顿号、英文逗号）。「其他」行按**可显示金额**判断：`otherCostCny` 按分舍入后为 0、且无未计价请求／其余 Tokens／其余模型／网关 overflow 记录时**不渲染该行**（仅由桶成本与逐模型合计的累加顺序差产生的浮点残差，例如 `2.8e-14`，不得显示成 `¥0.00 / Tokens 0`）；只要存在任一真实余量、未计价请求、其余 Tokens、其余模型或 overflow 记录（含记录数提示）就必须显示，不得静默丢弃；堆叠段的「其他」段使用同一可显示判据，两处不得出现一个显示、另一个隐藏的分歧。
- 三卡、筛选行、热力图、账号右键菜单、拖拽排序与 7 天柱宽均不因本模式改变；刷新/范围/账号切换清理旧 tooltip 与弹层，但保留用户的按模型开关（能力仍存在时）。消费柱与热力图的键盘详情浮层互斥：聚焦其中一图会关闭另一图残留的键盘 tooltip。
- 窄屏：卡头按钮与说明可换行，图表仍只在自身滚动容器内横向滚动，不引起页面横向溢出。无需额外动画；`prefers-reduced-motion` 下无新增动画需处理。

### 5.4 度量切换（消费金额 / Tokens）

- 控件：图表卡头右上 `.qwh-pool-spending-head-actions` 内、紧邻「按模型」左侧，新增 segmented 两键组（`role="group"` + `aria-label`，每个按钮为原生 `button` + `aria-pressed`，Tab 逐个可达、Enter/Space 切换）。视觉沿用范围组胶囊（26px 高、`var(--dsw-alias-card-fill)` 底、选中项 `var(--dsw-alias-button-primary-fill)`）；不使用 `tablist`/`radiogroup`（两态是并列单选的开/关语义，不是视图标签）。文案：中文「消费金额」「Tokens」，英文 `Spending`「Tokens」；`title` 说明「切换柱状图按消费金额或 Tokens 用量显示比例」。
- 默认值：「消费金额」。无存储偏好、偏好不可用、旧网关、空数据时都停在「消费金额」，即与 v4 渲染完全一致。
- 标题：卡片标题随度量切换——`消费金额` 模式「消费金额」，`Tokens` 模式「Tokens 用量」（英文 `Spending` / `Token usage`），卡片与图的 `aria-label` 同步；范围筛选行、三张摘要卡、两张大卡不受影响。
- 比例：柱高与堆叠段共用同一度量。`Tokens` 模式下：
  - 单色柱高 = `桶 tokens / maxTokens`；
  - 按模型堆叠时每段 `flex-grow` 为该模型在该桶的 `tokens`，「其他」段为 `otherTokens`，故「top5 段 + 其他段 = 桶 tokens」恒成立、堆顶与 y 轴一致；
  - 某模型该桶 `tokens === 0` 时不画可见段（仍出现在 tooltip 明细中，其消费金额照常显示）；桶 `tokens === 0` 而有金额时柱高为 0（真实零 Token，不是未计价、不是缺数据），tooltip 仍完整显示该桶消费金额与请求数。
- 与「按模型」的组合：`modelBreakdownSupported === false` 时「按模型」按钮维持既有禁用说明；`modelBreakdownSupported === true` 但 `modelTokenBreakdownSupported === false` 时，`Tokens` 模式必须禁用「按模型」按钮并显示「当前网关未提供各模型 Token 明细，按模型堆叠仅在金额度量下可用」，同时把渲染降级为单色 Tokens 柱——**不得**用消费金额比例冒充 Tokens 比例，也不得把缺失渲染成 0。用户已存的 `spendingByModel: true` 偏好必须保留在存储里，能力恢复后重新生效（与 v4 既有规则一致）。
- tooltip：字段行序与内容在两种度量下**完全相同**（时间段 → 消费金额（未计价带尾随 `+`）→ Tokens → API 请求次数，堆叠时追加模型区）；不因度量切换新增/删除行，因此浮层高度估算常量与既有高度回归不受影响。鼠标与键盘 `aria-label` 同样保持该顺序。
- 三张范围摘要卡（消费 / API 请求次数 / Tokens）不随度量切换变化，永远同时显示三种口径；两张大卡同理。
- 状态互斥与清理：切换度量必须关闭已打开的柱 tooltip（避免按旧比例定位的残留浮层），保留「按模型」开关与范围/账号选择；刷新、范围切换、账号切换的行为与 v4 完全一致。
- 空态/兼容：旧网关（`spending === null`）继续只显示占位并**不渲染**度量开关；未连接/非法/加载状态不渲染筛选行、三卡与开关；新网关空数据渲染真实零柱。任何情况下「消费金额」模式都必须完整可用，不崩溃、不伪造。
- 几何不变性：新增的度量组与「按模型」同高同行，切换度量不改变标题行、y 轴宽度、柱区高度、柱高、柱间距与卡片高度；窄屏允许控件在 `head-actions` 内换行，但不得引起页面横向溢出，也不得把图表挤出自身滚动容器。
- 不新增 fetch、计时器、rAF 或第三方依赖；中英文文案完整。

## 6. 测试与验收

### 6.1 网关（根 test.mjs，追加）

- fake 台账：今日小时桶聚合（同小时多记录）、上海日界跨午夜（UTC 前一日 16:00）、跨午夜忙闲时计价（offPeak 22→8 配置，23:59 与 00:01 两条）、缓存输入折扣、不同账号不串、排序/去重、未来小时不返回、空台账、未知 alias（unpricedRequests>0 且 costCny 只含已计价部分）、累计一致性（days 全窗口 cost 合计 ≈ accounts.totalCostCny 合计、今日 hours 合计 ≈ 今日 daily 行）、requests 含零 tokens、归档账号历史保留、live 与 restart replay 一致（期望桶由 fake 台账 ts 独立重算，不假设背靠背记录同小时/同日，跨小时/跨午夜不 flake）、hourly 有界（replay 多年历史后内存键数 ≤2）、**裁剪钳制回归：台账 ts 超前网关今日 +1/+2/+3 天后今日/昨日桶仍存活、键集合 ⊆ {今日, 昨日}、其后的 live 风格记录仍落入今日桶、今日 daily 行＝今日小时桶之和**。
- 按模型拆分：多模型多账号/归档历史共用一个 fake 台账，期望值按每条记录的 `model` 与自己的价格独立 `computeCostCny` 重算，验证每桶 `models` 身份、金额、未计价数、排序；**同一计价点**（模型费用合计 ≈ 桶费用 ≈ 校准时间线区间差）；零 tokens 不产生模型费用条目；未知价格模型 cost=0 且 unpriced>0；**模型 Token**逐模型 `tokens` 与 fake 台账记录 `totalTokens` 独立求和一致（cache 已在记录总量内、不重复相加），保留模型 Token 合计 ≤ 桶 `tokens`，live 与 restart replay 的 Token 完全一致，且模型行只有 `{model, costCny, unpricedRequests, tokens}` 四个字段；`modelTokenBreakdownSupported` 恒为 true。**未来小时日行一致性回归**（12 个可见模型 + 未来第 13 个/未来同模型：今日日行从可见小时重聚，models+overflow 严格等于 cost，旧减法副本会得到 models+overflow>cost）；**未来日期保留回归**（+1/+2 天记录在日期变成今日后小时、费用、模型完整，键数仍有界；+8 天超窗时 `futureTruncated=true` 且不伪造可见日行）；**费用优先 top-K 回归**（12 个低价模型 + 第 13 个高价模型：高价保留并排在 models 首位；跨小时累计 top5 由客户端正确排序）；模型 map 有界（20 个模型只留 12 + overflow 8，金额不丢）；超过 160 字符/控制字符的模型名被安全截断/清洗；live 与 restart replay 的模型明细一致。
- 原有全部网关回归继续通过；secret 扫描继续通过。

### 6.2 插件（scripts/test.mjs，追加）

- normalizeSpending：缺失→null、畸形→DashboardDataError、排序/重复/边界/账号存在性；模型能力标志、模型数组/overflow 严格校验、缺行数组降级单色、模型费用超过桶费用拒绝、重复/逆序/超长/非法数值拒绝；Token 能力标志严格校验、能力为 true 时缺字段/负数/非整数/模型 Token 合计超桶 Token 拒绝、能力缺省时忽略 token 字段且整包降级 false。**v4 只校验总 `tokens`**：输入/输出/缓存拆分字段已删除，网关即使发送也被忽略，不再有「缓存 ≤ 输入」「输入+输出 ≤ 总量」之类校验要求。
- buildSpendingModel：today/7d/30d 桶数、未来桶、补零、合计、maxCost、账号筛选与回退、未知价格 costKnown=false；按范围+账号聚合模型、前 5 排序、other 金额/未计价/模型数/overflow、**前 5 与 other 的 Token 合计等于桶/范围总 Token、切换账号不串 Token、无 Token 能力时保持 cost-only shape**、分段合计等于桶总消费、颜色槽位在范围/账号切换时稳定。
- summarizeGlobal：含归档消费/tokens、null 传播、余额口径与 summarize 一致。
- UI 静态/回归：两卡无充值/预警按钮、无原生 select、DOM 纵向顺序为 两卡 → 1px 分隔线 → 筛选行 → 三卡 → 图表卡 → 热力图、范围切换与账号按钮位于筛选行且图表头无额外范围/账号控件、分隔线 token CSS、范围切换联动三卡、三卡位于图表上方且图表内无重复摘要、三卡响应式 class/CSS、cost 柱比例、未知/未来/空态、旧网关兼容、tooltip/listbox/menu 互斥、热力图边缘 padding 与高亮环 CSS 不回退（断言 CSS 文本关键行仍在）。
- 按模型 UI：卡头原生 toggle 的 `aria-pressed`、关闭=单色/开启=段堆叠、三卡不随模式变化、两种模式都没有图表内联图例且切换前后图表主体结构/几何（标题行、y 轴、柱区、柱高、间距、卡片高度）一致、tooltip/aria-label 中的模型名、**每个模型的消费金额 + 总 Tokens（且不残留输入/输出/缓存文案）、其他 Token 总量与其他含模型的 Token 总量**、颜色确定性且跨范围/账号稳定、其他段明细、未来窗口截断提示、tooltip 鼠标/键盘/aria-label 主信息顺序与模型明细、未知/空/全未计价/中间网关（含“未提供模型 Token 明细”说明）禁用说明、筛选联动、7 天柱宽、筛选右置、热力图与拖拽 CSS 不回退；跨小时累计 top5 的正确排序、超窄视口 tooltip 宽度上限、英文模型分隔、消费柱与热力图键盘 tooltip 互斥。
- 度量切换：卡头 segmented 组的两个按钮均为原生 button、`aria-pressed` 互斥、`role=group` + `aria-label`；默认 `消费金额`；切到 `Tokens` 后柱高按 `tokens/maxTokens` 渲染（同一 fixture 下金额比例与 token 比例必须给出不同的百分比，防止实现漏改）、y 轴标签为紧凑数量级且不再出现 `¥`、卡片标题与图 `aria-label` 切为 Tokens 文案；三张摘要卡数值与两张大卡在切换前后完全一致；`buildSpendingModel` 返回的 `maxTokens` 等于非未来桶 `tokens` 最大值（全零 → 0），且 `maxCostCny`/`topModels`/`other` 不因度量参数变化；`modelTokenBreakdownSupported === false` 时 `Tokens` 模式下「按模型」禁用且出现诚实说明、渲染退化为单色 token 柱、已存 `spendingByModel` 偏好未被改写；`modelBreakdownSupported === false` 时 Tokens 比例仍可单色渲染；切换度量关闭旧 tooltip、保留 range/account/按模型状态；切换前后图表几何（标题行、y 轴、柱区高度、柱高、间距、卡片高度）与消费图 DOM 顺序不变；旧网关 `spending === null` 时不渲染度量控件；tooltip/aria 字段顺序在两种度量下完全一致。
- 文案统一回归：中英文两个图表共用“消费金额 / Spending”，标题、三卡、tooltip、aria、空态与说明中不残留“费用/成本 / Cost/Spend”的另一套术语；不机械替换账号余额、校准等无关文案。
- 生成 client.js 与源码严格一致（build 后跑 test）。

## 7. 集成与人工验收

- 不重启真实网关/DSH；server.mjs 改动需用户下次重启 DSH 后生效。插件 client.js 重新构建后由 DSH 页面刷新加载（安装态插件目录即本目录）。
- 用户重启 DSH 后人工验收：两卡数值与账号行口径一致、范围切换/账号筛选联动、今日未来小时无假柱、tooltip 内容与手感、明暗主题、窄屏布局、热力图几何与边缘高亮环无回退；点开“按模型”后检查堆叠柱颜色与三卡数值不变、图表上方没有内联图例且切换前后卡片高度不跳、悬停与键盘 tooltip 的模型名/颜色、**每个模型分段对应的模型行是否同时给出消费金额与总 Tokens（且没有输入/输出/缓存分解）**、其他组的 Token 合计、未知价格标记与空/旧网关禁用说明；若真实台账出现未来日期记录，确认 +1～7 天后日期成为今日时小时/模型仍在，超窗提示可见。状态栏/图表标题/热力图与消费金额相关文案应使用同一“消费金额”术语（英文 Spending）。
- 点开「Tokens」后检查：柱高比例随 token 数量变化、y 轴为紧凑数量级且无 `¥`、卡片标题显示「Tokens 用量」、三张摘要卡与两张大卡数值不变；再点「消费金额」恢复原样且卡片高度不跳；在 `近30天` 与不同账号下各验一次；若网关缺逐模型 Token 能力，确认「按模型」被禁用并显示说明而不是画出假比例。
- 未经用户明确要求不 commit/push。