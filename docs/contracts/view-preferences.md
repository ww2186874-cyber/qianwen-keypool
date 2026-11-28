# 视图偏好长期记忆（`view-preferences` v1.1）

状态：2026-11-28 增补第 5 项（additive，不修改既有四项语义，`version` 仍为 `1`）。适用：本机 keypool 网关 + 千问号池 DSH 插件页面。

## 1. 目标与不变量

用户要求以下五项**纯展示偏好**在重开面板、刷新页面、完整重启 DSH 后都恢复：

| 字段 | 合法值 | 默认 |
|---|---|---|
| `spendingRange` | `today` \| `7d` \| `30d` | `today` |
| `spendingByModel` | 布尔 | `false` |
| `spendingAccountId` | `null`（全部账号）或账号 slug | `null` |
| `heatmapAccountId` | `null`（全部账号）或账号 slug | `null` |
| `spendingMetric` | `cost` \| `tokens` | `cost` |

`spendingMetric` 是消费柱状图的度量（见 [usage-spending-chart.md](usage-spending-chart.md) §5.4）：`cost` 按消费金额、`tokens` 按 Tokens 用量决定柱高与堆叠段比例。它与 `spendingByModel` 正交：四组早前偏好的语义、默认值与恢复规则一律不变。

两条账号筛选**互相独立**：消费柱状图与年度热力图各自恢复，不得串联。账号排序已由 `account-management.md` 的服务端顺序持久化，这里不重复实现。

不变量：

- 偏好只含上述白名单视图状态；**不得**写入 API key、key 末四位、Authorization、签名 URL、用量台账内容或校准余额。
- 无法读取/写入偏好时，页面、账号管理与既有操作必须照常可用；不得因偏好失败而阻断或反复报错。
- 旧版本/损坏/不支持的偏好文档不得破坏页面：回退默认值，页面照常渲染。
- 无效值不得被采纳、合并或回显。

## 2. 存储位置与理由（为什么不是 localStorage / cookie / DSH 偏好 API）

**结论：偏好由网关持久化到配置文件同目录的独立非敏感文件 `view-preferences.json`。**

只读核对结果（2026-11-24，未修改 DSH 安装）：

- **DSH Web GUI 每次重启换端口**：桌面壳 `dsh-desktop-host` 以 `--host 127.0.0.1 --port 0` 启动 Web bundle（`ctx.webStartup.port`），OS 每次分配新的临时端口；本会话 URL 为 `http://127.0.0.1:65473`，既有验收记录里同一份页面曾运行在 `http://127.0.0.1:61608`。页面 Origin 因此是 `http://127.0.0.1:<随机端口>`。
- 因此 `localStorage`（按 scheme+host+port 隔离）在重启后必然属于一个**新的 Origin**，旧值不可见——用它交付“跨重启恢复”是不成立的方案，本契约明确不采用，插件也不写任何 localStorage 视图偏好。
- `document.cookie` 虽然按域名（忽略端口）共享，但会被同机任意 `127.0.0.1` 服务读到（污染其他本机服务），且有效性取决于浏览器/Electron 会话清理策略与用户清理 cookie 的行为，体积与生命周期也只能靠约定；不作为方案。
- DSH 侧偏好 API 对本插件不可达：`@deepseek-ai/dsh-settings`（用户设置文档/表单）与 `@deepseek-ai/dsh-storage`（`ctx.storageDomain`）都是 **Host-only** 服务；自建插件的 Client 半侧只注入 `slots`/`locale`/`layout`，没有把视图状态写进 DSH 用户设置或 profile patch 的通道。经 profile patch 写页面视图状态也不属于该文档的职责。
- 网关是**已经存在的、端口固定**（`127.0.0.1:8788`）的偏好宿主：页面本来就从它读取快照，写接口复用既有 admin Origin/CSRF 边界；文件在磁盘上，与进程、端口、浏览器存储无关，天然满足“跨端口/跨重启”。

`view-preferences.json` 位于 `KEYPOOL_CONFIG`（默认 `keys.json`）所在目录，与 `usage.jsonl`/`keypool.log` 同级，`.gitignore` 排除；**不写 `keys.json`**。

## 3. 文档格式

