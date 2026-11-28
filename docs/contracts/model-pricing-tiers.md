# 按输入长度分档计价契约 v1（`model-pricing-tiers`）

状态：2026-11-27 新增扩展契约（additive）。本契约由主会话 `lead` 独占维护，扩展
`docs/contracts/keypool.md` §2（配置）与 §3（计价规则）。实现者不得自行增删字段、
档位边界或计价顺序。未涉及的缓存折价、忙闲时、校准、热力图/消费图 schema、账号管理与安全边界不变。

## 1. 背景与目标

上游千问平台对 `qwen3.7-plus`、`qwen3.7-flash` 按**单次请求的输入 Token 数**分档定价
（来源：`artifacts/price-screenshots/shot-2.png`，已转录到 `docs/pricing.md`）。当前网关对所有请求
统一使用最高档价格，短输入被系统性高估（`docs/pricing.md` 已知限制）。本契约让计价按每条记录自身的
输入长度选档，降低估算偏差；不改变「估算而非账单」的定位。

## 2. 配置 schema

`modelPrices[]` 新增可选字段 `tiers`：

```json
{
  "model": "qwen3.7-plus",
  "inputCnyPerMillion": 4.8,
  "outputCnyPerMillion": 19.2,
  "cachedInputCnyPerMillion": 0.96,
  "tiers": [
    {
      "maxPromptTokens": 256000,
      "inputCnyPerMillion": 1.6,
      "outputCnyPerMillion": 6.4,
      "cachedInputCnyPerMillion": 0.32
    }
  ]
}
```

规则：

- `tiers` 可省略（缺省 = 现有固定价/分时价行为，完全向后兼容）。
- 存在时必须是 1–8 个元素的数组；每个元素只允许 `maxPromptTokens`、`inputCnyPerMillion`、
  `outputCnyPerMillion`、`cachedInputCnyPerMillion` 四个字段，未知字段一律 `ConfigError`。
- `maxPromptTokens` 必须是**正安全整数**，数组内**严格递增**且不重复；不允许 `null`/字符串/浮点。
- 三个价格均为必填的**非负有限数字**（与基础价同规则，允许 0）。
- 基础三价仍然必填，表示「输入 Token 超过所有 `maxPromptTokens` 时」的价格；
  因此对 `qwen3.7-plus` 基础价就是 `256k<输入<=1m` 档（4.8/19.2/0.96），
  对 `qwen3.7-flash` 基础价就是 `256k<输入<=1m` 档（1.2/4.8/0.24）。
- **v1 中 `tiers` 与 `offPeak` 互斥**：同一模型同时出现两者 → `ConfigError`。
  理由：价格基线里没有「分档 × 忙闲时」的联合价格，禁止凭空推导闲时档位价。
- `tiers` 不改变 `model` 唯一性规则；不允许用重复 model 条目表达档位。
- 边界换算口径：k=1000、m=1000000（256k=256000、32k=32000、1m=1000000）。

## 3. 计价语义

对每条 usage 记录（`promptTokens`、`completionTokens`、`cacheTokens`、`ts`）：

1. 若该模型有 `tiers`：取**第一个**满足 `promptTokens <= maxPromptTokens` 的档位，
   使用该档位的三个价格；若都不满足，使用基础三价。
2. 若无 `tiers`：沿用现有忙闲时规则（`priceRatesAt`）。
3. `cacheTokens` **计入** `promptTokens` 用于选档（缓存命中本身属于输入；不得用
   `promptTokens - cacheTokens` 判断档位），但计价时仍按 `(promptTokens - cacheTokens)` 与
   `cacheTokens` 分别计价（与现有规则一致）。
4. `completionTokens` **不参与**选档。
5. 档位是**整单单价**（整条记录的全部输入/输出/缓存都按该档价格），不做分段累进。
6. 同一套规则必须同时用于：实时记录、`usage.jsonl` 启动 replay、`calibrationCostCny` 时间线、
   热力图日金额、消费图日/小时桶、`totalCostCny`、`retiredAccounts` 合计。
   实现上只允许在 `computeCostCny` 内部选价（唯一生产调用点），不得出现第二套计价。
7. 价格/档位变更会按现有启动 replay 语义重估**全部台账历史**（本项目台账不分片、不轮转）。

## 4. Dashboard 字段

