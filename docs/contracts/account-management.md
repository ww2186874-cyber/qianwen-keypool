# 千问号池账号队列与管理契约 v1

本契约由主会话 `lead` 独占维护，扩展 `docs/contracts/keypool.md`。本轮涉及账号顺序、动态账号、持久启停、桌面端管理写操作时，以本文件为准；未涉及的代理、计价、安全和台账规则继续沿用原契约。

## 1. 交互与路由语义

- 账号只属于两个分区之一，且仅由 `enabled` 与 `archived` 决定：**可用队列** = `enabled && !archived`；**已归档分区** = `!enabled || archived`。任何写操作后两个分区与 `keys[]` 持久化顺序必须在同一事务内一致。
- 已归档分区的行按原因区分：`archived === true` 为「余额用尽」（原因 `exhausted`），`archived === false && enabled === false` 为「禁用」。两标志同时为真时视为「余额用尽」（`archived` 优先），动作见 §4.2/§4.4。
- 选号逻辑不变：只选 `enabled === true && archived === false && status === 'available'` 的账号，按队列顺序取第一个可用者；分区重定义不得改变该条件。
- 插件主页面把可用队列（`enabled && !archived`）中的账号按 `accounts` 数组顺序逐行展示；数组顺序就是持久优先级。
- 网关选择策略由 least-`inFlight`/LRU 改为**配置顺序优先**：每次业务尝试选择数组中第一个满足以下条件的账号：非归档、运行时启用、不在冷却、未被本请求尝试过。并发不自动把新请求分给后一个账号。
- dashboard 的两个标志都是**纯队列位置状态**，沿用路由资格（非归档、运行时启用、不在冷却）：当前可选账号队列第 1 个为 `active: true`（插件显示“使用中”），第 2 个为 `preferred: true`（插件显示“优先”）。仅 1 个可选账号时只有 `active`；无可选账号时两者都 false；同一账号不会同时是两者。
- 这两个标志只由队列位置决定，忽略 `lastUsedAt`、台账历史和 `inFlight`（在飞请求不改变显示）。把手动到第 1 位后保存，dashboard 下一次读取立即显示“使用中”，不需要真实请求；排序、启停、归档、冷却恢复都立即按剩余可选队列重算前两名。实际路由选择、失败切换和归档行为不变。
- 台账 replay 仍按记录 `ts` 恢复每个账号最新的 `lastUsedAt` 供 `/admin/status` 展示；排序不会伪造使用记录，但它不再影响 dashboard 标志。
- 手动启停和排序必须立即影响新尝试，不中止已经开始的在飞请求。
- 上游业务响应或健康探测明确返回 HTTP **402** 时，该账号立即归档，归档原因 `exhausted`，不再参与选择或健康探测，并换用下一个账号。不得等待三次鉴权失败。
- 归档不是删除：账号配置、key、历史台账和浏览器校准记录都保留，在插件“已归档”视图（禁用 + 余额用尽）可查看。删除账号是另一项独立能力（见 §4.7），只能显式调用删除接口；删除后 `keys.json` 中的配置项消失，但历史台账与其聚合仍然保留。
- 已归档视图对余额用尽行提供“恢复到号池”操作（禁用行提供“启用”），供充值后使用；恢复清除归档信息、冷却和鉴权退避状态，启用账号并放到活动队列末尾。不得把普通 401/403/429 或估算余额小于等于 0 自动判为余额用尽。
- 新增账号只需名称和完整 API key；服务端生成唯一 id，默认启用并追加到队尾。插件对新旧账号统一使用 300 元初始估算假设，用户之后可用现有单余额校准流程覆盖。新增表单不要求用户填写 id、价格或初始余额。

## 2. 配置持久化与迁移

`keys.json` 的 `keys` 数组顺序即优先级。每个账号扩展示例：

```json
{
  "id": "account-a",
  "name": "账号A",
  "key": "sk-ws-REPLACE-1",
  "enabled": true,
  "archived": false,
  "archiveReason": null,
  "archivedAt": null
}
```

