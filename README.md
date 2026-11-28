# keypool — 千问号池本地网关

零第三方依赖、只监听回环地址的本地 API key 号池网关。DSH（或任何 OpenAI 兼容客户端）把请求指向本网关，网关在多把千问上游 key 之间做透明转发、冷却/重试、SSE 流式透传、用量台账和简单的管理/仪表盘接口。

- 运行时要求：**Node.js >= 20**，ESM，**仅使用 Node 内置模块**，无第三方依赖，也无需 `npm install`。
- 文本文件均为 **UTF-8 无 BOM**。
- 共享接口契约见 `docs/contracts/keypool.md`（**仅源码仓库提供**；发行包不含）。
- 实测结果与验收记录见 `docs/acceptance.md`（**仅源码仓库提供**；发行包不含）。
- 本机网关只绑定 `127.0.0.1`，不对外网提供服务，也不做 TLS。

## 安装（DSH 插件）

完整的首次安装步骤（前置条件、`keys.json`、先手动验证网关、安装脚本、重启与验收、排错、卸载、安全）见 **[docs/install.md](docs/install.md)**；让 AI agent 自动执行时直接给它 **[docs/agent-install.md](docs/agent-install.md)**（含 API Key 获取、`keys.json` 模板、16 条 `modelPrices` 基线与逐条验收清单）。已有可用网关时，最短路径：

```powershell
# 发行包：keys.json 已预填，直接启动，不要用 keys.example.json 覆盖
node server.mjs

# 源码仓库用户：先按 docs/install.md 复制模板并填写自己的 key（modelPrices 见 docs/pricing.md）

powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -DryRun
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -GatewayDir .
```

安装脚本把可分发包 `plugin-package\keypool-dashboard` 安装到 DSH desktop profile，写入 profile 依赖与 `dsh.profile.bundles`，建立 `node_modules` 链接；提供 `-GatewayDir` 时还会安装随 DSH 启停的网关生命周期插件。安装后需**完整重启 DSH**。也可以不运行脚本，在 DSH 的 Plugins / 插件面板中添加本地目录 `plugin-package\keypool-dashboard`，细节见安装文档。

## 1. 启动

```sh
# 1) 发行包：keys.json 已预填，直接启动，不要用 keys.example.json 覆盖
#    源码仓库用户先按 docs/install.md 复制模板并填自己的 key
node server.mjs

# 2) 直接启动（默认读取 server.mjs 同目录的 keys.json）

# 或者用 KEYPOOL_CONFIG 指定其他配置文件（隔离测试时常用）
KEYPOOL_CONFIG=D:/tmp/keypool-test/keys.json node server.mjs
```

启动成功后会打印类似：

```
[keypool] listening: http://127.0.0.1:8788
```

日志 `keypool.log`、持久台账 `usage.jsonl` 与页面视图偏好 `view-preferences.json` 始终写在**配置文件所在目录**。这三个文件与 `keys.json` 都是本机文件；**本包预填的 key 由分享者提供，仅供本次使用，不要再次转发，也不要提交到任何仓库**；`view-preferences.json` 只保存白名单视图状态（范围/按模型/柱状图度量/两个账号筛选），不含 key、key 末四位或台账内容。

- **日志轮转（仅 `keypool.log`，台账不动）**：活日志超过 **4 MiB**（4×1024×1024 字节）即轮转，归档名为 `keypool-<YYYYMMDDTHHMMSSZ>.log`（**UTC** 时间戳，字符集仅 `[A-Za-z0-9._-]`），同一秒再次轮转追加 `-001`、`-002`… 序号；最多保留 **5 份**归档（不含活日志），超出时按时间从旧到新删除，只删匹配 `keypool-*.log` 的归档——**活日志与 `usage*.jsonl` 永不删除**。时机是启动时按 `stat` 初始化字节计数并检查一次，运行期在日志串行队列内按实际写入字节累加、append 完成后检查。rename 复用配置写入的瞬态错误重试（`EPERM`/`EACCES`/`EBUSY`，最多 5 次）；轮转或清理失败只打一条**仅含错误码**的告警并继续追加当前文件，绝不阻断业务，日志行也从不包含 key/Authorization/台账内容。归档文件同样属于本地日志，不要提交到代码仓库。

启动失败（配置文件缺失、JSON 损坏、字段非法、端口被占用等）会打印 `[keypool] fatal: ...` 并以**非 0 退出码**退出。手工修改 `keys.json` 后必须重启才生效；通过插件/账号管理接口做的持久变更（新增、启停、排序、手动归档、恢复）会立即生效并写回配置，重启后保持。

### 网关生命周期：随 DSH 启停

目标行为：网关可由 DSH 桌面应用的宿主插件在 DSH 启动时拉起，并在 DSH **完整退出**（托盘菜单“退出应用”）时停止；也可以不用宿主插件，手动 `node server.mjs` 运行。

- 宿主插件：`scripts/dsh-gateway-lifecycle.mjs`。它只有宿主半，随 profile 启动挂载，**不依赖“千问号池”页面是否打开**。
- 启动：插件先 `GET http://127.0.0.1:8788/admin/status`（无 Origin、短超时）；没有网关时通过 DSH 的 `ctx.subprocess` 启动 `node server.mjs`，只管理自己拥有的进程。
- 停止：DSH 完整退出时插件 fiber 被 dispose，`ctx.subprocess` 终止其 Windows Job 内的网关；DSH 崩溃/被强杀时由 Job 的 kill-on-close 兜底（依赖 dsh-subprocess-local 的 Windows Job 路径；若该 provider 回退到弱包含，强杀场景可能留下孤儿进程）。
- **点窗口右上角 X 只是隐藏到托盘，DSH 和网关都继续运行**；这是有意行为，因为 DSH 自己的模型请求也走 8788。只有托盘菜单“退出应用”才停止网关。
- 外部已有网关（foreign）：只把符合 `/admin/status` 形状的响应识别为网关；foreign 不 spawn、不拥有、退出时绝不 kill；它消失后插件才会接管启动自己的网关。
- 端口被其他服务占用：不启动第二个实例，只等待；插件不按进程名/PID 扫描杀 node。
- 自有子进程异常退出：DSH 运行期间按退避重启；正常退出不重启；插件 dispose 后不再重启。
- 资源代价：`ctx.subprocess` 会为网关保留一个 dsh-subprocess-local 私有 runner 进程，其实现以约 10ms 间隔轮询 Job 状态；这是换取 Windows Job 崩溃兜底的代价。
- 端口默认 8788。若改了 `keys.json` 的 `port`，需要在 profile 行的 `config.port` 写同一个数值；插件只读这个数值，不读取 `keys.json`、台账或日志内容。
- 若设置了 `KEYPOOL_CONFIG`（自定义配置文件路径），插件会把它显式传给网关；这只是路径，不是密钥。
- 若本机 Node 不在 Program Files/PATH 的常规位置，可在启动 DSH 前设置 `KEYPOOL_NODE_EXE` 指向 `node.exe`；否则插件会退回用 DSH 自带的 Electron Node 模式启动。

**安装/重装（在 profile patch 中追加一行）：**

1. 备份 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`。
2. 在文件末尾加入一条 insert 行（路径按实际项目位置调整）：
   ```yaml
   - insert:
       - id: keypool-gateway-lifecycle
         name: '<项目根目录>/scripts/dsh-gateway-lifecycle.mjs'
   ```
3. 完整退出 DSH 后重新启动，使新行生效。
4. 验证：8788 有监听进程；打开“千问号池”页面正常；DSH 模型调用正常。

> 修改 `scripts/dsh-gateway-lifecycle.mjs` 后需要完整退出并重启 DSH 才会加载新代码（该 file URL 行不在 profile linked-package 的 HMR 比较范围内）；不要在模型请求进行中重启或移除该行。修改 profile patch（包括本行的增删或 `config` 变更）可能触发 HMR recomposition，也应在空闲时进行。

**多窗口/多实例语义：**

- 多窗口/多客户端：DSH 桌面只有一个 Host，页面/窗口刷新或多个浏览器客户端不会重复挂载宿主插件；插件只在 Host 启动时启动一次。
- 多 DSH 实例：桌面端有单实例锁；其他 DSH surface 若同时存在，8788 的探测/绑定与“只管理自己 handle”的规则会防止第二个网关，也不会杀掉不是自己启动的网关。

**回滚：**

1. 托盘“退出应用”完整退出 DSH（不要在有模型请求时停网关）。
2. 从 `cordis.patch.yml` 移除生命周期行，或恢复安装前的备份。
3. 重启 DSH。

旧登录任务方式已不再默认使用；源码仓库保留迁移/回滚脚本，发行包不包含这些脚本。
配置采用**严格校验**：未知顶层字段、未知 key/价格字段、类型错误、重复 id/name/model、非回环明文 `http://` upstream、带路径的 upstream 都会导致启动失败。`upstream` 必须是不含 path/query/fragment 的源站地址；非回环 upstream 必须使用 HTTPS。测试场景可将 `port` 设为 `0` 让系统分配临时端口（启动横幅会打印实际端口）。

