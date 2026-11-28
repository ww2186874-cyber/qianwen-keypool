# 千问号池前后端契约 v1

本文件是网关与已安装 DSH 插件之间的基础共享契约。契约由主会话 `lead` 独占维护；实现者不得自行改字段。确需变更时先同步主会话。

账号动态队列、持久启停、新增、拖动排序、402 归档及桌面管理写操作见 [account-management.md](account-management.md)；本轮这些主题以该扩展契约为准。

年度热力图、消费柱状图与“视图偏好长期记忆”（消费图范围/按模型/两个账号筛选）分别见 [usage-heatmap.md](usage-heatmap.md)、[usage-spending-chart.md](usage-spending-chart.md)、[view-preferences.md](view-preferences.md)；这些扩展均为增量字段，不改变本契约既有语义。视图偏好由网关持久化（配置文件同目录的非敏感文件），不使用 localStorage。

## 1. 范围与所有权

- 网关源码：工作区根目录 `server.mjs`、`test.mjs`、`keys.example.json`、`README.md`、`.gitignore`。
- 已安装插件：`.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/`。
- 插件请求 `GET http://127.0.0.1:8788/api/admin/dashboard`，5 秒超时，校准记录保存在浏览器 localStorage；动态账号管理写接口见扩展契约。
- 所有文本文件 UTF-8 无 BOM。任何接口、日志、测试输出均不得包含完整 API key。

## 2. 配置

默认读取 `server.mjs` 同目录的 `keys.json`；允许通过 `KEYPOOL_CONFIG` 指定另一配置路径，供隔离测试使用。日志和 `usage.jsonl` 写在配置文件所在目录。

```json
{
  "upstream": "https://maas.qianwenaiapi.com",
  "port": 8788,
  "healthCheckIntervalMs": 600000,
  "maxAttempts": 3,
  "requestBodyLimitBytes": 67108864,
  "connectTimeoutMs": 10000,
  "responseHeaderTimeoutMs": 120000,
  "idleTimeoutMs": 180000,
  "cooldownBaseMs": 60000,
  "cooldownMaxMs": 600000,
  "modelPrices": [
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
  ],
  "keys": [
    { "id": "account-a", "name": "账号A", "key": "sk-ws-REPLACE-1", "enabled": true },
    { "id": "account-b", "name": "账号B", "key": "sk-ws-REPLACE-2", "enabled": true },
    { "id": "account-c", "name": "账号C", "key": "sk-ws-REPLACE-3", "enabled": false }
  ]
}
```

规则：

- `id` 是唯一的小写英文 slug。插件连接成功后按 gateway 返回的顺序展示全部动态账号；`account-a`、`account-b`、`account-c` 只作为未连接时的旧占位，不再是配置白名单。
- `name` 唯一，允许中文；`key` 为非空字符串；`enabled` 为 boolean。
- `modelPrices` 的 model 非空且唯一，价格为非负有限数字，单位为人民币元/一百万 tokens。`inputCnyPerMillion`、`outputCnyPerMillion` 必填；`cachedInputCnyPerMillion` 可选，缺省时按普通输入价计算缓存命中 tokens，保持旧配置兼容。价格允许为 0，但模板不得以 0 冒充真实价格；模板使用空数组并提示用户填写，测试配置使用明确的测试价格。
- `offPeak` 可选，用于忙/闲时计价。存在时必须是对象，且只含 `startHour`、`endHour`、`timeZone`（可选）、`inputCnyPerMillion`、`outputCnyPerMillion`、`cachedInputCnyPerMillion` 字段：`startHour`/`endHour` 为 0–23 的整数且不相等（`startHour < endHour` 表示同一天内的窗口，`startHour > endHour` 表示跨午夜窗口）；三个价格均为必填的非负有限数字；`timeZone` 必须是通过 `Intl` 校验的 IANA 时区名，缺省 `Asia/Shanghai`。窗口内三个价格整体替换基础价格，窗口外使用基础价格。
- 正式服务仅监听 `127.0.0.1:8788`。测试可用其他回环端口和 `http://127.0.0.1:<port>` mock 上游；非回环 upstream 必须 HTTPS。
- `healthCheckIntervalMs: 0` 禁用健康检查。
- 直接手工修改配置后需重启生效。扩展契约中的持久管理接口会立即生效并写回配置；本节旧运行时 enable/disable 接口不改写配置。

## 3. 仪表盘读取接口

### 请求

```text
GET /api/admin/dashboard
Accept: application/json
```

每个已保存校准附加一个重复查询参数：