- `archived` 可省略，缺省 `false`，因此现有真实 `keys.json` 无需预先迁移即可启动。
- `archiveReason` 与 `archivedAt` 可省略或为 `null`；归档时分别为字符串 `exhausted` 和有效 ISO 时间。非归档时二者必须为 `null`/缺省；归档时二者必须完整且 reason 只能为 `exhausted`。
- 新管理写操作（启停、排序、新增、手动归档、恢复、自动 402 归档）把最新账号数组持久化到当前 `KEYPOOL_CONFIG` 指向的文件，不只改内存。其他顶层配置与模型价格原样保留语义。
- 同一进程内所有配置变更串行，避免并发管理请求互相覆盖。写文件必须同目录临时文件 + 原子替换，UTF-8 无 BOM；临时文件名不得含 key。写入后继续保持仅当前 Windows 用户可读的 ACL 加固，失败时记录安全错误，不打印配置、key 或密钥片段之外的敏感内容。
- 手动管理接口只有在持久化成功后才返回 `ok:true`。失败不得虚假报告保存成功；运行时与配置应尽量回滚到操作前状态。自动 402 归档必须先立即阻止新选择，再串行持久化；持久化失败只记安全日志，关机前 flush 待写队列。
- 归档账号仍占据 `keys` 配置项，`keys` 数组仍非空。重启重放台账时归档账号的历史 usage 仍正常聚合。
- 服务重启后保持启停、顺序、新增和归档状态；旧的 `/admin/keys/:name/enable|disable` 接口保留原有仅运行时语义以兼容既有调用，插件不再使用它。

## 3. Dashboard 增量字段

`GET /api/admin/dashboard` 仍返回全部账号（含归档账号），数组顺序为活动账号优先级顺序，归档账号位于末尾。每个 `accounts[]` 在原有字段上增加：

```json
{
  "id": "account-a",
  "name": "账号A",
  "keySuffix": "1234",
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
```

- `name` 为非空账号名；`keySuffix` 仅为末四位或短 key 的等长星号，绝不返回完整 key。
- `enabled` 表示当前有效运行时启用状态且未归档；旧的运行时禁用也反映为 `false`。
- `active` 与 `preferred` 都是纯队列位置：当前可选队列第 1 个为 `active`，第 2 个为 `preferred`。两者互斥，最多各一个账号为 true；仅 1 个可选账号时只有 `active`；没有可选账号时全部为 false；归档账号两者均为 false。插件直接消费这两个标志显示“使用中/优先”，不得再用 `lastUsedAt`、台账历史或 `inFlight` 重新推导。
- `archived` 为 boolean；`archiveReason` 为 `exhausted` 或 null；`archivedAt` 为 ISO 时间或 null。
- 原有 `status` 继续只取 `available` / `cooldown` / `disabled`，归档账号为 `disabled`，避免旧客户端因新枚举整体报错。插件用 `archived` 和 `archiveReason` 展示“余额用尽”。
- 插件主页和顶部汇总只统计非归档账号；归档页单独展示归档账号的 tokens 与估算余额。所有动态 id 的校准记录均可序列化、读取并作为重复 `calibration` 查询参数发送，不再只认三个固定 id。
- 未连接时可继续显示原有三个固定账号的 unknown 占位；连接成功后以 gateway 返回的动态账号数组为准，不得忽略新增账号。

### 3.1 已删除账号的历史增量字段 `retiredAccounts`

删除账号（§4.7）后，配置项消失、队列与选择器不再包含它，但它曾经花掉的钱与用掉的 tokens 不能凭空消失。dashboard 增加**可选**顶层增量字段：

```json
"retiredAccounts": [
  { "id": "account-1a2b3c4d5e6f7081", "name": "已删除账号", "totalCostCny": 12.34, "totalTokens": 5678 }
]
```

- 形状：`id` 为小写 slug（唯一，且不得与 `accounts[].id` 重复）；`name` 为该账号最后一次记录的展示名（可为空字符串，插件回退到 id）；`totalCostCny` 为有限非负数或 `null`（存在未定价记录时为 `null`，不得伪造部分金额）；`totalTokens` 为非负安全整数。
- 语义：仅供**顶部“累计消费金额 / 累计 tokens”两卡**与图表历史使用。`retiredAccounts` **不得**出现在 `accounts[]`、`/admin/status`、队列、已归档视图或两个图表的账号选择器中；`archived` 语义保持不变（归档仍是“余额用尽”，不是删除）。
- 旧网关不返回该字段，插件按“没有已删除账号”处理；`retiredAccounts` 内部非法（重复 id、与活动账号 id 冲突、金额/tokens 类型错误）按 `DashboardDataError` 拒绝。
- `usageHeatmap.days[]`、`usageSpending.days[]` 与 `usageSpending.hours[]` 的 `accountId` 允许取 `accounts[].id` **或** `retiredAccounts[].id`；插件把后者计入“全部账号”合计，但不可单独选择。