## 2. 加号 / 账号配置

`keys.json` 的 `keys` 数组每一项：

```json
{ "id": "account-a", "name": "账号A", "key": "sk-ws-REPLACE-1", "enabled": true, "archived": false, "archiveReason": null, "archivedAt": null }
```

- **数组顺序就是账号优先级。** 网关每次业务尝试按数组顺序选择第一个可用账号（非归档、运行时启用、不在冷却、未被本请求尝试过），不再使用 least-`inFlight`/LRU；并发不会自动把新请求分给后一个账号。手动启停/排序/归档立即影响下一次尝试，但不中止已经开始的在飞请求。
- dashboard 的两个标志都是**纯队列位置**：当前可选账号（沿用路由资格：非归档、运行时启用、不在冷却）中第 1 个为 `active: true`（插件显示“使用中”），第 2 个为 `preferred: true`（插件显示“优先”）。仅 1 个可选账号时只有 `active`；没有可选账号时两者均为 false；同一账号不可能同时是两个标志。排序、启停、归档或冷却变化后，下一次 dashboard 读取立即反映，不需要真实请求；`lastUsedAt`、台账历史和并发在飞请求都不影响这两个标志。
- `id`：唯一的小写英文 slug。账号完全由配置/管理接口驱动，不再要求固定的三个 id；动态新增的账号 id 由服务端生成（`account-<随机小写十六进制>`），无需手写。插件识别网关返回的全部动态账号。
- `name`：账号名，全局唯一（含归档账号），允许中文，长度 1–80。
- `key`：上游真实 API key，非空字符串。**任何接口、日志、测试输出都不会返回完整 key**；日志只记录账号 id / 账号名 / key 后 4 位。新增账号接口会拒绝与现有账号重复的 key。
- `enabled`：boolean。账号只属于**两个分区**之一，且仅由 `enabled`/`archived` 决定：**可用队列** = `enabled && !archived`；**已归档分区** = `!enabled || archived`（禁用与余额用尽共用一个顺序）。`false` 表示该账号移出可用队列、追加到已归档分区末尾（`archived` 仍为 false，归档字段仍为 `null`），因此它启动后不参与业务尝试和健康探测，也不再出现在插件的账号队列里；重新启用会把它放回可用队列末尾。
- `archived`：可选 boolean，缺省 `false`，因此旧 `keys.json` 无需迁移即可启动。归档账号（上游明确返回 HTTP 402 余额用尽时自动归档，或用户在插件中手动“标记用尽”）仍保留在配置、台账和“已归档”视图中，不再参与选号与健康探测；`archiveReason` 必须是 `exhausted`，`archivedAt` 必须是有效 ISO 时间；非归档时二者为 `null`/缺省。`archived` 与 `enabled: false` 同时为真时按“余额用尽”显示，恢复必须走恢复接口。
- 归档**不是删除**：账号、key、历史台账与校准记录都保留；插件“已归档”视图（禁用 + 余额用尽）可查看，余额用尽行可“恢复到号池”（恢复后启用并追加到可用队列末尾），禁用行可“启用”（同样回到队列末尾）。不得把普通 401/403/429 或估算余额 ≤ 0 当作余额用尽——估算余额已 ≤ 0 时也必须由用户手动点“标记用尽”确认。
- 删除是另一项独立能力：`DELETE /api/admin/accounts/:id` 会把该账号从 `keys` 数组永久移除（归档账号同样可以删），但**不改写 `usage.jsonl`**；其历史用量继续计入热力图/消费柱状图与顶部累计卡（dashboard 的 `retiredAccounts`），只是不再出现在队列、归档页与账号选择器。`keys` 允许是空数组（删光账号后仍可启动并返回 503 `NO_AVAILABLE_KEY`），只有缺失或非数组才是致命配置错误。
- 运行时启停现在有两套接口：
  - **持久接口**（插件使用）：`POST /api/admin/accounts`、`PATCH /api/admin/accounts/:id`（启停、改名、换 key）、`DELETE /api/admin/accounts/:id`、`PUT /api/admin/accounts/order`、`PUT /api/admin/accounts/archived-order`、`POST /api/admin/accounts/:id/archive`、`POST /api/admin/accounts/:id/restore`，会把账号数组写回 `KEYPOOL_CONFIG` 指向的文件，重启后保持。
  - **旧接口** `POST /admin/keys/:name/enable|disable` 保留原有仅运行时语义（不写配置），仅为兼容既有调用。
- 直接手改 `keys.json` 后仍需重启生效；插件内的新增/启停/编辑/删除/排序/归档会立即持久化并在重启后保留。

## 3. 模型价格配置（modelPrices）

```json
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
]
```

- 单位是**人民币元 / 一百万 tokens**，普通输入、缓存命中输入、输出分别计价。`cachedInputCnyPerMillion` 可选，缺省时回退到普通 `inputCnyPerMillion`，因此旧配置行为不变。
- `offPeak` 可选，用于忙/闲时计价：`startHour`/`endHour` 是计费本地时钟的整点小时（0–23，不相等；`startHour > endHour` 表示跨午夜，例如 22→8），`timeZone` 可选且缺省 `Asia/Shanghai`，窗口内三个价格整体替换基础价格。判定使用**每条台账记录自己的 `ts`**，因此历史 replay、实时记录、校准费用和插件估算使用同一规则。旧配置没有 `offPeak` 时保持固定价。
- `model` 必须非空且唯一；价格必须是**非负有限数字**（允许 0，但不要用 0 冒充真实价格）。
- **模板 `keys.example.json` 故意使用空数组 `[]`，不内置任何编造的价格。** 使用前请按上游/供应商的计费口径自行填写真实价格。
- 价格缺失时：tokens 与用量仍会记录，但 dashboard 的 `totalCostCny`/`calibrationCostCny` 返回 `null`（插件会拒绝给出不可靠余额）。
- 计价使用的 model 优先取**上游响应里的 model**，响应没有 model 时才回退到请求 model；这样上游做模型别名/路由映射时不会按请求别名错价。
- `tiers` 可选，用于**按单次请求的输入 Token 数分档计价**（契约 `docs/contracts/model-pricing-tiers.md`，仅源码仓库提供）：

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

  规则：`tiers` 为 1–8 个元素，每档只允许 `maxPromptTokens` + 三个价格字段，`maxPromptTokens` 必须是正安全整数且严格递增；取**第一个**满足 `promptTokens <= maxPromptTokens` 的档位，`promptTokens` 用**全量输入（含缓存命中）**判断，`completionTokens` 不参与；命中档位的三价适用于**整条记录**（不做累进），都不满足时用基础三价（因此基础价 = 最高档，如 plus 的 4.8/19.2/0.96 即 `256k<输入<=1m` 档）。**`tiers` 与 `offPeak` 互斥**：同一模型条目同时出现两者是启动期 `ConfigError`。dashboard 的 `modelPrices[]` 会原样回显 `tiers`。
- **部署不变量（分档计价）**：网关没有运行时改价端点、没有配置热加载，`tiers` 生效只能「改 `keys.json` + 重启」，且顺序必须是**先让支持 `tiers` 的代码生效（重启）→ 再写 `tiers` → 再重启**。旧代码读到 `tiers` 会按未知字段拒绝启动（严格白名单），在 DSH 生命周期宿主下会陷入 30s 循环重试。另外，运行中的网关做账号管理写操作（含上游 402 自动归档）时会用**内存配置快照**整份覆盖 `keys.json`：从写入 `tiers` 到重启完成之间不要做任何账号管理写操作，否则 `tiers` 会被静默丢弃。
- 价格变更（含改 `tiers`）会重估历史费用，属于已知估算限制；改价后请重新校准插件余额。
- 缓存命中 tokens 仍包含在 input tokens 中，但计价时会拆出：`普通输入 = input - cache`，`费用 = 普通输入 × 普通输入价 + cache × 缓存命中价 + output × 输出价`。cache 只采用上游 usage 明确返回的数量，不能自行猜测；token 总量不会重复加入 cache。
- 忙/闲时价格与输入分档计价均已实现；具体数值、时段、档位边界和实际响应模型别名见 [docs/pricing.md](docs/pricing.md)。以后价格变化时应同步更新本地 `keys.json` 与该文档。

## 4. 校准口径与余额

插件把校准记录只存在浏览器 `localStorage` 中，并在请求 `GET /api/admin/dashboard` 时附加重复查询参数：

```text
/api/admin/dashboard?calibration=account-a%2C2026-11-19T08%3A00%3A00.000Z
```