`GET /api/admin/dashboard` 的 `modelPrices[]` **原样回显** `tiers`（数组内字段与顺序保持配置顺序），
其余字段不变。旧插件只读取已知字段、忽略 `tiers`（`src/core.js` 价格归一化不拒绝额外字段），
因此这是安全的增量字段。插件不自行按 `tiers` 重算余额（它优先使用网关的 `totalCostCny`/
`calibrationCostCny`）；旧网关/旧插件行为不变。

## 5. 错误码、失败模式与部署不变量

- 配置错误属于启动期 `ConfigError`（现有行为：打印安全消息、非 0 退出），不新增 HTTP 错误码。
- dashboard 不新增字段级错误码；`tiers` 非法只可能出现在手改配置后重启失败，不会进入运行时。
- 网关**没有**运行时改价端点，**没有**配置热加载；`tiers` 生效必须修改 `keys.json` 并重启。
- **部署顺序必须是**：先让支持 `tiers` 的新代码生效（重启）→ 再在 `keys.json` 写入 `tiers` → 再重启。
  旧代码读到 `tiers` 会因未知字段拒绝启动（严格白名单），并在生命周期宿主下陷入循环重试。
- 运行中网关的账号管理写配置（含上游 402 自动归档）会用**内存配置快照**覆盖磁盘：
  写入 `tiers` 到重启完成之间不得进行账号管理写操作，否则 `tiers` 会被静默丢弃。
- 缺少 `tiers` 时与今天完全一致；不得用 0 或猜测值填充档位价。

## 6. 验收标准

网关（根 `test.mjs` 追加）：

1. 边界：`promptTokens = maxPromptTokens - 1 / maxPromptTokens / maxPromptTokens + 1` 分别命中
   低档/低档/基础价；多档位（flash 三档）逐档验证。
2. 缓存：`promptTokens = 300000, cacheTokens = 250000` 超出唯一档位边界 `256000`，应使用**基础价**（即 `256k<输入<=1m` 档 4.8/19.2/0.96），且**不得**按 `promptTokens - cacheTokens = 50000` 落入 `<=256k` 低档；金额 = `(300000-250000)×4.8 + 250000×0.96 + output×19.2`（每百万 tokens）。另 `promptTokens = 256000, cacheTokens = 250000` 命中 `<=256k` 档（边界含等号），金额 = `6000×1.6 + 250000×0.32 + output×6.4`。
3. 输出不影响选档：同一 `promptTokens`、不同 `completionTokens` 选同一档。
4. 零输入/零 tokens 记录：不因 `tiers` 崩溃，结果为 0 或 unpriced 语义不变。
5. `tiers` 与基础价一致性：`promptTokens` 超过最高档时用基础价；未配置 `tiers` 的模型金额与
   今天逐分一致（回归）。
6. 校验矩阵：空数组、非数组、重复/非递增/负数/浮点 `maxPromptTokens`、缺价格字段、额外字段、
   与 `offPeak` 同时出现 → 全部 `ConfigError`；合法配置通过。
7. 一致性：live 记录、重启 replay、`calibrationCostCny`、热力图 `costCny`、消费图桶、
   `totalCostCny` 使用同一档位结果；改价后历史按新档位重估（全量 replay）。
8. 既有 173 项回归全部通过（特别是价格纯函数与真实台账重放类用例）。

插件：无需改代码；回归确认价格归一化对多出的 `tiers` 字段不报错
（新增一条断言：带 `tiers` 的 dashboard 快照仍能正常归一化并选用网关金额）。

文档/配置：`docs/pricing.md` 的分档表补充「已实现」与口径说明；`README` §3 删除「分档不会自动切换」
的旧句并说明 `tiers` 与部署不变量；`keys.example.json` 仍然保持空数组（不内置价格）。

人工验收：真实配置激活后，页面金额变化与短输入请求的档位命中由用户验收。

## 7. 非目标

- 不自动抓取/同步平台价格；不引入「划线原价/折扣率」字段（基线价已是折后价）。
- 不支持分段累进、不按输出长度分档、不支持「分档 × 忙闲时」叠加（v1 明确互斥）。
- 不改插件余额公式、不改校准锚点语义、不改热力图/消费图 schema。
- 不保证与上游逐请求账单一致（估算定位不变）。
- 不做台账分片/轮转（已搁置）；不改账号管理与 retired 语义。