## 4. 新管理接口

所有请求均为 JSON、不得包含 Origin 凭据，实际写请求必须带：

```text
X-KeyPool-Admin: 1
Content-Type: application/json
Accept: application/json
```

错误沿用 `{ "error": { "message", "type": "invalid_request_error", "code" } }`，不得回显完整 key、请求体、Authorization、Host、Origin 或完整 URL。请求体最大 64 KiB，严格拒绝未知字段、错误类型和重复 JSON id。成功响应不得包含完整 key。

### 4.1 新增账号

```text
POST /api/admin/accounts
{ "name": "新账号", "key": "sk-..." }
```

- name trim 后长度 1–80，不能含控制字符，名称唯一；key trim 后长度 1–4096，不能含控制字符，完整 key 不得与现有账号重复。
- id 由服务端生成，符合现有 lowercase-slug 规则，推荐 `account-<随机小写十六进制>`，不得要求客户端提供。
- 成功 201：`{ "ok": true, "account": { "id", "name", "keySuffix", "enabled": true, "active": false, "archived": false, "archiveReason": null, "archivedAt": null } }`。
- 重名 409 `DUPLICATE_ACCOUNT_NAME`，重复 key 409 `DUPLICATE_ACCOUNT_KEY`，非法输入 400 `INVALID_ACCOUNT`。

### 4.2 持久启停与账号编辑

```text
PATCH /api/admin/accounts/:id
{ "enabled": false }
{ "name": "新名称" }
{ "key": "sk-..." }
{ "name": "新名称", "key": "sk-..." }
```

- body 为对象，最多含 `enabled`、`name`、`key` 三个白名单字段，**至少一个**；出现未知字段或类型错误一律 400 `INVALID_ACCOUNT`。
- `enabled`：必须是 boolean。`enabled=false` 的副作用从「仅运行时禁用」改为**移出可用队列**：该账号立即离开 `activeOrder` 并**追加到已归档分区末尾**（`archived` 不置真，`archiveReason`/`archivedAt` 保持 `null`），持久化配置；写入失败回滚分区与 `enabled`。
- `enabled=true` 对「仅禁用」账号（`archived=false`）等价于**启用并回到可用队列队尾**（追加到 `activeOrder` 末尾），同时清除冷却、退避、连续鉴权失败与 `runtimeDisabled`；对 `archived=true` 的账号仍返回 409 `ARCHIVED_ACCOUNT`，必须走 §4.4 恢复接口。
- 对已归档账号 `disable` 保持幂等成功且不改变归档位置、不改变 `archivedAt`。
- `PATCH` 只改 `name`/`key` 时分区与顺序均不变；改名不影响 id；换 key 语义不变。
- `name`：校验与唯一性规则同 §4.1（trim 后 1–80、无控制字符），唯一性只与**其他**账号比较；只改 `name` 时 `id`、`key`、队列位置、用量与校准都不变。
- `key`：校验与唯一性规则同 §4.1（trim 后 1–4096、无控制字符），完整 key 不得与其他账号重复（与自身旧 key 相同视为合法无变化）。更换后 `keySuffix` 立即按新 key 重算并持久化；该账号的冷却、退避级别、连续鉴权失败与运行时禁用全部清零，等价“新 key 未验证”，之后交给既有健康探测语义（2xx 恢复、401 计数、402 归档、403/429/5xx 冷却）。不中止已开始的在飞请求；`lastUsedAt`、历史台账、累计用量与校准时间线不变。
- 只提供 `name` 时 key 与 suffix 不变；只提供 `key` 时名称不变；两者同时提供按同一事务生效（要么都生效要么都不生效）。
- 命名/密钥冲突分别返回 409 `DUPLICATE_ACCOUNT_NAME` / `DUPLICATE_ACCOUNT_KEY`；未知 id 404 `UNKNOWN_ACCOUNT`；写盘失败 500 `CONFIG_WRITE_FAILED` 并回滚内存（含名称、key、suffix 与运行时状态）。
- 成功 200：`{ "ok": true, "account": <同上新账号公开字段> }`。响应与日志只出现 `id` 与 `keySuffix`，**绝不回显完整 key、请求体或 key 片段**。
- 编辑归档账号的 `name`/`key` 合法且不改变其归档状态；编辑不会把账号移出归档分区。