- 参数值是 `<account-id>,<ISO timestamp>`（逗号会被 URL 编码成 `%2C`，网关用标准 URLSearchParams 解码）。
- 网关按当前 `modelPrices`、缓存折价和每条台账记录时间戳对应的忙/闲时价格，计算账号累计费用：响应中始终返回账号级 `totalCostCny`，带校准时另返回截至该时间（含该时刻）的 `calibrationCostCny`。
- 空 usage 账号的累计费用与校准费用恒为 0。
- 当前费用与校准费用使用同一精度规则（向下取整到 6 位小数），避免浮点误差使锚点略大于当前费用。
- **插件优先使用网关返回的 `totalCostCny`/`calibrationCostCny`**：忙/闲时费用无法从聚合 tokens 反推，因此插件只在旧网关不返回这些字段时才回退到用 `modelPrices` + 聚合 tokens 按固定价自行计算。
- 插件页面上的 **¥300 初始学生券是插件侧的假设值，不是网关提供的真实余额**；右键账号卡片选择“校准余额”后，直接在原估算数字位置输入平台余额，按 Enter、点击其他地方或执行其他操作时保存，保存当下自动作为校准时间，无需填写或查看时间。插件用“校准余额 − (当前累计 − 校准时累计)”估算，校准信息可覆盖该假设。校准保存/清除及其它管理操作的结果由插件页面内的轻量 toast 提示（完整显示约 2 秒后淡出，不阻塞操作，不写入或回显 key），刷新不会提前清除该提示。
- **校准余额允许负数**：插件侧只要求是有限数值且 `−1,000,000 ≤ balance ≤ 1,000,000`（平台余额已经欠费时直接输入负数即可），负数校准得到的估算余额同样会是负数并照常显示。网关完全不接触这个数值，`?calibration=<id>:<iso>` 参数语义与 `INVALID_CALIBRATION` 错误码不变；`calibrationCostCny` 是网关计算的费用，仍是非负值。
- 余额始终是**粗略估算**：价格变化、网关外直接使用 key 的流量、缓存 tokens 的上游识别差异、平台实际计费规则都会造成偏差。历史台账回归显示，忙/闲时修复后仍可能剩余约 1% 的估算偏差，尚无平台逐请求账单可进一步定位。
- **本网关的台账只统计经过本网关的流量。** 在其他机器、脚本或直接对上游使用同一把 key 的消耗，网关看不到，也不会体现在 tokens 与估算余额里。

## 5. Usage 台账（usage.jsonl）

- 每行对应一次**非健康检查**的上游 HTTP 响应（包括最终被判定为可重试而丢弃的 401/403/429/5xx 响应）。网络错误没有 HTTP 响应时不写台账，只写运行日志。
- 客户端在响应过程中断开时：若上游响应头已到达，会记录一条 `outcome: "aborted"` 的记录；**取消前已解析出的最后非 null usage 会被保留并写入 tokens**（没有解析到 usage 时 tokens 为 0）。但不会算作 key 失败、不冷却、不重试。
- 字段：`ts`、`requestId`、`attempt`、`keyId`、`key`（账号名，不是 secret）、`keySuffix`、`model`、`status`、`promptTokens`、`completionTokens`、`cacheTokens`、`totalTokens`、`latencyMs`、`outcome`。
- 非流式 JSON 与 SSE 的 usage 都只记录**最后一个非 null usage**；SSE 的原始字节照常透传，不因解析而修改。上游干净关流时，即使最后一个事件后面只有单个 `\n` 或 `\r\n`、没有额外空行，末尾 data 事件也必须被解析。
- 记录/计价使用的 `model` 优先取上游响应 model，缺失时回退请求 model（避免别名映射错价）。
- `today` 按 **Asia/Shanghai** 自然日、以记录 `ts` 归属；`total` 为全部历史。
- 追加写串行排队；SIGINT/SIGTERM 优雅退出时会 flush。
- 启动时重放有效台账，恢复按账号/模型的 today/total 与校准费用时间线；并按每条记录自己的 `ts` 恢复每个账号最新的 `lastUsedAt`，供 `/admin/status` 展示。dashboard 的“使用中/优先”是纯队列位置，不再依赖该历史（排序也不会伪造使用记录）。损坏行只记安全警告（不输出行内容）。

### 年度 Tokens 热力图

- dashboard 顶层返回 `usageHeatmap: { timeZone, startDate, endDate, gridEndDate, costSupported, modelBreakdownSupported, days[] }`。网关直接复用现有每个账号的 `daily` 聚合，不重读台账、不新增存储；`days[]` 仅包含年度窗口内有记录的 `{ date, accountId, tokens, requests, costCny, unpricedRequests, models[] }`，按日期和账号 id 排序，归档账号历史保留，零 tokens 的请求记录也保留。`unpricedRequests` 覆盖「无配置价格」以及「只有 total_tokens、缺少 prompt/completion 拆分而无法可靠计价」两类记录（两者都不伪造完整 ¥0.00，Tokens 仍保留）。`costSupported` 恒为 `true`，表示每行带消费金额；`modelBreakdownSupported` 恒为 `true`，`models[]` 为该日按已知消费金额排序的 top-12 实际计费模型 `{ model, costCny, unpricedRequests, tokens }`（只给消费金额与总 Tokens，cache 已含在总量内、不重复相加），与消费柱状图共用同一份累加器，不二次计价；`costCny`/`unpricedRequests` 来自 `recordUsage` 用**同一次** `computeCostCny` 结果累加的日均值（与校准时间线、消费柱状图同源），不重新计价、不新增价格系数，也不改余额/校准时间线。
- 网格固定为 **53 周 × 7 天（371 格）**，周日起始；`endDate` 是当前 Asia/Shanghai 自然日，`startDate` 是其所在周周日向前 52 周，`gridEndDate` 是所在周周六。未来格只维持形状，不计入用量或色阶。完整字段与兼容规则见 `docs/contracts/usage-heatmap.md`（仅源码仓库提供）。
- 插件在汇总卡与账号队列之间显示“年度用量”：默认全部账号合计，可通过 DSH 药丸按钮与自定义圆润 listbox 弹层切换任一动态/归档账号；不再使用会产生系统白底的原生 `select/option`，弹层带选中标记、完整键盘操作和 viewport 边缘防溢出。53 列格子按卡片宽度等分并设置最小尺寸，宽屏明显放大，窄屏仅在卡片内部横向滚动；月份、星期与图例共用网格起点和间距。颜色表示每日 tokens 相对当前所选范围最大日的四个分档。鼠标悬浮时在指针旁显示并跟随当日详情，按“消费金额 → Tokens → API 请求次数”排序、日期作为标题：网关支持日消费金额时首行为当日消费金额，完整计价显示金额，含未定价记录时金额带尾随 `+` 并紧附“含未知价格”，真实零消费显示 `¥0.00`；旧网关缺消费金额字段时省略该行而不伪造且其余字段顺序不变，未来日期只显示未来提示。网关声明按模型能力时，日合计之后追加紧凑模型区，直接复用消费金额柱状图的分区与明细样式：一行「模型消费金额」区头（上边 0.5px 分隔线，无右侧 tokens 列标签），随后每个模型两行——第一行模型名（单行省略，名称前带与消费图一致的模型色块）与消费金额，第二行是消费图同款 11px/16px `Tokens n` 明细行（左缩进 13px）；最后是中性「其他」行（同样的两行形状，当日金额/Tokens 减去已列模型，包含超过 12 个模型、模型名不可读等余量）。未计价模型显示 `¥0.00+`，超过 12 个模型按消费金额取前 12，键盘 `aria-label` 与可见内容完全同序（区头后每个模型依次是名称、金额、Tokens 与单位）。模型浮层更宽（≤256px），高度按实际行种类累加并限制在 `min(400px, 100vh-16px)`：基准 17px、普通行 18px、Tokens 明细行 16px、区头 18px + 8.5px（4px 上外边距 + 0.5px 分隔线 + 4px 内边距）。4 行日合计 + 8 行模型是 387.5px，仍是自然高度；9 行模型起（421.5px）以及满量 12 模型 + 其他（557.5px）都会超过上限而进入内部滚动；可滚动浮层打开后**全局冻结**：固定位置不再跟随指针（否则指针永远追不上），且跨相邻格的进入/移动都不重锚、不替换日期与内容，指针可先横穿格子再移入浮层滚动；关闭（离开网格/移出浮层/页面滚动/resize/刷新）后解除，再进入另一天正常打开。非滚动小浮层不冻结，仍按格切换并跟随指针。只有自然高度超过上限（模型行较多或视口过矮）时才出现内部滚动，格子仍为 53×7、年度卡片高度不变。屏幕边缘自动换向且滚动/缩放后清除；键盘聚焦也能查看同一详情。切换账号只进行本地计算，不新增请求或轮询。旧网关缺少该字段时仅热力图区域提示不可用，不影响账号管理和余额估算。

### 顶部汇总卡与消费金额柱状图

