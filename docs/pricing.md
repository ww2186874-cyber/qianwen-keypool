# 余额估算价格基线

价格基线：2026-11-19 版本（千问模型、三方模型）；缓存折价接入：2026-11-21；忙/闲时计价接入：2026-11-21。单位均为 **人民币元 / 一百万 tokens（CNY / M tokens）**。

这份价格只用于本地用量与余额估算，不是上游账单或余额查询结果。真实密钥和本地 `keys.json` 不进入 Git。

## 当前配置

| 模型 | 输入价 | 输出价 | 缓存命中输入 | 时段/分档口径 |
|---|---:|---:|---:|---|
| `qwen4-max` | 10 | 30 | 0.5 | 固定价 |
| `qwen3.8-max` | 12 | 36 | 1.5 | 固定价 |
| `qwen3.8-flash` | 0.8 | 2.7 | 0.1 | 固定价 |
| `qwen3.8-2.4t-a95b` | 12 | 36 | 1.5 | 固定价 |
| `qwen3.7-plus` | 4.8 | 19.2 | 0.96 | **按输入分档（已实现）**：`输入<=256k` 1.6 / 6.4 / 0.32；`256k<输入<=1m` 4.8 / 19.2 / 0.96（基础价） |
| `qwen3.7-max` | 12 | 36 | 2.4 | 固定价 |
| `qwen3.7-flash` | 1.2 | 4.8 | 0.24 | **按输入分档（已实现）**：`<=32k` 0.2 / 0.8 / 0.04、`32k<输入<=256k` 0.6 / 2.4 / 0.12、`256k<输入<=1m` 1.2 / 4.8 / 0.24（基础价） |
| `ZHIPU/GLM-5.3-FlashX` | 2 | 7 | 0.57 | 固定价 |
| `ZHIPU/GLM-5.3-Flash` | 0.8 | 2.8 | 0.23 | 固定价 |
| `ZHIPU/GLM-5.3` | 8 | 28 | 2 | 固定价 |
| `deepseek-v4.1-flash` | 2 | 8 | 0.04 | 忙时 08:00–22:00；**闲时 22:00–次日 08:00 为 1 / 4 / 0.02（已实现时段计价）** |
| `deepseek-v4.1-flash-1017` | 2 | 8 | 0.04 | 同上，闲时 1 / 4 / 0.02 |
| `deepseek-v4-pro-0813` | 9 | 27 | 0.9 | 忙时 08:00–22:00；闲时 4.5 / 13.5 / 0.45 |
| `kimi/kimi-k3.1-pro-highspeed` | 26 | 136 | 1.3 | 固定价 |
| `kimi/kimi-k3.1-pro` | 13 | 68 | 1.3 | 固定价 |
| `kimi-k3.1-pro` | 13 | 68 | 1.3 | 实际 upstream 响应使用的模型别名，价格与上一行相同；并非额外模型 |

共 16 条配置：15 个基线模型，加 1 个实际响应模型别名。`qwen3.7-plus`、`qwen3.7-flash` 取基线折后价，不采用划线原价。

## 时段计价（忙时/闲时）

`modelPrices` 中除 `inputCnyPerMillion` / `outputCnyPerMillion` / `cachedInputCnyPerMillion` 三个基础（忙时）价格外，可选增加 `offPeak`：

```json
{
  "model": "deepseek-v4.1-flash-1017",
  "inputCnyPerMillion": 2,
  "outputCnyPerMillion": 8,
  "cachedInputCnyPerMillion": 0.04,
  "offPeak": {
    "startHour": 22,
    "endHour": 8,
    "timeZone": "Asia/Shanghai",
    "inputCnyPerMillion": 1,
    "outputCnyPerMillion": 4,
    "cachedInputCnyPerMillion": 0.02
  }
}
```