### 4.3 拖动排序

```text
PUT /api/admin/accounts/order
{ "ids": ["account-b", "account-a", "account-c"] }
```

- `ids` 必须恰好是当前**可用队列**（`enabled && !archived`）每个 id 一次；不得包含已归档分区成员、未知或重复 id；零个可用账号时 `[]`。写入只改可用队列相对顺序，已归档分区相对顺序原样保留。
- 允许只有一个或零个非归档账号；零个时 ids 为 `[]`。
- 成功 200：`{ "ok": true, "ids": [<保存后的活动 id 顺序>] }`。
- 不满足完整排列时 400 `INVALID_ORDER`。
- 本节写入**只**改变非归档账号的相对顺序；已归档账号的相对顺序原样保留（见 §4.8）。

### 4.4 恢复归档账号

```text
POST /api/admin/accounts/:id/restore
{}
```

- 仅接受空对象。未归档账号可幂等成功，但不得把它移动到队首；已归档账号恢复后追加到活动队尾。
- 恢复（`archived=true` → 清 `archived`/`archiveReason`/`archivedAt`）：置 `enabled=true`，追加到**可用队列队尾**，并从已归档分区移除；清除冷却、退避、鉴权失败与运行时禁用。未归档账号调用恢复保持幂等且不改变位置。
- 启用（`archived=false && enabled=false`，走 §4.2 `PATCH`）：**同样追加到可用队列队尾**，并从已归档分区移除。
- 成功 200：`{ "ok": true, "account": <公开字段> }`；未知 id 404。

### 4.5 手动标记余额用尽

```text
POST /api/admin/accounts/:id/archive
{}
```

- 用于平台已经明确显示余额用尽、但上游尚未返回 402 的账号。估算余额小于等于 0 本身仍不得触发自动归档；由用户通过此操作明确确认。
- 仅接受空对象。未归档账号立即从活动队列移到归档尾部，`archiveReason=exhausted`、`archivedAt` 为操作时间，不中止已经在飞的请求；已归档账号幂等成功且不改变归档时间。
- 「标记余额用尽」保持独立入口：可从可用队列直接归档（`archived=true`、`archiveReason=exhausted`、追加到已归档分区末尾）。禁用账号若被标记用尽，`archived` 置真即转为「余额用尽」，其分区位置与 `archivedAt` 按本次操作时间记录。
- 手动归档与自动 402 共用同一运行时归档逻辑，但必须由本接口等待持久化：成功 200 才返回 `{ "ok": true, "account": <公开字段> }`，写盘失败 500 `CONFIG_WRITE_FAILED` 并安全回滚，不得沿用自动归档“失败也仅留内存”的策略。
- 未知 id 404 `UNKNOWN_ACCOUNT`。

### 4.6 通用错误

- 错误 method 405 并带 `Allow`；缺少/错误管理头 403 `FORBIDDEN`；非法 JSON 或超过 64 KiB 400/413；配置保存失败 500 `CONFIG_WRITE_FAILED`。
- 路由 id 使用 `decodeURIComponent`，非法编码 400，未知账号 404。

### 4.7 删除账号

```text
DELETE /api/admin/accounts/:id
```

- body 可省略，或必须是空 JSON 对象；非空对象 400 `INVALID_REQUEST`。实际请求仍必须带 `X-KeyPool-Admin: 1`。
- 从 `keys.json` 的 `keys` 数组**永久移除**该账号，活动账号与归档账号一视同仁（归档不会阻止删除）。
- 运行时立即移出选择队列：后续业务请求自然顺延到剩余第一个可选项；删除“使用中/第一可选”账号后，`active`/`preferred` 按剩余可选队列重算；池内没有可用账号时沿用既有“无可用 key”行为（503 `NO_AVAILABLE_KEY`），不新增错误码。
- 历史台账 `usage.jsonl` 不改写、不删除；该账号历史用量继续计入 `usageHeatmap`/`usageSpending`，并作为 §3.1 的 `retiredAccounts` 参与顶部累计两卡。删除后的账号不再出现在 `accounts[]`、`/admin/status`、队列、已归档视图与图表账号选择器。
- 不中止已被该账号接下的在飞请求；因删除而迟到的 402 不会再把这个账号恢复成队列成员。
- 幂等性：删除不存在的 id 返回 404 `UNKNOWN_ACCOUNT`（不假装成功）；重复删除同一 id 第二次必然 404。
- 成功 200：`{ "ok": true, "account": { "id", "name", "keySuffix" } }`（不含完整 key）。删除是破坏性操作，插件必须先确认；同名账号之后可以重新新增（会得到新 id）。
- 写盘失败 500 `CONFIG_WRITE_FAILED`：账号本身、活动/归档分区与队列位置全部回滚，不允许出现“内存已删但配置仍在”或相反的状态。