- 顶部信息区为**两张全局大卡**：左卡“总估算余额”（大号金额＋“估算”标签，次要行“当前可用账号 x / y”），右卡“累计消费金额”（大号金额，次要行“累计 tokens”）。余额口径沿用既有估算（校准余额 − 校准后费用，缺价格/缺校准时为 `—`）；右卡消费与 tokens 覆盖**含归档历史的全部账号**，任一账号价格未知时消费显示 `—` 并提示不可完整估算。没有充值按钮、余额预警或重复余额卡。两卡不受消费图表账号筛选影响。宽屏左右排列、窄屏（≤640px）上下排列。
- 两卡下方、年度热力图上方依次是一条 **1px 细分隔线**、**独立筛选行**、**三张所选范围摘要卡**与“消费金额”面板：筛选行两端分布，范围切换 **今日 / 近7天 / 近30天** segmented 按钮组固定在行首，只显示“全部账号⌄/账号名”的账号按钮推到行尾；其下三张独立卡片为 **消费金额（大号金额＋CNY）/ API 请求次数（大号次数＋次）/ Tokens（大号数量）**，只合计当前所选范围＋本面板账号筛选，随范围与账号切换联动；“消费金额”图表卡头部保留标题，并在右上角新增 **「按模型」toggle**（原生按钮、`aria-pressed`）：关闭为单色总消费柱，开启为每时段按实际计费模型堆叠的柱；范围/账号控件与摘要仍只在筛选行/三卡，不在卡片内重复。范围边界与筛选口径不变（今日按小时、7/30 按自然日，全部 Asia/Shanghai 边界）。独立账号筛选（全部账号/单个动态或归档账号）使用与热力图同风格的自定义 listbox，只影响本面板。窄屏筛选行自动换行，三卡沿用既有响应式堆叠。
- 图表卡头「按模型」左侧新增 **「消费金额 | Tokens」segmented 度量开关**（`role=group` + 两个原生按钮 + `aria-pressed`，默认“消费金额”）：切换后柱高与按模型堆叠段比例改按 Tokens 用量计算，y 轴在 Tokens 模式使用 `K/M/B` 紧凑量级且不带 `¥`，卡片标题与图 `aria-label` 同步为“Tokens 用量 / Token usage”；三张摘要卡、两张大卡、tooltip 行序、范围与账号筛选都不变，切换只重绘比例（不新增请求）。Tokens 比例直接用桶 `tokens`（单色不需要任何额外能力）；「按模型 + Tokens」额外要求 `modelTokenBreakdownSupported === true`，缺失时禁用「按模型」并显示“当前网关未提供各模型 Token 明细，按模型堆叠仅在金额度量下可用”，降级为单色 Tokens 柱且不改写已存偏好。该度量是第 5 项视图偏好 `spendingMetric`（`cost`/`tokens`，默认 `cost`）。
- dashboard 顶层新增 `usageSpending: { timeZone, endDate, currentHour, startDate, modelBreakdownSupported, modelTokenBreakdownSupported, futureTruncated, days[], hours[] }`：`days[]` 为近 30 个自然日（含今日）每账号每日 `{ date, accountId, tokens, requests, costCny, unpricedRequests, models[], modelOverflow }`，`hours[]` 为今日已过去小时（`hour <= currentHour`）的同结构桶。网关在既有 `recordUsage` 内复用**同一次** `computeCostCny` 结果累加日/小时桶与有界模型消费金额（忙闲时、缓存折价、未知 alias 语义与校准时间线完全一致），不重读台账、不新增存储；每个桶按已知消费金额维护最多 12 个模型（消费金额高者优先，低者落 overflow），`models[]` 每项为 `{ model, costCny, unpricedRequests, tokens }`（`tokens` 为总 Tokens，来自同一批记录的归一化用量；cache 已含在记录总量内、不重复相加；不再提供输入/输出/缓存分解），超出/无可用模型名的记录聚合到 `modelOverflow`，金额、未计价数与记录数不丢，其 Token 由客户端用桶总量减前 5 模型得到；`daily[*]` 的模型子表保留窗口与年度热力图网格同寿命（`USAGE_MODEL_DETAIL_DAYS = 372` 天历史 + 7 天未来），热力图每日详情因此与消费图共用同一份模型明细；小时桶保留最近昨日 + 今日 + 未来 7 天，未来日期进入今日/昨日后小时与模型完整，超过 7 天的未来记录以顶层 `futureTruncated: true` 显式标记，不静默当作完整或真实零。今日日桶由可见小时桶重新聚合，与小时/模型严格对账；今日未来小时不计入。完整契约见 `docs/contracts/usage-spending-chart.md`（仅源码仓库提供）。
- 悬浮/聚焦柱子显示时间段、消费金额、Tokens、请求次数（含未定价记录的桶金额带尾随 `+`）；按模型开启后，下方追加各 top 模型消费金额 + 总 Tokens（不再有输入/输出/缓存明细）、未计价状态与“其他”包含的具体模型明细（各模型同样带总 Tokens），颜色来自 DSH token/`color-mix` 的有限色板，按整包模型名确定性分配并在范围/账号切换时保持稳定（模型名不区分大小写：以 `qwen4` 开头固定紫色 `#a855f7`，以 `kimi` 开头固定中灰 `#6b7280`；其余模型颜色不因该覆盖改变）；图外不显示内联图例（单色/按模型切换前后卡片高度一致），模型名与颜色只在悬浮/聚焦详情中成对呈现，前 5 模型单独分段、其余合并中性色“其他”，堆叠总高与单色柱/y 轴一致；超过未来保留窗口时卡头显示“部分未来时间记录超出小时保留窗口”提示。tooltip 限宽限高、视口夹紧、病态长列表内部滚动；鼠标、键盘与 `aria-label` 主信息顺序一致。范围合计含未知价格时**仅以“含未知价格”标签标记**（金额不重复带 `+`）。三卡始终合计全部模型，不随堆叠开关变化。未来小时只提示“未来时间，暂无数据”。图表为单一 roving tab stop，Left/Right/Home/End 可达；范围切换为 `role=group` + `aria-pressed` 的原生 toggle 按钮（Tab/Enter/Space），账号弹层完整键盘操作；弹层/tooltip/右键菜单互斥，滚动/缩放/刷新/卸载清理。旧网关缺 `usageSpending` 时仅面板内提示“当前网关不支持消费金额图表”；中间版本缺模型明细时单色图表照常可用，“按模型”禁用并说明原因；有模型金额但缺模型 Token 能力时不显示伪造 0，只提示“当前网关未提供各模型 Token 明细”；空台账显示真实零合计与零高柱，不伪造数据。

### 视图偏好长期记忆（消费图范围/按模型/柱状图度量/两个账号筛选）

- 五项纯展示偏好在**重开面板、刷新页面、完整重启 DSH** 后恢复：消费图范围（今日/近7天/近30天）、是否按模型堆叠、消费柱状图度量（消费金额/Tokens）、消费图账号筛选、热力图账号筛选。两个账号筛选**互相独立**（各自恢复、互不串联）；账号排序仍由服务端 `PUT /api/admin/accounts/order` 持久化，本功能不重复实现。
- **存储位置**：网关配置文件同目录的独立非敏感文件 `view-preferences.json`（独立非敏感文件，不写 `keys.json`）。之所以不放浏览器：DSH 桌面壳以 `--port 0` 启动 Web GUI，**每次重启端口都不同**，而 `localStorage` 按 scheme+host+**port** 隔离，重启后属于新 Origin，旧值不可见；`document.cookie` 虽忽略端口但会被同机任意 `127.0.0.1` 服务读到且受浏览器清理策略影响；DSH 的 `dsh-settings`/`dsh-storage` 均为 Host-only，自建插件的客户端半侧没有写入通道。网关端口固定（`127.0.0.1:8788`），文件在磁盘上，因此与端口、进程、浏览器存储都无关。
- **文档**：`{ "version": 1, "view": { "spendingRange": "today|7d|30d", "spendingByModel": bool, "spendingAccountId": null|账号slug, "heatmapAccountId": null|账号slug, "spendingMetric": "cost|tokens" } }`；`null` 表示全部账号。严格校验版本、五个白名单字段与取值（账号 slug 同账号 id 规则，≤128；metric 必须恰好 `cost`/`tokens`），多余字段/`__proto__`/非法枚举一律拒绝；唯一放宽是 `spendingMetric` **可缺省**：读到旧的四字段文档视为 `cost` 并照常返回其余四项、不改写磁盘，写接口收到四字段 body 同样补 `cost` 后存盘（回显恒定五字段）。读到的文档损坏、版本不符或其它字段越界时回退默认值，**不改写文件、不影响页面**。完整契约见 `docs/contracts/view-preferences.md`（仅源码仓库提供）。
- **读取**：`GET /api/admin/dashboard` 增加可选增量字段 `viewPreferences`（同文档形状，与快照同一次响应），插件因此在**第一帧就带上已保存的选择**，不会先画默认再闪回；旧网关没有该字段时插件保持默认且**完全不写**。另有 `GET /api/admin/view-preferences` 便于人工核对。
- **写入**：`PUT /api/admin/view-preferences`，JSON、必须带 `X-KeyPool-Admin: 1`、body 上限 4 KiB；同目录临时文件 + 原子 rename 覆盖（Windows `EPERM/EACCES/EBUSY` 短暂重试），写入串行排队；校验失败 400 `INVALID_VIEW_PREFERENCES`，写盘失败 500 `VIEW_PREFERENCES_WRITE_FAILED`。日志不记录偏好内容。Origin 边界与账号管理同一套窄例外：回环 Origin（含 DSH 随机端口）与 DSH 桌面来源 `dsh-app://app` 都可访问**本路由的 GET/PUT/OPTIONS**，其它桌面路由仍 403。
- **客户端规则**：只在用户真正修改时保存（恢复、刷新、重连都不写；与已存值相同的选择不重复写；连续修改串行提交，最后一次生效）；恢复只在首个成功快照上做一次，**在飞行中的旧快照不会覆盖用户刚做的选择**；保存的账号被删除时仅该图表回退“全部账号”（归档但仍存在的账号沿用现有可选语义照常恢复）；`spendingByModel` 的“已存偏好”与渲染状态分开保存，缺模型明细时只把渲染降级为单色并禁用开关，之后改范围/账号仍写回原来的 `true`，能力恢复后重新显示堆叠；`spendingMetric` 与 `spendingByModel` 独立降级：缺逐模型 Token 能力时 `tokens`+按模型两项存储值都保持不变，渲染降级为单色 Tokens 柱并禁用开关；写侧能力协商——只在网关回显确实含 `spendingMetric` 键时才把该字段写回，旧网关（四字段回显）下度量仅本页面会话有效、其余四项照常保存且不报错；每次写有 5 秒超时并 `abort`，网关挂起不会永久卡住串行队列；写失败对页面零影响，每个面板最多一次轻量提示，不刷屏。