```json
{
  "version": 1,
  "view": {
    "spendingRange": "7d",
    "spendingByModel": false,
    "spendingAccountId": "account-b",
    "heatmapAccountId": null,
    "spendingMetric": "tokens"
  }
}
```

严格校验（写接口逐条拒绝，读接口回退默认）：

- `version` 必须**恰好**为 `1`；更高或更低版本一律视为不可用（默认值），不会被"猜测"或迁移。
- 顶层只允许 `version`、`view`；`view` 只允许上表五个字段，**多一个字段即拒绝**（防止 `__proto__`/`constructor` 或无关状态混入）。
- `spendingRange` 必须是三个合法枚举之一；`spendingByModel` 必须是布尔；两个账号字段必须是 `null` 或匹配 `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$` 的 slug（长度 1–128）。`null` 表示全部账号，不用 `"all"` 等伪 id 落库。
- `spendingMetric` 必须**恰好**是 `cost` 或 `tokens`；其他字符串、大小写变体、布尔、数字一律非法。
- **向后兼容的唯一放宽**：`spendingMetric` 是**可缺省**字段。读到不含它的文档（v1.1 之前的旧文件、旧插件的写请求）视为 `cost` 并照常返回其余四项，不判非法、不改写磁盘；写接口收到不含它的请求体同样按 `cost` 补齐后存盘。缺失不等于非法，缺失也绝不等于「用户选择了 tokens」。
- 校验后总是**重建**一个新对象（仅五个字段，按固定顺序），磁盘内容与回显都不含任何未声明字段。

## 4. 读取

### 4.1 `GET /api/admin/view-preferences`

- 成功：`200` + `{ "version": 1, "view": { ... } }`。
- 文件缺失、不可读、非 UTF-8/带 BOM、非法 JSON、版本不符、字段越界：一律 `200` + 默认文档；**绝不 500**，也绝不改写文件。
- Origin/CSRF：与既有 admin 路由一致——Origin 头存在时只接受回环 HTTP(S) Origin（含 DSH 当前随机端口）。DSH Electron 渲染进程的真实页面来源是 `dsh-app://app`，因此按账号管理式的**窄例外**为本路由精确放行 `GET`/`PUT`/`OPTIONS`（仅此一个路径、仅这三种方法，含其预检）；响应精确回显该 Origin、带 `Vary: Origin`，允许 `X-KeyPool-Admin`。其他桌面来源请求仍全部 403：`/admin/status`、旧 `/admin/keys/*`、代理路径、**未声明的账号管理路径**，以及本路由的 `POST`/`DELETE`/`PATCH`/`HEAD` 与近似路径（如 `/api/admin/view-preferences/extra`）。写入的 `X-KeyPool-Admin: 1`、JSON body、4 KiB 上限与白名单校验一个都不减少。`OPTIONS` 返回 204 并回显 `Access-Control-Allow-Origin`/`Access-Control-Allow-Methods`/`Vary: Origin`。
- 其它方法（`POST`/`DELETE`/`PATCH`/`HEAD`）：**回环 Origin** 由路由自己回答 `405` + `Allow: GET, PUT, OPTIONS`；**桌面 `dsh-app://app`** 由 Origin 门禁直接 `403`（该方法不在桌面例外声明内，不会到达 handler）。

### 4.2 dashboard 附带字段

`GET /api/admin/dashboard` 增加**可选、增量**字段：

```json
"viewPreferences": { "version": 1, "view": { ... } }
```

- 与快照同一响应返回，插件因此在**第一帧就带上已保存的范围/模式/账号**，不会先画默认再闪回。
- 字段值同样是“可用文档，否则默认文档”。
- 旧网关没有该字段：插件视为“不支持”，保持默认值并**完全不写**（不发注定 404 的请求）；热力图等其它偏好互不影响。
- 新增字段的**能力协商**：插件只有在最近一次成功快照的 `viewPreferences.view` 中**确实出现** `spendingMetric` 键时，才会在自己的写请求里带上该字段；旧网关（回显无该键）下插件省略该字段，因此度量选择只在本页面会话内有效，其余四项照常保存，不产生保存失败提示。新网关回显恒定包含该字段（缺省存盘值补为 `cost`），故升级后首次写回即开始持久化度量。

## 5. 写入

### 5.1 `PUT /api/admin/view-preferences`