- `startHour` / `endHour` 是上游计费本地时钟的整点小时（0–23，`startHour < endHour` 表示同一自然日内，`startHour > endHour` 表示跨午夜，如 22→8；不允许相等）。
- `timeZone` 可选，缺省 `Asia/Shanghai`；必须是通过 `Intl` 校验的 IANA 时区。
- 窗口内三个价格整体替换基础价格；窗口外使用基础价格。`cachedInputCnyPerMillion` 在 `offPeak` 中是必填的，避免用缺省规则凭空推断闲时缓存价。
- 判定依据是**每条台账记录自己的 `ts`**：历史 replay、实时记录、`calibrationCostCny` 时间线和插件估算使用同一规则。跨忙闲边界的长请求按响应完成时间归段，属于已知近似。
- 未配置 `offPeak` 的模型保持固定价，旧配置无需修改。

## 分档计价（按输入长度）

`modelPrices` 条目可选增加 `tiers`（分档计价 v1），按**单次请求的输入 Token 数**选档：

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

- 换算口径 **k=1000、m=1000000**（32k=32000、256k=256000、1m=1000000）。
- `tiers` 为 1–8 个元素，每档只允许 `maxPromptTokens` 与三个价格字段；`maxPromptTokens` 必须是正安全整数且数组内严格递增。
- 选档：取**第一个**满足 `promptTokens <= maxPromptTokens` 的档位；`promptTokens` 用**全量输入（含缓存命中）**判断，`completionTokens` 不参与选档。都不满足时用基础三价。
- **整单按档**：命中档位的三个价格适用于整条记录的普通输入/缓存输入/输出，不做分段累进。
- 基础三价 = 最高档：如 `qwen3.7-plus` 的 4.8 / 19.2 / 0.96 就是 `256k<输入<=1m` 档。
- **与 `offPeak` 互斥**：同一模型条目同时出现 `tiers` 与 `offPeak` → 启动期 `ConfigError`（价格基线里没有「分档 × 忙闲时」的联合价格，禁止凭空推导）。
- 档位变更与改价同语义：网关重启重放台账时按新档位重估全部历史，改完需重新校准余额。

## 估算口径

当前每个模型支持普通输入价、缓存命中输入价、输出价，以及可选的忙/闲时价格：

- `普通输入 tokens = input tokens − cache tokens`，费用按“普通输入 × 普通输入价 + 缓存命中 × 缓存命中价 + 输出 × 输出价”计算；闲时窗口内三个价格整体切换为 `offPeak` 价格。
- 缓存命中数量只采用上游 usage 明确返回的 `cacheTokens`，它已经包含在输入 tokens 中，不会重复计入总 tokens。未配置缓存价时回退普通输入价，保持旧配置兼容。
- 分档计价已实现：配置了 `tiers` 的模型按每条记录自身的输入长度选档（见上一节）；未配置 `tiers` 的模型仍走固定价/忙闲时路径，逐分不变。
- 时段价格已按基线实现；历史台账回归显示，忙/闲时规则修复后仍可能剩余约 1% 的估算偏差，尚无平台逐请求账单可进一步定位。
- 网关在 dashboard 返回按上述规则算出的 `totalCostCny` / `calibrationCostCny`，插件优先使用它们，只在旧网关不返回时回退到用 `modelPrices` + 聚合 tokens 自行计算。
- 消费柱状图（`usageSpending`）的日/小时 `costCny` 桶在 `recordUsage` 内复用**同一次**上述计价结果累加，不新增价格系数、不做第二套计价；桶值保留浮点全精度（显示层才舍入），`unpricedRequests` 记录桶内未定价的有 tokens 记录数，与 `totalCostCny === null` 的「不可完整估算」语义一致。更细的契约见 `docs/contracts/usage-spending-chart.md`（仅源码仓库提供）。

## 校准与维护

修改价格后必须重启网关。网关会按当前价格重估历史台账，所以价格变化后应在插件里重新校准。插件默认每账号 ¥300 初始学生券只是校准前假设；在平台查到真实余额后，输入余额并点击保存，点击当下自动作为校准时间。网关之外的 key 使用不会计入本估算。`keys.json` 只写入已确认的价格，任何未证实价格都不应写入。