## 6. 代理行为与重试状态机

- 仅转发非 admin 路由：method、原始 path、query、body 原样转发；请求体在第一次尝试前完整缓冲，重试时复用同一份字节；超过 `requestBodyLimitBytes` 返回 413 JSON。
- 请求头：替换 `Host` 与 `Authorization: Bearer <key>`；删除 RFC 7230 逐跳头以及被 `Connection` 点名的头；强制 `Accept-Encoding: identity`；按实际 body 重算 `Content-Length`。
- 响应头：保留合法端到端头；未改 body 时保留上游 `Content-Length`；无 body/生成 body 时按实际长度处理。
- 单客户端请求最多尝试 `maxAttempts` 把**不同** key，所有错误共享这一个预算。
- 选择策略：按 `keys` 数组的持久优先级，选择第一个当前可用的账号（非归档、运行时启用、不在冷却、本次请求未尝试过）；并发不会跳过后一个候选，也不再按 `inFlight`/最近使用时间分散。dashboard 的 `active` / `preferred` 同样是纯队列位置：当前可选账号第 1 个显示“使用中”，第 2 个显示“优先”（规则见第 2 节），排序后立即反映，无需真实请求。账号失败/冷却/停用/归档后，两个标志自动落到剩余可选队列的前两名。
- 状态机：

  | 上游结果 | 冷却 | 鉴权计数 | 行为 |
  | --- | --- | --- | --- |
  | 401 | 是 | +1 | 换号重试；连续 3 次后该 key 运行时 disabled |
  | 402 | 否 | 不计数 | **立即归档**（reason `exhausted`）并持久化，换下一个账号；不等 3 次鉴权失败 |
  | 403 | 是 | 不改 | 换号重试 |
  | 429 | 是 | 不改 | 换号重试 |
  | 5xx / 连接失败 / 超时 | 否 | 不改 | 在总预算内换号重试 |
  | 其他 3xx / 4xx | 否 | 不改 | 原样返回，不换号 |

- 冷却从 `cooldownBaseMs`（默认 60s）开始，每次失败翻倍，封顶 `cooldownMaxMs`（默认 600s）；配置可缩短以便测试。完整成功（2xx 且响应体读完）清零退避与鉴权连续失败计数。
- 重试边界是**向客户端提交响应头或 body 之前**：可重试响应不会提前转发头；SSE 在第一个 body chunk 到达时才提交；提交后上游错误直接销毁客户端响应，不再换号。
- SSE 边读边写并处理 backpressure；客户端断开立即 abort 上游、释放 inFlight，**不记 key 失败、不冷却、不重试**；断开前已解析的 usage 会以 `aborted` 记录保留（见第 5 节）。
- 区分连接超时、响应头超时、空闲超时；**不存在总时长上限**，长时间 SSE 只要持续有数据就不会被截断。
- 错误语义：无可用 key → 503 OpenAI 风格 JSON；最后网络失败 → 502；最后超时 → 504；最后 HTTP 错误 → 原样返回。

## 7. 健康检查

- 按 `healthCheckIntervalMs` 异步执行，`0` 禁用。
- 防重入：上一轮未结束时跳过本轮。
- 只探测配置/运行时均启用且未归档的 key；**冷却中的 key 也探测**，disabled / 归档的不探测。
- 探测请求固定为 `POST /compatible-mode/v1/chat/completions`：

  ```json
  { "model": "deepseek-v4.1-flash-1017", "messages": [{ "role": "user", "content": "ping" }], "thinking": { "type": "disabled" }, "max_tokens": 1, "stream": false }
  ```

  30 秒超时；探测不计业务 `inFlight`、不写 usage。
- 探测结果按契约的状态机处理：
  - **2xx**：清除冷却、退避和鉴权连续失败，恢复 healthy/available。
  - **402**：立即归档（reason `exhausted`）并持久化；此后不再探测该账号。
  - **401**：增加鉴权连续失败并冷却；连续 3 次后 disabled。
  - **403 / 429**：冷却，不增加鉴权连续失败。
  - **5xx / 网络失败 / 30 秒超时**：冷却并增加退避级别，但**不增加业务 `fails`、不写 usage**。
  - **其他 4xx**：只记日志，不改变 key 状态。
- 因服务 shutdown 主动中止的探测**不改变** key 状态。
- 健康探测失败会冷却 key，因此即使业务请求的 5xx/网络失败不立即冷却，`available` 仍只是当前乐观状态。

## 8. 管理接口与本机浏览器安全

所有接口只监听回环地址，且都不返回完整 key。

```sh
# 进程状态：每个账号的 state / inFlight / fails / 冷却 / today / total
curl http://127.0.0.1:8788/admin/status

# 运行时禁用 / 启用（:name 是 URL 编码后的账号名；只改内存，不写配置）
curl -X POST -H "X-KeyPool-Admin: 1" "http://127.0.0.1:8788/admin/keys/%E6%B5%8B%E8%AF%95%E8%B4%A6%E5%8F%B7/disable"
curl -X POST -H "X-KeyPool-Admin: 1" "http://127.0.0.1:8788/admin/keys/%E6%B5%8B%E8%AF%95%E8%B4%A6%E5%8F%B7/enable"

# 持久账号管理（插件使用；写操作必须带 X-KeyPool-Admin: 1，JSON body，成功后才返回 ok:true）
curl -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{\"name\":\"新账号\",\"key\":\"sk-...\"}" http://127.0.0.1:8788/api/admin/accounts
curl -X PATCH -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{\"enabled\":false}" http://127.0.0.1:8788/api/admin/accounts/account-a
curl -X PATCH -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{\"name\":\"新名字\"}" http://127.0.0.1:8788/api/admin/accounts/account-a
curl -X PATCH -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{\"key\":\"sk-...\"}" http://127.0.0.1:8788/api/admin/accounts/account-a
curl -X DELETE -H "X-KeyPool-Admin: 1" http://127.0.0.1:8788/api/admin/accounts/account-a
curl -X PUT -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{\"ids\":[\"account-b\",\"account-a\",\"account-c\"]}" http://127.0.0.1:8788/api/admin/accounts/order
curl -X POST -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{}" http://127.0.0.1:8788/api/admin/accounts/account-a/restore
curl -X POST -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" -d "{}" http://127.0.0.1:8788/api/admin/accounts/account-a/archive

# 仪表盘（插件使用；可带 calibration 参数）
curl "http://127.0.0.1:8788/api/admin/dashboard?calibration=account-a%2C2026-11-19T08%3A00%3A00.000Z"

# 视图偏好（白名单视图状态；写必须带管理头，body 上限 4 KiB）
curl http://127.0.0.1:8788/api/admin/view-preferences
curl -X PUT -H "X-KeyPool-Admin: 1" -H "Content-Type: application/json" \
  -d "{\"version\":1,\"view\":{\"spendingRange\":\"7d\",\"spendingByModel\":false,\"spendingAccountId\":null,\"heatmapAccountId\":\"account-a\",\"spendingMetric\":\"tokens\"}}" \
  http://127.0.0.1:8788/api/admin/view-preferences
```