```text
?calibration=account-a%2C2026-11-19T08%3A00%3A00.000Z
```

- 参数值是 `<account-id>,<ISO timestamp>`，timestamp 经 URL 解码后必须可解析；URLSearchParams 会把逗号也编码为 `%2C`，实现必须使用标准 URL 解码，不能对原始 query 裸拆分。
- 多个账号使用多个 `calibration` 参数；同一 id 重复、格式错误或时间无效时返回 400。
- 接口必须快速从内存聚合结果回答，不得在每次页面刷新时重放整个日志。

### 响应 200

```json
{
  "asOf": "2026-11-19T10:00:00.000Z",
  "modelPrices": [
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
  ],
  "accounts": [
    {
      "id": "account-a",
      "status": "available",
      "concurrency": 0,
      "totalCostCny": 5,
      "calibrationCostCny": 5,
      "usage": [
        {
          "model": "deepseek-v4.1-flash-1017",
          "todayInputTokens": 1000,
          "todayOutputTokens": 500,
          "todayCacheTokens": 200,
          "totalInputTokens": 2000000,
          "totalOutputTokens": 1000000,
          "totalCacheTokens": 1000000
        }
      ]
    },
    {
      "id": "account-b",
      "status": "cooldown",
      "concurrency": 0,
      "usage": []
    },
    {
      "id": "account-c",
      "status": "disabled",
      "concurrency": 0,
      "usage": []
    }
  ]
}
```

字段规则：

- `asOf` 为有效 ISO 时间戳。
- 返回配置中的全部账号，包括 disabled；缺失账号由插件显示 unknown。
- `status` 只取：
  - `available`：运行时可启用且当前不在冷却期；
  - `cooldown`：运行时可启用且 `cooldownUntil` 在未来；
  - `disabled`：配置或运行时禁用。
- `concurrency` 等于该 key 当前业务上游尝试数，不含健康探测。
- `active` / `preferred` 为扩展契约定义的**纯队列位置**标志：当前可选账号队列（非归档、运行时启用、不在冷却）第 1 个为 `active`，第 2 个为 `preferred`。仅 1 个可选账号时只有 `active`，无可选账号时两者均为 false；它们忽略 `lastUsedAt`、台账历史与 `inFlight`，排序后无需真实请求即可反转，也不得影响实际路由选择。字段细节见 [account-management.md](account-management.md) 第 1、3 节。
- `usage` 按账号和 model 聚合，同一账号同一 model 最多一行，按 model 排序。
- 所有 token 字段为非负安全整数，total 不得小于 today。`todayCacheTokens` / `totalCacheTokens` 是上游明确报告的缓存命中 tokens，分别包含在对应的 input tokens 中，不得重复加到 total tokens；cache total 不得小于 cache today，且各自不得超过对应 input。
- `today` 按 Asia/Shanghai 自然日，以 usage 记录的 `ts` 归属日期；`total` 为持久台账全历史。
- 健康检查不进入 usage；每次实际上游 HTTP 响应的 tokens 只记一次，SSE 取最后一个非 null usage。即使上游干净关流前只有单个换行、没有额外空行，也必须 dispatch 末尾 data 事件。
- 客户端在响应中途取消时保留并记录取消前已解析的最后非 null usage，`outcome` 为 aborted；不因此记 key 失败或冷却。
- 用于计价的 model 优先取上游响应 model，缺失时才回退到请求 model，避免上游别名映射造成错价。
- 计价必须区分普通输入与缓存命中：`普通输入 = inputTokens − cacheTokens`，`成本 = 普通输入 × inputCnyPerMillion + cacheTokens × cachedInputCnyPerMillion + outputTokens × outputCnyPerMillion`（均按每百万 tokens 换算）。缓存命中只按上游 usage 明确返回值计算，不能猜测；未配置缓存价时回退普通输入价。缓存已包含在 input 中，token 总量不得重复计算。
- 忙/闲时计价：对配置了 `offPeak` 的模型，按**每条 usage 记录自身的 `ts`** 在该时区下判定是否落在 `[startHour, endHour)` 闲时窗口（窗口可跨午夜）；窗口内普通输入价、缓存命中价、输出价整体切换为 `offPeak` 三个价格，窗口外使用基础价格。历史台账 replay、实时记录和 `calibrationCostCny` 时间线必须使用同一规则。跨忙闲边界的长请求按响应完成时间归段，属于已知近似。上下文分档仍不自动处理，README 必须说明余额是粗略估算。
- 每个账号返回 `totalCostCny`：按当前 `modelPrices`（含缓存折价与忙/闲时规则）对全历史已计价 usage 的累计费用，向下取整到 6 位小数，与 `calibrationCostCny` 使用同一精度规则；存在无法定价的 usage 时为 null。插件余额估算优先使用 `totalCostCny` 与 `calibrationCostCny`；旧插件或旧网关仍可用 `modelPrices` + 聚合 tokens 按固定价公式回退计算。
- 请求携带某账号校准时，在模型价格足以计算的情况下返回非负 `calibrationCostCny`：截至该时间（含该时刻）的累计费用，使用与当前响应相同的 `modelPrices` 与忙/闲时规则。
- 插件侧校准余额为**有限数值**，允许负数，范围 `−1,000,000 ≤ balance ≤ 1,000,000`；网关不接触该数值，`?calibration=<id>:<iso>` 参数语义与 `INVALID_CALIBRATION` 错误码不变。
- 未请求校准时省略 `calibrationCostCny`；空 usage 账号的校准费用恒为 0，应返回 0；缺少价格无法计算时可为 null，插件会拒绝给出不可靠余额。
- 价格变更会重估历史，属于已知估算限制。计算当前费用与校准费用时必须使用同一精度规则，避免浮点误差导致锚点略大于当前费用。