### 4.8 已归档账号排序

```text
PUT /api/admin/accounts/archived-order
{ "ids": ["account-a", "account-c"] }
```

- `ids` 必须恰好是当前**已归档分区**（`!enabled || archived`）每个 id 一次；写入只改该分区相对顺序，可用队列原样保留。禁用与余额用尽两类在同一分区内共享一个顺序。
- 允许只有一个或零个已归档账号；零个时 `ids` 为 `[]`。
- 已归档账号按该顺序持久化为 `keys` 数组中归档条目的相对顺序；**非归档账号的相对顺序必须保持不变**；其余配置字段（含 `modelPrices`）一律不动，沿用 §4.3 的同目录临时文件 + 原子替换与串行配置队列。
- 与 §4.3 的队列排序**互不破坏**：§4.3 写入只改非归档相对顺序（归档相对顺序原样保留），本节写入只改归档相对顺序（非归档相对顺序原样保留）。
- 恢复（§4.4）语义不变：恢复到**活动队列末尾**并从归档顺序中移除；之后该 id 不再属于本节接受集合。
- 新归档（§4.5 手动、上游 402 自动）追加到**归档顺序末尾**；对已归档账号的重复归档/幂等操作不改变其归档位置；删除（§4.7）自然从两个分区移除。
- 选号、健康探测、计价与台账零影响：归档账号本就不参与选号，本节只改变归档分区的持久化/展示相对顺序。
- 成功 200：`{ "ok": true, "ids": [<保存后的归档 id 顺序>] }`（返回写入后的**归档**分区快照，允许并发自动归档使集合在此期间发生变化）。
- 不满足完整排列时 400 `INVALID_ORDER`；错误 method 405 并带 `Allow: PUT, OPTIONS`；缺少/错误 `X-KeyPool-Admin: 1` 返回 403 `FORBIDDEN`；body 非对象、含 `ids` 以外字段或 `ids` 非数组 400 `INVALID_ORDER`；请求体上限沿用 64 KiB（超限 413）；写盘失败 500 `CONFIG_WRITE_FAILED` 并回滚归档顺序，且回滚不得丢弃写入期间发生的真实自动归档、不得产生重复 id。
- **路由匹配顺序约束**：该精确路径必须在 `/api/admin/accounts/:id` 通用匹配**之前**解析，禁止把 `archived-order` 当作账号 id。
- 桌面 Origin 窄例外：`dsh-app://app` 额外放行该**唯一路径**的 `PUT`/`OPTIONS`（精确回显 Origin、`Vary: Origin`，允许 `Accept, Content-Type, X-KeyPool-Admin`）；实际写入仍必须带管理头；不得扩展到近似路径或其它方法。

## 5. 桌面 Origin 与 CSRF 边界

原契约“`dsh-app://app` 仅 dashboard GET/OPTIONS”在本轮仅对以下新能力做最窄扩展：

- 精确 Origin `dsh-app://app` 允许上述 dashboard GET/OPTIONS，以及 `/api/admin/accounts`、`/api/admin/accounts/:id`（`PATCH` 编辑/启停与 `DELETE` 删除）、`/api/admin/accounts/order`、`/api/admin/accounts/:id/restore`、`/api/admin/accounts/:id/archive` 所声明的写方法及对应 OPTIONS。
- 实际管理写请求仍必须带 `X-KeyPool-Admin: 1`；OPTIONS 预检只验证精确路由和方法，不修改状态，不要求自定义头的值。CORS 精确回显 Origin、`Vary: Origin`，允许 `Accept, Content-Type, X-KeyPool-Admin`，不得使用 `*`。
- 该桌面例外不得扩到 `/admin/status`、旧 `/admin/keys/*`、代理路径、任意其他路径或任意近似 Origin。非回环 Host/Origin 防护保持不变。
- 新接口使用非简单 JSON + 自定义头，跨站简单请求无法执行；页面 fetch 使用 `credentials: "omit"`。