- `GET /admin/status`：`version`、`uptimeSec`、`keys[]`（`id`、`name`、`keySuffix`、`state`、`enabled`、`inFlight`、`fails`、`consecutiveAuthFailures`、`backoffLevel`、`cooldownUntil`、`lastUsedAt`、`today`、`total`），顺序为可用队列顺序再接已归档分区顺序；`state` 仍只用 `healthy`/`cooldown`/`disabled`。
- `POST /admin/keys/:name/enable|disable`（旧接口，保留兼容）：未知账号 404、错误 method 405、缺少/错误 `X-KeyPool-Admin: 1` 403；disable 不中止在飞请求；enable 清除运行时禁用、冷却、退避和鉴权连续失败，并可在内存中覆盖配置的 `enabled: false`（**不写回配置**，重启恢复配置值）。归档账号不能通过旧 enable 复活（409 `ARCHIVED_ACCOUNT`），必须走恢复接口。
- **新增账号** `POST /api/admin/accounts`：body 仅 `{ "name", "key" }`；name 去空格后 1–80、不能含控制字符且全局唯一，key 去空格后 1–4096、不能含控制字符且不与现有 key 重复。成功 201 返回 `{ ok, account: { id, name, keySuffix, enabled: true, active, archived: false, archiveReason: null, archivedAt: null } }`，id 由服务端生成并追加到队尾。重名 409 `DUPLICATE_ACCOUNT_NAME`、重复 key 409 `DUPLICATE_ACCOUNT_KEY`、非法输入 400 `INVALID_ACCOUNT`。
- **持久启停与账号编辑** `PATCH /api/admin/accounts/:id`：body 最多含 `enabled`、`name`、`key` 三个字段，**至少一个**，出现未知字段或类型错误 400 `INVALID_ACCOUNT`。`enabled` 写回配置并立即影响选号，不中止在飞请求；`enabled=false` 会把该账号移出可用队列并追加到已归档分区末尾（`archived` 保持 false、归档字段保持 null），enable 对「仅禁用」账号等价于**启用并回到可用队列队尾**，同时清除运行时禁用/冷却/退避/鉴权计数；对归档账号 enable 返回 409 `ARCHIVED_ACCOUNT`（必须走恢复接口），disable 归档账号幂等成功且不改归档位置、不重写配置。只改 `name`/`key` 时分区与顺序均不变。写盘失败回滚分区与 `enabled`。`name`/`key` 的校验与唯一性规则同新增接口，唯一性只与**其他**账号比较（重发自身名称或 key 是合法无操作）；只传其一时另一项保持不变，同时传则同一事务生效。更换 key 后 `keySuffix` 按新 key 重算并持久化，该账号的冷却/退避/连续鉴权失败/运行时禁用全部清零（等价“新 key 未验证”，之后交给既有健康探测语义），`lastUsedAt`、历史台账、累计用量与校准时间线不变。成功 200 `{ ok, account }`，响应与日志只出现 `id` 与 `keySuffix`，**绝不回显完整 key**；写盘失败 500 `CONFIG_WRITE_FAILED` 并回滚（名称、key、suffix 与运行时状态）。未知 id 404 `UNKNOWN_ACCOUNT`。
- **删除账号** `DELETE /api/admin/accounts/:id`：body 可省略或空对象（非空对象 400 `INVALID_REQUEST`）。从 `keys.json` 永久移除该账号，活动与归档账号一视同仁；后续请求自然顺延到剩余第一个可选项，`active`/`preferred` 按剩余可选队列重算，池内无可用账号时沿用既有 503 `NO_AVAILABLE_KEY`。`usage.jsonl` 不改写，删除账号的历史用量继续计入热力图/消费柱状图，并作为 `retiredAccounts` 参与顶部累计两卡，但不再出现在账号队列、归档页、`/admin/status` 或图表账号选择器。成功 200 `{ ok, account: { id, name, keySuffix } }`；未知 id 404（重复删除第二次必然 404）；写盘失败 500 `CONFIG_WRITE_FAILED` 并把账号、分区与队列位置完整回滚。删除是破坏性操作，插件必须两步确认。
- **拖动排序** `PUT /api/admin/accounts/order`：`{ "ids": [...] }` 必须恰好包含当前**可用队列**（`enabled && !archived`）每个 id 一次（零个可用账号时为 `[]`）；不得包含已归档分区成员、未知或重复 id。写入只改可用队列相对顺序，已归档分区（禁用 + 余额用尽共用一个顺序）相对顺序原样保留。不满足完整排列 400 `INVALID_ORDER`。
- **已归档排序** `PUT /api/admin/accounts/archived-order`：`{ "ids": [...] }` 必须恰好包含当前**已归档分区**（`!enabled || archived`）每个 id 一次（零个已归档账号时为 `[]`）；写入只改该分区相对顺序，可用队列原样保留。两个端点互不破坏，排序不影响选号与 `/admin/status`。
- **恢复归档账号** `POST /api/admin/accounts/:id/restore`：只接受空 JSON 对象；恢复为启用、非归档并追加到可用队列队尾，同时清除冷却/退避/鉴权计数。未归档账号幂等成功且不会移到队首；未知 id 404。
- **手动标记余额用尽** `POST /api/admin/accounts/:id/archive`：只接受空 JSON 对象，用于平台已显示余额用尽但上游尚未返回 402 的账号，由用户明确确认。未归档账号立即移出活动队列并按自动 402 的同一套运行时语义归档（`archiveReason: "exhausted"`、`archivedAt` 为操作时间、不中止在飞请求）；已归档账号幂等成功且不改变归档时间。与自动归档不同，本接口**必须等待持久化**：写盘成功才返回 200 `{ ok, account }`，失败返回 500 `CONFIG_WRITE_FAILED` 并把内存（含优先级位置）安全回滚。未知 id 404。
- 所有账号管理写操作（含自动 402 归档）**先改内存、再用同目录临时文件 + 原子替换写回 `KEYPOOL_CONFIG`**，写入串行排队；写入后重新收紧配置文件 ACL。手动接口（含手动归档）只有持久化成功才返回 `ok:true`，失败返回 500 `CONFIG_WRITE_FAILED` 并回滚内存；自动 402 归档即使写盘失败也保持归档（不再选号），只记录安全错误，关机前 flush 待写队列。
- `GET /api/admin/dashboard`：返回 `asOf`、`modelPrices`（含可选 `offPeak` 时段价格）、`accounts[]`。账号顺序为**可用队列顺序再接已归档分区顺序**（禁用与余额用尽共用一个由 `archived-order` 持久化的相对顺序）；每项含 `id`、`name`、`keySuffix`、`enabled`、`active`、`preferred`、`archived`、`archiveReason`、`archivedAt`、`status`、`concurrency`、`totalCostCny`、可选 `calibrationCostCny`、`usage[]`。`status` 仍仅 `available` / `cooldown` / `disabled`（禁用与归档账号为 `disabled`），插件用 `archived` 区分“余额用尽”、用 `!enabled && !archived` 区分“禁用”。`active` 为当前可选队列第 1 个账号，`preferred` 为第 2 个；仅 1 个可选账号时只有 `active`，无可选账号时两者均 false，归档账号均 false，两者互斥且各自最多一个为 true。`totalCostCny`/`calibrationCostCny` 按每条台账记录时间戳的忙/闲时价格与缓存折价计算，向下取整到 6 位小数；存在未定价 usage 时为 `null`。任意动态账号 id（包括归档账号）的合法 calibration 参数都会被计算；未知账号 id 的合法 calibration 参数会被忽略（避免过期 localStorage 让页面整体报错）；重复、格式错误或时间无效的 calibration 返回 400。
- dashboard 的顶层 `usageHeatmap` 提供近一年每日 tokens/请求记录聚合：固定 Asia/Shanghai 日界、53×7 网格和动态账号 id，不新增路由或错误码；新网关的 `costSupported: true` 与每行 `costCny`/`unpricedRequests` 复用记录级 `computeCostCny` 的日均值，旧网关可继续省略消费金额字段，插件只省略该行而不伪造 ¥0。其窗口、排序、零 tokens 记录及旧网关兼容规则见第 5 节和 `docs/contracts/usage-heatmap.md`（仅源码仓库提供）。
- dashboard 的顶层 `usageSpending` 提供近 30 自然日与今日已过去小时的消费金额/tokens/请求桶：`{ timeZone, endDate, currentHour, startDate, modelBreakdownSupported, modelTokenBreakdownSupported, futureTruncated, days[], hours[] }`，每桶含 `costCny`（未舍入浮点）、`unpricedRequests` 与有界 `models[]`/`modelOverflow`（实际计费模型、同一计价点、消费金额优先 top-12、未来保留 7 天）；保留模型行另带 `tokens`（总 Tokens，同一批记录、cache 已含于总量），`modelTokenBreakdownSupported` 缺省为旧/中间网关，不伪造 Token；今日日行由可见小时重聚，复用记录级计价与有界小时聚合，不新增路由或错误码；窗口、未来保留/截断、模型明细与旧网关兼容规则见第 5 节和 `docs/contracts/usage-spending-chart.md`（仅源码仓库提供）。
- dashboard 的顶层 `viewPreferences` 为可选的视图偏好文档 `{ "version": 1, "view": { "spendingRange", "spendingByModel", "spendingAccountId", "heatmapAccountId", "spendingMetric" } }`，与快照同一次响应返回，使插件第一帧即带上已保存的范围/按模型/度量/两个账号筛选；`spendingMetric` 是 `cost|tokens` 的柱状图度量，可缺省（旧的四字段文档读为 `cost`，回显恒定五字段）。文件缺失、损坏或版本不符时返回默认文档。配套 `GET /api/admin/view-preferences` 读取同一文档，`PUT /api/admin/view-preferences` 严格校验后原子写入配置文件同目录的 `view-preferences.json`（4 KiB 上限、必须带 `X-KeyPool-Admin: 1`、失败 500 `VIEW_PREFERENCES_WRITE_FAILED`、不写 `keys.json`、日志不含偏好内容）。字段、安全边界与回退矩阵见 `docs/contracts/view-preferences.md`（仅源码仓库提供）。
- dashboard 的顶层 `retiredAccounts`（可选增量）为已删除账号的累计历史：`[{ "id", "name", "totalCostCny", "totalTokens" }]`。它们**不在** `accounts[]`、`/admin/status`、队列、归档页或图表账号选择器中，只用于顶部“累计消费金额 / 累计 tokens”两卡与图表历史；`totalCostCny` 在存在未定价记录时为 `null`。`usageHeatmap.days[]`、`usageSpending.days[]/hours[]` 的 `accountId` 允许取 `accounts[].id` 或 `retiredAccounts[].id`。旧网关不返回该字段。
- 管理错误统一为 `{ "error": { "message", "type", "code" } }`，403 使用 `code: "FORBIDDEN"`，不回显 URL、Host、Origin、Authorization、key、请求体或配置内容。
- 账号管理路由的请求体上限为 **64 KiB**（超过返回 413），要求 JSON content-type，严格拒绝未知字段与错误类型；视图偏好路由的请求体上限为 **4 KiB**（同样要求 JSON 与严格字段白名单）。