### CORS

插件从 DSH Web 页面或 Electron 桌面页读取，需要：

- 对 `GET /api/admin/dashboard` 和预检 `OPTIONS` 允许回环来源（`http://127.0.0.1:<port>`、`http://localhost:<port>`，HTTPS 同主机名也可）。
- 当前 Electron 桌面壳使用自定义页面 Origin `dsh-app://app`；上述 dashboard GET/OPTIONS 以及扩展契约明确列出的账号管理路由/方法与视图偏好路由（`/api/admin/view-preferences` 的 `GET`/`PUT`/`OPTIONS`）额外接受并精确回显这一来源。此例外不得扩展到状态接口、旧管理接口、代理路径、未声明的方法或近似路径，也不得接受近似 scheme/host、`null` 或 `file://`。
- 使用 `Vary: Origin`，不得对任意来源反射 `*`。
- dashboard 允许 `Accept, Content-Type` 请求头；账号管理与视图偏好预检另允许 `X-KeyPool-Admin`。预检成功返回 204。
- 其他非回环 Origin 不授予 CORS。服务本身仍只绑定回环。

### 本机浏览器安全

仅绑定回环不足以防止 DNS rebinding 或跨站简单请求：

- 所有端点在 Host 头存在时必须使用回环 hostname（`127.0.0.1`、`localhost`、`[::1]`，可带端口）；非回环 Host 返回 403，不得转发或执行管理操作。
- 除上述 dashboard、扩展契约明确列出的精确账号管理路由与视图偏好路由（`/api/admin/view-preferences` 的 `GET`/`PUT`/`OPTIONS`）对 `dsh-app://app` 的例外外，所有端点在 Origin 头存在时只接受回环 HTTP(S) Origin；非回环或 `null` Origin 返回 403。DSH 后端等普通非浏览器客户端通常不带 Origin，允许处理。
- 所有管理写操作（包括旧 enable/disable 与扩展契约的新接口）除上述检查外，必须要求自定义头 `X-KeyPool-Admin: 1`，缺失或错误时返回 403。这样跨站简单 POST 不能改变账号状态。
- 上述 403 都使用安全管理错误 JSON，不包含完整 Host、Origin、URL 或 secret。

## 4. 管理接口

### `GET /admin/status`

```json
{
  "version": "1",
  "uptimeSec": 1234,
  "keys": [
    {
      "id": "account-a",
      "name": "账号A",
      "keySuffix": "1234",
      "state": "healthy",
      "enabled": true,
      "inFlight": 0,
      "fails": 0,
      "consecutiveAuthFailures": 0,
      "backoffLevel": 0,
      "cooldownUntil": null,
      "lastUsedAt": null,
      "today": { "requests": 12, "totalTokens": 34567 },
      "total": { "requests": 210, "totalTokens": 812345 }
    }
  ]
}
```

- `state` 为 `healthy`、`cooldown`、`disabled`。
- `fails` 为进程启动以来累计业务失败数，不因成功清零；鉴权连续计数和退避级别按状态机清零。
- 不返回完整 key、请求体或上游错误体。

### 启停

```text
POST /admin/keys/:name/enable
POST /admin/keys/:name/disable
```