## 6. 插件结构与反馈

- 保持现有简洁视觉：一行一个账号，行内展示拖动把手、优先级、名称/key 末四位、实际“使用中”或路由“优先”及运行状态、并发、今日/累计 tokens、唯一一个估算余额、启停控件与校准入口。不得恢复已删除的描述性小字或重复余额卡片。
- 活动账号提供“标记用尽”操作，调用第 4.5 节手动归档接口；保存中防重复，成功后刷新并显示已移到已归档视图的反馈，失败保留在当前队列并提示。该操作可逆，已归档视图仍用“恢复到号池”。
- 账号行（活动与归档两个视图）提供“编辑账号”操作：复用“添加账号”表单的字段与样式（显示名称 + API key），进入编辑时预填当前名称、key 输入留空并以占位说明“留空表示不修改”，key 输入始终 `type=password`、不回显旧 key；保存走第 4.2 节 `PATCH`，只提交用户实际填写的字段，成功后刷新并清空表单，失败保留输入并提示。不得在页面、toast、日志或 localStorage 中出现完整 key。
- 账号行（活动与归档两个视图）提供“删除账号”操作，调用第 4.7 节删除接口。删除是破坏性操作，**必须先确认**，且沿用现有菜单语言与样式做**同菜单内的两步确认**（第一步“删除账号”把该菜单替换为“确认删除”危险项与“取消”项，没有新增弹窗或第二套视觉），保存中防重复；成功后刷新并从队列消失，失败保留该行并提示。删除不得复用归档的“标记用尽”文案，也不得把归档按钮变成删除按钮。
- “添加账号”只显示名称和 API key 两个必填字段；key 输入使用 password，默认掩码，可提供显示/隐藏切换。提交后清空输入，绝不在反馈、日志或本地存储中保存明文 key。
- 使用原生 HTML5 拖放或 Pointer Events 实现鼠标拖动上下排序，并提供“上移/下移”按钮作为键盘和触屏可达的替代；拖动结束才提交完整顺序，保存期间避免重复写操作，失败时刷新回服务器顺序并给出错误。
- 两个视图与分区一一对应：**账号队列**只列 `enabled && !archived`；**已归档**列 `!enabled || archived`。行内徽标：可用/冷却沿用状态色；`!enabled && !archived` 显示「禁用」；`archived` 显示「余额用尽」（`archived` 优先于「禁用」）。
- 已归档视图右键菜单按原因区分：禁用行提供「启用」（回队尾）+ 编辑/校准/删除；余额用尽行提供「恢复到号池」+ 编辑/校准/删除。队列行保留「标记用尽」。
- 校准输入接受**负数**：`Number.isFinite` 且 `−1,000,000 ≤ balance ≤ 1,000,000` 即合法，输入框与 toast 文案同步（不再出现「大于或等于 0」，提示允许负数与范围）；非法值仍以 `form.invalidBalance` 提示。
- 两个视图的拖动/键盘排序分别提交 §4.3 / §4.8 端点；排序不得改变另一个分区。
- 顶部提供**“账号队列 / 已归档”**（英文 `Account queue` / `Archived`）两个视图标签；已归档视图空态文案为**“没有已归档的账号。”**（英文 `No archived accounts.`）。归档视图可查看、校准、恢复/启用、编辑、删除（删除同样需要两步确认），其余布局与语义不变。
- 归档视图的每一行提供与账号队列**完全一致**的拖动把手与 `Alt+↑/↓` 键盘排序（复用现有指针拖动/浮动副本/预览位移与乐观顺序机制），提交走 §4.8 的 `archived-order` 端点；右键菜单（编辑/恢复/删除/校准/清除校准）保持不变；保存中禁止重复写操作，失败用现有 toast 报告并回到服务器顺序；归档视图排序**不影响**账号队列顺序与 `active`/`preferred` 标记。队列与归档两种排序共享**同一个**保存中（busy）通道，保存期间互斥，避免两套顺序交错写入。
- 管理写操作要有保存中、防重复提交、成功或失败反馈。失败不得把未保存的乐观状态伪装成成功。
- 现有“保存校准时点击时刻内部记录”的行为、忙闲时/缓存折价、网关权威费用字段兼容逻辑保持不变。

## 7. 验收要求