### CORS 与桌面 Origin

- `GET /api/admin/dashboard` 与预检 `OPTIONS` 对回环来源（`http://127.0.0.1:<port>`、`http://localhost:<port>`、HTTPS 同主机名）回显 `Access-Control-Allow-Origin`，带 `Vary: Origin`，允许 `Accept, Content-Type`，预检 204。
- Electron 桌面壳的精确来源 `dsh-app://app` 本轮只做了**最窄扩展**：除只读 dashboard GET/OPTIONS 外，仅允许 `/api/admin/accounts`、`/api/admin/accounts/:id`（`PATCH` 编辑/启停与 `DELETE` 删除）、`/api/admin/accounts/order`、`/api/admin/accounts/archived-order`、`/api/admin/accounts/:id/restore`、`/api/admin/accounts/:id/archive` 所声明的写方法及其对应 OPTIONS 预检（视图偏好路由是另一条同样精确的例外，见下一条）。精确回显 Origin、`Vary: Origin`，允许 `Accept, Content-Type, X-KeyPool-Admin`，从不返回 `*`。预检只校验精确路由和方法、不修改状态、不要求自定义头值；实际写请求仍必须带 `X-KeyPool-Admin: 1`。
- 该桌面例外**不覆盖** `/admin/status`、旧 `/admin/keys/*`、代理路径或近似 Origin；其他非回环 Origin 一律 403。视图偏好路由（`/api/admin/view-preferences`）另有一条同样精确的桌面例外：`dsh-app://app` 只放行该**唯一路径**的 `GET`/`PUT`/`OPTIONS`（含预检，精确回显 Origin 与 `Vary: Origin`），写请求仍必须带 `X-KeyPool-Admin: 1`；该路径的其它方法（`POST`/`DELETE`/`PATCH`/`HEAD`）、近似路径、`/admin/status`、旧管理接口与代理路径仍 403。原因：Electron 渲染进程的真实页面来源是 `dsh-app://app`，否则桌面应用里偏好读写根本到不了处理器。

仅绑定 `127.0.0.1` 不足以防 DNS rebinding 和跨站简单请求，因此所有端点还有：

- **Host 校验**：请求带 Host 头时，只接受 `127.0.0.1`、`localhost`、`[::1]`（可带数字端口）这类精确回环 hostname；其他（例如 `127.0.0.1.evil.example`）返回 403，不转发代理请求、不执行管理操作。
- **Origin 校验**：除上述 dashboard 只读例外、账号管理路由例外与视图偏好路由例外（三者都只对精确 `dsh-app://app` 生效）之外，请求带 Origin 头时只接受回环 HTTP(S) Origin；非回环或 `null` Origin 返回 403。DSH 后端等普通非浏览器客户端通常不带 Origin，正常放行。
- **管理写操作 CSRF 防护**：旧 enable/disable 以及所有新账号管理写操作（新增、持久启停、排序、手动归档、恢复）都必须带 `X-KeyPool-Admin: 1`，缺失或错误返回 403；跨站简单请求无法设置该自定义头（新接口还要求非简单 JSON body）。

缺少 `X-KeyPool-Admin: 1` 时管理写操作返回 403；使用非回环 Host/Origin 时，管理请求和代理请求都会被 403 拒绝。403 响应不会回显这些值。

## 9. 接到 DSH 上

DSH 的 OpenAI 兼容 baseURL 必须指向（注意结尾路径）：

```text
http://127.0.0.1:8788/compatible-mode/v1
```

- API key 随便填一个**非空占位凭据**即可（例如 `local-placeholder`）：网关会用号池里的真实 key 覆盖 `Authorization`，DSH 侧的 key 不会发给上游。
- **DSH 重试叠加风险**：DSH 自身可能对失败请求重试，而网关又会在 `maxAttempts` 内换号重试。两次重试相乘会让上游收到更多次请求；超时/断流场景下上游可能已经计费，从而**重复计费**。建议把 DSH 的自动重试尽量调低（能关则关），把重试交给网关统一处理。
- 本网关只支持一个本地进程；多开进程/多端口会各自维护独立的 inFlight、冷却与台账。

## 10. Windows 文件权限（icacls）

`keys.json` 含真实 secret，务必限制读权限：

- 启动时在 Windows 上会 **best-effort** 执行 `icacls keys.json /inheritance:r /grant:r <当前用户>:F`，把配置文件 ACL 限制到当前 Windows 用户；执行失败（icacls 不可用、无权限等）会在日志里给出明确警告，但不会阻止启动。通过管理接口原子替换配置后也会重新执行一次同样的 ACL 收紧。
- **`fs.mode` 不是 Windows ACL**：本实现不会用 `chmod` 的 mode 位假装 Windows 权限已收紧（非 Windows 平台才会尝试 `chmod 600`）。
- 如需手动收紧：

  ```bat
  icacls keys.json /inheritance:r /grant:r "%USERNAME%:F"
  ```

- 同样建议把 `usage.jsonl`、`keypool.log` 留在受信任目录；它们不含完整 key，但包含账号名、key 后 4 位与 token 用量。

## 11. 优雅退出

- 收到 `SIGINT`（终端 Ctrl+C）或 `SIGTERM`（POSIX）后：停止接受新请求、停止健康检查；`server.close` + 关闭空闲连接；等待在飞请求最多 **10 秒**；超时中止剩余连接；flush usage/日志后以退出码 0 退出。
- 也注册了 `SIGBREAK`（Windows Ctrl+Break）。
- Windows 上从另一个进程 `TerminateProcess`（例如某些任务管理器/父进程 kill）无法被 Node 捕获，属于操作系统限制；请用控制台 Ctrl+C 或先让请求结束。
- 由 DSH 生命周期插件托管时，DSH 完整退出通过 `ctx.subprocess` 的 Windows Job 终止网关，属于 `TerminateProcess` 语义，**不走上面的 SIGTERM 优雅分支**；usage/日志是串行即时 append，重放会忽略尾部不完整行。手工 `node server.mjs` 仍按上面的信号路径退出。
- 第二次信号会立即退出。

## 12. 测试

测试全部使用 `node:test` 与可编程的本地 mock 上游，**不访问真实网络**；使用临时目录和临时端口，结束后清理。

```sh
node --check server.mjs     # 语法检查
node --test test.mjs        # 全部自动化测试

# DSH 生命周期宿主插件（不连接真实 8788，不启动真实网关/DSH）：
node --check scripts/dsh-gateway-lifecycle.mjs
# node --test scripts/test-gateway-lifecycle.mjs  # 测试文件仅源码仓库提供，发行包不含

# 迁移脚本的 Windows PowerShell 5.1 安全回归仅源码仓库提供（发行包不含迁移脚本）：
# powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-migrate-ps51.ps1
```

测试结果：`node --check server.mjs` 通过；`node --test test.mjs` **190 项**通过；生命周期插件测试 **24 项**通过（仅 fake ctx/subprocess/probe 与临时回环服务器，不触碰真实 8788、真实网关或 profile）；迁移脚本的 PowerShell 5.1 回归 **27 项**通过（迁移脚本仅源码仓库提供）。