- 请求：JSON body（`Content-Type` 含 `json`），必须带 `X-KeyPool-Admin: 1`；缺该头返回 `403`。
- body 上限 4 KiB（一份文档只有几百字节），超限 `413 REQUEST_BODY_TOO_LARGE`。
- 校验失败（版本/未知字段/越界值/非对象/非法 JSON/非 JSON Content-Type）：`400`，错误 `code` 为 `INVALID_VIEW_PREFERENCES`（JSON 解析失败为既有 `INVALID_REQUEST`）。
- 写入失败（权限、磁盘等）：`500`，`code` 为 `VIEW_PREFERENCES_WRITE_FAILED`，不向响应回显底层错误文本。
- 成功：`200` + 归一化后的文档（与 `GET` 同形）。

### 5.2 原子写与安全

- 同目录临时文件（`.view-preferences.json.<pid>.<随机>.tmp`，`wx`、`0600`）写入后 `rename` 覆盖目标；Windows 上 `EPERM/EACCES/EBUSY` 短暂重试；失败时删除临时文件，旧文件保持不变。
- 写操作**串行排队**，两个页面同时改偏好不会交错 rename。
- 不写 `keys.json`，不触发任何配置 ACL/账号逻辑；日志**不记录偏好内容**（不记录字段值、账号 id 或文档正文），只可能在失败时给出通用代码。
- 文件非敏感，但仍不提交：`.gitignore` 含 `view-preferences.json` 与临时文件名模式。

## 6. 插件侧恢复/保存规则

- **一次性恢复**：只在首个成功快照上应用一次；此后任何在飞行中的刷新都不会重新套用更旧的文档（用户已开始操作后不会被迟到响应覆盖）。同一面板/页面生命周期内不会二次套用；另一个窗口改过的偏好需要重开面板或刷新页面后生效（同进程多窗口以“最后一次写入”为准，服务端写入串行化）。
- **同帧渲染**：恢复与数据在同一提交内生效（字段随快照返回），不存在“先默认后闪回”。
- **仅用户修改才保存**：范围、按模型、柱状图度量、两个账号筛选各自的变更处理函数调用一次保存；恢复本身、刷新、断开重连都不写。与服务端已知值相同的选择不重复写；同一字段的连续修改按顺序串行提交，最后一次选择生效。
- **账号不存在回退全部**：恢复的账号 id 若已不在当前 `accounts` 中，仅该图表回退“全部账号”（不写库、不改另一个账号筛选）；归档但仍存在的账号沿用现有可选语义，照常恢复。
- **旧网关不写**：快照无 `viewPreferences` 时不发写请求，也不提示。
- **恢复的按模型偏好不被能力缺失抹掉**：`spendingByModel: true` 在缺模型明细的网关上保留在"已存偏好"里，只把**渲染**降级为单色并禁用开关；此后用户改范围/账号时写回的仍是 `true`（不会因为开关禁用而隐式写成 `false`），能力恢复后再次按偏好显示堆叠。
- **度量与按模型的独立降级**：`spendingMetric: "tokens"` 与 `spendingByModel: true` 同时存在、而网关只提供模型消费金额（`modelTokenBreakdownSupported === false`）时，渲染降级为「单色 Tokens 柱 + 按模型按钮禁用」，但**两项偏好的存储值都保持不变**；任何后续写回都必须继续携带 `spendingMetric: "tokens"` 与 `spendingByModel: true`，不得因为禁用而隐式改写。
- **写入有界**：每次偏好写都有 5 秒超时并 `abort`；网关挂起时该次写放弃、队列释放（用户下一次修改会重新发起），不会永久卡住串行写队列。
- **失败低调**：写失败对页面零影响（本地选择照常生效），每个面板最多一次“视图偏好未能保存”的轻量 toast；不重试刷屏、不出现多个提示。

## 7. 兼容与回退矩阵