- `:name` 是 URL 编码后的账号 `name`，不是 key；必须另带 `X-KeyPool-Admin: 1`。
- 未知账号 404，错误 method 405，缺少管理头 403。
- disable 阻止新尝试和探测，不中止在飞请求；enable 清除运行时禁用、冷却、退避和鉴权连续失败，并可在内存中覆盖配置里的 `enabled:false`，使该账号立即参与轮换。
- 成功返回 `{ "ok": true, "name": "账号A", "state": "healthy" }`，不得包含 key，也不得出现 `ok:true` 但仍 disabled 的矛盾状态。
- 状态仅保存在运行时，不改写配置文件；重启后配置重新生效，因此原本 `enabled:false` 的账号重启后仍 disabled。

### 管理错误

统一 JSON：

```json
{ "error": { "message": "safe message", "type": "invalid_request_error", "code": "UNKNOWN_KEY" } }
```

不得回显完整 URL、Authorization、key 或配置内容。

## 5. 持久台账

`usage.jsonl` 每行一次非健康检查的上游 HTTP 响应：

```json
{
  "ts": "2026-11-19T10:00:00.000Z",
  "requestId": "随机ID",
  "attempt": 1,
  "keyId": "account-a",
  "key": "sk-ws-REPLACE-1",
  "keySuffix": "1234",
  "model": "deepseek-v4.1-flash-1017",
  "status": 200,
  "promptTokens": 10,
  "completionTokens": 20,
  "cacheTokens": 0,
  "totalTokens": 30,
  "latencyMs": 1234,
  "outcome": "success"
}
```

- `key` 永远是账号名，不是 secret。
- 启动时重放有效行，恢复 today/total 与按模型聚合；损坏行只记录安全警告。
- 网络错误没有 HTTP 响应时不写 usage，仅写运行日志。
- `latencyMs` 为本次上游尝试开始至响应结束或中止。
- 所有追加写串行排队，退出时 flush。

## 6. 代理错误边界

- 单客户端请求最多尝试 `maxAttempts` 把不同 key，所有错误共享预算。
- 401：失败、冷却、鉴权计数并换号；连续 3 次后 disabled。
- 402：立即按余额用尽归档、持久化并换号，不等待三次鉴权失败；归档账号保留在专门页面且不再参与选择。
- 403：失败、冷却并换号，但不进入永久禁用计数。
- 429：失败、冷却并换号，不进入鉴权计数。
- 5xx、连接失败、超时：失败但不冷却，在总预算内换号。
- 其他 3xx/4xx 原样返回，不换号。
- 一旦向客户端发送响应头或 body，不再换号；之后上游错误销毁客户端响应。
- 无可用 key：503 OpenAI 风格 JSON；最后网络失败 502，最后超时 504；最后 HTTP 错误原样返回。
- 客户端断开中止上游、释放 inFlight，不记 key 失败、不冷却、不重试。

## 7. 健康探测状态机

- 2xx：清除冷却、退避和鉴权连续失败，恢复 available/healthy。
- 401：增加鉴权连续失败并冷却，达到 3 次后 disabled。
- 402：立即按余额用尽归档并停止后续探测，不增加冷却或鉴权计数。
- 403/429：冷却，不增加鉴权连续失败。
- 5xx、网络失败、30 秒探测超时：冷却并增加退避级别，但不增加业务 `fails`、不写 usage。
- 其他 4xx：记录探测配置或模型错误，不改变 key 状态。
- 因服务 shutdown 主动中止的探测不改变状态。
- disabled 不探测；冷却 key 仍探测；防重入；健康失败与成功都不占业务 inFlight。

## 8. 验收共享要求

- `node --test test.mjs` 全部通过，不访问真实网络。
- 插件包现有 `node scripts/build.mjs && node scripts/test.mjs` 继续通过。
- mock 覆盖：401 后成功、402/403/429/5xx/网络分支、普通 4xx 不重试、3 并发分发、SSE usage 与中途断流、无空行结尾、abort-after-usage、config-disabled 的 enable 与重启语义、健康失败状态机、无可用 key、台账恢复、dashboard 聚合和校准费用、忙/闲时价格与跨午夜窗口、按记录 `ts` 重放的历史成本、`totalCostCny`/`calibrationCostCny` 精度一致、真实 A→B 区间台账回归、CORS、非回环 Host/Origin、管理写操作 CSRF、日志无 secret。
- 页面联调至少验证 `/api/admin/dashboard` 的真实 HTTP 响应符合本契约；没有浏览器控制时不得仅凭安装状态宣称视觉效果已验证。