- 网关全部旧测试继续通过（因优先级策略改变而明确过时的 least-inFlight/LRU 断言可改成顺序优先，但其他重试、安全和计价行为不得削弱）。
- mock 覆盖：纯队列位置 active/preferred（排序后无需真实请求立即反转、并发与 lastUsedAt 不改变标志、禁用/归档/冷却后按剩余可选队列取前两名）、顺序优先、首个冷却/禁用后切换、402 立即归档并持久化且重启不归选择、健康探测 402、手动归档及写盘失败回滚/幂等、归档台账重放、动态新增（含重名/重复 key/非法输入）、持久启停及重启、完整/非法排序、恢复、原子写失败不虚假成功、所有新接口管理头与桌面/非回环 Origin 边界、日志和响应无完整 key。
- 本轮新增覆盖：只改名、只换 key、同名同 key 同时改、换 key 后冷却/退避/鉴权失败/运行时禁用清零且 `keySuffix` 重算并持久化（重启后仍生效）、改名不影响 id/顺序/台账/校准、重名与重复 key 的 409、未知 id 404、空 body/未知字段/类型错误 400、管理头缺失 403、`DELETE` 方法 405/Allow、桌面 Origin 的 `DELETE` 预检与写操作、删除后 `keys.json` 不含该账号但 `usage.jsonl` 行数不变且其历史仍出现在 `usageHeatmap`/`usageSpending`/`retiredAccounts`、删除在用账号后 `active` 顺延到下一个可选项、删除最后一个可用账号后代理返回既有 503、删除归档账号、重复删除 404、删除写盘失败完整回滚、响应与日志扫描无完整 key。
- 插件覆盖动态账号、归档过滤/汇总、任意 id 校准、active/preferred 标签、添加表单不泄露 key、启停/排序/手动归档/恢复/编辑/删除请求头与 body、删除的两步确认菜单（首次点击不发送请求）、编辑表单预填名称且 key 不回显、失败反馈、拖动与上下移动、生成 artifact 一致、原有计价和极简 UI 回归。
- 状态流转矩阵：可用→禁用（进已归档末尾、enabled=false、archived=false）、禁用→启用（回可用队列尾、冷却/退避/鉴权计数清零）、可用→手动归档、归档→恢复（回队尾）、禁用+标记用尽→余额用尽（archived 优先）、删除（两分区同时移除）；每项含写盘失败回滚与重启后保持。
- 分区/排序：order 集合=可用账号；archived-order 集合=禁用+已归档；两者互不破坏；[] 边界；dashboard accounts[] 顺序=可用顺序+已归档顺序。
- 校准负数：-0/负数/极大负数/边界±1/NaN/Infinity/空串的接受或拒绝；负数校准下估算余额与徽标。
- 选号回归：仅 enabled && !archived && available，分区变化不改变 /admin/status 与代理选号；探测排除禁用/归档。
- `retiredAccounts` 覆盖：缺省兼容、与活动账号 id 冲突/重复/负金额/非法 tokens 拒绝、顶部累计两卡包含已删除账号、热力图与消费柱状图的“全部账号”合计包含已删除账号行、已删除账号不出现在选择器与归档页。
- 网关覆盖 `archived-order`：合法写入持久化并在重启后保持（`keys[]` = 活动顺序 + 新归档顺序，活动顺序逐项不变）；缺/多/未知/重复/非归档 id、非数组、多余字段 → 400 `INVALID_ORDER`；零归档时 `[]` 合法、有归档时 `[]` 非法；405+Allow、403、桌面 Origin 的 `PUT`/`OPTIONS` 窄例外与近似路径 403；`archived-order` 不得被当作账号 id；写盘失败回滚且不丢并发自动归档、不重复 id；恢复后该 id 退出集合、恢复仍在活动队尾；删除后退出集合；dashboard `accounts[]` 顺序与持久化一致；选号/`/admin/status` 不受影响。
- 插件覆盖：归档视图行有把手且可拖动/键盘排序，提交 `archived-order`（不调用队列 `order`）；队列视图排序不改变归档顺序；乐观顺序与失败回滚；恢复/新归档/删除后的顺序语义；tab 文案 zh `已归档` / en `Archived`、空态文案、行内「余额用尽」徽标回归。
- 主会话使用隔离临时配置进行真实 HTTP 管理回归后，再备份并部署真实网关；不得用真实新增测试 key 污染正式配置，不得执行真实付费请求。安装插件后由用户人工确认最终视觉和拖动手感。