覆盖范围包括：配置严格校验与非 0 退出、端口冲突、透明转发与请求体重放、Host/Authorization/逐跳头处理、非回环 Host/Origin 403、管理写操作 `X-KeyPool-Admin` CSRF、config-disabled 的运行时 enable/重启语义、401/403/429/5xx/网络/超时各业务分支、普通 4xx 不重试、顺序优先选号（含并发不跳过、纯队列位置 active/preferred：排序立即反转且无需真实请求、并发与 lastUsedAt 不影响标志、禁用/归档/冷却后取剩余可选队列前两名、仅 1 个可选账号只有 active、无可选账号两者全 false）、402 立即归档/持久化/重启不选号/健康探测归档、SSE usage/CRLF/跨 chunk/首块前断流/提交后断流/无空行尾事件、客户端 abort 与 abort-after-usage、冷却翻倍与封顶、3 次鉴权失败 disabled + enable 恢复、健康探测成功/401/402/403/429/5xx/网络/其他 4xx/shutdown 中止各分支、响应 model 优先计价、无可用 key 503、413、台账重启恢复（含按 `ts` 恢复每账号最新 `lastUsedAt` 供 `/admin/status`、队列位置不随历史改变、归档账号台账重放）、dashboard 聚合/新账号字段/动态 id 校准费用/CORS、动态新增校验（重名/重复 key/非法输入/64 KiB 上限）、持久启停与重启、完整/非法排序与全归档空排序、恢复与幂等、手动归档（立即移出活动队列、等待持久化、空 body/管理头/未知 id、幂等不改时间、不中止在飞、写盘失败安全回滚且不撤销并发自动 402 归档）、并发管理请求串行化、原子写失败不虚假成功与内存回滚、写盘 pending 时 402 自动归档与排序/恢复/手动归档回滚的真实交错（活动/归档分区唯一、dashboard 无重复 id、持久配置可通过 validateConfig）、桌面/非回环 Origin 与预检边界（含 archive 路由）、日志与接口 secret 扫描、优雅退出 flush。消费图表另覆盖：30 日窗口与小时/日收集器的排序/去重/零 tokens/小时边界、fake 台账 replay 的今日小时桶与跨午夜忙闲时/缓存折价/未知 alias/归档历史/窗口外与未来 ts 保护、今日合计＝已过去小时桶之和、live 与重启 replay 一致（期望桶由 fake 台账 ts 独立重算，跨小时/跨午夜不 flake）、空台账空桶、45 天历史下小时聚合有界（无未来记录时 ≤2 个日期键）且日费用累计与校准时间线一致、**有界未来窗口**（+1/+2/+3 天桶保留并在伪时钟跨天后小时/费用/模型完整，+8 天标记 `futureTruncated`，不伪造可见日行）、**B1 可见小时重聚**（12 可见模型 + 未来第 13 个/同模型时 models+overflow 严格等于 day cost，旧减法临时副本输出 12+0.5>12）、**N1 费用优先 top-12**（12 低价 + 第 13 个高价时高价保留并排首位，overflow 只含被替换低价）、模型费用与 bucket 同一次计价、多模型多账号/归档不串、未知价格模型零成本保留、模型 map 12 项上限 + overflow 金额不丢、模型名截断/控制字符清洗。年度热力图另覆盖：日费用/未计价计数来自同一次 `computeCostCny` 累加、与 `usageSpending` 同日同账号同值、未知 alias 只增 `unpricedRequests` 不伪造金额、零 tokens 记录贡献 0、跨账号/归档历史不串行、重启 replay 一致，以及旧网关缺费用字段时不伪造 ¥0。视图偏好另覆盖：默认值与 dashboard 附带字段、五字段（含 `spendingMetric`）`PUT`/`GET` 往返、**网关进程重启后仍读回 `tokens`**、旧四字段文档读为 `cost` 且不改写文件 / 旧四字段写体补 `cost` 后存盘、`spendingMetric` 非法值矩阵逐条 400、CSRF/方法/Content-Type/4 KiB 超限矩阵、**回环 Origin（含随机端口）与桌面 `dsh-app://app` 的 GET/PUT/预检**、桌面写缺管理头仍 403、桌面其它路由与近似路径仍 403、越界文档逐条拒绝且不覆盖已接受文档、损坏/旧版本/带 BOM 回退默认且 dashboard 仍 200、写失败返回 500 且旧文档与 dashboard 不受影响、不写 `keys.json`、日志不含偏好内容、无残留临时文件。账号编辑/删除另覆盖：只改名、只换 key、两者同时改与重启持久化、重名/重复 key 409 与自身重复为合法无操作、非法 body 400、换 key 后 `keySuffix` 重算且冷却/退避/鉴权计数清零并立即重新可选、删除活动/归档/唯一账号后配置移除而台账字节不变、被删账号历史仍在 `retiredAccounts` 与热力图行中、删除后 `active` 顺延到下一个账号、池空与重启后仍 503、重复删除 404、编辑与删除写盘失败精确回滚（含队列位置与不残留 retired 影子）、桌面 `dsh-app://app` 的 `DELETE` 预检与写操作、日志扫描不含完整 key。

## 13. 已知限制

- 只统计经过本网关的流量；网关外直接用 key 的消耗不可见（见第 4 节）。
- 业务请求中的 5xx/网络失败不立即冷却，健康探测失败才会冷却，因此 `available` 只是“当前”乐观状态：如果上游跨账号故障或 key 已失效但返回 5xx，管理页仍可能显示 available。
- `modelPrices` 是手工配置的估算价格，不是上游账单；缓存命中 tokens 按可选 `cachedInputCnyPerMillion` 折价，缺省回退普通输入价。上游若返回未配置价格的 model 别名，校准费用会是 `null`，请把实际上游 model 名加入 `modelPrices`。
- 单进程内存状态：重启会丢失冷却、健康探测状态、运行时时禁用（含 3 次鉴权失败造成的禁用）与旧 `/admin/keys/*` 接口的运行时 enable/disable；通过新管理接口（新增/持久启停/编辑/删除/排序/手动归档/402 归档/恢复）的账号状态会写回配置并在重启后保持。用量与校准由台账重放恢复；`使用中/优先` 是纯队列位置，重启后由持久化的账号顺序与启用/归档状态（以及运行时的冷却状态）重新计算，与历史使用记录无关。
- 分区由**当前有效的 `enabled`** 决定（`archived` 优先）：3 次鉴权失败造成的运行时禁用同样会让该账号离开可用队列进入已归档视图的“禁用”行，可在那里直接“启用”（回队尾并清零鉴权计数）；这种运行时禁用不写配置，重启后恢复为配置里的 `enabled` 值。
- 删除账号只删配置与队列成员，**不删台账、不改写 `usage.jsonl`**：被删账号的历史用量永远留在热力图/消费柱状图与顶部累计两卡里（`retiredAccounts`），但页面上的账号队列、归档页与图表账号选择器不再列出它；想彻底抹掉历史只能手工编辑台账（不在接口能力内）。删除全部账号后 `keys` 为空数组，网关仍可启动、返回空账号列表与 503 `NO_AVAILABLE_KEY`，新增账号后恢复。
- 配置写入是**单进程内串行 + 同目录临时文件原子替换**：同一份 `keys.json` 同时被两个网关进程管理时仍可能互相覆盖，请只运行一个网关实例。
- 管理接口没有使用登录/JWT 等强鉴权，只依赖回环绑定 + 回环 Host/Origin 校验 + 写操作自定义头；同一台机器上的其他本地进程仍可自行构造请求访问。
- 不支持多实例共享台账、不支持 TLS/公网监听、不支持运行时热加载配置。

## 14. 文件列表

> 本表是**源码仓库**的文件清单。发行包（zip）只包含：`START-HERE.md`、`README.md`、`LICENSE`、`server.mjs`、`test.mjs`、`keys.example.json`、`keys.json`（预填分享者账号，源码仓库不含）、`docs/agent-install.md`、`docs/install.md`、`docs/pricing.md`、`plugin-package/keypool-dashboard/`、`scripts/install-plugin.ps1`、`scripts/dsh-gateway-lifecycle.mjs`。`docs/contracts/`、`docs/acceptance.md`、迁移/自动启动脚本等只在源码仓库。

| 文件 | 说明 |
| --- | --- |
| `server.mjs` | 网关实现（`node server.mjs` 直接启动） |
| `test.mjs` | `node --test test.mjs` 自动化测试 |
| `scripts/dsh-gateway-lifecycle.mjs` | DSH 宿主生命周期插件（`ctx.subprocess` 拥有网关；安装/回滚见 §1。托管退出、崩溃/强杀收敛等 E2E 仍建议在目标机器上验收） |
| `scripts/test-gateway-lifecycle.mjs` | 生命周期插件自动化测试（仅源码仓库；fake ctx/subprocess/probe，不连接真实 8788） |
| `scripts/migrate-to-dsh-lifecycle.ps1` | 旧登录任务到 DSH 所有权的安全迁移脚本（仅源码仓库） |
| `scripts/test-migrate-ps51.ps1` | 迁移脚本的 PS5.1 安全回归（仅源码仓库） |
| `scripts/install-autostart.ps1` | 旧登录任务安装脚本（仅源码仓库，回滚用） |
| `scripts/start-gateway.vbs` | 旧登录任务启动器（仅源码仓库，回滚用） |
| `keys.example.json` | 配置模板；`modelPrices` 故意为空数组，需要自行填写真实价格 |
| `README.md` | 本文件 |