| 场景 | 行为 |
|---|---|
| 首次安装（无文件） | 默认值；不创建文件；不写 |
| 文档版本更高/更低、字段越界、JSON 损坏 | 默认值；dashboard 正常；下一次用户修改写回合法文档 |
| 旧网关（无该 dashboard 字段） | 默认值；不写、不提示；热力图/账号管理不受影响 |
| DSH 桌面（`dsh-app://app`） | 精确放行本路由 GET/PUT/OPTIONS；dashboard 仍按只读例外可读；其他桌面路由仍 403 |
| 写接口缺失（旧网关仍在跑） | 客户端不会发写请求（因快照无字段）；即便手动请求也得到 404/405，页面无影响 |
| 文件不可写或网关挂起 | 本次写返回 500 / 5 秒超时后放弃；页面照常；旧文档保留；队列不永久阻塞 |
| 保存的账号被删除 | 该图表回退全部账号 |
| 账号被归档但存在 | 沿用现有可选语义，照常恢复 |
| 旧文档（4 字段，无 `spendingMetric`） | 读为默认 `cost`；其余四项照常；下一次用户修改写回 5 字段 |
| 旧插件读新网关（回显 5 字段） | 旧插件把 `view` 视为越界 → 本次页面全部回退默认且不写库；刷新页面加载新插件后恢复（跨版本混跑不做兼容承诺，只保证不崩、不伪造、不写坏文档） |

## 8. 回归测试要求

- 网关（根 `test.mjs`）：默认值与 dashboard 附带字段；PUT/GET 往返；**网关进程重启后仍能读回**；CSRF/方法/Content-Type/超限矩阵；越界文档逐条拒绝且不覆盖旧文件；损坏/旧版本/带 BOM 文档回退默认且 dashboard 仍 200；写失败返回 500 且旧文档与 dashboard 不受影响；不写 `keys.json`、日志不含偏好内容、无残留临时文件。
- **Origin 矩阵**：回环 Origin（含随机端口）GET/PUT/预检 200/204 并回显；`dsh-app://app` 仅本路由 `GET`/`PUT`/`OPTIONS` 放行（返回 200/204、回显 Origin 与允许方法/头、`Vary: Origin`），`POST`/`DELETE`/`GET /admin/status`/`POST /admin/keys/*`/近似路径仍 403；桌面写请求缺 `X-KeyPool-Admin: 1` 仍 403；非回环 Origin 403；谓词单测覆盖精确路径与大小写方法。
- 插件（包内 `scripts/test.mjs`）：首次默认；四项独立恢复；两个账号筛选互不串联；账号删除回退全部；归档账号恢复；损坏/旧版本回退；写时机（恢复不写、同值不写、每次变更一次写、正文为白名单文档）；迟到快照不覆盖用户操作；写失败一次提示且页面可用；**写超时后队列释放并在下一次修改时重写**；**能力缺失时按模型偏好保留为 `true` 并被写回**；跨“重启”（**两个不共享浏览器存储的页面实例**）从同一网关文档恢复。
- 网关：五字段文档 PUT/GET 往返；`spendingMetric` 非法值（`"Cost"`/`"usage"`/`true`/`1`/`null`）逐条 400 且不覆盖旧文件；**缺该字段的旧文档与新请求体都被接受并按 `cost` 补齐**；含 4 字段 + `__proto__` 的自造键仍被拒绝；回显恒定含五字段；重启后仍能读回 `tokens`。
- 插件：默认 `cost`；`tokens` 独立恢复且不影响其余四项；回显无 `spendingMetric` 的旧网关下**不写**该字段且其余四项仍写；`tokens` 与 `spendingByModel: true` 在缺逐模型 Token 能力时双双保留在存储里；写请求正文为五字段白名单文档；同值不写、每次用户切换恰好一次写。

## 9. 人工验收要点

1. 重启 DSH/gateway 使新代码生效（服务端路由改动需要一次网关重启）。
2. 打开“千问号池”，把范围切到“近30天”、打开“按模型”、给消费图与热力图各选一个不同账号。
3. 关闭面板再打开、刷新页面、完整重启 DSH：四项应逐项恢复且无闪回。
4. 选中某账号后删除该账号：该图表回退“全部账号”，另一个图表的选择不变。
5. 若网关不可写（例如临时改为只读），页面仍可正常操作，且最多出现一次轻量提示。

## 10. 非目标

- 不持久化视图切换（账号队列/已归档）、排序、锁定的 tab、tooltip、弹层开合、滚动位置等瞬时 UI 状态。
- 不跨用户/跨机器同步偏好；不新增账号级偏好或多用户偏好。
- 不改变既有账号排序、启停、归档、校准与热力图/消费图数据契约。