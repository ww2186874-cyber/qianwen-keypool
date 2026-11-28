# 千问号池验收记录

日期：2026-11-19。环境：Windows、Node.js v24.19.0、DSH 0.2.2-rc.5。

## 1. 已通过的自动化验收

### 网关

主会话实际执行：

```powershell
node --check server.mjs
node --check test.mjs
node --test test.mjs
```

结果：139 项测试、139 通过、0 失败，最近一轮主会话复跑耗时约 35.0 秒。全部使用本地 mock，不访问真实上游。

覆盖：配置与启动失败、透明转发、请求体重放、头过滤、鉴权/欠费/限流/服务端/网络错误分类、统一重试预算、普通 4xx 不重试、最终错误体、顺序优先、active/preferred 按当前可选队列前两位计算、排序无需请求立即反转、并发与 lastUsedAt 不影响标志、台账恢复 lastUsedAt、inFlight 归还、SSE 原始字节与 usage、无空行尾事件、首块前后断流、客户端取消与 abort-after-usage、健康探测状态机、冷却与禁用恢复、台账重放、dashboard 聚合与校准、缓存命中折价、按记录时间应用忙/闲时价格、动态账号新增、持久启停、完整排序、402 立即归档、手动确认归档与恢复、写盘失败回滚、排序/恢复写盘与 402 归档的真实并发交错、桌面管理 CORS、Host/Origin 防护、管理 CSRF、优雅退出和 secret 扫描。

独立代码评审发现的 6 项缺陷已修复并加入回归：config-disabled enable、健康失败不冷却、SSE 单换行尾事件丢 usage、abort 丢 usage、非回环 Host/Origin、管理写操作跨站请求。

### DSH 插件

主会话实际执行：

```powershell
node scripts/build.mjs
node scripts/test.mjs
node --check client.js
node --check src/client.js
```

工作目录：`.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747`。

结果：构建、计算、打包和 UI 回归全部通过。测试实际驱动 Dashboard 验证：动态账号与归档过滤、任意 id 原位校准、单余额保存时校准、缓存/忙闲时费用、添加账号 name/key 表单、右键菜单启停/归档/恢复管理请求、仅把手拖动、Alt+↑/↓ 键盘排序、保存中与失败反馈、key 不进入 URL/localStorage/反馈、请求竞态与卸载清理、中英文案；同时断言生成的 `client.js` 与源码组合逐字节一致。

插件通过插件管理器执行 remove/install 更新，最终 `application: applied`。旧安装直接 reinstall 返回 `already-installed`，未将其误记为升级成功。

## 2. 已通过的隔离联调

使用三个假 key、本地 mock 上游和真实 `127.0.0.1:8788` 网关：

1. 账号A的 mock key 第一次返回 401。
2. 网关自动改用账号B的 key，SSE 返回“联调成功”及 usage。
3. 使用 DSH 当前来源 `http://127.0.0.1:61608` 请求 dashboard。

实测结果：

| 项目 | 结果 |
|---|---|
| 代理状态 | 200，流式内容“联调成功”验证通过 |
| CORS | 正确回显 DSH 回环 Origin，带 `Vary: Origin` |
| 当前可用账号 | 2 / 3 |
| 账号A | cooldown |
| 账号B | available |
| 账号C | available |
| 账号B usage | input 1,000,000、output 500,000、total 1,500,000 tokens |
| 演示价格 | input ¥2/M、output ¥3/M |
| 演示总估算余额 | ¥896.50 |
| 校准基准 | 0，符合校准后记账语义 |
| 请求结束 inFlight | 三账号全部为 0 |

演示进程、临时目录和端口已清理，未创建正式 keys.json、usage.jsonl 或 keypool.log。

## 3. 真实上游与 DSH 验收结果

用户已在本地 `keys.json` 配置真实 key。全程只输出账号名和脱敏状态，没有打印或提交完整 key。

| 验收项 | 实测结果 |
|---|---|
| 正常非流式调用 | 账号A，HTTP 200，百毫秒级，内容 `keypool-ok`，约 20 tokens |
| 真实流式调用 | 账号B，首块约数百毫秒、总计约 0.7 秒、4 块，内容 `stream-ok`，约 20 tokens；usage 与台账一致 |
| 三账号并发 | 三个请求全部 200，总耗时约 1.14 秒；三次上游尝试分别落在账号A、账号B、账号C，结束 inFlight 全为 0 |
| 不存在的模型 | 真实 404 `model_not_found`，只尝试账号C一把 key，三账号 fails 均未增加 |
| 错 key 自动切换 | 隔离配置中账号A的 key 故意改错一位，第一次 401，随后账号B 200；内容 `failover-ok`，总耗时约 762 ms，第一把进入 cooldown |
| DSH 端到端 | 新子会话返回 `dsh-keypool-ok`；对应 DeepSeek 上游记录 HTTP 200、约 1.2 万 tokens、约 0.7 秒。随后当前 Kimi 主会话请求也经网关成功 |

错 key 测试使用 `8789` 和临时配置，正式 `keys.json` 未改动；临时进程、配置和端口均已清理。真实欠费 402 没有人为制造，仍由 mock 覆盖，未把 401 冒充欠费。

DSH `qianwen.baseURL` 已切换为：

```text
http://127.0.0.1:8788/compatible-mode/v1
```

切换前配置备份在 `~/.dsh/profiles/desktop/cordis.patch.before-keypool.yml`。

账号C后来已在本地配置文件中改为 `enabled:true`，三账号启用状态可以跨重启保留。

### 余额估算配置与实测

用户提供了平台价格截图。本地 `modelPrices` 已配置 15 个截图模型，并额外配置实际上游返回的 `kimi-k3.1-pro` 别名，共 16 条。分档模型取较高档折后价，DeepSeek 取忙时价；当时缓存尚未单独折价，完整基线见 [pricing.md](pricing.md)。

重启后 dashboard 返回全部 16 条价格，三个账号均为 available。将真实 dashboard 响应直接交给插件 `normalizeDashboard` 计算，三个账号的 `estimateIssue` 均为 `null`，余额都能生成。未输入浏览器校准值时的实测快照为：

| 账号 | 网关累计成本估算 | 以初始 ¥300 计算的估算余额 |
|---|---:|---:|
| 账号A | 约¥80 | 约¥220 |
| 账号B | 约¥75 | 约¥225 |
| 账号C | 约¥50 | 约¥250 |
| **合计** | **约¥205** | **约¥695** |

这是随调用变化的估算快照，不是平台实查余额；初始学生券、缓存折价和网关外用量等限制仍然适用。配置后再次执行网关 84 项测试，84 通过、0 失败；插件构建、计算和 UI 回归也全部通过。

### 重启恢复、校准值与登录自启动

用户后来提供了插件“未连接”截图，初步按手工网关未跨重启保留处理；后续深入诊断证明这不是插件持续断连的根因，实际根因是下一节记录的 Electron Origin 被 403 拒绝。当时网关恢复后，使用截图中的校准值（账号B 约¥300 / 2026-11-19 19:14、账号C 约¥230 / 2026-11-19 19:16，均为 Asia/Shanghai）请求真实 dashboard，并交给插件 `normalizeDashboard` 验证：

- 新 DSH Origin `http://127.0.0.1:49277` 的 CORS 回显正确，HTTP 200，16 条价格齐全。
- 三个账号均为 available，`estimateIssue` 均为 `null`。
- 当时快照：账号A 约¥190、账号B 约¥180、账号C 约¥135，总估算余额约¥505。数值会随后续调用变化。

已新增 `scripts/start-gateway.vbs` 与 `scripts/install-autostart.ps1`，并注册当前用户的 `Keypool Gateway` 任务：登录触发、隐藏窗口、IgnoreNew、StartWhenAvailable、无执行时限、异常退出后每 1 分钟重试最多 5 次。安装脚本实际执行两次，第二次成功覆盖同名任务并读回 XML 验证。首次读回时发现 Windows 默认省略 `RunLevel` 节点导致 StrictMode 属性访问异常，已修复为安全的 XML 节点存在性检查，未放宽其他校验。

实际执行 `Start-ScheduledTask` 验证已运行实例保护：任务结果 `0x00000000`，网关 PID 在触发前后均为 26724，没有启动重复进程；dashboard 仍有 16 条价格和 3 个 available 账号。下一次真实登录自动拉起分支尚未通过再次重启验证。移动项目后需在新位置重新运行安装脚本。

### Electron 桌面 Origin 根因与修复（2026-11-20）

用户再次提供“未连接”截图后，主会话重新检查，不再把问题归因于自启动：旧网关 PID 26724 始终监听 8788，无 Origin 和回环 HTTP Origin 的 dashboard 都是 200，16 条价格完整；任务 LastRunTime 也仍是前一天，说明当日并未发生一次新的登录自启动。真正失败点位于桌面插件网络请求。

当前安装 DSH 0.2.2-rc.5 的文档和 `app.asar/lib/main.js` 表明 Electron 使用自定义桌面页面来源 `dsh-app://app`，源码中的 WebSocket 校验也精确要求该 Origin。对真实网关复现：

| 请求 | 修复前结果 |
|---|---|
| `GET /api/admin/dashboard`，Origin `dsh-app://app` | 403 `FORBIDDEN` |
| `OPTIONS /api/admin/dashboard`，同一 Origin | 403 |
| 同一 GET，Origin `http://127.0.0.1:49277` | 200，正确 CORS |

修复只给精确 `dsh-app://app` 放行 dashboard GET/OPTIONS，并精确回显 CORS Origin、保留 `Vary: Origin`；status、管理写操作和代理路径仍全部 403，近似 scheme/host、`null`、`file://` 仍拒绝。`isLoopbackOrigin` 本身没有放宽。契约和 README 已同步。

主会话执行 92 项测试全部通过，独立 qwen4-max 安全评审结论为“可以集成（无阻断问题）”。受控重启先核对旧 PID/命令行，再立即启动修复版，新 PID 29196。真实修复版实测：桌面 GET 200、OPTIONS 204、CORS 精确回显，16 条价格与 3 个 available 账号正常；桌面 `/admin/status` 仍 403，回环 HTTP GET 仍 200。把桌面 GET 的真实响应和截图校准记录交给插件 `normalizeDashboard`，三个账号均生成余额且 `estimateIssue` 均为 `null`。

没有浏览器控制工具，因此仍不把接口验证冒充桌面页面的最终视觉确认；用户需在插件页面点击“刷新”确认连接态。与此前不同，这次已在真实网关上消除了实际复现的桌面 403。随后用户提供的连接态截图已确认页面实际显示 3/3、tokens 和各账号估算，桌面连接问题已完成视觉闭环。

### 校准保存反馈修复（2026-11-20）

用户指出点击“保存校准”后上方数字没有变成输入值，容易认为按钮无反应。代码确认两个交互问题：`saveCalibration` 写入成功提示后，`load` 的成功分支立即 `setNotice(null)`，本地快速响应让提示几乎不可见；同时大数字表示“校准锚点减后续用量”的当前估算，输入的锚点只显示在卡片底部小字，两个概念容易混淆。

本次只修 UI，不改变 `core.js`、价格或估算规则：保存/清除成功提示在快速刷新后继续保留；余额区域新增独立、显著的“已保存的平台校准值”，保存时通过 `setCalibrations(next)` 立即显示，无需等待网关；大数字仍明确标注为当前估算。已有 localStorage 键和校准记录不变。

主会话重新构建并运行插件计算、打包、源码/产物一致性和 UI 回归，全部通过；独立 qwen4-max UI 评审无阻断问题。插件通过 remove/install 更新，`application: applied`。重新进入面板后可验证新交互；无浏览器控制，未把测试或安装状态冒充新界面的目视验收。

随后用户明确要求去掉时间选择。最终校准表单只保留余额输入，提交时直接 `new Date()` 记录点击当下，卡片也不再显示校准时间；内部 localStorage 时间戳和网关校准费用计算仍保留，用户无需填写或理解。重新保存会覆盖旧记录为新的点击时间。主会话直接驱动 live form 验证唯一 number 输入、无 datetime-local、点击时间、重存、清除和无效余额，构建、产物一致性与全部 UI 回归通过。独立复审无阻断问题，最终版本通过 remove/install 安装，`application: applied`。

之后按用户要求进一步精简界面：每个账号只保留一个“估算余额”大数字，删除“已保存的平台校准值”卡片、页面副标题、规则说明、学生券说明、数据时间戳及汇总估算小字。连接状态、tokens、校准按钮、保存/清除成功反馈、缺价格/负估算/数据异常等必要提示保留，校准存储和估算公式不变。主会话构建、产物一致性及全部简化 UI 回归通过，独立 UI 评审无阻断问题，最终 remove/install 为 `application: applied`。

### 缓存命中折价（2026-11-21）

用户要求按平台截图中的缓存命中价估算。网关与插件现已统一使用：`普通输入 = input − cache`，`成本 = 普通输入 × 普通输入价 + cache × 缓存命中价 + output × 输出价`。`cachedInputCnyPerMillion` 可选并回退普通输入价；cache 只取上游 usage 明确返回值，包含在 input 中，不重复加入总 tokens。

实时普通/SSE/abort usage、台账重放、dashboard today/total 聚合、校准费用时间线和插件当前费用全部接入同一口径。本地 16 条模型价格均已写入截图缓存价（包括实际响应别名 `kimi-k3.1-pro` 的 ¥1.3/M）。主会话执行网关 107 项测试全部通过，插件计算、严格产物一致性和全部 UI 回归通过，独立 qwen4-max 评审无阻断问题。

通过 `Keypool Gateway` 自启动任务受控重启，旧 PID 2520 → 新 PID 25876。真实 dashboard 返回 16 个缓存价和完整 cache 聚合，插件计算三个账号均无 `estimateIssue`：

| 账号 | 旧全价规则累计成本 | 缓存折价后累计成本 |
|---|---:|---:|
| 账号A | 约¥230 | 约¥35 |
| 账号B | 约¥630 | 约¥97 |
| 账号C | 约¥600 | 约¥92 |

这是按同一真实台账对比两种计价规则，不是上游实查账单。此前缓存全价确实明显高估了消耗；折价后分档/闲忙时单价、网关外用量和平台识别差异仍会影响估算。

### 忙/闲时价格与账号C余额漂移（2026-11-21）

用户报告同一账号（账号C）两组真实数据：A 时点平台余额约¥128、插件估算约¥128、累计数千万 tokens / 今日数千万 tokens；B 时点平台余额约¥126、插件估算约¥126、累计数千万 tokens / 今日数千万 tokens。A→B 增加约 140 万 tokens，平台真实成本约¥2.2、插件估算成本约¥2.3，估算偏高约¥0.1。

#### 边界与锚点还原（可复现）

- 桌面插件 `localStorage`（只读检查，未修改）中账号C当前的校准记录是 `约¥130 的校准锚点 @ 2026-11-20T17:48:15.607Z`；用该锚点与真实台账按旧规则计算，A/B 两处估算分别落在约¥128 / 约¥126 档，与用户读数逐分一致，确认锚点无误。
- 在 `usage.jsonl` 中按 `promptTokens + completionTokens` 累加，A、B 分别对应台账中相邻区间的两条记录（累计与今日均为数千万级），两个累计值与今日值同时精确命中，边界确定。
- A→B 区间共 26 条记录，全部发生在 Asia/Shanghai **02:10–02:27**（DeepSeek 闲时）: `kimi-k3.1-pro` 12 条（输入约 106 万 / 缓存约 103 万 / 输出约 6 千），`deepseek-v4.1-flash-1017` 14 条（输入约 35 万 / 缓存约 33 万 / 输出约 8 千）。

#### 根因

价格截图与 `docs/pricing.md` 基线都写明 DeepSeek 闲时（22 点–次日 8 点）为 1 / 4 / 0.02，但网关当时对所有记录一律套用忙时价 2 / 8 / 0.04。A→B 区间旧规则成本（单价单位元/百万 tokens，合计除以 1e6）：Kimi 部分 `(输入−缓存)×13 + 缓存×1.3 + 输出×68`，DeepSeek 部分 `(输入−缓存)×2 + 缓存×0.04 + 输出×8`：

| 项目 | 旧规则（全忙时） | 忙/闲时规则 | 平台真实 |
|---|---:|---:|---:|
| A→B 区间成本 | 约¥2.3 | **约¥2.2** | 约¥2.2 |
| 相对平台偏高 | 约 +¥0.08 | **约 +¥0.02** | — |
| 校准锚点→A 成本 | 约¥2.05 | **约¥1.97** | 约¥1.95 |
| A 时点插件估算 / 漂移 | 约¥128 / 约¥0.1 | **约¥128 / 约¥0.02** | 约¥128 |
| B 时点插件估算 / 漂移 | 约¥126 / 约¥0.2 | **约¥126 / 约¥0.04** | 约¥126 |

旧规则的高估中约 73% 来自 DeepSeek 闲时未折价。上表“平台真实”列由平台两位小数余额读数相减得到（误差约 ±0.01 元）。按截图规则修复后仍残留约 0.02 元（成本约 1%）；该残差在 A→B 与锚点→A 两个窗口几乎相同，不属于任何已证实单价差异。已排除：缓存别名/未识别（cache 均由上游 usage 明确返回并按 256 对齐）、响应模型映射（`kimi-k3.1-pro` 别名价格一致）、重复记录（台账核对该区间 26 个 requestId 全唯一，无重复 token 行）、上下文分档（该区间没有分档模型用量，且档位价差远大于 1%）、逐请求舍入与余额 2 位小数显示（量级不足且两窗口一致）。**没有用无依据的全局缩放系数去掩盖这约 1%。** 若要继续定位，需要平台逐请求账单/明细，或更多时段的同样精度余额读数。

#### 实现与回归

- `server.mjs`：`modelPrices[].offPeak`（`startHour`/`endHour`/`timeZone`/三个闲时价格）严格校验；按每条台账记录 `ts` 在配置时区判定窗口后整体切换单价；历史 replay、实时记录、`calibrationCostCny` 时间线共用；dashboard 每账号新增 `totalCostCny`（与校准费用同样向下取整 6 位）。
- 插件 `core.js`：余额估算优先使用网关 `totalCostCny`/`calibrationCostCny`（忙/闲时无法从聚合 tokens 反推），旧网关缺字段时才回退 `modelPrices` 固定价计算；UI 不变。生成的 `client.js` 与源码严格一致。
- 真实 `keys.json` 只给三个 DeepSeek 模型补入截图已证实的闲时价（flash / flash-1017 为 1 / 4 / 0.02，pro-0813 为 4.5 / 13.5 / 0.45），未改任何 key。
- 网关测试由 107 项增至 **117 项全部通过**（含时段边界/跨午夜、按记录时间重放、`totalCostCny` 精度、真实 A→B 台账回归）；插件构建、产物一致性和全部 UI 回归通过。隔离实例重放完整真实 `usage.jsonl` 校验：三个账号 dashboard `totalCostCny` 与独立计算结果一致（账号A 约¥35、账号B 约¥110、账号C 约¥101）。
- 主会话已复跑网关 **117/117** 与插件全部测试。通过 `Keypool Gateway` 自启动任务受控重启，旧 PID 25876 → 新 PID 32268，三个账号启动后均为 healthy；真实 dashboard 已返回三个 DeepSeek 模型的 `offPeak` 和各账号 `totalCostCny`。插件通过 remove/install 更新，最终 `application: applied`。使用原校准时间请求真实 dashboard，账号C `calibrationCostCny` 约¥96，无需重新校准；累计成本和当前估算会随后续调用继续变化。

### 动态账号队列、手动管理与余额用尽归档（2026-11-21）

用户要求账号逐行展示、手动启停影响选号、添加账号/key、拖动排序、首个可用账号显示“使用中”，以及余额用尽账号进入独立页面而非删除。本轮共享契约为 [contracts/account-management.md](contracts/account-management.md)。

- 网关选号由 least-inFlight/LRU 改为配置顺序优先：每次尝试取第一个非归档、启用、非冷却且未被本请求尝试过的账号；第一个当前可选账号为 dashboard 唯一 `active`。失败后自动落到下一个账号，不因为并发自动跳号。
- 新管理接口支持动态新增、持久启停、完整活动 id 排序和归档恢复。配置变更串行执行，同目录临时文件原子替换，写前收紧临时文件 ACL；手写失败返回 `CONFIG_WRITE_FAILED` 并回滚内存。旧 `/admin/keys/:name/enable|disable` 保持仅运行时语义。
- 业务响应或健康探测明确返回 402 时立即归档为 `exhausted`，先同步阻止选号再串行持久化。归档不删除 key、配置、台账或浏览器校准，插件“余额用尽”页可查看和恢复；普通 401/403/429 与估算负数不会被误当作真实余额用尽。
- 插件改为逐行动态账号队列，支持把手拖动和上下按钮、启停、添加 name/key、使用中标识，以及独立归档页。新 key 输入默认 password，提交后清空，不进入 URL、localStorage 或反馈；页面仍只有一个估算余额，不恢复描述性小字。
- 主会话复跑网关 **131/131**（约 33.3 秒）和插件构建、语法、计算、管理请求与 UI 回归，全部通过。新增真实交错测试覆盖“写盘 pending → 402 自动归档 → 写盘失败回滚”，防止排序/恢复回滚造成账号重复或归档复活；修复版本还对旧回滚做了反向失败验证。
- 真实 `keys.json` 未预先迁移即可通过新 `loadConfig`：3 个账号、16 条模型价格、3 条闲时价格。部署前在本地忽略目录生成 hash 一致且 ACL 受限的配置备份；确认所有账号 `inFlight=0` 后，通过原 `Keypool Gateway` 任务受控重启，旧 PID 32268 → 新 PID 13060。重启后配置 hash 与备份一致，没有意外改写。
- 真实 dashboard 被插件 `normalizeDashboard` 成功解析，全部账号返回 `name/keySuffix/enabled/active/archived` 等新字段且 `estimateIssue=null`；当前快照中账号B为 active（账号A处于 cooldown），这是运行状态而非固定排序。响应扫描未发现完整 key。
- 真实桌面 `OPTIONS /api/admin/accounts` 预检为 204，精确回显 `dsh-app://app`，允许 `Accept, Content-Type, X-KeyPool-Admin` 且 `Vary: Origin`；无管理头的写请求 403，桌面 `/admin/status` 仍 403。未对真实账号执行新增、启停、排序、恢复或人为 402 测试，这些写操作均由隔离 HTTP + mock 上游验证。
- 插件通过 remove/install 更新，`application: applied`，随后读回 bundle 为 installed/enabled，动态账号描述和 dashboard row 均正确。没有浏览器控制，最终行布局、浅色/深色主题和真实鼠标拖动手感由用户人工验收。

### 实际“使用中”与手动余额用尽修复（2026-11-21）

用户截图指出账号A已用完却仍在队列，以及平台所见使用账号与插件“使用中”不一致。只读核查真实台账确认：账号A没有历史 402，最近失败为 403，因此原自动归档没有触发；估算为 0 不能替代真实欠费证据。本轮新增 `POST /api/admin/accounts/:id/archive` 和活动行“标记用尽”按钮，由用户明确确认后持久归档；手动写盘失败会回滚，自动 402 的并发证据不会被回滚复活。

dashboard 现在区分 `active`（最近实际被网关选中的账号，显示“使用中”）与 `preferred`（下一次请求的第一优先级，显示“优先”）。在飞尝试优先，其后使用符合资格的最近 `lastUsedAt`，不可用时回退 preferred；二者相同只显示“使用中”。台账 replay 按记录 ts 恢复每账号最新 lastUsedAt，排序本身不伪造使用记录。

真实部署与核验：

- 主会话复跑网关 **138/138**（约 30.8 秒）及插件全部构建、状态、手动归档和原 UI/计价回归，全部通过。
- 通过原任务部署修复版：PID 13060 → 27240。随后先备份真实配置，再实际调用手动归档接口把账号A标记为 `exhausted`；响应成功。再次受控重启 PID 27240 → **29372** 后，账号A仍为 archived，位于唯一归档账号位置；账号B/账号C的相对顺序未改。
- 当前真实 dashboard 经新插件 normalize 通过：账号B `active=true / preferred=true`，账号C二者均 false，账号A archived=true 且不再进入主页汇总。归档路由的桌面 OPTIONS 预检为 204，Origin 精确回显。插件 remove/install 最终 `application: applied`。
- 最近真实网关记录实际使用的是配置为“账号B”的 key（尾号 a1b2）；账号C尾号 a1b2 的 lastUsedAt 更早。若平台扣费显示账号C，则可能是 keys.json 中姓名与 key 绑定不一致，或流量绕过本网关；本地网关只能按配置的 key 名称记账，不能从上游反查真实姓名。没有把显示强行改成账号C来掩盖这一事实。
- 未为了验收额外发起付费测试请求；403/402 结论来自既有台账和 mock。真实配置备份均 hash 校验并限制为当前 Windows 用户可读，未入库。

### 队列位置“使用中/优先”修正（2026-11-21）

用户用两张真实面板截图确认：旧规则让最近实际使用的账号B一直占用“使用中”，第二位的账号C没有“优先”；把账号C拖到第一后它又变成“优先”，不符合预期。本轮明确替代上一节的“最近实际使用”显示规则，但保留上一节作为当时排障记录：

- `active` 改为当前可选队列第 1 个账号（非归档、运行时启用、非 cooling），插件显示“使用中”；`preferred` 改为第 2 个可选账号，插件显示“优先”。仅 1 个可选账号时没有“优先”，无可选账号时两者均无，两者互斥。`lastUsedAt`、台账历史和 `inFlight` 不再影响这两个标志；`lastUsedAt` 仍仅供 `/admin/status` 展示。实际路由、失败切换、归档和计价逻辑未改。
- 排序、启停、归档和冷却变化后按新队列立即重算。插件 `saveOrder` 的 optimistic 更新同时调用 `applyActiveOrder` 与 `applyQueueMarkers`，在后续 dashboard GET 尚未返回时就同步移动行序、两个标签和活动行蓝边；后续读取仍以网关为准，失败回滚不变。
- 主会话复跑网关 **139/139**（约 35.0 秒）及插件构建、语法、计算、artifact 严格一致和全部 UI 回归，均通过。新增测试覆盖无真实请求时前两位标志、交换顺序立即反转、并发/最新历史不改变标志、禁用/归档/冷却后的前两名，以及 dashboard 刷新尚未 resolve 时拖动与反向拖动的即时标签/蓝边。
- 独立 UI/UX 评审无阻断问题；其发现的“保存成功到刷新返回之间标签短暂保留旧值”已在部署前修复并加入精确回归。没有浏览器控制，真实鼠标手感和最终视觉仍由用户确认。
- 通过原 `Keypool Gateway` 任务受控重启，PID 29372 → **30576**。真实桌面 Origin 的 dashboard 响应经新插件 `normalizeDashboard` 解析成功：当前顺序为账号B第一（active=true）、账号C第二（preferred=true），账号A继续 archived 且两者均 false；各账号 concurrency=0。插件 remove/install 最终 `application: applied`。未为验收改变真实账号顺序，也未发起付费测试请求。

### 界面重排、右键菜单与原位校准（2026-11-21）

用户提出六项界面调整：数字位数变化不得推动按钮；重排文字、数字、按钮的间距和字号；重排五个顶部信息框；删除行内上下箭头；校准直接替换原估算数字进行编辑并在点击外部/其他操作时保存；启停、标记用尽和校准收进账号卡片右键菜单。本轮实现如下：

- 页头把连接状态和网关地址放到标题下方，刷新按钮固定宽度；五张汇总卡改为左侧跨两行的“总估算余额”重点卡与右侧四项 2×2 网格。账号行改用固定 CSS grid 区域，统计数字使用 tabular-nums，常显管理动作列和上下箭头全部移除，拖拽把手保留。账号行在 1160px 视口断点提前降级，避免 DSH 展开侧栏后 1024–1160px 窗口出现横向溢出；英文余额标签允许换行。
- 活动账号右键菜单提供启停、标记用尽、原位校准和可选清除校准；归档账号提供恢复、原位校准和可选清除校准。菜单固定在滚动容器外、限制在 viewport 内，支持外部点击、Escape、滚动和 resize 关闭；支持 Shift+F10/ContextMenu、Enter/Space 打开，方向键导航和关闭后回焦。聚焦卡片后 Alt+↑/↓ 可无可见按钮排序，沿用同一完整顺序写请求、乐观标志切换和失败回滚。
- 校准不再展开卡片底部表单。选择菜单后原估算数字变为自动聚焦/全选的 number 输入框，初始值取当前非负估算，无法估算时回退已保存校准；Enter、blur、点击其他操作或返回面板都会尝试保存一次。非法值不写入；localStorage schema、内部保存时间戳、calibration 查询参数、网关校准费用基准和余额公式均未改。断线时仍可进行本地校准/清除，管理写操作仍要求 ready。
- 主会话最终复跑 `node scripts/build.mjs`、`node --check src/client.js`、`node --check client.js`、`node --check index.js` 和 `node scripts/test.mjs` 全部通过，生成 `client.js` 为 103,525 bytes，严格源码组合一致性通过。测试覆盖五卡、无可见上下箭头/管理按钮、右键各账号写操作、归档恢复后的页面级成功提示、菜单定位/键盘/监听器清理、原位编辑各保存路径不重复 GET、非法值、断线本地校准、关闭面板保存、Alt 排序，以及拖拽 active/preferred 和蓝边即时切换。
- 独立 UI/UX 静态复核指出的 1024–1160px 网格溢出和恢复成功反馈不可见已修复并补回归；同时采用 DSH 菜单 elevation/background token，移除字面阴影色与强制 color-scheme。插件最终 remove/install 均为 `application: applied`，无 warnings。未重启网关、未改变真实账号顺序或配置、未发起付费测试请求；没有浏览器控制，最终视觉、真实鼠标右键/拖拽手感仍由用户刷新或重新打开面板后人工确认。

### 紧凑状态标签与统一操作 toast（2026-11-21）

用户指出当前使用账号上的“使用中”和“可用”标签比其它标签大、导致不对齐，并要求把校准成功提示以及**所有操作完成后的成功/失败反馈**统一成插件内轻量 toast。本轮要求与实现：

- 状态标签统一：用户真实截图确认根因——标签宽度按文案长度增长，第一行 `使用中` 比第二行 `优先` 宽，导致同行后面的 `可用` 右移，第三行单个 `可用` 又停在 state 起点。先按 71px 等宽实现后，主会话又按用户 DPR 截图否决：71px 会把中文 pill 从当前约 55px 增至 71px（约 +29%），正好违背用户“第一个号大一些，我不喜欢”的紧凑要求。最终改为所有 `ActivePill`/`PreferredPill`/`StatusPill`/`ArchivedPill`（中英文）共用唯一 `.qwh-pool-status` 基类，固定 `width:56px;min-width:56px;height:20px;padding:0 2px;justify-content:center;gap:3px;font-size:10px;line-height:16px`，内部 dot 5px，保留 `flex:none`、`box-sizing:border-box`，并保留 `overflow:hidden` 仅作异常长文案兜底；没有任何状态变体单独设置宽度。`.qwh-pool-account-state` 固定 `gap:6px`、`flex-wrap:nowrap`，因此每行第 1 个标签左边缘一致，第 2 个标签都从 56+6=62px 开始，单标签行也不偏移。桌面 state 轨道与 identity 轨道按要求保持 148px / 140px：双标签只用 56+6+56=118px，剩余 30px 为尾部空白，第一列起点和统计列都不移动，行最小总宽 782px 与 1160px 断点不变。56px 盒内文本预算为 56-4(padding)-5(dot)-3(gap)=44px；10px 实测 Available≈40、Preferred≈41、Disabled≈38、Cooling≈34、Empty≈28、In use≈26，中文 `余额用尽`≈40，均无需裁切。为保证已知英文都不超预算，英文 `status.cooldown` 由 “Cooldown” 精简为 “Cooling”、归档 pill 由 “Balance exhausted” 精简为 “Empty”；中文仍为 `冷却` / `余额用尽`，归档视图标签仍是 “Balance exhausted”。
- 操作反馈 toast：新增独立 toast state 与自增 id；一个按 `toast.id` 运行的 effect 管理 2000ms 与 2240ms 两个计时器，2000ms 只把 phase 切到 `leaving`（约 240ms opacity 淡出），2240ms 才移除。新 toast 替换旧 toast 并重新计时，旧计时器被清理；刷新不清除 toast；卸载清理全部计时器；`prefers-reduced-motion:reduce` 只取消过渡，计时/移除逻辑不变。toast 位于 `.qwh-pool-page` 内绝对定位、`pointer-events:none`、无按钮、非 modal，使用 `--dsw-specific-menu`、`--dsw-elevation-prominent` 和边框/文字 token，成功 `role="status"`、失败 `role="alert"`，带 `aria-live`/`aria-atomic`。
- 反馈覆盖：原位校准保存成功，以及数值合法但保存本身失败（如 `localStorage.setItem` 抛错）时的 error toast；此时编辑器保持打开、草稿保留、inline error 置空，仅 Enter/blur 的输入校验错误继续原位显示。清除校准成功/失败；启用/停用、拖动与键盘排序、恢复归档、标记用尽、添加账号的成功与失败；其他操作遇到非法校准草稿而结束编辑的错误。添加表单本地的 name/key 格式错误继续原位显示；服务端提交结果只走 toast。网关连接/无效响应提示保留为原连接通知。旧的账号行/页面级操作 notice 状态与渲染（含 `AccountRow` 的 `notice`/`rowNotice`）已移除，`load()` 不再清理提示，`AddAccountForm` 不再有本地 success 状态或成功段落；localStorage schema、校准公式、请求路径、右键菜单与拖拽行为未改。
- 测试：`scripts/test.mjs` 的真实 mini-React 回归把原有账号行/页面 notice 断言全部改为 toast 断言，并新增：`.qwh-pool-status` 固定 56px 宽/20px 高/10px 字号/2px padding/3px 间距/5px dot/居中/共享基类、各状态变体不得覆写宽度、state 固定 `gap:6px`、`56+6=62px` 第二列偏移、`56+6+56=118` 双标签占位、148px/140px 轨道保留、行总宽仍为 782px 的 CSS 静态断言，并明确断言 71px 方案与 `71+6+71=148px` 注释已不存在；Active/Preferred/Status/Archived 四种 pill 渲染后 className 仅“基类+自己的 modifier”、无 inline style/width/height、同一 span 结构（圆点+文案）的运行时等宽断言；字典层精确锁定英文文案 `Cooling`/`Empty` 且旧文案 `Cooldown`/`Exhausted`/`Balance exhausted` 不会回到 pill，中文锁定 `冷却`/`余额用尽`/`使用中`/`优先`（不是只用正则放行）；校准保存/清除、启停、拖拽排序、键盘排序、恢复、归档、添加账号的成功 toast 与代表性失败 toast（kind/role/文案）；校准保存时存储写失败会保留草稿、无 inline storageError、显示 error toast 且不触发额外 GET；toast 初始完整显示、2000ms 只进入 leaving 仍挂载、2240ms 移除、dashboard 刷新不清除；新 toast 替换旧 toast 时旧计时器被清理并重新计时（含相同文案）；带 toast 卸载后 `assertNoRuntimeLeft` 无计时器/监听器泄漏；清除校准写存储失败 toast。原单次保存、错误、断线、菜单、拖拽等回归继续通过。
- 主会话最终复跑 `node scripts/build.mjs`、`node --check src/client.js`、`node --check client.js`、`node --check index.js` 和 `node scripts/test.mjs`，全部通过；生成 `client.js` 为 **107,198 bytes**，严格源码组合一致性通过。文档同步插件 `README.md`、`docs/DETAIL.zh.md`、`docs/DETAIL.md`（根 `README.md` 无宽度/对齐描述，无需重复修改）。
- 本轮 56px 紧凑等宽构建已由主会话执行 remove/install 更新，两步均为 `application: applied`，最终 enabled=true 且无 warnings。未重启网关、未改变真实账号配置；没有浏览器控制，最终 56px 等宽对齐、toast 位置与真实鼠标操作仍由用户刷新或重新打开面板后人工确认。
- 添加账号表单布局（同轮补充）：用户新截图发现输入行与“取消/添加”按钮行几乎贴合。修正为 `.qwh-pool-form-actions` 增加 `margin-top:16px`、按钮间距由 8px 调为 10px，仍保持右对齐与可换行；本地校验错误与按钮之间同为 16px（错误自身 6px 上间距不叠加）；显示/隐藏 key 按钮加 `flex:none`，长 key/窄屏不压缩；两列字段与 900px 单列响应式、全部逻辑不变。测试新增对应 CSS 静态断言（actions 的 margin-top/gap/右对齐/换行、input-wrap 按钮 flex:none、900px 单列仍在）。本次构建 `client.js` 为 **107,264 bytes**；主会话已复跑构建、三份 JavaScript 语法检查和完整插件回归，全部通过，并执行 remove/install 更新，两步均为 `application: applied`，最终 enabled=true 且无 warnings。未重启网关或改动真实账号配置；实际按钮间距观感由用户刷新后人工确认。

### 年度 Tokens 热力图（2026-11-21）

用户确认新增热力图：按 **Tokens 用量**展示近一年自然日，默认全部账号合计并可切换单账号，卡片放在汇总卡与账号队列之间，整体沿用 DSH 风格。主会话先确认现有 `KeyRuntime.daily` 已按 Asia/Shanghai 自然日保存 requests/totalTokens，再编写 [contracts/usage-heatmap.md](contracts/usage-heatmap.md)，前后端按同一契约并行实现。

- **网关数据**：`GET /api/admin/dashboard` 顶层新增 `usageHeatmap { timeZone,startDate,endDate,gridEndDate,days[] }`，直接复用现有 daily 聚合，不重读台账、不新增存储、路由或错误码。网格固定周日开始的 53×7=371 天；`days[]` 仅含窗口内有记录的 `{date,accountId,tokens,requests}`，按日期与账号 id 稳定排序，包含零 tokens 请求和归档账号历史，排除范围外及未来记录。cache 不重复计数，真实配置与选号/计价/校准逻辑未改。
- **插件卡片**：标题“年度用量”，右上角账号选择器包含全部动态和归档账号；10px 方块、3px 间隔、月份/周一三五标签和少→多图例。色阶使用 business-primary 与 card-fill 的 token `color-mix`，按当前账号范围非未来最大日 tokens 的 25/50/75% 分级；仅热力图内部横向滚动。默认显示年度 tokens/请求记录合计，悬浮或聚焦日期显示当日明细；切换账号只本地重算，不新增 fetch/轮询。
- **兼容与键盘**：旧网关缺字段时仅卡片提示不可用，非法字段仍按数据异常处理，断线不伪造零网格。371 格只有一个 roving Tab 停靠点，方向键移动一天/一周，Home/End 到已发生边界，未来格不可聚焦；格子带 dateTime/title/aria-label。月份单列段无法容纳完整文字时保留列位但留空，避免显示裁切残字。
- **测试**：主会话复跑 `node --check server.mjs`、`node --check test.mjs` 和 `node --test test.mjs`，网关 **147/147** 通过（原 139 + 新 8，约 28.8 秒），覆盖上海日界、宿主机时区/DST、年度边界、live/replay 一致、归档历史、零 tokens 与空台账。插件构建、src/core.js/src/client.js/client.js/index.js 语法和完整 mini-React 回归全部通过；覆盖非法字段、371 格、未来/闰年/月份、账号与色阶切换、roving 键盘、悬浮详情、断线/旧网关及全部旧功能。生成 `client.js` **139,327 bytes**，严格源码组合一致。
- **部署与真实验证**：插件 remove/install 均为 `application: applied`，无 warnings。确认真实网关进程属于本工作区且 `inFlight=0` 后，通过原 `Keypool Gateway` 任务受控重启，PID **30576 → 35324**。真实桌面 Origin dashboard GET=200、OPTIONS=204，响应经当前插件 `normalizeDashboard` 和 `buildHeatmapModel` 成功解析：5 个账号、9 个有记录日期、371 格、当前周六未来格为 0，范围 2025-11-16…2026-11-21。未修改真实 keys/usage/账号顺序，未发起付费业务测试请求。
- 没有浏览器控制，以上接口与组件回归不替代视觉验收；热力图密度、月份标签、色阶观感及真实鼠标/键盘手感由用户刷新或重新打开面板后确认。

#### 热力图放大、对齐与跟随浮层（2026-11-21 补充）

用户用真实截图指出首版 10px 网格太小气、不方便查看，账号选择按钮粗糙，且单日信息固定在左上角不符合预期。本轮仅修改插件界面、交互、测试与文档，不改 dashboard 数据契约、网关、余额、校准、路由或真实账号配置。

- **布局与选择器**：53 列改为 `minmax(0,1fr)` 等分可用宽度，格子最小 12px、4px 间隔、3px 圆角，宽屏约 15px（原 10px，面积约 2.25 倍），窄屏图表最小 886px 并只在热力图内部横向滚动。卡片 padding 调整为 18/20/16px，标题 14px/22px；月份和主网格共用 32px 星期 gutter + 10px 间距、相同 53 列与 4px gap，图例左缩进同为 42px。账号选择器当轮先保留原生 select，改为 32px 高、16px 药丸圆角、DSH elevated fill/l3 border、12px 字与 token chevron，并补齐 hover/focus-visible；下一轮已因原生系统白底彻底替换为自定义 listbox，见下节。
- **跟随详情**：删除左上角固定年度合计/单日详情行及无用 `heatmap.totalScope` 文案。普通日期浮层精确为 200×71px，未来日期为 200×53px；显示日期、tokens、请求记录，未来格只显示未来提示而不伪造零值。浮层使用 fixed、DSH specific-menu/elevation、pointer-events:none，指针偏移 14px、viewport 边缘 8px，右侧/底部翻转并夹紧，移除重复原生 title。离开、页面或内部滚动、window resize、切换账号及刷新数据都会清场，相关捕获监听只在浮层可见时挂载并完整 cleanup。鼠标点击不留下失效的焦点浮层；键盘 focus-visible 仍在格旁显示同一详情。
- **性能与键盘**：共享一个 `Intl.NumberFormat`，371 格 ref callback 按 date 缓存；同格 mousemove 只直接更新浮层 DOM left/top，不 setState、不重绘 Dashboard，换日/进入/离开才更新 React 状态，不引入 rAF、计时器或额外 fetch。修正首版方向键与 column-flow 视觉方向相差 90°的问题：左右为 ±7（一周）、上下为 ±1（一天），Sunday 向上/Saturday 向下不跨周包裹，未来格仍不可聚焦。
- **独立 UX 复核与测试**：独立 DeepSeek 评审无阻断，指出逐像素全渲染、滚动/resize 残留、方向键错位、点击后焦点浮层、未来格反馈和文档过期等问题，均已修复并由主会话复验。完整 mini-React 回归覆盖同格移动 0 次渲染、换日一次渲染、共享 formatter、稳定 ref、scroll/resize 清场与监听 cleanup、点击/键盘模态、未来浮层、71/53px 边缘几何、正确四方向与周日/周六边界，以及全部旧账号管理/校准/toast 行为。主会话最终构建 `client.js` 为 **154,789 bytes**，`src/core.js`、`src/client.js`、生成 `client.js`、`index.js` 语法检查及完整插件测试全部通过，生成物与源码组合一致。
- **部署与限制**：插件 remove/install 均为 `application: applied`，最终 enabled=true、无 warnings；未重启网关、未修改真实 keys/usage/账号顺序。没有浏览器控制，安装和组件回归不冒充视觉验收；实际放大观感、月份/图例对齐、选择器、浮层跟随手感及明暗主题由用户刷新或重新打开面板后确认。

#### 年度账号选择器白底与弹层风格修复（2026-11-21 深夜补充）

用户真实截图确认：原生 `select` 的按钮虽已套用 DSH 风格，但点开后的系统菜单仍为白底直角，且选项文字在深色页面上难以辨认。仅补 option CSS 无法可靠控制系统弹层，因此本轮彻底移除原生 `select/option`，改为插件内自定义 combobox/listbox；不改数据、账号、路由或请求。

- **视觉与结构**：32px 药丸按钮保留 DSH border/elevated fill/chevron，最大宽度由 208 调至 240px；open 态用双类选择器保证 business border 不被 hover 覆盖。弹层渲染在页面根节点并 fixed 定位，宽 208–240px、padding 6px、选项 34px，使用 specific-menu、label-primary/secondary、border-l2、radius-md/sm、elevation-prominent、interactive hover、business tertiary/primary 和选中 check，无 hex/rgb/hsl，也无系统白色菜单。优先按钮下方，空间不足向上，viewport 留 8px，最大高度 320px，长列表内部滚动。
- **鼠标、键盘与焦点**：按钮用 combobox + aria-haspopup/expanded/controls/activedescendant，选项用 listbox/option + aria-selected。Enter/Space/Up/Down 打开，Up/Down 循环、Home/End、Enter/Space 选择、Escape 取消、Tab 自然离开；点击选择仅本地切换账号、关闭并回焦，无新增 fetch。点击外部、页面/内部滚动、resize、刷新和卸载完整清场；弹层自身滚动不误关，根 mousedown 阻止失焦但保留 click，和账号右键菜单及日期 tooltip 互斥。
- **长列表与复核**：独立 DeepSeek UX 评审无阻断，指出活动项可能滚出视野、open 边框被 hover 覆盖、padding 点击失焦及 tooltip 叠层，均已修复。打开及 activeId 改变时对按 id 缓存的真实 option 节点执行 `scrollIntoView({block:'nearest'})`，超过一屏也能看到当前项和键盘高亮；fake DOM 缺失/抛错均安全降级，无 timer/rAF。
- **测试与部署**：完整 mini-React 回归覆盖无原生 select/option、ARIA、全部动态/归档选项、鼠标与完整键盘、焦点返回、外部/滚动/resize/卸载、上下翻转和边缘定位、长列表滚动、CSS 特异性与 token-only、tooltip/右键互斥，以及全部旧功能。主会话构建 `client.js` 为 **176,040 bytes**，四份 JavaScript 语法检查和完整插件测试全部通过，生成物严格一致。插件 remove/install 均为 `application: applied`，enabled=true、无 warnings；未重启网关或修改真实配置。没有浏览器控制，系统白底消失、圆角/阴影/选中观感及真实焦点仍由用户刷新后人工确认。

### 热力图边缘高亮框裁剪修复（2026-11-22）

用户人工验收发现：年度热力图**最下面一行**格子悬停/高亮时高亮框下边沿缺失，随后补充**最右边一列**高亮框右边线也缺失。本轮由执行子代理接管完成（接管时工作树干净，无前一中断代理的残留改动），仅修改插件 `src/client.js`、`scripts/test.mjs` 与重新生成的 `client.js`，不改 `server.mjs`、账号/计费逻辑、真实 keys/usage/日志或其他插件。

- **根因**：hover 高亮环是外扩 `box-shadow:0 0 0 1.5px`，键盘 focus 环是 `outline:2px` + `outline-offset:1px`（外扩 3px）；两者都是 ink overflow，**不会扩展滚动容器的可滚动区域**。`.qwh-pool-heatmap-scroll{overflow-x:auto;overflow-y:hidden}` 原先无任何 padding，而 chart（月份行＋网格）的右缘/底缘与滚动容器内容缘完全重合，裁剪发生在 padding box，因此最下行环的底边与最右列环的右边被裁掉。上/左本就有空间（grid 上方月份行＋6px margin、左侧 32px 星期 gutter＋10px 间距），故只有底/右缺边，与用户两次报告吻合。
- **修复**：滚动容器加 `padding:0 4px 4px 0`（3px 最大环外扩＋1px 抗锯齿余量；Chromium 将末端 padding 计入可滚动区域，窄屏横向滚到最右时同样闭合）；图例 margin-top 由 12px 改 8px 补偿底部 4px，网格到图例视觉间距与卡片高度不变。53×7 模型、12px 最小格子、4px gap、3px radius、月份/星期/图例左对齐、tooltip/listbox/右键菜单等交互均未改动；月份行与网格同在 chart 内同步缩 4px，对齐不变，无新增横向滚动或布局跳动。
- **回归断言**：插件 `scripts/test.mjs` 新增 3 条 CSS 断言（scroll 必须保留 `padding:0 4px 4px 0` 绘制余量；hover 环锁定 1.5px 外扩阴影；focus 环锁定 offset 1px＋2px outline），图例 margin 断言同步更新为 8px 并注明补偿关系。
- **本轮真实命令与结果（2026-11-22，执行子代理）**：
  - 项目根目录 `node --check server.mjs`、`node --check test.mjs` 均退出 0；`node --test test.mjs`：**147 项测试、147 通过、0 失败**（duration 约 29.4 秒）。测试全部使用临时目录、`listen(0)` 随机端口与本地 mock 上游，未触碰真实 keys.json、usage.jsonl、运行日志或当前 127.0.0.1:8788 网关，未发真实上游/计费请求。
  - 插件目录 `node scripts/build.mjs` 退出 0，生成 `client.js` **176,754 bytes**（由 src/core.js 注入 `/*__KEYPOOL_CORE__*/` 标记生成，未手改生成物）；`node scripts/test.mjs` 全部通过（二者即 package.json `check` 总入口）。复跑构建后生成物无额外变化，与源码组合一致。
  - `git diff --check` 无空白错误；变更仅限插件 3 个文件＋根 `README.md`＋本文件。未 commit/push，未安装依赖/插件，未重启/停止网关，未启动替代服务器。
- **初步人工验收**：用户刷新后表示“现在界面应该是没什么问题了”。据此记录为**本轮边框修复初步人工验收通过/界面无明显问题**；这不是所有浏览器、DPI、主题和交互均已全量视觉验收的结论。
- **登录自启动只读核查证据（补记）**：2026-11-22 只读复核（`Get-ScheduledTask`/`Get-ScheduledTaskInfo` 与 `Win32_Process`，未发 HTTP、未重启）：`Keypool Gateway` 任务 LastRunTime **2026-11-21 17:48:51**、状态 Running；当前网关 Node **PID 26248** 启动于 **2026-11-21 17:48:59**，命令行指向本项目 `server.mjs`；其父进程 PID 25380 为 `wscript.exe //B //NoLogo scripts\start-gateway.vbs`（创建于 17:48:51）。这证明当前网关实例当时确由该计划任务经 wscript 启动器拉起；但仅凭时间戳与进程树**不能区分**是真实用户登录触发还是手工 `Start-ScheduledTask` 触发。“重新重启 Windows 后再真实登录”的受控验证本轮**未做**，不得声称已验证（“重启恢复、校准值与登录自启动”一节中“下一次真实登录自动拉起分支尚未通过再次重启验证”的限制仍然有效）。

## 4. 仍需注意的限制

- 新逐行布局、浅色/深色主题、响应式断点和真实把手拖动手感没有浏览器控制可独立验证；接口、处理函数回归和安装状态不替代用户的视觉与交互验收。
- Windows 跨进程 SIGTERM 未实操；优雅退出逻辑通过进程内测试，Windows TerminateProcess 本身不可捕获。
- 健康探测未做真实 30 秒计时等待。
- 余额估算已开启，缓存命中与忙/闲时价格已按配置计价；但价格变更、上游缓存识别差异、上下文分档仍取单一较高档、平台实际规则、平台余额显示精度和网关外消耗都会造成偏差，仍不是精确账单。账号C A→B 区间修复后残留约 1% 偏差，尚无平台逐请求账单可进一步定位。

## 5. 后续使用

网关保持在 `127.0.0.1:8788` 运行。检查状态：

```powershell
Invoke-RestMethod http://127.0.0.1:8788/admin/status
Invoke-RestMethod http://127.0.0.1:8788/api/admin/dashboard
```

当前仍由旧的 Windows 登录自启动任务运行（迁移后改为 DSH 生命周期，见第 6 节；本节保留迁移前的状态）。查看或手工触发：

```powershell
Get-ScheduledTask -TaskName 'Keypool Gateway'
Start-ScheduledTask -TaskName 'Keypool Gateway'
```

调试时仍可在项目目录直接执行 `node server.mjs`。修改价格配置后需要重启网关，但应注意当前 DSH 本身也经由该网关调用模型，停止网关会中断当前会话；不要再把清理旧进程当作无影响操作。

刷新或重新打开 DSH 千问号池页面即可查看动态账号队列、真实状态、tokens 与估算余额。账号启停、新增和排序可直接在页面操作并持久保存；402 余额用尽账号进入“余额用尽”页，充值后可恢复。以后价格更新时，修改 `keys.json` 的 `modelPrices`、同步 [pricing.md](pricing.md) 并重启网关。查到平台真实余额后，可在插件里校准。

## 6. DSH 网关生命周期改造（实现、profile 安装与迁移阶段，2026-11-22）

> 本节记录代码/测试/迁移脚本/文档完成、profile 行安装和**实质迁移完成**，**不是**完整 E2E 验收。X 隐藏续跑、托盘退出停网关、崩溃/强杀收敛、重启后无登录自启等仍待人工验收。

### 6.1 需求与采用架构

用户已确认：“点窗口 X 隐藏到托盘时网关继续；托盘完整退出 DSH 时才停止网关。”据此采用 A1：独立宿主插件 + `ctx.subprocess` 进程所有权，不用 watcher，不把逻辑塞进现有 view，不改 `server.mjs`。

- 新文件 `scripts/dsh-gateway-lifecycle.mjs`：只有宿主半，随 desktop profile 启动挂载，与页面是否打开无关。
- 启动前探测 `127.0.0.1:8788/admin/status`（无 Origin、短超时）；只有符合 `{version/uptimeSec, keys[]}` 形状的响应才识别为现有网关（foreign）。foreign 不 spawn、不拥有、dispose 不 kill；foreign 消失后由 5 秒探测循环接管。
- 无网关时通过 `ctx.subprocess.spawn` 启动 `node server.mjs`（Node 路径优先 `KEYPOOL_NODE_EXE`、Program Files、PATH，最后 Electron `ELECTRON_RUN_AS_NODE=1`；项目根由模块位置推导，不写死用户绝对路径）。
- 自有进程通过 handle 管理；dispose 只 `terminate()` 自己的 handle，不按进程名/PID 扫描。dispose 与 pending probe / Node 解析 / spawn 的竞态均在测试中覆盖。
- 自有进程异常退出（非 0 或 signal）在 DSH 运行期间按 1s 起、最大 30s 的退避重启；正常退出不重启；dispose 后不再重启。所有 timer/事件 Promise 均 catch，避免 DSH fail-loud 因未处理 rejection 退出。
- Windows 上 `ctx.subprocess` 使用 dsh-subprocess-local 的私有 runner + Job Object；DSH 完整退出、Host 崩溃/强杀、runner 被杀时由 Job 终止网关。该路径是 TerminateProcess 语义，不是 `server.mjs` 的 SIGTERM 优雅分支。若 provider 因环境原因回退到弱包含，强杀场景的收敛会变弱；本轮未在真实宿主内验证该路径，待安装后实测。
- 独立评审后的非阻断改进已落实：spawn 的 stdout/stderr 均使用有界 collect `{ maxBytes: 8192 }`（不再使用未文档化的 stdout `'ignore'`）；PATH 解析出的 Node 候选在 fileCheck/resolveExecutable 前转为绝对路径；迁移脚本的 Principal SID 解析失败或与当前用户 SID 不一致时直接拒绝，不再有同名回退；profile 行预检跳过注释行，只匹配有效的 id/name 行。

### 6.2 实际执行的命令与结果（2026-11-22）

- `node --check scripts/dsh-gateway-lifecycle.mjs`：exit 0。
- `node --check scripts/test-gateway-lifecycle.mjs`：exit 0。
- `node --test scripts/test-gateway-lifecycle.mjs`：**24 项测试、24 通过、0 失败**（duration 约 130ms）。覆盖：宿主插件导出/effect 注册；无网关 spawn 一次且 stdio 形状为 `stdin:'ignore'`、stdout/stderr `{maxBytes:8192}`；foreign 不 spawn/dispose 不 kill；foreign 消失接管；重复 start 共享同一 in-flight；dispose 在 pending probe、pending Node 解析、pending spawn 三种竞态；dispose 只终止自有 handle 且幂等；dispose 中止在飞 probe；异常退出退避重启（1s→2s）；正常退出不重启；dispose 后不重启；probe/spawn/child-exit 异常被捕获且 `unhandledRejection` 为 0；HTTP 形状分类（临时回环服务器，无 Origin，未连接 8788）；probe abort；Node 路径解析（含相对 PATH 项转绝对路径）。
- `node --check server.mjs`、`node --check test.mjs`：此前一轮 exit 0；本轮 server 未改，未重跑根 147 项。
- `node --test test.mjs`：**此前一轮 147 项测试、147 通过、0 失败**（duration 约 29.5 秒）；本轮未重跑。测试使用临时目录、随机端口和本地 mock 上游，未触碰真实 keys/usage/日志或 8788 网关。
- `scripts/migrate-to-dsh-lifecycle.ps1`：PowerShell parser 解析 0 错误。在当前 DSH 仍运行时执行 `-WhatIf`：脚本按要求在 DSH 运行检查处退出 1；执行前后 `Keypool Gateway` 任务均为 **Running**、8788 监听 PID 均为 **26248**，确认 WhatIf 拒绝路径没有修改任务或进程。另以只读方式核对了任务 XML 的 Principal SID 与当前用户 SID 一致、Action 为 `wscript.exe`、Arguments 指向本项目 `start-gateway.vbs`、WorkingDirectory 为本项目根；这些校验在 DSH 运行时不会进入迁移分支，只做了静态/只读核对。脚本还包含“desktop profile patch 中必须有 lifecycle 行”的默认拒绝与 `-AllowMissingLifecycleRow` 覆盖，以及 `-ProfilePatch` 路径参数；这些分支未在 DSH 退出后执行。
- 迁移脚本的**真实停止路径未执行**（按本阶段要求），包括 Disable-ScheduledTask、Stop-Process、端口/launcher 收敛等待；这些路径只有静态审查与安全预检，不能声称已验证。
- `git diff --check`：exit 0；工作树仅 `README.md`、`docs/acceptance.md` 两个修改和 4 个新脚本文件。

### 6.3 profile 行安装记录（2026-11-22 21:29）

- 安装前只读核对：HEAD `0deaabb`；工作树仅本任务 5 个文件；旧任务 **Running**、LastRunTime 2026-11-21 17:48:51；8788 仅一个监听者 **PID 26248**；DSH 6 个进程存活。
- 备份：`~/.dsh/profiles/desktop/cordis.patch.yml.before-keypool-lifecycle-20261122-212944`；原文件 SHA256 `E7DADCE134390E7378778648BF901D4CC1A402A6C14BA656CB6F78C569922329`，11,873 bytes，UTF-8 无 BOM，LF 319。
- 追加：第 320 行 `- insert:`、第 321 行 `- id: keypool-gateway-lifecycle`、第 322 行 `name: '<项目根目录>/scripts/dsh-gateway-lifecycle.mjs'`；仅一处有效 id，路径存在；新文件 SHA256 `625EAA55A17EA27AEFE7F932AA137C76BD54C71577A3E38D1E5ECF95DDB1882A`，12,015 bytes，LF 322；原内容前缀逐字节保留；未改 bundles、模型 provider、其他插件行或 app.asar。
- 安装后观察 5 秒：任务仍 **Running**、LastRunTime 未变；8788 仍仅有 **PID 26248** 一个监听者；DSH 6 个进程存活；没有第二个 gateway/runner 进程。
- HMR/加载：安装当时无法从安全只读证据确认新行是否已被 HMR 加载；后续用户重新打开 DSH，并由 6.6 的新网关启动路径证实插件已加载（新网关 30144 的父进程为 DSH subprocess runner）。

### 6.4 用户首次迁移预检失败与 PowerShell 5.1 修复（2026-11-22）

- **现象**：用户按步骤完整退出 DSH 后运行 `-WhatIf`，Windows PowerShell 5.1 输出 `[keypool-migrate] ERROR: The property 'Count' cannot be found on this object. Verify that the property exists.`，随后返回提示符；正式迁移命令未运行。
- **根因**：旧脚本 `Assert-NoDshRunning` 第 95 行 `$running = Get-RunningDshProcesses` 在 DSH 完全退出时没有任何输出，`$running` 为 `$null`；PowerShell 5.1 StrictMode 下 `$null.Count` 抛 `PropertyNotFoundException`。当前 DSH 运行时有 6 个进程，因此此前 WhatIf 拒绝路径没有触发该行。
- **安全状态**：错误发生在 DSH 存活检查阶段，早于任何 `ShouldProcess`/`Disable-ScheduledTask`/`Stop-Process`。只读核对：任务仍 **Running**、LastRunTime 仍 2026-11-21 17:48:51；8788 仍只有 **PID 26248** 一个监听者；profile 行与备份仍在；DSH 已重新打开（6 个进程）；Git 工作树仍只有本任务文件。没有正式迁移或任务/网关变化。
- **修复**：新增 `Get-SafeCount`（`$null`/0/1/N 安全）；`Assert-NoDshRunning`、`Get-GatewayListener`、task Actions 全部安全数组化并通过 helper 计数；`[0]` 只在计数校验通过后访问。未关闭 StrictMode，未削弱 DSH 存活、PID、父进程、SID、路径校验。
- **WhatIf 噪声**：PS5.1 下模块自动加载会输出 Set/New Alias WhatIf 行。脚本在导入 CimCmdlets/NetTCPIP/ScheduledTasks 时临时将 `$WhatIfPreference` 置 false，并在 finally 恢复；后续 `$PSCmdlet.ShouldProcess` 仍受 `-WhatIf` 保护。当前 PS5.1 WhatIf 输出只剩脚本消息和 DSH 拒绝，无别名噪声。
- **本轮真实测试**：
  - `scripts/test-migrate-ps51.ps1`：6.4 首次修复时为 **12 项全部通过**；6.5 扩展到 **23 项全部通过**（以下为当前覆盖：safeCount 0/1/N；Assert-NoDshRunning 0 进程不抛、1/2 进程仍拒绝；Get-GatewayListener 0/1/2 监听者；注释行忽略、有效行识别；Task State/Enabled 语义）。测试只从迁移脚本 AST 提取辅助函数并用 fake 数据调用，不执行迁移入口、不碰任务/网关/profile。
  - Windows PowerShell 5.1 parser：迁移脚本与测试脚本均 0 错误。
  - PS5.1 `-WhatIf`：exit 1（DSH 仍运行拒绝），任务/PID 前后不变；无 Cim/Net 别名 WhatIf 噪声。
  - 生命周期 Node 测试：24/24 通过；`git diff --check`：exit 0。
  - 根 147 项为此前一轮，server 未改，本轮未重跑。
- **未覆盖**：DSH 完全退出后的正式迁移路径仍未执行；0/1/N 计数与 0/1/2 监听者已用 fake 数据覆盖，但任务/端口/父链/SID 的完整“DSH 已退出”路径仍需真实重试。上次完整 WhatIf 已通过；本次禁用状态判定修复只作用于 WhatIf 之后的真实分支，因此 DSH 完整退出后可直接重试正式迁移；若失败发送完整诊断。正式 Disable/Stop 分支仍未跑。

### 6.5 正式迁移在禁用状态判定处失败与修复（2026-11-22）

- **第二次用户切换失败（事实）**：用户预检全部通过后，确认禁用 `Keypool Gateway`，脚本输出了 `an error occurred before stopping the gateway; re-enabling the task to restore the previous state`、`scheduled task re-enabled`，最后 `ERROR: task 'Keypool Gateway' did not become Disabled`。脚本在停止网关前回滚；**旧网关未停止**，正式迁移未完成。这是继 6.4 预检 `.Count` 失败后的第二次用户切换失败，不能写成“已迁移”。
- **根因**：`Disable-ScheduledTask` 后脚本只检查 `State -eq 'Disabled'`。但正在运行的任务被禁用后，`Get-ScheduledTask` 的 `State` 仍可能是 `Running`；真正表示“以后不再触发”的是 `Settings.Enabled=false`，导出的任务 XML 为 `<Settings><Enabled>false</Enabled></Settings>`。旧检查把 `State=Running` 误判为禁用失败，触发 catch 的 re-enable。
- **只读证据**：
  - 当前实际任务：`State=Running`、`Settings.Enabled=True`、导出 XML 的 Enabled 节点缺失（默认启用）；没有被误改。
  - 本机 29 个空闲的已禁用任务：`State=Disabled`、`Settings.Enabled=False`、XML `Enabled=false`，说明这三个属性在空闲场景一致。
  - Microsoft `TASK_STATE_DISABLED` 定义为“已注册、已禁用且没有实例在排队或运行”；`TASK_STATE_RUNNING` 定义为“一个或多个实例正在运行”。因此有实例存活时 State 为 Running，即使任务已被禁用（[RunningTask.State](https://learn.microsoft.com/vi-vn/windows/win32/taskschd/runningtask-state)）。
  - PowerShell 论坛同类问题明确：禁用正在运行的任务后，`Get-ScheduledTask` 不会显示 Disabled，应检查 `Settings.Enabled`；XML 的 `Task.Settings.Enabled` 只在禁用时出现（[PowerShell Forums](https://forums.powershell.org/t/check-disabled-state-after-disable-scheduledtask-status-on-running-task/22435)）。
  - 无法在不触碰真实任务的前提下本地复现“State=Running + Enabled=false”的目标状态；该结论来自上述只读属性和官方语义，不是猜测。
- **修复**：新增 `Get-ScheduledTaskStatus`（读取 State/Settings.Enabled/XML Enabled）、`Test-ScheduledTaskDisabled`（要求 Found=true、Enabled=false、XML=false；State 不作为判定）、`Format-ScheduledTaskStatus`（脱敏诊断）。三处使用：
  1. 初始判断任务是否已经禁用（不再用 State==Disabled）；
  2. `Disable-ScheduledTask` 后确认，允许 State=Running，只要 Enabled=false 且 XML=false；
  3. 停止网关前再次确认，避免任务被意外启用后按失败策略重启。
- 查询/XML 导出异常会抛出并走原 catch/re-enable，不会当作“已禁用”继续。失败时输出 `State=... Enabled=... XmlEnabled=...`，保留原 re-enable 回滚。PS5.1 StrictMode 兼容，未关闭 StrictMode，未削弱 DSH/PID/父进程/SID/路径校验。
- **本轮真实测试**：`scripts/test-migrate-ps51.ps1` 扩展到 **23 项**，新增：State=Running+Enabled=false+XML=false 接受；Running+Enabled=true 拒绝；Disabled+Enabled=false 接受；缺 XML/缺 Enabled/任务不存在拒绝；查询异常拒绝；XML 导出异常拒绝；状态诊断包含 State/Enabled。全部通过。当前 PS5.1 WhatIf 仍 exit 1（DSH 运行拒绝），任务/PID 不变；生命周期 24/24；`git diff --check` 0。
- **仍未验证**：真实 `Disable-ScheduledTask` 后 State=Running/Enabled=false 的现场、真实停止网关、正式迁移和 E2E 仍未执行。该修复后的实际重试见 6.6。

### 6.6 第三次续跑：迁移实际成功与停止后 no-match 误报（2026-11-22）

- 用户在上一次正式尝试的第二次确认时直接关闭 PowerShell，任务保持 **Disabled / Settings.Enabled=false / XML Enabled=false**；旧网关未停，任务未回滚。随后重跑。
- 重跑脚本识别 `scheduled task is already disabled (State=Running, Enabled=false); no task change needed`，幂等跳过禁用；用户确认停止旧 PID 26248，输出 `stopped legacy gateway PID 26248`。
- 随后脚本在 `Wait-PortFree` → `Get-GatewayListener` 的 `Get-NetTCPConnection -State Listen -LocalPort 8788 -ErrorAction Stop` 上因**无匹配**抛错：
  - 异常类型 `Microsoft.PowerShell.Cmdletization.Cim.CimJobException`
  - `FullyQualifiedErrorId=CmdletizationQuery_NotFound,Get-NetTCPConnection`
  - `Category=ObjectNotFound`
  - 消息为 CIM 查询 `MSFT_NetTCPConnection ... LocalPort=8788 ... State=2` 找不到匹配对象。
  该错误发生在**旧网关已停止之后**；任务已 Disabled，停止已成功，不是迁移失败。
- **当前真实状态（只读核实）**：
  - `Keypool Gateway`：**State=Disabled**、`Settings.Enabled=false`、XML `Enabled=false`；LastRunTime 仍 2026-11-21 17:48:51，LastTaskResult 4294967295。
  - 旧 wscript 25380、旧 node 26248 **均已退出**。
  - 8788 仅 **1 个**监听者：新网关 **PID 30144**，`node.exe`（`C:\Program Files\nodejs\node.exe`），命令行含本项目 `server.mjs`；父进程 **35032** 为 DSH subprocess runner（命令行含 `subprocess`/Electron `ELECTRON_RUN_AS_NODE`），祖父 **34732** 为 DSH Host，再上 **33996** 为 DSH main；启动时间 22:48:06，晚于 DSH main 22:48:04。
  - 无第二个 8788 监听者、无旧 wscript/node 孤儿、无重复 gateway/runner；`/admin/status` 返回 200（version 1），未发送模型/上游请求。
  - profile 行仍在；Git 仍只有本任务 6 个文件。
- **启动路径实证通过**：旧登录任务已 Disabled，旧 wscript 进程不存在；新网关父进程是 DSH subprocess runner（非 wscript），启动时间紧随 DSH 启动，`/admin/status` 正常。可作为 lifecycle 插件启动路径的实证。
- **幂等续跑**：任务已禁用时脚本不重复 Disable，只继续校验并停止旧网关；用户中途关闭 PowerShell 未造成任务/网关半状态。
- **根因**：旧版 `Get-GatewayListener` 的查询行（修复前约第 149 行；`Wait-PortFree` 约第 195 行调用）使用 `Get-NetTCPConnection ... -ErrorAction Stop`。该 cmdlet 在无匹配时会产生非终止的 CIM no-match 错误；`-ErrorAction Stop` 将其升级为终止错误。PS5.1 在明确未监听的回环端口 65531 上实测：`Get-NetTCPConnection` 抛上述 `CimJobException`，而 `Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "LocalPort=65531 AND State=2" -ErrorAction Stop` 返回空且不抛错。
- **修复**：`Get-GatewayListener` 改为直接 `Get-CimInstance` 查询 `MSFT_NetTCPConnection`（`LocalPort=$Port AND State=2`），再过滤回环地址。0 监听返回 null；1 返回该监听者；N 仍拒绝；真实 CIM 查询失败仍抛出。移除不再使用的 `NetTCPIP` 导入与 `Get-NetTCPConnection` 前置检查，保留 `CimCmdlets`/`ScheduledTasks` 预导入。
- **测试**：`scripts/test-migrate-ps51.ps1` 扩展到 **27 项全部通过**，新增：
  - 真实 PS5.1 unused-port（动态分配/释放）上 `Get-CimInstance` 返回空；
  - 真实 `Get-NetTCPConnection` 无匹配抛 `CmdletizationQuery_NotFound`；
  - 真实 CIM 查询失败（无效 namespace）仍抛错；
  - fake `Get-CimInstance` 的 0/1/2 监听者与异常传播；
  - 原计数/禁用状态/行检测测试继续通过。
- **结论**：用户**不需要重跑迁移**；实际切换已完成，旧任务 Disabled、旧网关停止、新网关由 DSH 启动。脚本的停止后误报已修复，但 X 隐藏续跑、托盘退出停网关、崩溃/强杀 Job 收敛、重启后无登录自启等 E2E 仍待人工验收，不能提前写全量通过。后续 22:59 DSH 重启后 30144 消失、当前新 PID 28332，见 6.8。

### 6.7 未做与未验证

- **前两次失败，第三次续跑实际完成切换**：6.4 预检 `.Count` 中断；6.5 正式尝试在禁用后因 `State` 误判 re-enable；6.6 续跑幂等跳过禁用、成功停止旧网关，但脚本在停止后 `Get-NetTCPConnection` 无匹配处误报。**实际迁移状态已完成，但脚本全路径无错/E2E 不能提前写通过。**
- profile 行已安装并备份；DSH 已重启并加载 lifecycle 行（新网关由 DSH subprocess runner 启动，启动路径实证通过）。
- 任务现为 **Disabled / Settings.Enabled=false / XML Enabled=false**；旧 wscript 25380、旧 node 26248 已退出。22:59 DSH 重启后，上一网关 30144 已消失，当前新网关 **PID 28332** 由 DSH subprocess runner 38844（Host 21756、main 22888）启动，8788 仅一个监听者，无孤儿/重复实例。
- 未由迁移脚本停止/重启 DSH；用户在操作过程中自行退出/重新打开了 DSH。未 commit/push。
- 未做完整端到端验收：点 X 后网关继续、托盘完整退出停网关、DSH 崩溃/强杀后 Job 收敛、重启后无登录自启、多实例/foreign 现场、真实模型调用，全部待人工验收。
- 迁移脚本的 DSH 已退出 WhatIf 完整路径未由我们执行；真实 Disable 已执行且成功（任务保持 Disabled），真实 Stop 已执行且成功（旧 PID 26248 已退出）；停止后的 no-match 误报已修复，但未再跑完整脚本确认“无错完成”。Principal SID 严格拒绝未在 DSH 退出后执行；profile 行注释过滤、计数、禁用状态、unused-port no-match 已用测试覆盖。
- 插件代码更新/HMR 重载后的网关重启行为未在真实宿主验证；实现按“file URL 行需重启 DSH 加载新代码”处理，待后续实测。
- A1 的资源代价：第三次续跑时观察到 subprocess runner 35032/新网关 30144；22:59 DSH 重启后为 runner 38844/新网关 28332。长期 CPU/内存影响仍需观察。
- `ctx.subprocess` 的 DSH 宿主内真实 spawn 已由新网关启动路径实证；真实 Job 终止/崩溃收敛仍未验证。

### 6.8 DSH 重启只读验收（2026-11-22 22:59）

- Windows 最近启动仍为 **2026-11-17 01:27:50**（约 5.9 天），因此本次是 **DSH 重启**，不是 Windows 重启；不能用于验证 Windows 重启后的登录自启场景。
- `Keypool Gateway` 仍 **Disabled / Settings.Enabled=false / XML Enabled=false**；LastRunTime 仍 **2026-11-21 17:48:51**；旧 wscript 25380、旧 node 26248 不存在，旧任务未复活。
- 上一 DSH 实例的 main 33996、Host 34732、runner 35032、网关 30144 **均已消失**；当前 8788 唯一监听 **PID 28332**（`node.exe`，命令行含本项目 `server.mjs`），启动时间 22:59:04，父/祖先链为 **runner 38844 → Host 21756 → main 22888**；`/admin/status` 返回 200（version 1），未发送模型/上游请求。
- 无第二个 8788 监听者、无重复 gateway/runner；profile lifecycle 行仍在，Git 仍只有本任务 6 个文件。
- **已验证**：DSH 启动拉起新网关；重启后旧实例无孤儿、无重复；旧任务未复活。
- **不能仅凭事后状态证明**：DSH 关闭期间 8788 确实曾释放、具体 dispose/Job 终止路径、崩溃/强杀收敛、X 隐藏续跑、托盘退出停网关、立即清理时序；Windows 重启场景本次未发生。
- 旧任务保留 Disabled 供回滚，不删除。

### 6.9 后续步骤

1. 当前已实质迁移成功，**不需要重跑迁移**；确认任务保持 Disabled、当前新网关 PID 28332 正常（若 DSH 重启，PID 会变化，仍应由 DSH 子进程树启动）。
2. 人工验收点 X 隐藏到托盘后网关继续工作、DSH 模型调用正常。
3. 托盘“退出应用”完整退出 DSH，确认网关停止且旧任务保持 Disabled、不会按登录/失败策略重启；重新启动 DSH 后确认新网关再次由插件启动。
4. 受控验收 DSH 崩溃/强杀后的 Job 收敛、Windows 重启后无登录自启、多实例/foreign、真实模型调用。
5. `MEMORY.md` 已更新长期生命周期规则；全部通过后再删除旧任务并按需补充记忆；失败时保留 Disabled 旧任务用于回滚。

### 6.10 只读运行状态复核（2026-11-27）

复查方式：只读系统查询（`Get-NetTCPConnection`、`Get-CimInstance Win32_Process`、`Get-ScheduledTask`/`Get-ScheduledTaskInfo`），**未向 8788 发送任何 HTTP/模型/上游请求**，未读取 `keys.json`/`usage.jsonl`/`keypool.log` 内容。

- 8788 **唯一**监听者：**PID 32136**，`C:\Program Files\nodejs\node.exe`，命令行指向本项目 `server.mjs`；启动时间 **2026-11-27 10:40:17**。
- 父链：**33764 `DeepSeek Harness.exe` → 29928 `DeepSeek Harness.exe --expose-internals` → 9116 `DeepSeek Harness.exe` → 13016 `explorer.exe`**。即网关仍由 DSH 宿主进程树拉起，不是计划任务/wscript 启动。
- `Keypool Gateway` 计划任务仍为 **State=Disabled / Settings.Enabled=False / LastRunTime 2026-11-21 17:48:51**，未复活。
- `server.mjs` 文件时间戳为 **2026-11-27 06:03:52**，早于 PID 32136 的启动时间。若据此主张“运行中的网关已包含提交 `7e815db`（本次复核前的 HEAD）里 `server.mjs` 的改动”，属 **mtime 推断，未通过接口验证**——本次没有请求 `/admin/status` 或 `/api/admin/dashboard`。
- 本节只补记上述实测事实，不改变 6.7/6.8 的挂账结论：点 X 隐藏后网关续跑、托盘“退出应用”停网关、崩溃/强杀时 Windows Job 收敛、Windows 重启后无登录自启四项 E2E 仍待人工验收。

## 7. 顶部汇总卡＋消费柱状图（2026-11-23；已随提交 `19b8a9e` 入库）

契约：[usage-spending-chart.md](contracts/usage-spending-chart.md)（本轮新增，由实现子代理独占）。第 6 节生命周期改动原样保留，未回退、未覆盖、未提交。

### 7.1 实现范围

- 顶部信息区重做为两张全局大卡（左：总估算余额＋可用账号/总账号数；右：累计消费金额＋累计 tokens，含归档历史）；无充值按钮、无余额预警、无重复余额卡。余额口径沿用既有 `summarize` 估算，未发明修正系数。
- 两卡下方、年度热力图上方新增“消费金额”面板：今日/近7天/近30天范围切换（Asia/Shanghai 小时/自然日边界）、范围合计（消费/Tokens/API 请求次数）、独立账号自定义 listbox 筛选（只影响本面板）、蓝色 token 柱、悬浮/聚焦 tooltip、单一 roving tab stop 键盘导航、弹层/tooltip/右键菜单互斥。
- 年度热力图几何、月份/星期/图例对齐、边缘 padding 与高亮环、账号队列/右键菜单/排序/校准/归档恢复均未改动（CSS 关键行有回归断言）。
- 服务端：`KeyRuntime.daily` 追加 `costCny/unpricedRequests`，新增有界 `hourly`（仅保留最近 2 个日期键）；`recordUsage` 复用同一次 `computeCostCny` 结果累加，live 与 replay 同路径；dashboard 新增顶层 `usageSpending`；今日 daily 行扣除超前时钟的未来小时贡献。不重读台账、不新增存储/路由/错误码，不改余额/路由/402 归档。
- 插件 core 新增 `normalizeSpending`（缺失→null、畸形→DashboardDataError）、`buildSpendingModel`、`summarizeGlobal`；`summarize` 本身未改。client.js 由 `scripts/build.mjs` 重新生成。

### 7.2 已执行的验证（真实结果）

- 根 `node --test test.mjs`：**152 项全部通过、0 失败**（顶层 test 88 个，其中本轮新增 5 个；基线 83 个顶层/147 项；评审后修复轮重跑约 34.5 秒）。新增覆盖：30 日窗口与收集器排序/去重/零 tokens/小时边界；fake 台账 replay 的今日小时桶、跨午夜忙闲时（23:59 闲时 1 + 21:30 忙时 2）、缓存折价（1.02/0.51）、未知 alias（`unpricedRequests`、账号 `totalCostCny=null`）、归档历史、窗口外与未来 ts 保护、今日合计＝已过去小时桶之和、live 与重启 replay 一致（期望桶由 fake 台账 ts 独立重算，不假设背靠背记录同小时/同日）、空台账空桶、45 天历史下 `hourly.size <= 2` 且日费用累计与 `currentCost()` 一致（误差 <1e-6）、**裁剪钳制回归**（台账 ts 超前网关今日 +1/+2/+3 天：键集合 ⊆ {今日, 昨日}、今日桶存活、其后 live 风格 `recordUsage` 仍落入今日桶、今日 daily 行＝小时桶之和、未来日期不入 30 日窗口但时间线保留）。全部使用临时目录/随机端口/mock，未读真实台账。
- 插件 `node scripts/build.mjs`：成功（client.js 232183 字节）；`node scripts/test.mjs`：**全部通过**（含本轮新增消费图表 core/UI 回归与更新后的两卡布局断言；原有热力图/菜单/校准/拖拽/secret 扫描回归继续通过）。
- `node --check server.mjs`、`node --check client.js`：退出码 0。
- 旧网关兼容：缺 `usageSpending` 时仅面板提示“当前网关不支持消费图表”，两卡/热力图/管理不受影响（插件回归覆盖）。

### 7.3 未验证与人工验收清单

- **未重启真实网关/DSH**：server.mjs 改动需用户下次重启 DSH 后才生效；当前真实网关仍返回旧 shape（无 `usageSpending`），插件会显示“当前网关不支持消费图表”占位，属预期兼容行为。
- 页面视觉、明暗主题观感、柱比例与 tooltip/账号弹层手感、窄屏布局均由用户人工验收；脚本/构建测试不代表浏览器视觉通过。
- 重启 DSH 后建议逐项验收：
  1. 两卡数值与账号行口径一致（余额＝校准口径；右卡消费含归档历史）；缺价格账号存在时右卡为 `—`＋不可完整估算提示。
  2. 今日范围：未来小时无柱、无假零；已过去零消费小时可悬浮显示真实 0；合计＝各小时桶之和。
  3. 近7天/近30天切换合计联动；跨午夜忙闲时记录金额与账号行累计口径一致。
  4. 账号筛选只改变面板；两卡与热力图选择不变；弹层键盘全流程、与热力图 tooltip/右键菜单互斥、滚动/缩放后无残留。
  5. 明暗主题下柱色/卡片/弹层均随 token；≤640px 两卡上下排列、图表仅内部横向滚动。
  6. 热力图格子大小、月份/星期/图例对齐与边缘高亮环无回退。
- 性能边界：小时聚合有界（≤2 日期键×24×账号数），dashboard 不重读台账；真实长期运行内存/CPU 未实测。
- 未 commit/push；第 6 节生命周期 6 个文件保持未提交原状。

### 7.4 独立评审后的最小修复（2026-11-23 凌晨，未提交）

1. **hourly 裁剪边界修复（已实证缺陷）**：原裁剪以「台账最新日期」为基准，台账 ts 超前网关上海今日 ≥2 天时会把今日 map 裁掉，后续今日记录写入脱离 map 的孤立桶（今日小时空、daily 合计≠小时和）。现 `_recordHourlyUsage` 的保留窗口钳制到 `shanghaiDateKey(Date.now())`：只保留今日/昨日两个日期键，超前日期桶插入即裁（图表从不读取），`_pruneHourly(cutoff, max)` 增加上界；`_buildUsageSpending` 同步用上界裁剪。正常 latest=今日、+1 天、45 天 replay、今日未来小时扣减行为不变（既有回归全过）。新增根回归 `hourly retention is clamped to the gateway clock when ledger ts is days ahead`（+1/+2/+3 天＋其后 live 风格写入）。
2. **契约措辞与实现对齐**：范围切换契约由「role=tablist 或 radiogroup」更新为真实语义「`role=group` + 每按钮 `aria-pressed` 的原生 toggle 按钮组（Tab/Enter/Space）」；键盘条目同步（范围按钮原生键、弹层完整键集）。代码语义本身可访问，未为措辞重做交互。
3. **未完整计价标记去重**：范围合计去掉尾随「+」，仅保留「含未知价格」tag；桶级 tooltip/aria-label 保留尾随「+」（该处无 tag）。契约、README、插件 README/DETAIL 中英同步；插件回归断言合计不带「+」且 tag 存在、桶 tooltip 仍带「+」。
4. **live/replay 跨小时 flake 消除（小改）**：该测试不再假设背靠背两条记录同小时/同日，改为读取 fake 台账 ts 用 `expectedSpending` 独立重算期望桶后逐行比对；跨读直接比对仅在 endDate 相同时执行。无服务端重构。
5. 浮点 ~1e-17 cosmetic 残留按评审意见不扩大修改。
- 修复后重跑：根 `node --test test.mjs` **152/152 通过**；插件 `node scripts/build.mjs`（client.js 232121 字节）＋ `node scripts/test.mjs` 全部通过；`node --check server.mjs / test.mjs` 退出码 0；`git diff --check` 干净。生命周期与本功能已有改动全部保留，未重启 DSH/网关，未 commit/push。
- 仍需用户验收项不变（7.3 清单）；另加：重启后若台账存在超前时钟记录，今日小时与合计应一致（修复点 1 的真实数据观感）。

## 8. 年度热力图 tooltip 增加日消费金额（2026-11-23；已随提交 `19b8a9e` 入库）

契约：[usage-heatmap.md](contracts/usage-heatmap.md)（本轮最小扩展）。第 6 节生命周期、第 7 节消费图表/两卡/三卡与 7 天柱宽改动全部原样保留，未覆盖、未回退、未提交；未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log 内容。

### 8.1 字段与数据流

- 复用上一功能已在 `recordUsage`（live 与 replay 同路径）用**同一次** `computeCostCny` 结果累加的 `KeyRuntime.daily.costCny/unpricedRequests`；本轮不重新计价、不新增系数、不改余额/校准时间线。
- `usageHeatmap` 新增顶层 `costSupported: true`，`days[]` 每行新增 `{ costCny, unpricedRequests }`；`collectUsageHeatmapDays` 只读取已有 daily 聚合（缺失/非法值安全回退为 0），保持 date+accountId 排序去重、零 tokens 记录、归档历史、Asia/Shanghai 与 53×7 窗口不变。
- 插件 `normalizeHeatmap` 校验并保留费用字段：`costSupported` 必须是 boolean（缺省按旧网关 false）；为 true 时每行必须有非负有限 `costCny` 与非负安全整数 `unpricedRequests`，否则整页按 `DashboardDataError`；旧网关未声明能力时忽略行内费用字段，不半信半疑地展示。`buildHeatmapModel` 为每个格子/合计累加所选账号范围的费用，全部账号合计、单账号与归档历史互不串数据；未来格费用恒 0 且不计入合计；`totals` 增加 `costCny/unpricedRequests/costKnown`。

### 8.2 UI 显示语义

- 鼠标悬浮与键盘 `focus-visible` 共用同一 tooltip；`aria-label` 同步：有完整费用显示如 `¥12.34`；`unpricedRequests > 0` 时金额带尾随 `+`，并增加独立“含未知价格”说明（中英文完整），不让人误以为完整；真实零消费显示 `¥0.00`。
- 未来日期仍只显示“未来日期，暂无用量”，不伪造零用量或零费用。旧网关缺费用字段时省略费用行，**不显示伪造 ¥0.00**，热力图/页面其余功能不受影响；无用量（新网关）与旧网关缺字段可由 `costSupported` 与 `¥0.00` 区分。
- tooltip 仍为 fixed、`pointer-events:none`、跟随鼠标、视口夹紧、离开/滚动/resize/切换账号/刷新/卸载清理，并与消费图/账号 listbox/右键菜单互斥。仅按内容增加高度：费用行 89px、含未知价格说明 107px（未来仍 53px、旧网关仍 71px），未改格子尺寸、月份/星期/图例对齐、边缘高亮 padding、7 天柱宽或两卡/三卡布局。

### 8.3 变更文件

- `server.mjs`：`collectUsageHeatmapDays` 输出日费用与未计价计数，`_buildUsageHeatmap` 输出 `costSupported: true`。
- `test.mjs`：更新契约形状断言；采集器费用回退；新增日费用同源、未知 alias、零 tokens、跨账号/归档、heatmap 与 `usageSpending` 同值、重启 replay 一致等回归。
- 插件 `src/core.js`、`src/client.js`、`scripts/test.mjs`、重新生成的 `client.js`。
- 契约/文档：`docs/contracts/usage-heatmap.md`、根 `README.md`、插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`、本文件。
- 未改 `keys.json`、`usage.jsonl`、`keypool.log`、`docs/pricing.md`、locale JSON 或生命周期脚本。

### 8.4 已执行的验证（真实结果）

- 根 `node --check server.mjs`、`node --check test.mjs`：退出码 0；`node --test test.mjs`：**153/153 通过、0 失败**（顶层 test 89 个，本轮新增 1 个；耗时约 34.8 秒）。
- 插件 `node scripts/build.mjs`：成功（client.js **241,783 字节**）；`node scripts/test.mjs`：**全部通过**（新增/更新旧新字段归一化、费用合计、未知标记、未来、aria/tooltip、旧网关兼容与既有几何互斥回归）。
- `node --check` 插件 `src/client.js`、`src/core.js`、生成的 `client.js`、`index.js`：退出码 0；`git diff --check`：退出码 0。
- 全部测试使用临时目录/随机端口/mock 或纯数据，不读取真实台账/密钥/日志。

### 8.5 未验证与人工验收清单

- **未重启真实 DSH/网关**：`server.mjs` 改动需用户完整退出并重启 DSH 后由生命周期插件拉起新网关才生效。当前真实网关仍返回旧 shape（无 `costSupported`/日费用），插件会省略费用行，这是预期的旧网关兼容行为，不是 bug。
- 页面视觉、tooltip 尺寸/换向手感、金额格式与未知价格标记的可读性、明暗主题与窄屏均由用户人工验收；脚本/构建测试不代表浏览器视觉通过。
- 重启 DSH 后建议验收：
  1. 悬浮/键盘聚焦任意有记录的日期，tooltip 与 `aria-label` 均出现“消费金额”；金额与账号行累计/消费图表同日口径一致。
  2. 存在未知 alias 的日期显示尾随 `+` 和“含未知价格”，不显示为完整金额；无未定价记录的真实零消费显示 `¥0.00`。
  3. 未来日期只显示未来提示；旧网关（若仍运行旧版本）不出现伪造 ¥0.00，热力图其余功能正常。
  4. 全部账号/单账号/归档账号切换后费用合计与显示不串数据；tooltip 靠近右侧/底部不溢出，离开/滚动/resize 后无残留。
  5. 热力图格子尺寸、月份/星期/图例对齐、边缘高亮环、7 天柱宽与两卡/三卡布局无回退。
- 未 commit/push；本轮改动与第 6、7 节未提交改动一并保留在工作树。

## 9. 账号卡片指针拖拽与实时让位（2026-11-23；已随提交 `19b8a9e` 入库）

用户反馈上一版拖动账号卡片时卡片不跟鼠标。第 6 节生命周期、第 7 节消费图表/两卡/三卡、第 8 节热力图日费用改动全部原样保留，未覆盖、未回退、未提交；未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log 内容。

### 9.1 根因与方案

- **根因（第一版 HTML5 拖拽）**：`src/client.js` 的行首把手最初使用原生 `draggable` + `dragstart/dragover/drop/dragend`。浏览器自管的 HTML5 拖影是半透明快照，不能实时跟随指针；拖动期间原卡片只降透明度、目标行只显示 2px 插入线，没有兄弟卡片让位动画；`dragover` 在部分指针设备上节奏不稳，drop 才第一次计算顺序。`dragPlace` 用事件 `currentTarget` 的半区判断 before/after，也无法覆盖滚动与中点跨越。
- **第二版 Pointer 拖拽的闪烁根因（本轮修复）**：第一版 Pointer 方案每跨中线先 `core.reorderAccounts` → `setDraftValue` 触发真实 React 重排，再在下一 rAF 用 FLIP 反向 transform 补偿；这会出现“先显示一帧新位置再反向补”或 transform/transition 清理时序造成的闪烁，且跨中线会重渲染整个 dashboard。本轮改为**拖动期间真实 DOM 顺序保持稳定，只用 translateY 做视觉预览**。
- **状态机**：`pending`（把手 pointerdown，未达阈值，可普通点击）→ `active`（移动超过 4px，浮动副本跟手、行 translateY 预览）→ `returning`（pointerup 后约 170ms 归位，结束才持久化并提交真实顺序）。pointerdown 时立即把 Pointer Capture 设在**稳定页面根容器**上，而不是把手或账号行：React 只在 drop 提交时重排行节点，Chromium 会释放被移动元素的指针捕获；根容器不随行序移动，这同时保证指针移出窗口后仍能收到 pointerup。仅 `active` 预览、仅 `returning` 完成后提交且只提交一次。非主键、非 primary pointer、非账号队列视图、网关未就绪、保存中或已有拖动时直接忽略。
- **跟手**：浮动副本复用真实 `AccountRow` 渲染（同网格、状态 pill、tokens、余额与优先级数字），fixed 定位、宽度/高度取原卡片 `getBoundingClientRect()` 的精确值、`pointer-events:none`、prominent 阴影 + business 描边、**不缩放**；同一行内的 `pointermove` 只直接写浮动副本的 `style.transform`，不经过 React state、不触发 Dashboard 重渲染。原卡片保留布局槽位但 `opacity:0;pointer-events:none`，并以 `aria-hidden`/`tabIndex=-1` 退出无障碍与 Tab 顺序。
- **让位预览**：拖动期间 `displayIds` 始终使用服务器/真实顺序，React 不因跨中线重排 DOM。命中与目标槽位全部由稳定布局几何计算（`offsetTop`/`offsetHeight`、容器 `getBoundingClientRect()` 的 top 与列表宽度），**不读取已 transform 的行 rect**，避免动画中间值反馈抖动。每次跨中线只更新 ref 中的 previewOrder，并在下一 rAF（测试 host 内同步）为每行写入**绝对值** `translateY`（约 150ms CSS transition）；兄弟行连续上下滑动、反向可中途改向，不会累加 transform，也不触发 dashboard 重渲染。2px 死区防止中线抖动来回换位；拖动过程中不发请求。
- **保存/取消语义**：pointerup 后先把浮动副本动画到目标槽位（约 170ms）；结束后若顺序变化，才把预览顺序一次性写入 draft 并对最新完整非归档 id 集合去重补齐后调用既有 `saveOrder` 一次。React 采用新 DOM 顺序提交时，`useLayoutEffect` 在绘制前清除各行 preview transform/transition，使重排后的布局正好落在已经可见的位置上，不会先跳后补或闪烁。成功沿用乐观行序、`使用中`/`优先` 标记与蓝边切换，失败沿用既有回滚 + toast。Escape、pointercancel、稳定根容器上的捕获**真正异常丢失**、窗口失焦、组件卸载与网关掉线均只清理、不保存；pointerup 后浏览器隐式释放捕获产生的 lost 事件不属于异常，不取消归位/保存。pending/active 阶段若 `event.buttons === 0`（在窗口外松开但未收到 pointerup），待定手势直接放弃，活动手势按最后一次预览落点结束，避免幽灵拖动。取消/卸载会清除浮动节点引用、占位 class、行内 transform/transition/will-change、document/window 监听、计时器与 rAF，连续快速拖动不残留上一轮状态。
- **减少动态与边缘**：`prefers-reduced-motion` 下取消 CSS 过渡（preview transform 直接到位），仍按同一预览顺序提交。拖动进入列表上下 48px 边缘时以每帧 12px 的轻量 rAF 滚动并重算指针下卡片，离开边缘/松手/取消即停，不引入持续动画循环或第三方库。
- **互斥**：拖动开始时关闭账号右键菜单、热力图/消费账号 listbox 与两种 tooltip；行内按钮、输入、校准、启停、归档恢复、右键菜单与 Alt+↑/↓ 键盘排序未改动。未改 server/账号计费/生命周期/真实配置/台账日志，也未改 activeOrder 契约（仍是完整非归档 ids 的 `PUT /api/admin/accounts/order`）。

### 9.2 变更文件

- 插件 `src/client.js`：删除 HTML5 drag/`dragPlace`/drop 指示线；新增 Pointer Events 拖拽控制器、fixed 浮动副本、稳定几何槽位命中、绝对值 translateY 预览、drop 一次性提交 + 布局阶段清 transform、归位、边缘滚动、清理与 reduced-motion 分支。`AccountRow` 只在把手挂 pointerdown，页面根容器持有 `ref` 与 `onLostPointerCapture` 作为稳定捕获目标；拖动期间真实行序不因预览改变。
- 插件 `scripts/test.mjs`：扩展测试 harness 提交页面根、列表容器与浮动节点 ref（记录根容器 capture、提供稳定列表几何），登记带 `offsetTop`/`offsetHeight` 的假行 DOM，模拟指针事件；新增/改写阈值、跟手、宽高、拖动期间真实 key 顺序不变且跨中线不触发 dashboard 重渲染、各行绝对 translateY 目标、反向/连续跨线不累加、drop 前后 DOM 顺序只变一次且 transform 在提交时清除、单次提交、失败回滚、Esc/pointercancel/根捕获真正丢失/pointerup 后隐式 lost 不取消、pending 与 active 的窗外松开/窗口失焦、生产 rAF（含同帧多次跨线合并）、连续拖动、reduced-motion、拖回原位不写、拖动开始关闭菜单/listbox/tooltip 等回归；同步更新原 HTML5 drag 断言。
- 重新生成的插件 `client.js`（仅由 `scripts/build.mjs` 生成）。
- 插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md` 与本文档：仅同步本轮交互事实与验收说明。

### 9.3 已执行的验证（真实结果）

- 插件 `node scripts/build.mjs`：成功，生成的 `client.js` 为 **276,630 字节**。
- 插件 `node scripts/test.mjs`：**全部通过**（输出 `All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart and admin-UI checks passed.`）。
- `node --check src/client.js`、`node --check client.js`、`node --check index.js`：退出码均为 0；`git diff --check`：退出码 0（仅 Git 的 LF→CRLF 提示）。
- 测试实际驱动 Dashboard 验证：pointerdown 即在稳定页面根上捕获、把手不持有 capture；4px 阈值前点击无浮动卡片/无预览/无请求且监听清理；阈值后浮动卡片 width/height 为原卡片 900×64、`translate3d` 精确跟随每次指针位移、源行 `aria-hidden`/`tabIndex=-1`；跨中线后**真实 DOM key 顺序保持不变**、`host.renderCount` 不增加、兄弟行获得 150ms transition 与绝对 translateY（如下移时 `-72px/+144px`）、反向跨线目标重置不累加；drop 前 DOM 顺序保持稳定，170ms 归位定时器结束后才一次性变为目标顺序，layout effect 在提交后清除 transform/transition，仅一次 PUT 且 body 为完整 ids；拖回原位不写；保存失败 toast + 服务器顺序恢复；pointerup 后隐式 lost 不取消归位/保存；根捕获真正丢失、Esc、pointercancel 均不写且监听/计时器归零；pending 窗外松开/窗口失焦不产生幽灵拖动，active 窗外松开按最后预览单次保存；拖动中卸载清理；取消后立即再次拖动可正常单次保存；reduced-motion 无 CSS 过渡但仍按同一顺序预览与单次保存；生产 rAF 路径同帧多次跨线合并为一次目标写入，且不改变真实 DOM 顺序；列表顶边拖动每帧滚动 12px 且取消即停；拖动开始关闭工具提示、listbox 与右键菜单；Alt+↑/↓ 键盘排序、菜单、校准等既有回归继续通过。

### 9.4 未验证与人工验收

- 未在真实 DSH 面板内做浏览器自动化；只在临时页面用本机 Playwright/Chromium 最小 DOM 验证了指针捕获与拖动动画机制（见 9.5、9.6）。**真实面板手感与视觉未验收**：浮动卡片的阴影/描边观感、让位与归位的顺滑度、长列表边缘滚动速度、触屏拖动、窄屏/短视口下的落点、明暗主题均由用户人工验收；脚本测试只证明状态、顺序、单次提交与清理语义。
- 未对真实账号执行排序写操作；未重启 DSH/网关、未安装/禁用插件、未读取真实 keys/usage/log。
- 刷新方式：构建后的 `client.js` 在 DSH 页面加载时读取；请在现有 Web GUI 中刷新页面（或关闭并重新打开“千问号池”面板）获取新交互，不需要重启网关。若仍看到旧拖影或闪烁，说明页面未重新加载 bundle。
- 建议人工验收：1) 按住把手移动 4px 后卡片紧贴指针、宽度不变、阴影层级清晰；2) **连续上下**跨越其他卡片中线时兄弟卡片只做连续垂直滑动，无一帧跳到目标位再闪回、无透明度闪烁、反向拖动可中途改向；3) 松手后平滑落到目标槽位并只提交一次，成功 toast 与刷新后顺序一致；4) Esc、拖出后取消、窗口失焦、快速连拖均无残留浮动卡/占位/卡顿；5) 系统开启“减少动画”后无 CSS 过渡但仍能排序；6) Alt+↑/↓、右键菜单、启停/校准/归档恢复、active/preferred 标记与蓝边无回退。
- 未 commit/push；第 6、7、8 节与本轮改动一并保留在工作树。

### 9.5 独立评审阻断与修复（2026-11-23）

- **评审阻断**：原方案在 `active` 时对行首 handle 调用 `setPointerCapture`；Chromium 在预览换序用 `insertBefore` 移动被捕获 handle 的祖先行时会触发 `lostpointercapture` 并释放捕获，而旧 lost 处理器在 `active/pending` 一律取消，因此第一次**向下**跨中线换序就回退。评审用本机 Playwright + Chromium 最小页面实证“移动 DOM 即触发 lost；只改 opacity/pointer-events 不会”。
- **修复**：捕获改到不会随行重排移动的插件页面根容器，并在 `pending` pointerdown 即捕获；原把手/行不再持有捕获。`lostpointercapture` 只在稳定根容器于 `pending/active` 真正异常丢失时取消；`returning` 阶段的隐式释放忽略。清理对已释放 capture 幂等。新增 `event.buttons === 0` 的窗外松开兜底和 `window.blur` 清理。
- **真实 Chromium 证据**（本机 Playwright 1.64.1 + Chromium 1254 二进制 `chrome-win64\chrome.exe`，HeadlessChrome/158，`page.setContent` 最小 DOM，未启动替代 DSH 服务器、未访问真实账号/网关）：
  - **旧 handle 捕获**：一次 `insertBefore` 后 `lostOnCapture=1`、`hasCaptureAfterReorder=false`、`canceled=true`、`dragCompleted=false`（复现阻断）。
  - **新稳定根捕获**：同一 `insertBefore` 后 `lostOnCapture=0`、`hasCaptureAfterReorder=true`、pointerup 前快照 `lostOnRoot=0`/`canceled=false`、`hasCaptureBeforeUp=true`、`dragCompleted=true`；`lostOnRoot=1` 只出现在 pointerup 之后的隐式释放，对应真实代码的 `returning` 阶段，不会取消归位/保存。
  - 临时脚本与输出位于系统 TEMP，已删除、不入库。
- 修复后重跑插件 build/test、语法与 `git diff --check` 均通过（数值见 9.3）；页面真实手感仍待用户人工验收。

### 9.6 用户反馈“卡片运动闪烁”修复（2026-11-23）

- **真实根因**：第一版 Pointer 方案在每次跨中线时先 `core.reorderAccounts` → `setDraftValue` 让 React 真实重排 DOM，再在下一 rAF 用 FLIP 反向 transform 补偿。真实绘制时序中会先看到一帧新布局再反向补位，或 transition/transform 清理造成闪烁；跨中线还会重渲染整个 dashboard。脚本 FLIP 断言通过并没有覆盖用户可见的先跳后补。
- **修复方案**：拖动期间**真实 DOM/账号顺序保持稳定**，previewOrder 只存在 ref 中；命中与目标槽位由稳定的 `offsetTop`/`offsetHeight` 与列表容器几何计算，不读取已 transform 的 rect；每个跨线事件只安排一次 rAF，把各行写入**绝对值** `translateY`（约 150ms CSS transition），兄弟卡片连续滑动、反向中途改向、不累计 transform，也不触发 dashboard 重渲染。drop 后浮动副本先归位约 170ms；结束时才把预览顺序一次性写入真实顺序并保存一次，`useLayoutEffect` 在提交 DOM 后、绘制前清除 preview transform/transition，使重排后的布局正好落在已可见位置，无跳变。`prefers-reduced-motion` 关闭 CSS 过渡但保留同样的预览/提交语义。
- **真实 Chromium 动画证据**（本机 Playwright 1.64.1 + Chromium 1254 二进制 `chrome-win64\chrome.exe`，HeadlessChrome/158，`page.setContent` 最小 DOM，未启动替代 DSH 服务器、未访问真实账号/网关；4 行同高列表，A 拖到末尾）：
  - 预览期间 DOM 顺序始终为 `a,b,c,d`；提交后才变为 `b,c,d,a`（`orderStableDuringPreview=true`）。
  - 正向：首个采样 A 的 top 为起始 40，目标 256；逐帧最大位移 48.8px，没有“直接到 256 再回”的跳变。
  - 约 61.7ms 时反向：A 从 233.79 连续回落到 40，反向逐帧最大位移 44.85px，无跳回终点、无累计。
  - 提交前/后同一帧内 A 的 rect 均为 256，`commitDeltaMax=0`；DOM 顺序在同一任务内切到 `b,c,d,a`，即“布局重排 + 清 transform”视觉无缝。
  - 临时脚本与输出位于系统 TEMP，已删除、不入库。
- 该证据只验证最小 DOM 的动画/提交机制；真实 DSH 面板的视觉与手感仍由用户人工验收。

## 10. 消费柱状图“按模型堆叠”（2026-11-24；已随提交 `19b8a9e` 入库）

契约：[usage-spending-chart.md](contracts/usage-spending-chart.md) v2（v1 向后兼容扩展）。第 6～9 节生命周期、两卡/三卡/筛选布局、消费图表、热力图、拖拽动画改动全部保留，未覆盖、未回退、未提交；未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log 内容。

### 10.1 实现

- **服务端字段与聚合**：`KeyRuntime.recordUsage` 在原有 `computeCostCny` 同一处同时累加日/小时桶的 `modelCosts`（实际计费 model、`costCny`、`unpricedRequests`、内部记录数），不重新估价、不新增计价系数、不改余额/校准/路由。每个桶按**当前已知费用**维护最多 12 个模型：新模型费用高于最低项时替换它，被替换项整体进入 `modelOverflow`（金额、未计价数、记录数不丢），因此高费用模型不会因到达晚而被埋没；无可用 model 名同样进入 overflow。模型名清理控制字符、折叠空白、最长 160 字符并安全截断。hourly 保留 `[昨日, 今日+7 天]`，未来日期跨天后小时/模型完整；超过 7 天时置 `futureTruncated`。daily 的模型费用子映射保留近 30 天 + 7 天未来窗口，daily 行本身仍保留全部历史供热力图。`_buildUsageSpending` 增加 `modelBreakdownSupported/futureTruncated`，每行输出 `models[]`（费用优先 top-12，cost 降序/同名升序）与 `modelOverflow`；**今日日行从可见小时桶用同一 top-K 规则重新聚合**，不再对日桶/未来桶做两套 capped 结构相减，保证 models+overflow 与 day cost 严格对账。
- **插件纯计算**：`normalizeSpending` 严格校验能力/完整性标志、模型数组/overflow、排序/重复/数值/上限，并验证模型费用不超过桶总额；缺模型数组的中间版本降级为单色，存在但非法按数据错误处理。`buildSpendingModel` 在账号过滤后合并模型、按所选范围+账号的已知消费取前 5、将其余合并为 `other`（吸收 overflow 与浮点残差），保证 top5 段 + other = 桶总已知消费；颜色由整包模型名排序分配 12 色有限槽位（与消费排名无关，范围/账号切换稳定），other 固定中性色。三卡 totals 始终为全部模型合计，不受开关影响；`futureTruncated` 原样暴露给 UI。
- **插件 UI**：图表卡右上角新增原生「按模型」toggle（`aria-pressed`、Tab/Enter/Space）；关闭为单色总消费柱，开启为每时段堆叠柱。按最终契约图表内不设内联图例（单色/按模型切换前后卡片高度一致），模型名与颜色只在悬浮/聚焦详情中成对呈现；前 5 模型单独分段，其余中性“其他”。tooltip 主信息顺序保持 时间段 → 消费（未计价尾随 `+`）→ Tokens → API 请求次数，其下追加各模型消费/未计价状态/其他具体模型明细/overflow 说明；宽 `min(280px,100vw-16px)`、内容自适应、`max-height:min(360px,100vh-16px)`、内部滚动、视口四边夹紧，长模型名换行可读；鼠标、键盘与 `aria-label` 顺序一致。中间网关缺模型明细时按钮禁用并显示可见说明；旧网关缺 `usageSpending` 时维持原占位；空数据/真实零/全未计价分别诚实显示；`futureTruncated` 时卡头显示“部分未来时间记录超出小时保留窗口”。筛选行、三卡、7 天柱宽、热力图几何、右键菜单、listbox/tooltip 互斥与拖拽动画未改；消费柱与热力图键盘详情互斥；英文“其他”明细使用逗号分隔。刷新/范围/账号切换清理旧 tooltip，能力存在时保留开关。
- **测试**：根 `test.mjs` 增加多模型/多账号/归档/live-replay 期望、未知价格与零 tokens、未来小时日行一致性与 B1 组合（12 可见模型 + 未来第 13 个/同模型）、未来 +1/+2/+3 天跨天完整性与 +8 天截断标记、费用优先 top-12（12 低价 + 第 13 个高价）、模型 map 上限与 overflow 金额、模型名清洗/截断等覆盖；插件 `scripts/test.mjs` 增加 normalize/build 模型规则、toggle/图例/颜色稳定/前5+其他/堆叠比例/跨桶累计 top5/tooltip 顺序与明细/键盘/空/全未知/中间网关/截断提示/筛选联动/三卡不变/CSS 与既有布局回归。
- **文档**：契约 v2、根 `README.md`、插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md` 与本文档最小同步。

### 10.2 已执行的验证（真实结果）

- 根 `node --test test.mjs`：**158 项全部通过**（新增 B1 日行重聚、B2 未来保留/截断、N1 费用优先 top-K 等回归），耗时约 40 秒。
- 插件 `node scripts/build.mjs`：成功，生成 `client.js`（317,208 字节）；`node scripts/test.mjs`：**全部通过**（输出 `All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart and admin-UI checks passed.`）。
- `node --check server.mjs`、`node --check src/core.js`、`node --check src/client.js`、`node --check client.js`、`node --check index.js`：退出码均为 0。
- `git diff --check`：退出码 0（仅 Git 的 LF→CRLF 提示，无空白错误）。
- 测试全部使用临时目录/临时台账/mock 或随机端口；未读取真实 keys/usage/log，未重启真实网关或 DSH。

### 10.3 未验证与人工验收

- **未在真实 DSH 页面做浏览器自动化/截图**：堆叠柱视觉、分类色板观感（明暗主题、窄屏、模型详情换行）、tooltip 跟随/夹紧/内部滚动、详情中的长模型名截断、按钮位置与手感均由用户人工验收；脚本测试只证明数据结构、聚合/排序/有界、交互状态、ARIA/键盘与 CSS 规则存在。
- **server.mjs 与 client.js 均需下次重启 DSH 后生效**：服务端 `usageSpending` 新字段需要重启网关；插件 `client.js` 重新构建后需在现有 Web GUI 刷新页面/重开“千问号池”面板。当前真实网关在重启前仍返回旧 shape，插件会显示“当前网关不支持消费图表”或按模型按钮禁用，属预期兼容行为。
- 未 commit/push；所有改动保留在工作树。

### 10.4 独立评审修复（2026-11-24）

- **B1（日桶/未来桶 capped 结构相减不一致）**：今日日行改为从 `hour <= currentHour` 的可见小时桶用同一 top-K/overflow 规则重新聚合；不再对 daily 的 top-K 与 future 的 top-K 做按 model 名/overflow 分别相减。新增真实 Gateway 台账回归：12 个可见模型 + 未来小时第 13 个模型 + 同一可见模型的未来记录，断言今日行 `costCny=12`、models 合计 12、overflow 为 0，且 `models+overflow == cost`。用临时副本复现旧算法在同一台账上的输出为 `adjustedCost=12, modelSum=12, oldOverflowCost=0.5, modelsPlusOverflow=12.5, violates=true`，证明该回归对旧逻辑敏感（脚本仅写 TEMP，未入库）。
- **B2（未来日期小时桶被裁掉）**：`hourly` 保留窗口改为 `[昨日, 今日+7 天]`，未来日期在成为今日/昨日后照常输出小时与模型；daily 模型费用子映射保留 30 天 + 7 天未来窗口。+1/+2/+3 天记录通过伪时钟调用 `_buildUsageSpending` 验证成为今日后日行/小时/模型完整；+8 天记录设置 `futureTruncated=true` 并省略不完整的今日行，不伪造“真实零”。
- **N1（按到达序保留模型）**：每个桶按**当前已知费用**维护 top-12，新模型费用高于最低项时替换它，被替换项整体（含记录数）进入 overflow；新增 12 个低价 + 第 13 个高价回归，断言高价模型保留并排在 models 首位，overflow 仅含被替换的低价模型金额。跨小时累计 top5 由客户端聚合后按总费用正确排序，新增纯计算回归。
- **附加小修**：堆叠 tooltip CSS 宽度改为 `min(280px,calc(100vw - 16px))`，JS 夹紧同步按 viewport 收窄；英文“其他”模型明细使用逗号分隔（`spending.listSeparator`）；消费柱与热力图键盘详情浮层互斥（聚焦一方关闭另一方），并新增 UI 回归。


## 11. 视图偏好长期记忆（2026-11-24；已随提交 `19b8a9e` 入库）

契约：[view-preferences.md](contracts/view-preferences.md) v1（新增增量契约）。第 6～10 节的网关生命周期、账号管理、热力图、消费图表、拖拽动画改动全部保留，未覆盖、未回退、未提交；未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log 内容。

### 11.1 存储机制的选择（只读核对结论）

需求要求消费图范围、是否按模型、消费图账号筛选、热力图账号筛选四项在重开面板、刷新页面、**完整重启 DSH** 后恢复。核对结论：

- **localStorage 不成立**：DSH 桌面壳 `@deepseek-ai/dsh-desktop-host/lib/index.js` 以 `--host 127.0.0.1 --port 0` 启动 Web bundle，Web 组合里 `webserver.port` 为 `!!js ctx.webStartup.port ?? 3080`，因此每次重启由 OS 分配新端口；本次会话 URL 为 `http://127.0.0.1:65473`，既有验收记录中同一页面曾运行在 `http://127.0.0.1:61608`。`localStorage` 按 scheme+host+**port** 隔离，重启后属于新 Origin，旧值不可见，因此明确**不采用**，插件也没有写任何 localStorage 视图偏好。
- **cookie 不采用**：`document.cookie` 忽略端口但会被同机任意 `127.0.0.1` 服务读到（污染其他本机服务），且有效性取决于浏览器/Electron 会话清理策略与用户清理 cookie 的行为。
- **DSH 宿主偏好 API 对本插件不可达**：`@deepseek-ai/dsh-settings`（Host 用户设置文档/表单）与 `@deepseek-ai/dsh-storage`（`ctx.storageDomain`）均为 Host-only 服务；自建插件的 Client 半侧只注入 `slots`/`locale`/`layout`（`package.json` 的 `dsh.client.inject`），没有向宿主偏好写入的通道；把页面视图状态写进 profile patch 也不属于该文档职责。
- **采用**：网关 `127.0.0.1:8788`（端口固定）配置文件同目录的独立非敏感文件 `view-preferences.json`。页面本来就从该网关取快照，写接口复用既有 admin Origin/CSRF 边界（Origin 部分见 11.6：DSH 桌面渲染进程的真实来源是 `dsh-app://app`，需要与本路由精确匹配的窄例外）；文件在磁盘上，与进程、端口、浏览器存储无关，天然满足跨端口/跨重启。账号排序继续由既有 `PUT /api/admin/accounts/order` 持久化，未重复实现。

### 11.2 实现

- **服务端**：新增 `VIEW_PREFERENCES_PATH/FILE_NAME/VERSION/BODY_LIMIT_BYTES/FIELDS` 常量与 `defaultViewPreferencesView()`、`validateViewPreferencesDocument()`、`readViewPreferencesDocument()`、`resolveViewPreferencesPath()`；新增 `GET/PUT /api/admin/view-preferences`（`_handleViewPreferences`）；`_writeViewPreferencesAtomically` 用同目录临时文件（`wx`、`0600`）+ 通用 `_renameFileWithRetry` 原子替换（`_renameConfigWithRetry` 改为复用同一实现，行为不变），`_persistViewPreferences` 串行排队；dashboard 顶层新增增量字段 `viewPreferences`；`.gitignore` 排除 `view-preferences.json` 与其临时文件。不写 `keys.json`，偏好路径不触发配置 ACL 逻辑。
- **严格 schema**：`version` 必须恰为 `1`；`view` 只允许四个白名单字段（多一个即拒绝，`__proto__` 作为自有键同样被拒）；`spendingRange` 必须是 `today|7d|30d`，`spendingByModel` 必须是布尔，两个账号字段必须是 `null` 或匹配 `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$` 的 slug（1–128）；校验后重建新对象再落盘/回显，未声明字段永不采用。读到的文档缺失/不可读/带 BOM/非法 JSON/版本不符/字段越界一律回退默认值，`GET`/dashboard 仍 200，且不改写文件。
- **插件 core**：`VIEW_PREFERENCES_*`、`defaultViewPreferences()`、`normalizeViewPreferencesView()`、`parseViewPreferencesDocument()`、`viewPreferencesKey()`（规范键用于“同值不写”）、`buildViewPreferencesRequest()`（PUT + JSON + `X-KeyPool-Admin: 1`、`credentials: omit`）；`normalizeDashboard()` 返回 `viewPreferences: null`（旧网关/字段缺失＝不支持）或 `{ supported: true, view: 视图|null }`（文档损坏＝默认值但可被下一次修改修复）。
- **插件 UI**：`restoreViewPreferences()` 只对**首个成功快照**生效，并在 `setState({phase:'ready'})` 之前应用，所以第一帧就带已保存的选择，不会先画默认再闪回；`persistViewPreferences()` 仅在四个用户变更处理函数（范围、按模型、消费图账号、热力图账号）里调用，写入串行、按规范键去重、旧网关不写、失败每个面板最多一次 `prefs.saveFailed` 轻量 toast。两个账号筛选各自保存各自字段，互不串联。既有 UI、CSS 与拖拽动画未改。

### 11.3 已执行的验证（真实结果）

- 根 `node --test test.mjs`：**163 项全部通过**（顶层 99 个；含视图偏好 4 项与桌面 Origin 谓词 1 项，评审修复后重跑），耗时约 35 秒；失败为 0。
- 插件 `node scripts/build.mjs`：成功，生成 `client.js`（322,715 字节）；`node scripts/test.mjs`：**全部通过**，输出 `All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart, view-preference and admin-UI checks passed.`
- `node --check server.mjs`、`node --check test.mjs`、`node --check src/core.js`、`node --check src/client.js`、`node --check client.js`、`node --check scripts/test.mjs`：退出码均为 0。
- `git diff --check`：退出码 0（仅有 Git 的 LF→CRLF 提示，无空白错误）。
- 新增回归覆盖：首次默认；四项独立恢复（范围 30 天渲染 30 个槽位、按模型出现堆叠段、两个账号各自恢复）；两个账号筛选独立保存与互不串联；账号删除只让该图表回退全部账号；归档但存在的账号照常恢复；损坏/旧版本/越界文档回退默认且页面仍就绪；写时机（恢复不写、同值不写、每次变更恰好一次写、正文为白名单文档、`all` 落库为 `null`）；迟到刷新快照不覆盖用户刚做的选择；写失败只提示一次且账号操作可用；两个**不共享浏览器存储**的页面实例从同一网关文档恢复（模拟重启）；不写 localStorage。网关侧覆盖：默认值与 dashboard 附带字段、`PUT`/`GET` 往返、**进程重启后读回**、CSRF/方法/Content-Type/4 KiB 超限、**回环 Origin（含随机端口）与桌面 `dsh-app://app` 的 GET/PUT/预检成功**、桌面写缺管理头 403、桌面其它路由/方法/近似路径仍 403、越界文档逐条拒绝且不覆盖已接受文档、损坏/旧版本/带 BOM 回退默认且 dashboard 仍 200、写失败 500 且旧文档与 dashboard 不受影响、`keys.json` 未被改写、日志不含偏好内容、无残留临时文件。
- **回归敏感性（临时副本验证，未入库）**：在 `%TEMP%` 副本上分别注入 4 种错误实现并复跑，均按预期失败——① 不恢复消费图账号 → 四项恢复用例失败（实际 `heatmap.allAccounts` ≠ 期望 `账号B`）；② 去掉“同值不写” → 写次数 4 ≠ 3；③ 允许重复恢复 → 迟到快照用例失败（迟到 7d 覆盖了用户选的 30d）；④ 服务端接受未知字段 / 去掉管理头校验 → 越界文档用例失败（后者连带 6 项失败）。临时副本与脚本已删除。
- **跨产物联调探针（临时脚本 + 临时配置 + 随机端口，未入库）**：把真实 `server.mjs` 的新 Gateway（假 key、`port: 0`、mock upstream 从不访问）与真实插件 `src/core.js` 组合，验证 `GET /api/admin/dashboard` 的 `viewPreferences` 被真实客户端解析器读成 `{supported: true, view: 默认值}`；用客户端 `buildViewPreferencesRequest()` 直接 PUT 后返回 200 且回显一致，再次 dashboard 解析得到同一 `7d / 按模型 / 消费图=账号B / 热力图=全部`；非法范围 PUT 返回 400 `INVALID_VIEW_PREFERENCES` 且已存文档未被改写。脚本与临时目录已删除。
- **对当前真实网关的只读核对（不改动运行中的进程）**：正在运行的旧网关 `GET /api/admin/view-preferences` 返回 404 `NOT_FOUND`，`GET /api/admin/dashboard` 顶层为 `asOf, usageHeatmap, usageSpending, modelPrices, accounts`（无 `viewPreferences`）。这与插件的“旧网关=不支持”分支一致：重启前保持默认、不写、不提示，热力图与账号管理照常。
- 测试全部使用临时目录、随机端口与 mock/内存 fetch；未读取真实 keys/usage/log，未重启真实网关或 DSH。

### 11.4 未验证与人工验收

- **未在真实 DSH 页面做浏览器自动化或截图**：恢复后“无闪回”的实际观感、提示出现时机与位置、明暗主题与窄屏下的观感均由用户人工验收；脚本测试只证明数据结构、状态机、请求正文、时机与 CSS/文案存在，不构成视觉验收。
- **需要一次网关重启**：服务端新增路由与 dashboard 字段必须重启网关（或完整重启 DSH 让生命周期插件拉起新网关）才生效。重启前旧网关不返回 `viewPreferences`，插件按“不支持”处理：保持默认、不写、不提示，热力图与账号管理照常（已用只读请求核对，见 11.3）。
- **插件只需刷新页面，不需要重装**：`~/.dsh/profiles/desktop/package.json` 的依赖是 `link:<项目根目录>/.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747`，即加载本工作区目录；`client.js` 已重新构建，刷新页面（或重开“千问号池”面板）即加载新代码。另注：`~/.dsh/profiles/desktop/created-plugins/9159115b-...` 下另有一份三账号时代的旧副本（`client.js` 仅 42 KB），profile 并未引用它，本次未改动也未删除。
- **人工验收步骤**：① 重启后打开“千问号池”，把范围切到“近30天”、打开“按模型”、给消费图与热力图各选一个不同账号；② 关闭面板再打开 → 四项恢复；③ 刷新页面 → 四项恢复；④ 完整退出并重启 DSH（新端口）→ 四项恢复，且没有先默认后跳变；⑤ 选中某账号后在网关配置/管理接口删除该账号（或用临时配置模拟）→ 只有该图表回退“全部账号”，另一个图表选择不变；⑥ 把 `view-preferences.json` 改成非法内容 → 页面仍正常显示默认值，改一次选择后文件被修复。
- 未 commit/push；所有改动保留在工作树。

### 11.5 变更文件

- `server.mjs`：视图偏好常量、纯校验/读取函数、`GET/PUT /api/admin/view-preferences`、原子写与串行队列、dashboard 增量字段、通用 rename 重试。
- `test.mjs`：新增 4 项视图偏好测试与相关 import/helper。
- `.gitignore`：排除 `view-preferences.json` 与 `.view-preferences.json.*.tmp`。
- `.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/core.js`：偏好 schema/规范键/请求构造，`normalizeDashboard` 附带偏好。
- `.../src/client.js`：恢复/保存状态机、四个处理函数接线、`prefs.saveFailed` 中英文案。
- `.../client.js`：由 `scripts/build.mjs` 重新生成（勿手改）。
- `.../scripts/test.mjs`：视图偏好 1 组 core 规则 + 10 组 UI/时机/文案回归。
- `.../README.md`、`.../docs/DETAIL.md`、`.../docs/DETAIL.zh.md`：插件侧行为与契约说明。
- `README.md`：存储位置与理由、接口、客户端规则、测试与文件列表最小同步。
- `docs/contracts/view-preferences.md`（新增）、`docs/contracts/keypool.md`、`docs/contracts/usage-heatmap.md`、`docs/contracts/usage-spending-chart.md`：增量契约与交叉引用。
- `docs/acceptance.md`：本节。

### 11.6 独立评审 B1 修复（2026-11-24）

- **根因**：真实 DSH Electron 渲染进程的页面来源是 `dsh-app://app`，而 `server.mjs` 的 Origin 门禁对桌面来源只放行两类请求——只读 dashboard `GET`/`OPTIONS`，以及 `isDesktopAccountManagementRequest` 枚举的账号管理路由/方法。新的 `/api/admin/view-preferences` 两类都不属于，于是桌面页面里的偏好读/写/预检都在进入 handler 前被 403：回环浏览器标签下正常，桌面应用里完全失效。评审用临时 Gateway 复现（桌面 preflight/PUT 403、回环 PUT 200），本次修复并补真实进程验证。
- **最小修复（Origin）**：新增纯谓词 `isDesktopViewPreferencesRequest(method, pathname, origin)`——仅当 `origin === 'dsh-app://app'`、`pathname` **精确等于** `/api/admin/view-preferences`、方法为 `GET`/`PUT`/`OPTIONS`（大小写不敏感）时为真，并入唯一一处门禁判断；因此该例外与账号管理同构、按精确路径与方法声明，没有放宽到 `/admin/*`、`/api/admin/*` 或任何前缀匹配。handler 内约束一字未减：`X-KeyPool-Admin: 1`、JSON content-type、4 KiB 上限、四字段白名单、原子写与串行队列；CORS 仍走既有 `_managementCorsHeaders`（精确回显 Origin、`Vary: Origin`、允许 `Accept, Content-Type, X-KeyPool-Admin`，从不返回 `*`）。
- **测试（真实 Gateway，非 mock）**：根 `test.mjs` 新增①谓词单测：放行 `GET/PUT/OPTIONS`（含小写），拒绝 `POST`/`DELETE`/`PATCH`/`HEAD`、`/extra`、尾斜杠、`view-preferences2`、dashboard、账号管理路由、`/admin/status`、旧 keys 接口、代理路径、根路径、`null`/`undefined`，以及非桌面 Origin 全 false；②真实 in-process Gateway 矩阵：桌面 `OPTIONS` 204 且精确回显 `dsh-app://app`、允许 `GET, PUT, OPTIONS` 与 `X-KeyPool-Admin`、带 `Vary: Origin`；桌面 `GET` 200 读到已存文档；桌面 `PUT` 200、回显 `7d`，随后桌面 dashboard 读回同一文档；桌面写缺管理头仍 403；桌面 `POST`/`DELETE`、`/admin/status`、旧 keys 接口、`/api/admin/view-preferences/extra` 仍 403；回环 Origin（随机端口）`GET`/`PUT`/预检仍 200/200/204 并回显；`https://evil.example` 仍 403。
- **真实进程探针（临时配置 + 随机端口 + 临时目录，未入库）**：用真实 `node server.mjs` 子进程（假 key、`port: 0`、upstream 从不访问）走真实 HTTP：桌面 `OPTIONS` 204（`ACAO=dsh-app://app`、`allow=GET, PUT, OPTIONS`、`vary=Origin`）、桌面 `PUT` 200、桌面 `GET` 200、桌面 dashboard 200 且带同一 `viewPreferences`；桌面无管理头 `PUT` 403；桌面 `POST`/`DELETE` 本路由、`/admin/status`、`/extra` 均 403；回环 `PUT` 200（回显回环 Origin）；`https://evil.example` 403。脚本与临时目录已删除，未触碰真实 8788。
- **客户端小修（评审要求 3）**：① **写有界**——每次偏好写都带 5 秒超时与 `AbortController.abort()`（`Promise.race`），超时即放弃并释放串行写队列（下一次用户修改照常重写），失败仍每面板只提示一次；② **按模型偏好不被能力缺失抹掉**——此前 payload 缺 `modelBreakdownSupported` 时既有 effect 会把渲染状态 `spendingStacked` 复位为 `false`，用户此时改范围就会把存储里的 `spendingByModel: true` 隐式写成 `false`（已用回归复现）。现在“已存偏好”独立放在 `spendingByModelPrefRef`，能力缺失时只降级渲染并禁用开关、写回仍是 `true`，能力恢复后自动重新按偏好堆叠；正常有能力的路径行为不变。
- **变异验证（临时副本，未入库）**：把写回字段换回渲染状态 → 新回归失败（实际 `false` ≠ 期望 `true`）；把写超时改成永不 reject → 挂起用例失败（无 toast、队列不复位）。
- **本次验证结果**：根 `node --test test.mjs` **163 项全部通过**（约 35 秒）；插件 `node scripts/build.mjs` 成功（`client.js` 324,867 字节）、`node scripts/test.mjs` 全部通过；`node --check`（server/test/core/client/index/scripts）全部 0；`git diff --check` 退出码 0。
- **仍未验证**：没有重启真实网关/DSH（按要求），因此当前运行中的旧进程仍是旧代码（404、dashboard 无 `viewPreferences`）；桌面 Origin 的修复由真实 `server.mjs` 子进程与真实 HTTP 验证，用户需在重启网关后于桌面应用中人工确认“恢复/保存”闭环。
- **文档同步**：`docs/contracts/view-preferences.md`（Origin 小节、恢复/超时规则、兼容矩阵、测试要求）、`docs/contracts/keypool.md`（CORS 桌面例外清单）、根 `README.md`（写入/客户端规则、CORS 例外、测试项与数量）、插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`。

## 12. 按模型 Token 明细与“消费金额”术语统一（2026-11-25；已随提交 `7a4b7d6` 入库；**本轮 §13 已取代其中“逐模型输入/输出/缓存明细”的 schema 与文案，其余内容仍有效**）

契约：[usage-spending-chart.md](contracts/usage-spending-chart.md) v3（v1/v2 向后兼容增量）与 [usage-heatmap.md](contracts/usage-heatmap.md) 的术语补充。第 6～11 节生命周期、两卡/三卡/筛选布局、消费柱、热力图、拖拽、视图偏好改动全部保留，未覆盖、未回退、未提交；未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log 内容。

### 12.1 需求与实现边界

- 用户要求：按模型堆叠柱悬浮/聚焦时，每个模型分段除消费金额外还要能看到该模型的 Token（至少总量＋输入＋输出，缓存输入有明确语义时可附）；柱/组 tooltip 的模型列表不能只显示总计。另要求两个图表统一为中文“消费金额”、英文使用一致自然的术语，不改服务端 `costCny` 等内部字段，不做全仓库机械替换。
- 现有 `usageSpending.models[]` 只有 `{ model, costCny, unpricedRequests }`，`daily.byModel` 的 Token 仅覆盖日粒度且不进入小时桶/model cost top-K，无法由客户端反推每模型 Token；本轮做**最小增量 schema**：新增顶层能力标志与保留模型行的 Token 字段，仍复用同一批 `recordUsage` 记录与同一次 `computeCostCny` 结果，不重读台账、不新增存储/路由/错误码、不改余额/校准/路由/402 归档。
- 按模型分段仍共用**一个桶级 tooltip**（现有交互），没有新增逐段独立浮层；悬浮任一模型分段即可在该桶 tooltip 中看到每个模型的金额与 Token 明细。这样不改变堆叠柱、tooltip 顺序、热力图、无图例与窄屏行为，也不引入新的视觉跳动。

### 12.2 服务端

- `KeyRuntime.recordUsage` 在原有同一处把该条记录的 `{ tokens, inputTokens, outputTokens, cacheTokens }` 传给日桶/小时桶的模型累加器；`cacheTokens` 仍是 `inputTokens` 的子集，绝不重复相加。`_recordHourlyUsage` 与 `collectUsageSpendingToday` 的聚合/重聚合同样传递每模型 Token；top-K 仍按**已知消费金额**替换，不因 Token 改变保留集。
- `serializeSpendingModels` 每行输出 `{ model, costCny, unpricedRequests, tokens, inputTokens, outputTokens, cacheTokens }`；`modelOverflow` 保持原 `{ costCny, unpricedRequests, records }` 不变。“其他”的 Token 由客户端用桶 `tokens` 减前 5 模型 Token 得到，天然吸收 overflow、无模型名、零价未保留与浮点残差。
- `_buildUsageSpending` 增加顶层 `modelTokenBreakdownSupported: true`；旧客户端忽略新增字段仍按原单色/消费金额柱工作。
- 未改 `computeCostCny`、模型价格、余额估算、校准时间线、402 归档、选号、管理写操作与任何存储格式。

### 12.3 插件纯计算

- `normalizeSpending`：`modelTokenBreakdownSupported` 缺省 false、存在必须 boolean；仅当能力为 true 且每行都带 `models` 时，才要求并保留每模型 `tokens/inputTokens/outputTokens/cacheTokens`；严格校验非负安全整数、`cacheTokens ≤ inputTokens`、`inputTokens + outputTokens ≤ tokens`、保留模型 Token 合计 ≤ 桶 `tokens`；能力缺省时忽略行内 token 字段，任一行缺模型数组则整包 Token 能力降级 false，绝不半信半疑展示。
- `buildSpendingModel`：跨桶/跨账号按模型汇总 Token 到 `bucket.models[]` 与范围 `topModels[]`；每桶 `otherTokens = max(0, 桶 tokens − top5 模型 tokens)`，范围 `other.tokens` 同理，前 5 + 其他 = 总数；能力为 false 时模型行保持原 cost-only shape，`other.tokens` 为 0。
- 颜色分配、排序、三卡 totals、账号筛选与回退、未来桶逻辑均未改。

### 12.4 插件 UI 与术语

- 按模型 tooltip：主信息顺序仍为 时间段标题 → 消费金额 → Tokens → API 请求次数；随后“模型消费金额”标题下每个 top 模型行保持 模型名＋金额＋未计价标记，并新增一行小字 `Tokens 总量 · 输入 n · 输出 n [· 缓存输入 n]`；中性“其他”行新增其 Token 总量；“其他含 …”中每个具体模型附 Token 总量；overflow 说明与未来提示不变。鼠标、键盘与 `aria-label` 使用同一内容与顺序，长模型名/长 Token 明细换行，浮层仍限宽限高、视口夹紧、内部滚动。能力缺失的中间网关保留模型金额行并追加“当前网关未提供各模型 Token 明细”，不显示伪造 0。
- 术语统一：中文“消费金额”用于消费金额图表标题、三张范围摘要卡、tooltip 字段、aria、空态/说明，以及热力图 tooltip 的金额字段；英文统一为 `Spending`（`spending.title`/`spending.cost`/`spending.summary.cost`/`heatmap.cost`/`spending.chartLabel`），右卡累计金额为 `Total spending`。服务端 `costCny`、`computeCostCny`、校准/余额等内部或无关“费用/成本”语境未改名、未机械替换。
- 图表结构、柱高/间距、y 轴、标题行、三卡、无内联图例、7 天柱宽、热力图几何、弹层/tooltip/右键菜单互斥、窄屏内部滚动均未改动；新增内容只存在于打开的 tooltip 中。

### 12.5 测试与验证（实际执行）

- 根 `node --test test.mjs`：**163 项全部通过、0 失败**（`duration_ms` 30528.6813）。`expectedSpending` 独立重算新增每模型 Token 期望；`assertSpendingShape` 校验新字段/类型/`cache ≤ input`/`input+output ≤ total`/模型 Token 合计 ≤ 桶 Token；per-model 回归显式断言带缓存折扣模型、第二模型、未知 alias、归档历史的逐模型 Token 与 live/replay 一致。
- 插件 `node scripts/build.mjs`：成功，生成 `client.js` **333,369 字节**，SHA-256 `c9f741eba7b5f1e7001379bb1dc1fea525e82d70722d21288c6558221087c4f6`。
- 插件 `node scripts/test.mjs`：**全部通过**，输出 `All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart, view-preference and admin-UI checks passed.` 新增覆盖：Token 能力归一化/畸形拒绝、`buildSpendingModel` 跨桶跨账号 Token 汇总与 other 余量、有/无 Token 能力的 UI 分支、tooltip/aria 的逐模型 Token 顺序、其他与“其他含”的 Token、以及两个图表术语一致性/无“费用/成本”残留。既有源码与生成物严格一致断言继续通过。
- `node --check`：`server.mjs`、根 `test.mjs`、`src/core.js`、`src/client.js`、生成的 `client.js`、`scripts/test.mjs` 全部退出码 0；`git diff --check` 退出码 0（仅 Git 的 LF→CRLF 提示）。

### 12.6 未验证与人工验收

- **未做浏览器视觉/手感验收**：tooltip 增高后长模型名/长 Token 明细的实际换行与滚动、明暗主题、窄屏、提示位置与移动手感均由用户刷新页面后人工确认；自动化测试只证明数据、DOM 结构、字段顺序与 CSS 规则，不构成审美或视觉通过。
- **需要重启网关/刷新页面**：`server.mjs` 新增字段需重启网关（或完整重启 DSH 让生命周期插件拉起）后生效；插件 `client.js` 重新构建后由现有页面刷新/重开面板加载。重启前当前网关不返回 Token 字段，插件按“模型金额可用但 Token 能力缺失”显示诚实说明，不会崩溃或伪造 0。
- 未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log；未 commit/push。

### 12.7 变更文件

- `server.mjs`：模型 Token 累加/序列化、小时与今日重聚合传递、`modelTokenBreakdownSupported`。
- `test.mjs`：独立期望重算与形状断言新增 Token 字段，per-model 回归新增显式 Token 断言。
- `.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/core.js`：Token 能力归一化、每模型/其他 Token 聚合。
- `.../src/client.js`：tooltip/aria 逐模型 Token 明细、其他与“其他含”Token、能力缺失说明、“消费金额 / Spending”术语。
- `.../client.js`：由 `scripts/build.mjs` 重新生成（勿手改）。
- `.../scripts/test.mjs`：Token 能力/聚合/UI/术语回归。
- `.../README.md`、`.../docs/DETAIL.md`、`.../docs/DETAIL.zh.md`、`.../locale/zh.json`、`.../locale/en.json`：插件行为、schema 与术语说明。
- `README.md`、`docs/contracts/usage-spending-chart.md`、`docs/contracts/usage-heatmap.md`：增量契约、schema、tooltip/aria 与术语统一。
- `docs/acceptance.md`：本节。
## 13. 模型明细精简为“消费金额 + 总 Tokens”、热力图每日按模型明细（2026-11-25；已随提交 `7a4b7d6` 入库）

契约：[usage-spending-chart.md](contracts/usage-spending-chart.md) v4（在 v3 基础上精简模型行）与 [usage-heatmap.md](contracts/usage-heatmap.md) v2（新增每日按模型明细）。第 1～12 节的功能、布局与交互全部保留，未覆盖、未回退、未提交；未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log 内容。

> 提交状态（2026-11-27 复核）：本节内容已随提交 `7a4b7d6 精简模型用量明细并完善热力图统计` 入库；正文中的“未提交”、以及 §13.2/§13.4/§13.5 里关于模型区“区头 + 每行 18px 名称/金额/Tokens、最多 18 行 341px”的布局与几何描述是**当时的记录口径**，已被 §14 的浮层重构取代，仅作历史保留。

### 13.1 需求

- 消费柱状图按模型 tooltip 只展示每个模型的【消费金额 + 总 Tokens】，删除输入/输出/缓存明细；顶部整桶总计与“消费金额 → Tokens → API 请求次数”顺序不变。
- 年度热力图每日 tooltip 增加按模型拆分：每个模型显示【消费金额 + 总 Tokens】，不再展示输入/输出/缓存；保留每日合计的消费金额、Tokens、API 请求次数与既有顺序。
- 面向用户继续统一用“消费金额”（英文 `Spending`），不出现“费用”。
- 上一项新增的 `inputTokens/outputTokens/cacheTokens` 尚未发布，本轮直接删除，不保留冗余字段。

### 13.2 服务端（server.mjs）

- `addSpendingModelCost`/`recordSpendingModelCost` 的第六个参数由 `tokenUsage` 对象改为 `tokens` 数字；模型累加器只保留 `{ costCny, unpricedRequests, records, tokens }`，`serializeSpendingModels` 输出 `{ model, costCny, unpricedRequests, tokens }`。删除 `normalizeSpendingTokenUsage`（不再需要归一化三个分解字段）。
- `recordUsage` 把同一批记录的 `totalTokens` 传给日/小时桶模型累加器（cache 已含在记录总量内，绝不重复相加）；`_recordHourlyUsage` 与 `collectUsageSpendingToday` 的重聚合同样只传总 Tokens，top-K 仍只按已知消费金额替换。
- 新增 `USAGE_MODEL_DETAIL_DAYS = USAGE_HEATMAP_WEEKS * 7 + 1 = 372`：`daily[*].modelCosts` 保留窗口从“近 30 天 + 7 天未来”扩为“年度网格 + 1 天冗余 + 7 天未来”，因为热力图每日 tooltip 与消费图共用同一累加器。超窗历史日的 `daily` 行仍在（热力图合计/色阶不变），只丢模型子表；结构仍按日历窗口有界，重放多年台账不随历史长度增长。
- `collectUsageHeatmapDays` 每行增加 `models: serializeSpendingModels(day.modelCosts)`；`_buildUsageHeatmap` 增加 `modelBreakdownSupported: true`。`_buildUsageSpending` 的 `modelTokenBreakdownSupported` 保留（语义改为“每模型总 Tokens”）。
- 未改 `computeCostCny`、价格、校准、余额、402 归档、选号、管理写操作、CORS 与存储格式。

### 13.3 插件纯计算（src/core.js）

- `normalizeHeatmap`：新增 `modelBreakdownSupported`（缺省 false、存在必须 boolean，且只有 `costSupported: true` 时才生效）；为真时每行必须有 `models[]`，逐项校验 `{ model, costCny, unpricedRequests, tokens }`（≤64 条防御上限、名称 1–200、无重复、金额降序+名称升序、每项至少带金额或未计价、`Σ 金额 ≤ 行金额 + 0.005`、`Σ Tokens ≤ 行 Tokens`）。任一行缺 `models` 时整包降级为 false 并删除已读模型数组，不半信半疑展示；`models` 存在但结构非法按 `DashboardDataError`。
- `buildHeatmapModel`：同一天同一模型跨账号合并，按金额降序/同额名称升序取前 `HEATMAP_MODEL_TOP = 12`；`otherCostCny/otherUnpricedRequests/otherTokens = max(0, 日合计 − 已列模型)`、`otherModelCount = 未进入前 12 的具名模型数`；未来格子不带模型字段；能力 false 时格子保持 v1 形状。新增导出 `HEATMAP_MODEL_TOP/HEATMAP_MODEL_LIMIT/HEATMAP_MODEL_NAME_MAX`。
- `normalizeSpending`/`buildSpendingModel`：模型行只保留 `tokens`，删除 `inputTokens/outputTokens/cacheTokens` 的读取、聚合与输出；仍保留 `cache ≤ input` 之类校验已无意义，改为单字段非负安全整数 + “保留模型 Tokens 合计 ≤ 桶 Tokens”。

### 13.4 插件 UI（src/client.js）

- 消费柱状图 tooltip：模型行仍是“模型名 + 消费金额（未计价 `+`）”，其下小字只显示 `Tokens n`（`spendingModelTokenText` 只剩一个数）；“其他”与“其他含 …”同样只带总 Tokens。删除 `spending.inputTokens/outputTokens/cacheTokens` 三条文案，保留 `spending.modelTokens` 与 `spending.modelTokensUnsupported`（无 Token 能力的中间网关仍显示诚实说明）。
- 热力图 tooltip：日合计（日期 → 消费金额 → [含未知价格] → Tokens → API 请求次数）之后追加紧凑模型区——区头一行（左 `heatmap.modelsTitle`「模型消费金额」，右 `heatmap.tokensUnit`「tokens」列标签），随后每模型一行（名称单行省略、金额、Tokens 总量），最后是中性「其他」行（复用 `spending.other`）。未计价模型显示 `¥0.00+`；没有可展示行时整块省略（零用量日、旧网关保持原样）。
- 几何：每行严格 18px（名称省略不换行），盒高 = 行数×18 + 16 padding + 1 border；模型变体 `width:min(256px,calc(100vw-16px))`、`height:auto`、`max-height:min(400px,calc(100vh-16px))`；正常数据最多 18 行（341px），日金额含未计价记录时为 19 行（359px）。只有自然高度超过上限时才加 `.qwh-pool-heatmap-tip-scroll`（`overflow-y:auto` + `pointer-events:auto`）；此时 `leaveHeatmapGrid` 检查 `relatedTarget` 是否在浮层内，移入浮层不关闭、移出关闭。非模型浮层仍是 `pointer-events:none`；格子尺寸/53×7 布局/tooltip 跟随/roving tabindex/窄屏内部滚动均未改；浮层是卡片外的 fixed 覆盖层，年度卡片高度不变。
- `heatmapCellText`（aria-label）在既有字段后追加与可见浮层完全相同的模型列表（区头 + 每行名称/金额/Tokens + 其他），顺序一致。
- 术语：新增 `heatmap.modelsTitle`（zh「模型消费金额」/ en「Spending by model」），其余沿用“消费金额 / Spending”。

### 13.5 测试与验证（实际执行）

- 根 `node --test test.mjs`：当时 **164 项全部通过、0 失败**（`duration_ms` 30652.7505；第二轮新增 1 项后为 165 项，见 13.8）。新增/更新：
  - `assertHeatmapWindow` 校验 `modelBreakdownSupported` 与每行 `models[]` 的形状、排序、唯一、`Σ 金额 ≤ 行金额`、`Σ Tokens ≤ 行 Tokens`、`Σ 未计价 ≤ 行未计价`。
  - 新测试 `heatmap per-day model rows match an independent per-record recomputation across days and accounts`：用 fake 台账逐条 `computeCostCny` 独立重算并复用 `expectedSpending` 的模型 top-K 期望，覆盖跨天/跨账号/归档账号/未知 alias/零 tokens 记录/cache 不二次相加/live 与 restart replay 一致。
  - `collectUsageHeatmapDays` 单测新增带 `modelCosts` 的行与空 `models: []` 行；`heatmap model maps stay bounded…` 追加断言热力图行与消费图行是同一份模型明细、20 个模型只留 12 + 其余金额/Tokens 留在日合计。
  - 既有消费图回归全面改为 tokens-only（`expectedSpending`、`assertModelRowsClose`、`assertSpendingShape`、per-model 回归）；保留窗口断言从“45 天前无模型子表”改为“45 天前仍有模型子表、372 天以外才裁剪”。
- 插件 `node scripts/build.mjs`：退出码 0，生成 `client.js` **351,557 字节**，SHA-256 `99244866696cddb3b1a243c0e8881511b3acaad86a1f1415234b7ee4d7b33e25`（当时值；第二轮修改后为 **353,837 字节 / `efe91897…`**，见 13.8）；重复构建字节与 hash 完全一致（构建确定性）。
- 插件 `node scripts/test.mjs`：**全部通过**，输出 `All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart, view-preference and admin-UI checks passed.` 新增覆盖：
  - `normalizeHeatmap` 模型能力：非法能力标志、非数组、空/超长/重复名称、负数金额或 Tokens、金额/Tokens 合计超行、排序错误、零值无未计价、超 64 条上限 → `DashboardDataError`；缺行数组 → 整包降级且删除模型数组；`costSupported: false` 时即使声明也不启用。
  - `buildHeatmapModel`：跨账号同名模型合并、12 条上限 + 其他余量精确（金额/未计价/Tokens/计数）、`models: []` 的整日归入其他、未来格无模型字段、单账号/归档账号不串、能力关闭时保持 v1 形状。
  - UI：模型列表变体类/宽 256/每行 18px/行数换算、区头唯一、每行“名称/金额/Tokens”、未计价 `¥0.00+`、其他行、top12+其他、键盘浮层与鼠标内容逐字相同、aria 同序、中间网关不出现模型区、短视口（300px）触发 `max-height` 上限与内部滚动类、`relatedTarget` 移入浮层不关闭、`pointer-events` 规则、模型能力开启但当日无可列模型（零用量日）时仍用旧 200px/89px 盒子并按旧宽度夹紧、CSS 关键行与常量（`HEATMAP_TIP_LINE_HEIGHT=18`、`HEATMAP_TIP_CHROME=17`、`HEATMAP_TIP_MODELS_WIDTH=256`、`HEATMAP_TIP_MODELS_MAX_HEIGHT=400`；12 条上限只在 core 的 `HEATMAP_MODEL_TOP` 里，客户端不再保留第二份未使用的上限常量）。
  - 消费图 tooltip 只渲染 `Tokens n`；`spending.inputTokens/outputTokens/cacheTokens` 键在 zh/en 字典与 tooltip/aria 中均不存在（显式否定断言）。
- `node --check`：`server.mjs`、根 `test.mjs`、`src/core.js`、`src/client.js`、生成 `client.js`、`scripts/test.mjs`、`scripts/build.mjs`、`index.js` 全部退出码 0。
- `git diff --check`：退出码 0（仅 Git 的 LF→CRLF 提示）。

### 13.8 独立评审修复（第二轮）

评审无计费阻断问题，以下 6 项已在本轮修复并回归：

1. **短视口可滚动浮层被 document scroll 立即关闭**：热力图 tooltip 的 capture-phase `scroll` 监听改为与消费图同规则——`target === element || element.contains(target)` 时保留，页面/网格滚动仍关闭。补真实 target 回归：`attachHeatmapTipDom` 后 `elements.dispatch('scroll', { target: node })` 保持打开，`{ target: null }` 关闭且监听器被移除。
2. **可滚动浮层跟随指针导致无法移入**：`moveHeatmapCell` 对**可滚动**变体在打开后冻结位置（同日移动不再写 DOM/状态），换日期按新指针位置重新锚定，非滚动小浮层维持原跟随；关闭/页面滚动行为不变。测试覆盖：同日大位移后位置与 DOM style 不变、换日期重新锚定（含宽度夹紧）、短浮层同日仍跟随、移入浮层不关闭/移出关闭。
3. **消费图“其他”仅有 Tokens 时被隐藏**：`buildSpendingModel.other.hasAny` 与 tooltip/aria 的 `hasOther` 均纳入 `otherTokens > 0`。补零成本桶（`models: []`、tokens 500、cost 0、未计价 0）回归：核心 `buckets[0].otherTokens === 500`、`other.hasAny === true`，tooltip/aria 出现“其他 + Tokens”，不再显示“无已计价模型消费”；无 Token 能力时该桶 other 仍隐藏。
4. **只有 `total_tokens`、prompt/completion 缺失或为 0 的记录**：两侧单价与缓存折扣不同，缺少拆分无法可靠计价，因此 `recordUsage` 在“无输入/输出但有总 Tokens”时计 `unpricedRequests + 1`（cost 0），总 Tokens 仍累加并保留该模型的具名行（`costCny: 0`、`unpricedRequests: 1`、`tokens: n`），账户累计成本变为未知（不伪装完整 ¥0.00）。新增根测试覆盖 live + 重启 replay、热力图与消费图（日/小时）模型归属、正常带 cache 的 input+output 记录不回归（cost 照算、tokens 不重复加 cache）、零 tokens 记录仍不产生未计价。
5. **契约口径**：明确热力图今日行与消费图今日行只是“同一 `daily` 计价源”，消费图今日行由可见小时桶（`hour <= currentHour`）重聚，未来小时不计入、达到 12 模型上限时保留集也可能不同；不要求逐行相等，也不把未来小时并入消费图。根测试改为：非今日日期逐行相等（含模型数组），今日仅断言“可见小时子集”关系（金额/Tokens/未计价/Tokens 上限 + 模型名集合包含）。README / usage-heatmap.md / 测试注释同步。
6. **文档与注释残留清理**：acceptance §12 头部标注被 §13 取代；usage-heatmap §5.1 的“仅改 server/test、原 139 项”改为历史分工说明；usage-spending-chart 不再要求 cache/input/output 校验（仅保留“总 Tokens ≤ 桶 Tokens”）；`server.mjs`（`daily`/`hourly` 模型累加器、`recordUsage`）与 `src/client.js`（每模型小字）注释改为“只有总 Tokens”；热力图浮层最大行数按实际常量修正为“常规 18 行（341px），日金额含未计价记录时 19 行（359px）”，并同步 README、插件 README/DETAIL、契约与测试。
   - 残余风险（按要求不在本轮扩大处理）：`spendingFutureTruncated` 一旦置位不会清除；超过 7 天未来窗口的记录不保留模型子表，当日成为今日时该日 `models: []`、金额进“其他”。“已有 372 天模型子表保留窗口 + 前端诚实降级”已覆盖，但不构成对极端时钟漂移的完整修复。

第二轮最终验证：根 `node --test test.mjs` **165 项全部通过、0 失败**（`duration_ms` 30750.9752）；插件 `node scripts/build.mjs` 退出码 0，`client.js` **353,837 字节**，SHA-256 `efe918974f56de8cc5a30ca07721cc19739bc0502c556915836bc9733fd85a09`，重复构建字节与 hash 一致；插件 `node scripts/test.mjs` 全部通过；`node --check` 8 个文件 0 失败；`git diff --check` 退出码 0。

### 13.9 复核第三轮（全局冻结与残余文档清理）

1. **可滚动浮层改为“全局冻结”**：`heatmapHoverFrozenRef` 在打开可滚动浮层时置位，`enterHeatmapCell`/`moveHeatmapCell` 在此状态下对**任意格子**都直接返回——不重锚、不替换日期/内容、不写跟随位置；所有关闭路径（网格离开且未进入浮层、浮层自身 mouseleave、页面滚动、resize、数据刷新、另一图键盘聚焦、菜单/拖动开始）统一走 `clearHeatmapHoverTip()` 解除冻结。非滚动小浮层不受影响（仍按格切换并跟随）。补回归：跨相邻格 enter + move 后位置/文本（含日期）完全不变、关闭后进入另一天按新指针锚定并显示新内容、短浮层仍可跨天切换、可滚动浮层内部滚动不关闭。
2. **usage-heatmap.md**：删除“今日 heatmap models 与 `usageSpending.days` 行完全一致”的旧硬约束，改为“同源；非今日逐行相等，今日消费图仅聚合可见小时、top-K 可不同、不要求逐行相等”；清理 `owner：heatmap-backend/heatmap-frontend` 与“仅修改 server/test / 仅修改插件目录”的旧并行分工描述，改为当前单一实现维护的测试要求。
3. **usage-spending-chart.md**：删除 §6.2 中“缓存超输入 / 输入+输出超总量拒绝”的校验要求，明确 v4 只校验总 `tokens`，三个分解字段即使被旧网关发送也会被忽略。
4. **server.mjs 注释**：`addSpendingModelCost` 不再声称“被替换模型的 Token 进入 overflow”，改为实际语义——overflow 只存金额/未计价数/记录数，不存 Tokens；被替换模型的 Tokens 仍在桶/日总量里，客户端用“总量 − 具名模型”得到“其他”。
5. **`?calibration=` 回归**：新增根测试 `a total_tokens-only record keeps the calibration anchor and balance honest`——锚点窗口含无法计价记录时 `calibrationCostCny` 为 `null`（不返回部分金额）、`totalCostCny` 为 `null`、热力图/消费图仍标记 `unpricedRequests: 1` 且日 Tokens 含该记录的 240；锚点早于所有记录时 `calibrationCostCny: 0`（真实已知零）但累计成本仍为 `null`，不伪造锚点。插件侧追加断言：`totalCostCny: null` 即使带 `calibrationCostCny` 也不计算余额（`estimateIssue: 'missingPrice'`、`estimatedBalanceCny: null`）。
   - 说明（既有行为，非本轮引入）：账号级 `usage[]` 行只带 input/output/cache，缺少拆分拆分的记录不会出现该行，因此该账号行的 per-model tokens 不含这些记录；日/小时桶、模型明细与热力图合计仍保留其 Tokens。已在测试注释中记录。

第三轮最终验证：根 `node --test test.mjs` **166 项全部通过、0 失败**（`duration_ms` 33650.7162）；插件 `node scripts/build.mjs` 退出码 0，`client.js` **355,153 字节**，SHA-256 `3e374a2001c7288e3293fadadb934462219842731ed2ccee02ad4f398b8e20bc`，重复构建字节与 hash 一致；插件 `node scripts/test.mjs` 全部通过；`node --check` 8 个文件 0 失败；`git diff --check` 退出码 0。

### 13.6 未验证与人工验收

- **未做浏览器视觉/手感验收**：模型浮层实际宽度/换行省略效果、短视口内部滚动、明暗主题、窄屏与 tooltip 跟随手感需用户刷新页面后人工确认；自动化只验证数据、DOM 结构与 CSS 规则，不构成视觉或审美通过。
- **需要重启/刷新**：`server.mjs` 的 schema 变更（删除三个字段、新增 `usageHeatmap.models`/`modelBreakdownSupported`、扩大模型子表保留窗口）需重启网关或完整重启 DSH 后生效；插件 `client.js` 已重建，刷新页面或重开面板加载。重启前运行中的旧网关仍会返回 v3 的 `inputTokens/outputTokens/cacheTokens`（插件按 v4 契约只读 `tokens`，多余字段被忽略，不会报错）且不返回热力图 `models`（插件按无该能力处理，热力图 tooltip 保持 v1 形状）。
- 未重启/停止真实 DSH 或网关，未安装/禁用插件，未读取真实 keys/usage/log；未 commit/push。

### 13.7 变更文件

- `server.mjs`：模型累加器精简为 `tokens`、热力图 `models[]` 与 `modelBreakdownSupported`、`USAGE_MODEL_DETAIL_DAYS` 与保留窗口。
- `test.mjs`：热力图模型明细独立重算/形状断言、消费图 tokens-only 回归、保留窗口断言。
- `.../src/core.js`：热力图模型能力归一化、每日 top-12 + 其他聚合、消费图模型行仅 `tokens`。
- `.../src/client.js`：热力图模型区（区头/每行/其他）、动态尺寸与内部滚动降级、aria 等价、消费图 tooltip 只显示总 Tokens、locale 键增删。
- `.../client.js`：由 `scripts/build.mjs` 重新生成（勿手改）。
- `.../scripts/test.mjs`：模型能力/聚合/UI/几何/术语回归。
- `.../README.md`、`.../docs/DETAIL.md`、`.../docs/DETAIL.zh.md`、`.../locale/zh.json`、`.../locale/en.json`：行为、schema 与模型列表说明。
- `README.md`、`docs/contracts/usage-spending-chart.md`、`docs/contracts/usage-heatmap.md`：v4/v2 契约、schema、tooltip/aria 与保留窗口。
- `docs/acceptance.md`：本节。

## 14. 热力图每日模型区改为复用消费图分区/明细样式（2026-11-27；已随提交 `516b19f` 入库）

本节取代 §13 关于热力图模型区的**布局与几何**描述（数据 schema、计价与契约字段不变），§1～§13 其余功能全部保留、未回退。

### 14.1 需求

热力图每日浮层的模型区与消费金额柱状图说同一件事、用同一套排版：区头不再重复一个 `tokens` 列标签，每个模型改成**两行**——第一行模型名 + 消费金额，第二行是消费图同款的 `Tokens n` 明细；不再保留热力图自用的一套重复排版，也不捏造底部分隔线。

### 14.2 实现（`.../src/client.js`，构建产物由 `scripts/build.mjs` 生成）

- 新增常量 `HEATMAP_TIP_MODEL_DETAIL_HEIGHT = 16`、`HEATMAP_TIP_SECTION_EXTRA_HEIGHT = 8.5`（4px 上外边距 + 0.5px 分隔线 + 4px 上内边距）；`HEATMAP_TIP_LINE_HEIGHT = 18`、`HEATMAP_TIP_CHROME = 17`、`HEATMAP_TIP_MODELS_WIDTH = 256`、`HEATMAP_TIP_MODELS_MAX_HEIGHT = 400` 不变。
- `heatmapTipRows` 的模型区：区头行去掉右侧 `value`（不再有列标签）；对每个模型行追加一行 `kind: 'model-tokens'`，文案由 `spendingModelTokenText(t, row)` 生成（`Tokens ` + 格式化数值，与消费图共用）；「其他」行同样成对，形状与普通模型行一致。
- 新增 `heatmapTipRowsHeight(rows)`：基准 17px 起算，`model-tokens` 行 +16px，`section` 行 +18px+8.5px，其余行 +18px。`heatmapTipBox` 改用它算自然高度；非模型变体仍走 `heatmapTipNaturalHeight(rows.length)`，71/53/89/107px 的旧高度逐字保持。因此**每个模型占 34px**，满量（12 模型 + 其他 = 13 行模型）自然高 557.5px，已超过 `min(400px, 100vh-16px)` 上限——多模型日默认进入内部滚动（附带既有的“全局冻结”行为）；4 行日合计 + 8 行模型 387.5px 仍不滚动。
- CSS：区头改用 `.qwh-pool-spending-tip-section`，Tokens 明细改用 `.qwh-pool-spending-tip-detail`（11px/16px、左缩进 13px）；日合计普通行加挂 `.qwh-pool-spending-tip-row`/`-value` 统一文本样式；删除仅热力图自用的 `.qwh-pool-heatmap-tip-section`、`.qwh-pool-heatmap-tip-section-units`、`.qwh-pool-heatmap-tip-model-tokens`。模型行仍用 `.qwh-pool-heatmap-tip-model-row/-name/-value`（单行省略、无色块），`其他` 的两行照旧用 `-model-other` 弱化。
- `heatmapCellText`（aria-label）与可见浮层同序：区头之后每个模型是“名称 金额 Tokens 单位”。
- 未改 `server.mjs`、`test.mjs`、`src/core.js`、locale 字典、契约字段、计价与余额口径。

### 14.3 验证（2026-11-27 实际执行，真实结果）

- 根目录 `node --test test.mjs`：**166 项 / 166 通过 / 0 失败**，退出码 **0**，`duration_ms` **32632.4051**（测试进程全部使用临时目录、临时回环端口与内置 mock 上游；跑前跑后真实网关 PID 14852 仍在 `127.0.0.1:8788` 监听，未被停止或重启）。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **355,348 字节**；SHA-256 构建前 `B173980AEA7F661BB9029D905B7F26EB62ECB677310B5B946B426CF8743AB93A`，构建后完全相同 → 产物已与 `src/client.js` 同步，本次重建没有产生任何字节变化（构建确定性）。
- 插件 `node scripts/test.mjs`：退出码 **0**，输出汇总行 `All keypool dashboard, dynamic-account, active/preferred, context-menu, in-place calibration, annual usage heatmap, spending chart, view-preference and admin-UI checks passed.`（该脚本以断言 + 汇总行结束，不打印用例计数）。
- 插件 `npm run check`（`node scripts/build.mjs && node scripts/test.mjs`）：退出码 **0**。
- `git diff --check`：退出码 **0**（只有 Git 的 LF→CRLF 提示）。
- 未执行、也不需要执行生命周期插件测试与 PS5.1 迁移脚本（本轮未改 `scripts/`）；未重启/停止网关、未刷新真实页面、未读取真实 `keys.json`/`usage.jsonl`/`keypool.log` 内容。

### 14.4 未验证与人工验收

- **未做浏览器视觉/手感验收**：256px 宽下“名称+金额 / Tokens”两行的实际排版、名称省略、金额右对齐、区头分隔线与卡片内文字的距离，都只有自动化断言（结构与 CSS 规则），不构成视觉或审美通过。
- **行为变化需重点人工确认**：满量多模型日（≥9 行模型）现在默认超过 400px 上限 → 浮层可内部滚动并进入“全局冻结”（打开后不跟随指针、跨格不换日期）。请确认：短视口滚动可用、指针能移入浮层滚动、关闭后再进另一天正常打开、非滚动小浮层仍按格切换跟随。
- 明暗主题、窄屏（900/640px 断点）、键盘 roving tabindex + aria-label 与屏幕阅读器朗读顺序仍需人工确认。
- **生效方式**：本轮只改插件客户端，`client.js` 已重建；刷新页面或重开面板加载新代码即可，**不需要重启网关**（`server.mjs` 未变）。本次未刷新真实页面验证加载后的实际渲染。

### 14.5 生命周期 E2E 仍挂账（沿用 §6.7/§6.9，未因本轮改变）

X 隐藏到托盘后网关续跑、托盘“退出应用”停网关、崩溃/强杀时 Windows Job 收敛、Windows 重启后无登录自启——四项仍需人工验收，本轮未验证。

### 14.6 变更文件

- `.../src/client.js`：模型区两行化、`heatmapTipRowsHeight`、CSS 复用与旧类删除、aria 同序。
- `.../client.js`：由 `scripts/build.mjs` 重新生成（勿手改）。
- `.../scripts/test.mjs`：每模型两行配对断言、区头无列标签、按行种类换算高度与滚动阈值、CSS 类断言。
- `README.md`（第 5 节热力图）、`docs/contracts/usage-heatmap.md`（§4.2 模型列表/几何、§5.2 测试要求）、`docs/acceptance.md`（本节 + §13 提交状态说明）。
- 插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`：模型区与浮层几何说明。

## 15. 账号编辑（改名 / 换 key）与删除账号（2026-11-27；已随提交 `7e815db` 入库）

契约先行的本轮：先补 [account-management.md](contracts/account-management.md)（§1/§3.1/§4.2/§4.7/§5/§6/§7），再改实现。§1～§14 的功能、布局与交互全部保留，未覆盖、未回退。

### 15.1 需求与既定取舍

- 编辑账号：可只改显示名称、只换 API key，或同时改；key **只写不回显**（响应/日志最多出现 `keySuffix`）；名称/key 校验与唯一性沿用新增账号的规则。
- 换 key 后该账号按“新 key 未验证”重置：冷却、退避级别、连续鉴权失败、运行时禁用全部清零，之后交给既有健康探测状态机；不中止在飞请求，`lastUsedAt`、台账、累计用量与校准时间线不变。
- 删除账号：从 `keys.json` 永久移除（活动与归档一视同仁）；`usage.jsonl` 不改写，其历史用量继续进入热力图/消费柱状图与顶部累计卡（新字段 `retiredAccounts`）；删除在用账号后路由自然顺延；池空沿用既有 503 `NO_AVAILABLE_KEY` 行为。
- API 沿用既有账号管理端点风格、`X-KeyPool-Admin: 1` CSRF 头与桌面 Origin 的窄例外；错误码沿用 `UNKNOWN_ACCOUNT` / `INVALID_ACCOUNT` / `DUPLICATE_ACCOUNT_NAME` / `DUPLICATE_ACCOUNT_KEY` / `ARCHIVED_ACCOUNT` / `CONFIG_WRITE_FAILED`。
- UI：编辑复用“添加账号”表单（名称预填、key 留空即不修改、`type=password`）；删除沿用同一菜单做**两步确认**（第一次点击只把菜单换成“确认删除/取消”，不发请求），不引入新视觉语言或原生弹窗。

### 15.2 实现

服务端（`server.mjs`）：

- `ACCOUNT_ROUTE_METHODS.patch` 扩为 `PATCH, DELETE, OPTIONS`（`Allow: PATCH, DELETE, OPTIONS`），桌面 Origin 例外自动随之覆盖 `DELETE /api/admin/accounts/:id`。
- 新增 `parseEditAccountInput`：白名单 `enabled`/`name`/`key`，至少一个，未知字段与类型错误 400；`name`/`key` 复用 `normalizeAccountName`/`normalizeAccountKey`。
- `_handlePatchAccount` 重写：唯一性只与**其他**账号比较（重发自身名称/key 是合法无操作，且不重写配置）；换 key 时更新 `keySuffix` 并清零冷却/退避/鉴权计数/运行时禁用；归档账号 disable 幂等（不重写配置）、enable 仍 409；快照回滚覆盖名称/key/suffix/运行时状态。
- 新增 `_handleDeleteAccount`：从 `keys`/`activeOrder`/`archivedOrder` 移除并把运行时对象移到 `retiredUsage`，成功 200 `{ ok, account: { id, name, keySuffix } }`；非空 body 400 `INVALID_REQUEST`；未知 id 404；写盘失败完整回滚（含队列位置）。
- 台账重放不再丢弃未知 keyId 的记录，而是送入 `retiredUsage` 持有者的聚合器（`_retiredUsageHolder`），日志改为 `N deleted-account line(s) kept in aggregates`；`_retiredUsageHolder`/`_retiredUsageList`/`_retiredAccountSummaries` 支撑 dashboard 新字段 `retiredAccounts`（`{ id, name, totalCostCny, totalTokens }`），并把 retired 账号并入 `usageHeatmap`/`usageSpending` 的聚合输入。
- 配置校验：`keys` 允许空数组（删光账号后仍可启动并返回 503），缺失或非数组仍是致命错误。

插件（`src/core.js`、`src/client.js`，构建产物由 `scripts/build.mjs` 生成）：

- core：`buildEditAccountRequest(id, changes)`（只发用户改的字段）、`buildDeleteAccountRequest(id)`（`DELETE`，无 body）；`normalizeRetiredAccounts` 严格校验新字段；`normalizeHeatmap`/`normalizeSpending` 的合法 id 集合扩为“活动账号 ∪ retired”；`summarizeGlobal(accounts, retiredAccounts)` 把 retired 计入累计金额/tokens（任一未知价格即为 `null`）。
- client：账号菜单新增“编辑账号”“删除账号”；编辑复用 `AddAccountForm`（`mode='edit'`，名称预填、key 占位“留空表示不修改”、无改动时行内提示且不请求）；删除走同菜单两步确认（`confirmDelete` 状态）；删除成功后丢弃该账号的本地校准（`dropCalibration`，不额外触发刷新）；locale 中英文各补 12 个键。

### 15.3 验证（2026-11-27 实际执行，真实结果）

- 根目录 `node --test test.mjs`：**173 项 / 173 通过 / 0 失败**，退出码 **0**，`duration_ms` **33379.298**（文档定稿后的最终复跑；同一轮早前一次为 172/172→173/173 逐步收敛）。新增/更新覆盖：改名、换 key、同时改、重启后仍生效、重名/重复 key 409、自身重复为无操作、非法 body 400、未知 id 404、CSRF 缺头 403、换 key 后冷却清零并立即重新可选、删除活动/归档/唯一账号、删除后配置移除而台账字节不变、`retiredAccounts` 与热力图行保留、`active` 顺延、池空与重启后 503、重复删除 404、编辑与删除写盘失败精确回滚、桌面 Origin `DELETE` 预检/写入/未声明方法 403、日志扫描无完整 key。为配合新语义调整了三处旧断言（台账重放的 unknown-key 记录现在计入聚合、`DELETE` 不再是 405、桌面 Origin 允许 `DELETE`），并把配置校验用例的“空 keys 致命”改为“非数组才致命”。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **367,654 字节**；SHA-256 构建前 `8CE56D141FB97CD0E6225337FE9A0759BE24C57EBDB2997CF9801D8CA2E73729`，构建后完全相同（构建确定性、产物与源码同步）。
- 插件 `node scripts/test.mjs`：退出码 **0**，输出汇总行 `All keypool dashboard, … admin-UI checks passed.`；新增覆盖编辑表单预填/无改动/只改名/只换 key（key 不进 URL、不进 localStorage）、删除两步确认（首次点击零请求、取消可返回、确认只发一次 DELETE）、retired 账号进入累计卡但不进队列/归档页。
- 插件 `npm run check`（build + test）：退出码 **0**。
- `git diff --check`：退出码 **0**（仅 Git 的 LF→CRLF 提示）。
- 全程未重启/停止真实网关：测试前后 `127.0.0.1:8788` 仍为同一 PID **14852**；未运行生命周期/迁移脚本，未读取真实 `keys.json`/`usage.jsonl`/`keypool.log` 内容（测试一律使用假 key 夹具）。

### 15.4 未做与未验证

- **server 改动需重启网关才生效**：本轮新增的 `PATCH`/`DELETE` 端点、`retiredAccounts` 字段、`keys` 可为空、台账重放新语义都在 `server.mjs` 里；**重启由用户择时执行**（DSH 自身流量也走 8788，重启会短暂中断当前会话的模型请求），本轮未重启、未刷新页面。
- 未做浏览器视觉/手感验收：编辑表单的预填与占位文案、删除两步确认的菜单替换观感、中英文文案长度差异，仅有 DOM 结构断言。
- 未在真实 DSH 页面点过编辑/删除（未触碰真实配置）；未验证真实 key 换 key 后上游的实际鉴权结果（只有 mock 上游）。
- 删除后历史仍在 `retiredAccounts`，但**不可单选查看**：图表账号选择器不列出已删除账号，这是本轮既定取舍（聚合保留、不新增选择器条目）。若后续需要“已删除账号历史”独立视图，需另立契约。
- 生命周期 E2E 四项（§6.7/§6.9）仍挂账，未因本轮改变。

### 15.5 人工验收清单（用户执行）

1. 择时完整退出并重启 DSH（或单独重启网关），确认 `GET http://127.0.0.1:8788/api/admin/dashboard` 返回带 `retiredAccounts: []` 字段。
2. 刷新号池页面：右键任一账号 → “编辑账号”，确认名称已预填、key 输入为空且提示“留空表示不修改”；只改名称保存 → 行内名称更新、key 末四位不变；只填一个新 key 保存 → 末四位变化、状态回到可用。
3. 右键 → “删除账号”，确认第一次点击只出现“确认删除 / 取消”，取消无副作用；再次确认删除后该行消失、其余账号顺序与“使用中/优先”标记顺延正常，顶部累计金额/ tokens 不因删除而变小。
4. 归档页对“余额用尽”账号重复编辑/删除，确认归档账号也能编辑与删除，且删除同样需要确认。
5. 全部删光后确认页面显示空队列、请求返回“无可用账号”提示；新增账号后恢复正常。

### 15.6 变更文件

- `docs/contracts/account-management.md`：§1 归档≠删除的表述、§3.1 `retiredAccounts`、§4.2 编辑、§4.7 删除、§5 桌面 `DELETE`、§6 插件编辑/删除交互、§7 验收要求。
- `server.mjs`：路由方法表、`parseEditAccountInput`、`_handlePatchAccount`、`_handleDeleteAccount`、`retiredUsage`（持有者/列表/摘要）、台账重放保留未知 key、dashboard `retiredAccounts`、图表聚合并入 retired、`keys` 允许空数组。
- `test.mjs`：本轮 6 个新测试 + 3 处旧断言按新契约更新（台账重放、405/Allow、桌面 Origin）。
- `.../src/core.js`、`.../src/client.js`、`.../client.js`（生成）、`.../scripts/test.mjs`。
- `README.md`（§2 账号配置、§8 管理接口与 dashboard 字段、CORS、§12 测试、§13 已知限制）。
- `docs/acceptance.md`：本节。

## 16. 按输入长度分档计价（tiers）与部署不变量（2026-11-27；已随本轮提交入库）

契约先行：本轮先落盘 [model-pricing-tiers.md](contracts/model-pricing-tiers.md) v1（主会话 `lead` 批准并逐字提供），再改实现。§1～§15 的功能、布局与交互全部保留，未覆盖、未回退。

### 16.1 实现范围

服务端（`server.mjs`）：

- `PRICE_FIELDS` 增 `tiers`；新增 `TIER_FIELDS`（`maxPromptTokens` + 三个价格）与 `MAX_PRICE_TIERS = 8`。**顶层 `CONFIG_FIELDS` 未动**——`tiers` 是 `modelPrices[]` 条目内字段，不是顶层字段。
- `validateConfig` 价格段：`tiers` 可省略；存在时必须 1–8 个元素、每元素仅 `TIER_FIELDS` 四字段（未知字段 `ConfigError`）、`maxPromptTokens` 为正安全整数且在数组内严格递增、三个价格必填且非负有限；**同一模型条目同时出现 `tiers` 与 `offPeak` → `ConfigError`**。
- 新增导出纯函数 `tierRatesForPromptTokens(price, promptTokens)`：返回第一个满足 `promptTokens <= maxPromptTokens` 的档位三价；都不满足或无 `tiers` 时返回 `null`。
- `computeCostCny` 内部先选档（用**全量** `promptTokens`，含缓存命中），未命中再回退 `priceRatesAt`（忙闲时）；计价公式不变，仍为 `(prompt-cache)×输入价 + cache×缓存价 + output×输出价`；对外签名未改，**仍是唯一计价点**（生产调用点只有 `KeyRuntime.recordUsage`），因此实时记录、启动 replay、校准时间线、热力图、消费图、`totalCostCny`、`retiredAccounts` 天然同源。
- dashboard 的 `modelPrices[]` 原样深拷贝回显 `tiers`；`_buildConfigFileObject` 的兜底序列化同样带上 `tiers`（`rawConfig` 路径本就保留）。

插件（`.dsh-created-plugins/9159115b-…`）：

- `src/` 未改：`normalizePrices` 只读已知字段，多出的 `tiers` 被忽略；余额仍优先用网关 `totalCostCny`/`calibrationCostCny`，不做本地重算。
- 仅 `scripts/test.mjs` 增加一条容错断言（带 `tiers` 的快照仍能归一化、网关金额权威、无 `totalCostCny` 时回退基础价且不本地分档）。

### 16.2 测试证据（2026-11-27 实际执行，真实结果）

- `node --check server.mjs`、`node --check test.mjs`、`node --check scripts/dsh-gateway-lifecycle.mjs`：退出码均 **0**。
- 根目录 `node --test test.mjs`：**176 项 / 176 通过 / 0 失败**，退出码 **0**，`duration_ms` **42121.9409**（墙钟 42.2 s）。本轮新增 3 项：①`tiers` 配置严格校验矩阵（空数组/非数组/重复/非递增/0/负数/浮点/字符串 `maxPromptTokens`、缺缓存价、负价、非有限价、额外字段、9 档、与 `offPeak` 共存 → 全部 `ConfigError`；合法 plus 单档、flash 双档、无 `tiers` 基线均通过）；②选档纯函数矩阵（plus 边界 −1/=/+1、flash 三档逐档边界、`promptTokens=300000` 且 `cacheTokens=250000` 走基础价并显式断言**不**按 `prompt-cache` 落低档、`promptTokens=256000` 且 `cacheTokens=250000` 用档位缓存价、输出长度不影响选档、零输入、无 `tiers` 模型与忙/闲时逐分一致）；③端到端一致性（两条真实代理请求 → 台账 2 行 → `totalCostCny`、`calibrationCostCny`、`usageHeatmap.costCny`、`usageSpending.costCny` 同值；重启 replay 后同值；改档位价后重启按新档位重估全历史且总值真的变化；dashboard 回显 `tiers`）。**既有 173 项全部通过**。
- `node --test scripts/test-gateway-lifecycle.mjs`：**24 / 24 通过**，退出码 **0**，`duration_ms` **156.5736**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **367,654 字节**，SHA-256 **`8CE56D141FB97CD0E6225337FE9A0759BE24C57EBDB2997CF9801D8CA2E73729`**，与构建前完全一致（`src/` 未改，产物字节不变）；`node scripts/test.mjs`：退出码 **0**，末行 `All keypool dashboard, … admin-UI checks passed.`（含本轮新增 `tiers` 容错断言）。
- `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-migrate-ps51.ps1`：**27 条断言全通过** + `all checks passed`，退出码 **0**。
- 全部测试使用临时目录、随机端口与内置 mock 上游；跑前跑后真实网关 PID **32136** 仍在 `127.0.0.1:8788` 监听，未停止、未重启，真实 `keys.json`/`usage.jsonl`/`keypool.log` 未读未改。

### 16.3 配置预检（未触碰真实 `keys.json`）

- 正例：把 `keys.example.json` 复制到 `%TEMP%`，填假 key 与两个模型的分档价格（`qwen3.7-plus` 基础 4.8/19.2/0.96 + `tiers[{256000 → 1.6/6.4/0.32}]`；`qwen3.7-flash` 基础 1.2/4.8/0.24 + `tiers[{32000 → 0.2/0.8/0.04}, {256000 → 0.6/2.4/0.12}]`），`port: 0` 且 `KEYPOOL_CONFIG` 指向该临时文件启动：网关接受配置并打印 `listening: http://127.0.0.1:61481`、`keys: 1 configured, 1 enabled`、`model prices: qwen3.7-plus, qwen3.7-flash`；随即强制停止并删除临时目录。
- 负例：同一模型条目同时带 `tiers` 与 `offPeak` → `[keypool] fatal: config.modelPrices[0] cannot combine tiers with offPeak (v1 keeps them mutually exclusive)`，**退出码 1**。

### 16.4 未做与未验证

- **真实 `keys.json` 未激活 `tiers`**：本轮不读、不改真实配置。激活由用户在 DSH **停机窗口**按部署不变量执行（托盘完整退出 DSH → 粘贴 `tiers` → 启动 DSH，一次生效）。
  - 补记（2026-11-27 23:37）：**已上线**——真实 `keys.json` 已写入 `tiers` 并经两次网关 respawn 生效，见 §18。
- **运行中的网关未重启**：PID 32136 自 2026-11-27 10:40:17 起持续运行，本轮结束时仍是**旧代码**；新代码与分档价都未进入真实流量。
  - 补记（2026-11-27 23:37）：**已换新代码生效**——两次「非正常终止 → 生命周期插件自动 respawn」（32136 → 2744 → 32600），DSH 未重启，见 §18。
- **真实上游流量未验证**：短输入命中低档、长输入走基础价，以及页面金额变化，需用户用真实请求与真实配置验收。
  - 补记（2026-11-27 23:37）：部署已完成，但 `qwen3.7-plus`/`qwen3.7-flash` 在台账中**无任何历史记录**、部署也未发人工请求，**真实档位命中仍未验证**，见 §18.4。
- **页面视觉/手感未验收**：插件产物字节不变（`src/` 未改），预期无视觉变化，仍由用户刷新页面自行确认。
- 未做：台账分片/轮转（已搁置）、未改任一 `offPeak` 条目、未新增运行时改价端点、未改 `keys.example.json`（仍为空 `modelPrices` 数组）。
- 部署不变量（契约 §5，已同步到 `README.md` §3）：**先让支持 `tiers` 的代码生效（重启）→ 再在 `keys.json` 写入 `tiers` → 再重启**；旧代码读到 `tiers` 会因未知字段拒绝启动并陷入循环重试；**从写入 `tiers` 到重启完成之间禁止任何账号管理写操作**（含上游 402 自动归档），否则运行中网关会用内存配置快照覆盖磁盘、静默丢弃 `tiers`。

### 16.5 变更文件

- `docs/contracts/model-pricing-tiers.md`：新增契约 v1（逐字落盘）。
- `server.mjs`：`PRICE_FIELDS`/`TIER_FIELDS`、`validateConfig` 分档校验与互斥、`tierRatesForPromptTokens`、`computeCostCny` 选档、dashboard `tiers` 回显、配置兜底序列化。
- `test.mjs`：imports 增 `ConfigError`/`tierRatesForPromptTokens`；新增 3 项测试。
- `.dsh-created-plugins/9159115b-…/scripts/test.mjs`：新增 `tiers` 容错断言（`src/` 与 `client.js` 未变）。
- `README.md`（§3 `tiers` 用法 + 部署不变量 + 测试/计价口径）、`docs/pricing.md`（两行口径改「已实现」、新增「分档计价」小节、旧「较高档」句改写）、`docs/acceptance.md`（本节）。

## 17. 日志按大小轮转（2026-11-27；已随本轮提交入库）

内部卫生项：只处理 `keypool.log`，**台账 `usage.jsonl` 一律不动**（不分片、不轮转、不改写）；不新增契约文件，不改任何 API/schema，不改号池/计价/校准语义。

### 17.1 实现范围

服务端（`server.mjs`）：

- 常量：`LOG_ROTATE_BYTES = 4 * 1024 * 1024`、`LOG_ARCHIVE_KEEP = 5`、`LOG_ARCHIVE_PATTERN = /^keypool-(\d{8}T\d{6}Z)(?:-(\d{3}))?\.log$/`。
- 导出纯函数：`logArchiveName(timestampMs, sequence)`（`keypool-YYYYMMDDTHHMMSSZ.log`，UTC；`sequence >= 1` 时追加 `-001`、`-002`…；字符集仅 `[A-Za-z0-9._-]`）、`nextLogArchiveName(timestampMs, existingNames)`（同秒冲突取最小未占用序号）、`planLogRotation({ files, keep, timestampMs })`（返回 `{ archiveName, remove }`：归档名 + 需要删除的最旧归档，按 `(秒级时间戳, 序号)` 排序，`keep` 把新归档计入总数，活日志与非归档名永不出现在 `remove`）。
- `renameFileWithRetry(sourcePath, targetPath, options?)`：从 `Gateway._renameFileWithRetry` 提取为模块级函数（瞬态码 `EPERM`/`EACCES`/`EBUSY`，最多 5 次、退避 25ms×n），`Gateway._renameFileWithRetry` 改为委托调用；`options.rename` 供测试注入底层 rename。
- `Logger`：构造可注入 `maxBytes`/`keep`/`now`/`statFile`/`listArchives`/`renameFile`/`unlinkFile`/`onWarn`/`rotation`。
  - `initialize()`：启动时 `statSync` 初始化字节计数并检查一次（存量超限立即轮转，计数清零）；
  - 运行期：每次 `_write` 在**同一条日志串行队列**内先 append、再按 `Buffer.byteLength(line)` 累加、最后检查阈值（因此计数与写入顺序一致）；
  - 轮转：`rename` 活日志到归档名（复用上面的重试函数），成功后下次 append 自动重建 `keypool.log`；`ENOENT` 视为已归档并清零；其他失败只 `onWarn`（**仅错误码**）并继续追加当前文件；
  - 清理：只删除 `LOG_ARCHIVE_PATTERN` 命中的归档（最旧优先），失败只告警；**绝不删活日志、绝不碰 `usage*.jsonl`**；
  - 任何轮转/清理异常都不会把 `Logger` 置为 `failed`（不阻断业务日志与请求路径）。
- `Gateway.start()` 首行 `await this.logger.initialize()`（在台账 replay 之前）。
- 底部导出增 `Logger`（供测试直接驱动注入 seam）。

` .gitignore`：`*.log` 已覆盖归档名（`git check-ignore -v --no-index keypool-20261127T233005Z.log keypool-20261127T233005Z-001.log` → `.gitignore:11:*.log`），**无需改动**。

### 17.2 测试证据（2026-11-27 实际执行，真实结果）

- `node --check server.mjs`、`node --check test.mjs`：退出码 **0**。
- 根 `node --test test.mjs`：**182 项 / 182 通过 / 0 失败**，退出码 **0**，`duration_ms` **43669.564**（墙钟 43.7 s）。本轮新增 6 项、既有 176 项全过：
  1. 纯函数：归档命名（含 `-001`/`-012`）、字符集、同秒冲突取下一个序号；`planLogRotation` 的 `keep=5`（删 2 个最旧）与 `keep=1`（只留新归档）、同秒归档按序号排序、`keypool.log`/`usage.jsonl`/其它文件永不被计划删除；
  2. 运行期阈值：`maxBytes=220` 写 40 行 → 产生归档、活日志重新变小、`logger.bytes` 等于活日志 `stat` 大小、无告警；
  3. 启动期存量超限：预置 5000 B 活日志 + 6 个旧归档、`maxBytes=1024`、`keep=5` → `initialize()` 后归档恰为 5 份、最旧两个被删、超限活日志被归档、计数归零；
  4. 同秒序号 + 清理失败：预置 8 个归档、`keep=8`、注入 `unlinkFile` 抛 `EACCES` → 同秒第二次轮转得到 `-001`，告警恰为 `log archive cleanup failed (EACCES)`（仅错误码），`failed === false`；
  5. 轮转失败不阻断：注入 `renameFile` 恒抛 `EBUSY` → 后续 12 行仍写入活文件、`failed === false`、无归档产生、每条告警恰为 `log rotation failed (EBUSY); continuing to append` 且**不含任何日志内容**；
  6. `renameFileWithRetry` 首次 `EBUSY` 重试成功（注入 rename，第 2 次调用成功），非瞬态码 `EINVAL` 直接抛出。
- `node --test scripts/test-gateway-lifecycle.mjs`：**24 / 24**，退出码 **0**，`duration_ms` **146.3997**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` 367,654 B，SHA-256 仍为 **`8CE56D141FB97CD0E6225337FE9A0759BE24C57EBDB2997CF9801D8CA2E73729`**（本轮未改插件，字节不变）；`node scripts/test.mjs`：退出码 **0**。
- PS5.1 迁移回归：**27 条断言全通过** + `all checks passed`，退出码 **0**。
- 全部新测试只用 `os.tmpdir()` 临时目录与注入 seam，**未触碰仓库内真实 `keypool.log`/`usage.jsonl`**。

### 17.3 未做与未验证

- **运行中的网关未重启**：PID **32136**（2026-11-27 10:40:17 启动）仍是旧代码，本轮轮转逻辑**尚未在真实进程上生效**。当前真实 `keypool.log` 为 **7,704,792 字节**（约 7.35 MiB，已超过 4 MiB 阈值）：按实现，新代码启动时会先 `stat` 到该大小并**立即轮转一次**（得到一份约 7.35 MiB 的归档，随后重建空活日志），这是预期行为，但**未实测**。
  - 补记（2026-11-27 23:37）：**已实测**——新代码首次启动即把 **7,712,557 B** 旧日志归档为 `keypool-20261127T153706Z.log` 并重建活日志（1,433 B），见 §18.1。
- 未验证：真实 Windows 上 rename 遇到 `EBUSY`（杀毒/编辑器/ACL 刷新）时的现场重试；归档在真实目录中被外部程序占用时清理失败的实际表现。
- 未做：`usage.jsonl` 分片/轮转（按 lead 决定搁置，一律不动）；日志内容脱敏规则未改（仍不写 key/Authorization/台账内容）；未新增日志级别、未改日志格式。
- 未做页面/插件验收（本轮无插件改动）。

### 17.4 变更文件

- `server.mjs`：日志轮转常量与三个纯函数、`renameFileWithRetry` 提取、`Logger` 重写（initialize/累加/轮转/清理/告警）、`Gateway.start()` 首行 initialize、导出 `Logger`。
- `test.mjs`：imports 增 `Logger`/`logArchiveName`/`nextLogArchiveName`/`planLogRotation`/`renameFileWithRetry`；新增 6 项测试（§23）。
- `README.md` §1：日志轮转说明（阈值 4 MiB、保留 5 份、UTC 命名与 `-NNN`、最旧优先清理且只删 `keypool-*.log`、启动与运行期时机、rename 重试、失败不阻断且告警仅含错误码、归档被 `*.log` 忽略）。
- `docs/acceptance.md`：本节。

## 18. tiers 激活与日志轮转上线记录（2026-11-27 23:37）

部署方式：**路径 B**——两次「非正常终止网关 → 生命周期插件自动 respawn」，**DSH 全程未重启**。每次「杀进程 → 轮询 8788 新 listener（500 ms/次、上限 60 s，要求新 PID ≠ 旧 PID）→ 只读 GET 验证」都在**单次脚本调用内**完成，期间无模型调用、无工具往返。全程未触碰计划任务、未读 `usage.jsonl`/`keypool.log` 内容（日志只取文件名/大小元数据）。

### 18.1 换新代码（阶段 1）

- 旧 **PID 32136**（StartTime 2026-11-27 10:40:17）→ 新 **PID 2744**（StartTime 23:37:05.994），respawn **2338 ms**。
- `/admin/status`：HTTP **200**、version 1、**uptimeSec=1**（新进程）、**21 keys / 15 enabled**。
- `/api/admin/dashboard`：HTTP **200**；两个目标模型仍为旧基础价、`tiers`/`offPeak` 均无（配置尚未改）。
- 改前基线（逐账号合计、`retiredAccounts` 合计）已记录，仅用于后续对比，**数值与本轮全部账号名均不入库**。
- **日志轮转实战**：目录出现 **`keypool-20261127T153706Z.log` = 7,712,557 B**（UTC 15:37:06 = 本地 23:37:06，与 kill 时刻一致），活日志重建为 **1,433 B** → 新代码启动即按 4 MiB 阈值完成一次轮转，行为与 §17 实现一致。

### 18.2 激活 tiers（阶段 2）

- 补丁前置核对：`keys.json` 与备份 `artifacts\deployment-backup\keys-before-tiers-20261127.json` 的 **SHA-256 完全一致**才继续（说明期间网关未写过配置，无需二次备份）。
- 断言全部通过后才落盘：两条目基础价精确等于 **4.8/19.2/0.96** 与 **1.2/4.8/0.24**，且均无既有 `tiers`/`offPeak`；随后写入 `tiers`（plus 1 档 `<=256000`；flash 2 档 `<=32000`、`<=256000`），同目录临时文件 + rename 重试（`EPERM`/`EACCES`/`EBUSY`）。`keys.json` **10177 → 10754 字节**。
- 第二次杀进程：PID **2744 → 32600**（StartTime 23:37:29.467），respawn **2429 ms**；`/admin/status` HTTP 200、**uptimeSec=1**、21 keys / 15 enabled。
- dashboard `modelPrices` 回显**逐值核对**：两模型的档位边界、三价与数组顺序均与写入内容一致；落盘侧核对 `tiers` 存在（plus 1 档、flash 2 档）。

### 18.3 部署后验证（阶段 3，只读）

- `/admin/status`：HTTP 200；状态分布 **healthy 15 / disabled 6**；`backoffLevel` 最大 **0**、`consecutiveAuthFailures` 最大 **0**、`cooldownUntil` 已设 **0** 个 → 无异常冷却或鉴权失败暴涨。
- 结构完整：`usageHeatmap`（days=26）、`usageSpending`（days=26 / hours=19）、`viewPreferences`、`retiredAccounts` 均存在；`modelPrices` **16 条**；`totalCostCny` 为 `null` 的账号 **0 个**（未异常增多）。
- **金额影响（只记聚合结论）**：逐账号合计与改前**一致**；唯一非零差值是**部署窗口内的真实流量**造成的（该账号的 tokens 同期增长、成本随请求增加），**不是分档重估**。原因经 dashboard 模型行核实：本网关历史账单只包含 **`deepseek-v4.1-flash-1017`、`kimi-k3.1-pro`、`qwen4-max`** 三个模型，`qwen3.7-plus`/`qwen3.7-flash` **无任何历史记录**，因此分档**没有可重估对象**；`retiredAccounts` 合计同样不变。
- 计划任务 `Keypool Gateway` 仍 **Disabled / Settings.Enabled=False**，部署全程未触碰。
- 仓库：`git status --porcelain` 干净、HEAD 未变、**零提交**（`keys.json` 由 `.gitignore` 忽略）。
- 部署窗口内出现两次约 **2.3–2.4 s** 的 8788 不可用间隔（respawn 间隔），当次未发生模型调用。

### 18.4 未验证（沿用）

- **`qwen3.7-plus`/`qwen3.7-flash` 的真实档位命中未验证**：部署未发人工请求（避免真实计费），且这两个模型在台账中无历史，需用户后续自然使用后观察短输入是否走低档。
- 页面视觉/手感未验收；生命周期四项 E2E（X 隐藏续跑、托盘退出停网关、崩溃/强杀 Job 收敛、Windows 重启后无登录自启）仍挂账；真实 Windows 上 rename 遇 `EBUSY` 的现场仍未复现。
- 建议用户在插件中为各账号重新校准余额（历史未变，但后续 plus/flash 计价口径已由分档接管）。

### 18.5 回滚点

- 配置备份：`artifacts\deployment-backup\keys-before-tiers-20261127.json`（10177 B，SHA-256 `5DD9C297…51DEC`；只记哈希与字节数，不含内容）。
- 代码完整回退基线：**`0d591f3`**（C 实现之前）；或按提交逐个 `git revert 4021c6e`（日志轮转）、`git revert ec1aba8`（契约措辞）、`git revert e88a8b5`（分档实现）。
- 仅撤分档（保留新代码）：停机后用上述备份还原 `keys.json`（等价于删除 `tiers`），新代码兼容无 `tiers` 配置，可直接启动。
- **顺序不可反**：必须先删 `tiers` 再回退代码；旧代码 + `tiers` 会因未知字段拒绝启动并在生命周期宿主下 30 s 循环重试。

## 19. 账号行：去掉负估算小字、修复累计 tokens 折行（2026-11-27）

用户指令要点（原话摘要）：① 删除账号行左下的「估算为负，学生券可能已用完，不代表真实欠费」小字，**估算余额为负的数值本身与「估算」徽标保留**；② 「累计 tokens」等数值不换行（用户截图为 1167px 行宽下 约 11 亿 tokens 被折成两行），「今日 tokens」同样处理，宽度压力交给名称列（名称用省略号）。

**契约检查**：`docs/contracts/*` 中无任何条款要求该提示存在或规定 tokens 展示格式（对 `估算为负|学生券|nowrap|折行|千分位` 全量搜索无命中），因此无需修订契约，直接按用户指令实现。

### 19.1 改动

`src/client.js`：

- 删除 `account.negativeEstimate` 的 zh/en 文案键，以及「估算余额为负 → 显示提示」的分支；`.qwh-pool-balance-hint` 机制保留给其它既有提示（未连接、缺模型价格、缺校准基准、数据不一致），文案与语义未改。
- 布局：`.qwh-pool-account` 与 `.qwh-pool-account-archived` 的 stats 轨道下限 **210px → 380px**；`.qwh-pool-account-stats` 三列改为 `repeat(3,minmax(116px,1fr))`；`.qwh-pool-account-stat strong` 增加 `white-space:nowrap` 与 `text-overflow:ellipsis`（并移除 `overflow-wrap:anywhere`）；`.qwh-pool-account-name` 改为 `nowrap` + `overflow:hidden` + `text-overflow:ellipsis`，让名称列吸收宽度压力。桌面行最小宽度由 782px 变为 **952px**（20+24+140+148+380+118 + 5×18 gap + 32 padding），1160px 堆叠断点不变。

其它：

- `locale/{zh,en}.json` 只有 `meta`，不含该文案键（键在 `src/client.js` 的内联字典中，已删且 zh/en 保持对齐）。
- `client.js` 由 `node scripts/build.mjs` 重建，**未手改产物**。
- 插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`：同步行宽 952px、统计列 116px 下限、nowrap/省略号，以及「负估算不再有小字」的描述。

### 19.2 测试证据（实际执行）

- `node scripts/build.mjs`：退出码 **0**，`client.js` **367,966 字节**，SHA-256 **`D1A0708B1D29F9C0AA3E4F12059EF3DCDBA04F545D4070597BE096704A9EC4D2`**（产物与源码组合的一致性由测试内 composed artifact 断言覆盖）。
- `node scripts/test.mjs`：退出码 **0**，末行 `All keypool dashboard, … admin-UI checks passed.`
  - 断言调整：删除「`account.negativeEstimate` 必须存在」与「zh 文案含学生券」两条；把 `account.negativeEstimate` 加入「必须已被移除的键」清单；两处负余额场景由「提示键 == account.negativeEstimate」改为 **`balanceHintOf(card) === null`**（未连接/缺价格等提示仍分别断言存在，未被误删）。
  - 新增断言：stats 三列 `minmax(116px,1fr)`、`strong` 含 `white-space:nowrap` 与 `text-overflow:ellipsis` 且不再含 `overflow-wrap:anywhere`、名称列 `nowrap`+`ellipsis`、桌面列模板含 `minmax(380px,1.25fr)`、行宽注释 `20+24+140+148+380+118=830px` 与「row content itself is 952px wide」。
- 网关侧零改动，按指令未跑网关全量套件。

### 19.3 布局取舍与未验证

- 取舍：桌面（>1160px）按每列 116px 预留，覆盖 15–16 字符的千分位数值；若出现更长的数值，单元格以省略号截断而不是压到邻列——**不引入 `1.1B` 类紧凑计数法**（另一个设计决策，用户未要求）。≤1160px 沿用既有两行/单列堆叠，stats 独占整行，天然不折行。
- **页面视觉/手感未验收**：本次无浏览器渲染，1167px 与 900px 视口下的实际观感、名称截断长度、明暗主题与高 DPI 表现，需用户刷新页面后确认。

### 19.4 生效路径

`client.js` 重建后，DSH 的 `client-hmr` 宿主侧以约 500 ms 轮询 bundle 的 mtime/大小，**不需要重启 DSH**：已打开的页面会自动替换该插件（组件状态重置），也可手动刷新页面一次。

### 19.5 变更文件

- `.dsh-created-plugins/9159115b-…/src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`
- `docs/acceptance.md`：本节

### 19.6 用户后续截图佐证（2026-11-27 23:5x）

- 用户随后提供的归档视图截图（约 **2018px** 宽）显示：累计 tokens 以**单行**渲染、负估算行**不再有小字** caption，说明本轮的 nowrap/省略号与提示删除在真实页面上已生效（截图佐证，非自动化断言）。
- 该截图同时暴露了新的需求点（归档视图改名与排序），已在 §20 实现。

## 20. 已归档视图改名 + 已归档账号排序（archived-order）（2026-11-27）

用户指令要点：① 「余额用尽」tab 改名「已归档」（en `Archived`），该视图空态改「没有已归档的账号。」（en `No archived accounts.`），**行内红色「余额用尽」徽标与「恢复到号池」按钮文案不动**，归档成功 toast 改用「已归档」措辞；② 已归档账号支持与队列一致的拖动/键盘排序，顺序持久化在配置的归档分区相对顺序里，新增 `PUT /api/admin/accounts/archived-order`，镜像队列 order 端点。

契约先行（lead 批准，落盘即实现）：`account-management.md` 新增 **§4.8**（端点全文）、§4.3 增补「只改非归档相对顺序，已归档原样保留」、§6 两条（tab/空态文案 + 归档视图拖动排序与共享 busy 通道）、§7 两条（网关与插件用例矩阵）、⑨处既有行的 UI 措辞同步（§1 归档说明、§3.1 retired、§4.7 删除、§6 标记用尽 toast）与 `view-preferences.md` §9 的视图名。批准修正已落实：§4.8 成功响应回的是**归档**分区快照；全部管理头统一 `X-KeyPool-Admin`；队列与归档排序**共享同一 busy 通道**；归档排序**不调用** `applyQueueMarkers`。

### 20.1 实现

服务端（`server.mjs`）：

- 路由表新增 `archivedOrder`（`PUT/OPTIONS`，`Allow: PUT, OPTIONS`），`matchAccountManagementRoute` 在 `/api/admin/accounts/:id` 通用正则**之前**精确匹配 `/api/admin/accounts/archived-order`；分派新增 `_handleReorderArchivedAccounts`。
- 新 handler 镜像队列 order：body 仅 `{ ids }`、全量归档集合校验（缺/多/未知/重复/非归档 → 400 `INVALID_ORDER`）、`_runConfigMutation` 内改内存 + 原子写、失败回滚**保留并发自动归档并去重**（回滚从旧快照+当前 `archivedOrder` 过滤 `key.archived` 重建）。
- 新增 `_archivedAccountIds()`（归档顺序 + 防御性补齐 + 去重），供校验与 200 响应使用；`_orderedAccountIds()`（= 活动顺序 + 归档顺序）与恢复/归档/删除路径未改，因此 `keys[]` 持久化顺序天然满足两条 order 互不破坏。
- 选号、健康探测、计价、台账零改动。

插件：

- `src/core.js`：新增 `ARCHIVED_ORDER_PATH`、`buildArchivedOrderRequest(ids)`（同 `buildOrderRequest` 的 id 校验/去重）与 `applyArchivedOrder(accounts, ids)`（只重排归档尾部，非归档前缀原样）。
- `src/client.js`：`canReorder` 改为视图感知（两视图都可排序）；行 props 按视图判定（归档视图只允许归档行）；把手不再对归档行隐藏（`.qwh-pool-account-archived` 改为与队列相同的 6 轨模板，priority 单元格留空）；拖动 base order/最新顺序 ref 改为「当前视图」；键盘 `Alt+↑/↓` 按视图选择集合与提交函数；新增 `saveArchivedOrder`（乐观顺序 + toast + 失败重载，**不重算 active/preferred**）；tab 标签、空态、归档成功 toast 文案改为「已归档」措辞。

文档：本仓 `README.md` §2/§8（端点、归档视图措辞、dashboard 顺序说明）；插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`（tab/空态/排序/徽标说明）。

### 20.2 测试证据（实际执行）

- `node --check server.mjs`、`node --check test.mjs`：退出码 **0**。
- 根 `node --test test.mjs`：**185 项 / 185 通过 / 0 失败**，退出码 **0**，`duration_ms` **43842.4072**（新增 3 项：路由精确性/校验矩阵/桌面 Origin 窄例外与近似路径；持久化 + 重启 + 队列互不影响 + 恢复/新归档/删除；写盘失败回滚 + 并发 402 归档不重复）。既有 182 项全过。
- `node --test scripts/test-gateway-lifecycle.mjs`：**24 / 24**，退出码 **0**，`duration_ms` **144.9172**。
- PS5.1 迁移回归：**27 条断言**全过 + `all checks passed`，退出码 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **370,701 字节**，SHA-256 **`9381B47A87DD42A76A527043E6B738A809E4F13878130D4D3B3A7FAC72CF2237`**（连续两次构建一致）；`node scripts/test.mjs` 退出码 **0**。插件用例覆盖：字典标签/空态/归档 toast、归档行有把手且 `canReorder`、归档视图键盘排序提交 `archived-order`（body = 完整归档顺序）、边界不发请求、队列顺序与 `active`/`preferred` 标记不受归档排序影响、归档行无操作按钮的既有回归。

### 20.3 未验证

- **页面视觉/手感未验收**：归档行新增把手与列宽变化、窄屏堆叠、明暗主题均需用户刷新页面确认。
- 归档视图的**指针拖动**只有共享机制与结构断言（复用队列拖动路径、网格已对齐），未在真实浏览器里做过真实拖拽手势；键盘路径有断言。
- 归档视图的真实指针拖动手感未做浏览器验收（见 §20.4 部署记录与未验证项）。

### 20.4 部署记录（路径 B：非正常终止 → 生命周期插件 respawn，未重启 DSH）

- 旧 PID **32600**（2026-11-27 23:37:29 启动）→ 新 PID **28352**（2026-11-28 00:10:14.574），respawn **4010 ms**。
- `/admin/status`：HTTP 200、version 1、**uptimeSec=2**、21 keys / 15 enabled（与部署前一致）。
- 端点探针（无副作用）：`OPTIONS /api/admin/accounts/archived-order` → **204**；故意非法 `PUT {"ids":"x"}` → **400 INVALID_ORDER**（证明新路由优先于 `:id` 通用匹配，未被当作账号 id）；不带管理头的 `PUT` → **403 FORBIDDEN**。未发送任何合法写请求。
- dashboard：HTTP 200、21 账号（6 归档）、`usageHeatmap`/`usageSpending`/`viewPreferences`/`retiredAccounts` 均在、`modelPrices` 16 条。
- 计划任务 `Keypool Gateway` 仍 **Disabled / Settings.Enabled=False**；`git status` 干净、HEAD 未变。


### 20.5 变更文件

- `docs/contracts/account-management.md`、`docs/contracts/view-preferences.md`（契约，lead 批准）
- `server.mjs`、`test.mjs`
- 插件 `src/core.js`、`src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`
- `README.md`、`docs/acceptance.md`（本节）

### 20.6 用户人工验收（2026-11-28 00:35）

用户人工验收**通过**，明确四点：

1. tab 名称「已归档」与空态文案符合预期；
2. 已归档行可拖动，Alt+↑/↓ 键盘排序可用；
3. 拖动后刷新页面，顺序**持久化保持**（rchived-order 写入生效）；
4. 账号队列页无回归（顺序、使用中/优先 标记、菜单与拖动均正常）。

仍未验证（沿用挂账）：生命周期四项 E2E（X 隐藏续跑、托盘退出停网关、崩溃/强杀 Job 收敛、Windows 重启后无登录自启）、`qwen3.7-plus`/`qwen3.7-flash` 的真实档位命中。

## 21. 图表悬浮信息窗改不透明实色底并提升数值对比度（2026-11-28）

用户指令要点：消费柱状图与年度热力图的鼠标悬浮信息窗（tooltip）呈**半透明**，叠加在图表上导致文字（尤其 tokens 数值，本来颜色就浅）看不清；要求两个图的浮层都改为**完全不透明**。

契约检查：`docs/contracts/*` 无任何条款规定 tooltip 的透明度/背景材质（只要求「采用 DSH menu/elevation token」），因此直接实施，无需契约修订。

### 21.1 改动

- `src/client.js` 的 `.qwh-pool-heatmap-tip` 与 `.qwh-pool-spending-tip`（热力图日浮层与消费图悬浮窗，含模型明细变体与消费金额变体）背景由半透明的 `background:var(--dsw-specific-menu)` 改为**两层实色**：`background-color:var(--dsw-alias-bg-base)` + `background-image:linear-gradient(var(--dsw-alias-card-fill),var(--dsw-alias-card-fill))`。即使用于卡片的 token 在某个主题下自带 alpha，下面的不透明底色也会保证最终呈现为实色；暗/亮主题各自取对应的 surface token，无需硬编码颜色。边框（`--dsw-alias-border-l2`）与阴影（`--dsw-elevation-prominent`）保留，浮层仍与页面区分。
- 对比度：浮层内 tokens/次要数值（`.qwh-pool-spending-tip-detail`，热力图日浮层与模型明细共用）由较浅的 `--dsw-alias-label-caption` 提升为 `--dsw-alias-label-secondary` 并加 `font-weight:500`；新增 `.qwh-pool-heatmap-tip-label` / `.qwh-pool-spending-tip-label` 一律使用 secondary 标签色。**只改浮层内数值，不动页面其他语义色。**
- 未引入 `opacity`、`backdrop-filter`、`blur()` 或任何 `rgba()/hsla()` 半透明背景。

### 21.2 测试证据（实际执行）

- `node scripts/build.mjs`：退出码 0，`client.js` **371,100 字节**，SHA-256 **`4A98B0F179BB0E2FCFB990626014CCF6CFCA7742E8D772D3FC066294ADE53F1B`**。
- `node scripts/test.mjs`：退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`）。
- 新增/更新断言：两个浮层规则必须含 `background-color:var(--dsw-alias-bg-base)` 与 `background-image:linear-gradient(var(--dsw-alias-card-fill),var(--dsw-alias-card-fill))`，且**不含** `rgba(`/`hsla(`、`opacity:`、`backdrop-filter`；`.qwh-pool-spending-tip-detail` 必须为 `label-secondary` 且不得再出现 `label-caption`；两个 `-tip-label` 必须为 secondary 色。原先断言浮层用 `--dsw-specific-menu` 的用例同步更新为实色底断言。
- 网关零改动，未跑网关套件（按指令）。

### 21.3 未验证

- **页面视觉由用户验收**：实际暗/亮主题下的清晰度、数值对比观感、浮层边缘与阴影在 100%/125%/150% 缩放下的表现，需用户刷新页面确认（`client-hmr` 会自动换新，或手动刷新一次）。

### 21.4 变更文件

- 插件 `src/client.js`、`client.js`（重建）、`scripts/test.mjs`
- `docs/acceptance.md`：本节

## 22. 账号状态机收敛为可用队列/已归档两分区 + 允许负校准（2026-11-28）

用户指令要点：① 账号状态机只保留**两个分区**——可用队列 = `enabled && !archived`，已归档分区 = `!enabled || archived`（禁用与余额用尽共用）；禁用即移入已归档末尾、启用/恢复回可用队列末尾、重叠态按「余额用尽」优先；两个排序端点的集合随分区调整；② 校准余额**允许负数**（插件侧有限数值 ±1,000,000，服务端不参与），输入框与文案同步，不再出现「大于或等于 0」；③ 队列保留「标记用尽」，不新增 status 枚举，探测继续排除禁用/归档。

契约先行（lead 批准，逐字落盘）：`docs/contracts/account-management.md` §1 增补「分区语义」三条（分区定义 + 已归档行按原因区分 + 选号条件不变）、§4.2 启停四条（`enabled=false` 移出可用队列并追加归档末尾、enable 回队列尾并清冷却/退避/鉴权/运行时禁用、归档账号 disable 幂等、只改 name/key 不动分区）、§4.3/§4.8 集合重定义、§4.4 恢复两条（恢复与启用都回队列尾）、§4.5 增补（标记用尽为独立入口，禁用账号被标记用尽转「余额用尽」并按本次操作记录位置与时间）、§6 四条（两视图一一对应 + 行内徽标按原因 + 已归档菜单按原因分支 + 负数校准 + 两视图分别提交 §4.3/§4.8）、§7 四条验收矩阵，以及 §1 :14/:15 的「已归档视图=禁用+余额用尽」措辞同步（§3 的 `status` 枚举按指令保持不变）。`docs/contracts/keypool.md` 校准节在「请求携带某账号校准时」处增补插件侧负校准规则（网关不接触该数值，`?calibration` 参数与 `INVALID_CALIBRATION` 不变），原 `calibrationCostCny` 非负费用条款保留未动。

### 22.1 实现

服务端（`server.mjs`）：

- 装载分桶：`config.keys` 中 `archived || enabled === false` 进 `archivedOrder`，其余进 `activeOrder`；启动横幅把「archived (exhausted)」改为「parked (disabled or exhausted)」。
- `_activeAccountIds()` 改为**可用队列**（按 `isRuntimeEnabled()` 过滤，两处防御循环同样过滤）；新增 `_parkedAccountIds()`（`!usable`，即禁用+余额用尽，共用 `archivedOrder` 顺序）；`_orderedAccountIds()` = 可用队列 + 已归档分区（去重），因此 dashboard、`/admin/status`、热力图/消费图与 `keys[]` 持久化顺序天然一致。
- `_handlePatchAccount`：`enabled=false` → `_moveToOrderTail(id,'parked')`（`archived` 保持 false、归档字段保持 null）；`enabled=true` 且账号原本不可用 → `_moveToOrderTail(id,'active')`（回队列尾），同时清冷却/退避/鉴权/运行时禁用；归档账号 enable 仍 409 `ARCHIVED_ACCOUNT`；幂等 disable（本已禁用/归档）不移动、不写盘。快照新增两分区下标（`_partitionPositions`），写盘失败由 `_restorePartitionPositions` 回滚到原分区与下标。
- `_handleReorderAccounts` 校验集合改为 `_activeAccountIds()`，回滚只保留仍可用的账号；`_handleReorderArchivedAccounts` 校验/200 响应/回滚改用 `_parkedAccountIds()`。
- `_handleRestoreAccount` 用 `_moveToOrderTail(id,'active')`；`_applyArchiveState` 首次归档一律移到已归档末尾（禁用账号被标记用尽会按本次操作重新落位并记 `archivedAt`）；删除回滚按当前状态还原到对应分区。
- 选号（`_firstEligible`）、`/admin/status` 结构、dashboard 字段零改动；探测循环原已按 `isRuntimeEnabled()` 跳过禁用/归档，本轮**不改代码**，只补断言。

插件（`src/core.js` / `src/client.js`）：

- core：新增 `isCalibrationBalance`（有限、`±1,000,000`，含边界）替换 `createCalibration` 与 `normalizeCalibrations` 的非负校验（`isNonnegativeNumber` 的其余用途不变）；新增 `isUsableAccount`/`isParkedAccount`/`partitionAccounts`；`summarize`/`summarizeGlobal().accountCount`/`activeAccountIds`/`applyActiveOrder`/`applyArchivedOrder` 改按分区（顶部汇总随可见队列，符合 §3「主页与顶部汇总只统计主页账号」）；`isRoutableAccount` 与 `normalizeDashboard` 未改（后者本就允许 `archived=false && enabled=false`）。
- client：两个视图改用 `core.partitionAccounts`（队列 `enabled && !archived`、已归档其余）；行布局/优先级序号/编辑表单归属按「是否已归档分区」判定；已归档视图菜单按原因分支（禁用行「启用」、余额用尽行「恢复到号池」，其余编辑/校准/清除/删除不变），队列行保留「标记用尽」；未知占位行保持队列菜单且全部网关写操作禁用；校准输入 `min=-1000000`/`max=1000000`、`parseBalanceText`/`initialBalanceText` 接受负数，`form.invalidBalance` 中英文案改为「−1,000,000 … 1,000,000（允许负数）」；拖动/键盘排序、busy 通道、乐观顺序与失败回滚机制未改。

文档：本仓 `README.md` §2/§4/§8/§12/§13（分区语义、端点集合、dashboard 顺序、负校准、运行时禁用也进已归档、测试数量）；插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`（两视图/徽标/菜单/负校准）；`docs/acceptance.md` 本节。

### 22.2 测试证据（实际执行）

- `node --check server.mjs`、`node --check test.mjs`、插件 `src/core.js`/`src/client.js`/`client.js`/`scripts/test.mjs`：退出码均 **0**。
- 根 `node --test test.mjs`：**189 项 / 189 通过 / 0 失败**，退出码 **0**，`duration_ms` **45867.0973**。新增 4 项：① 状态流转矩阵（真实 401 冷却 → 禁用 → 启用清零计数 → 旧接口运行时禁用也进已归档并可启用 → 手动归档 → 恢复 → 禁用+标记用尽转余额用尽并重新落位 → 两分区删除 → 重启保持）；② `enable`/`disable` 写盘失败精确回滚分区（含 `activeOrder`/`archivedOrder` 内容与配置文件不变）；③ 两个排序端点各自集合、互不破坏、`[]` 边界与非法 id 拒绝；④ 选号/`/admin/status`/健康探测排除禁用与归档（全禁用后 503 且不再探测）。既有 185 项中「禁用账号留在队列」的旧期望按新语义更新（预期改动，非回归）。
- `node --test scripts/test-gateway-lifecycle.mjs`：**24 / 24**，退出码 **0**，`duration_ms` **153.9827**。
- PS5.1 迁移回归：**27** 条 PASS、0 FAIL，`all checks passed`，退出码 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **374,550 字节**，SHA-256 **`ECCF6BB0B923735387FD45D8B238CF65E811A6AAF6B5D97604932D0A2AEF6F36`**（连续两次构建一致，LF 无 BOM）；`node scripts/test.mjs` 退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`，含源码组合与产物逐字节一致断言）。
- 插件新增/更新断言：分区渲染（队列不含禁用/归档、已归档按原因排序）、徽标（禁用行只有 status 徽标、余额用尽行只有归档徽标）、已归档菜单按原因分支（`account.enable` vs `account.restore`）、启用后行离开已归档并出现在可用队列尾、已归档键盘排序提交 `archived-order`（完整已归档顺序，不含可用 id）、队列排序提交 `order`（不含已归档 id）、两个排序共享 busy 且失败 toast + 服务器顺序恢复、负数校准边界（`-5`、`-1000000` 接受并得到负估算；`1000001`/`-1000001.5`/`NaN`/`Infinity`/空串/非数字拒绝）、输入框 `min/max` 与文案断言、断线占位行仍属队列。
- 行尾与卫生：全部改动文件 LF、无 BOM；`git diff --check` 无告警。

### 22.3 未验证

- **页面视觉与真实操作手感由用户验收**：两视图行高/列宽（禁用行现在走已归档布局）、徽标文案、右键菜单分支、负数校准输入体验、拖动与键盘排序的手感均需用户刷新页面确认。
- 真实网关上的「禁用 → 已归档末尾 → 启用回队列尾」完整流转未在部署后用真实账号演练（部署阶段只发只读探针，不发合法写请求）；本机正式配置当前没有 `enabled=false` 账号，因此部署后只观察到 7 个 `archived` 行落在已归档分区，**禁用行落位仅由隔离套件覆盖**。逻辑由隔离套件覆盖。
- 运行时禁用（3 次鉴权失败）导致账号进入已归档视图「禁用」行的真实场景未在真实上游触发验证（只有隔离用例覆盖状态机与启用恢复）。
- 生命周期四项 E2E、真实档位命中等既有挂账未变（见 §20.6）。

### 22.4 变更文件

- `docs/contracts/account-management.md`、`docs/contracts/keypool.md`（契约，lead 批准）
- `server.mjs`、`test.mjs`
- 插件 `src/core.js`、`src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`
- `README.md`、`docs/acceptance.md`（本节）

### 22.5 部署记录（路径 B：强制终止 → 生命周期插件 respawn，未重启 DSH）

单次脚本调用完成，全程只发只读 GET/查询，**未发送任何合法写请求**：

- 旧 PID **28352**（2026-11-28 00:10:14 启动，`uptimeSec=7554`，命令行指向本项目 `server.mjs`，父进程为 DeepSeek Harness）→ `Stop-Process -Force`（2026-11-28 02:16:09.202）→ 新 PID **30016**（父进程 31484，同为 DSH），respawn **1482 ms**（≤60s）。
- `GET /admin/status` → **200**，`version=1`、`uptimeSec=0`（新进程）、**21 keys / 14 enabled**（与部署前一致）。
- `GET /api/admin/dashboard` → **200**；`accounts` 21 条，其中可用队列 **14**、已归档分区 **7**（全部为 `archived=true` 的余额用尽行，本机配置当前**没有任何 `enabled=false` 账号**）；顺序满足「可用前缀 + 已归档尾部」，每行 `enabled`/`archived`/`archiveReason`/`archivedAt`/`status` 字段齐全；顶层 `asOf`、`accounts`、`modelPrices`、`usageHeatmap`、`usageSpending`、`viewPreferences`、`retiredAccounts` 均在。为脱敏，本节不记录账号 id/显示名。
- 计划任务 `Keypool Gateway` 仍 **Disabled / Settings.Enabled=False**。
- `git status` 干净、HEAD 为提交 **`3dc9042`**；新进程命令行指向已提交的 `server.mjs`（工作树与 HEAD 一致），因此运行的即本轮代码；`uptimeSec=0` 证明是全新进程。

## 23. 消费柱状图新增「消费金额 / Tokens」度量切换并持久化为第 5 项视图偏好（2026-11-28）

用户指令要点：① 消费柱状图卡头新增「消费金额 | Tokens」度量切换，切换后柱高与按模型堆叠段比例改按 Tokens 用量计算；② 度量作为**第 5 项视图偏好** `spendingMetric` 持久化（重开面板/刷新/完整重启 DSH 后恢复），默认 `cost` 保持现状；③ Tokens 模式 y 轴使用 K/M/B 紧凑量级（仅轴标签，tooltip/三卡/aria 仍全精度），卡片标题随度量切换；④ 三张摘要卡、两张大卡、tooltip 行序、top5 取法（仍按消费）、范围/账号筛选一律不变；⑤ 缺逐模型 Token 能力时「按模型 + Tokens」禁用并诚实说明、降级单色 Tokens 柱，已存偏好不改写；⑥ 不做服务端聚合改动（桶 `tokens` 与 `models[].tokens` 早已存在）。

契约先行（lead 批准，逐字落盘）：`docs/contracts/usage-spending-chart.md` 升 **v5**（C.1 ①–⑩：标题/前言、§1 增量五条、§4 新增 `maxTokens` 纯派生量条款、§5.2 柱高与 Y 轴改写、新增 §5.4「度量切换」、§5.3 堆叠比例改写、§6.2 度量测试条款、§7 人工验收要点）；`docs/contracts/view-preferences.md` 升 **v1.1**（C.2 ①–⑦：标题/状态、§1 五项表 + `spendingMetric` 说明、§3 五字段示例与严格校验（`spendingMetric` 可缺省→`cost`、其余字段不变）、§4.2 写侧能力协商、§6 度量与按模型独立降级、§7 兼容矩阵两行、§8 网关/插件测试要求）。版本号仍为 `1`（additive），既有四项语义未改。

### 23.1 实现

插件 `src/core.js`：

- `buildSpendingModel` 新增 `maxTokens`：在既有 totals 循环内对**非未来桶**取最大 `tokens`（全零→0），与 `maxCostCny` 对称；`maxCostCny`/`totals`/`topModels`（仍按已知消费排序）/`other.*`/`focusIndex`/能力标志算法**零改动**。
- 偏好：`VIEW_PREFERENCES_FIELDS` 增第 5 项、`defaultViewPreferences()` 增 `spendingMetric:'cost'`、`normalizeViewPreferencesView()` 缺省→`cost` 且存在时必须 ∈`{cost,tokens}`、`viewPreferencesKey()` 纳入 metric、`buildViewPreferencesRequest(view,{includeMetric})` 在能力缺失时省略字段（四字段白名单体）、`parseViewPreferencesDocument()` 额外返回「回显是否含 `spendingMetric`」、`normalizeDashboard().viewPreferences` 透出 `includesSpendingMetric`；新增导出 `SPENDING_METRICS`。

插件 `src/client.js`：

- 新增纯函数 `formatCompactNumber`（显式千进制分段 + 至多 1 位小数去尾零，K/M/B，只用 Y 轴；不必用 `Intl` compact），新增文案 7 键中英各一套（复用既有 `spending.tokens`）。
- `buildSpendingChart` 入参 `metric`：柱高按 `costCny/maxCostCny` 或 `tokens/maxTokens`，Y 轴金额或紧凑量级，图 `aria-label` 随度量；`spendingBucketSegments(t,bucket,model,metric)` 段权重改 `weight`（金额或该模型 tokens；「其他」用 `otherTokens`），段集合与颜色仍来自消费排序、不重排；堆叠总高与单色柱一致。
- 状态与偏好：`spendingMetric` state + 恢复 + 保存（仿范围/按模型的“仅用户修改才写、同值不写”）；`restoreViewPreferences` 记录写侧能力；`currentViewPreferences`/`persistViewPreferences` 在旧网关（回显无该键）把 metric 归一到 `cost` 并省略字段；`spendingStackedAvailable` 收紧为 `modelBreakdownSupported && (metric==='cost' || modelTokenBreakdownSupported)`，复位 effect 依赖补 `spendingMetric`；切换度量经既有 overlay 清理 effect 关闭 tooltip。
- UI：卡头 `head-actions` 内、`按模型` 左侧新增 segmented 两键组（`role=group` + 原生 `button` + `aria-pressed` + 26px 胶囊 CSS）；标题与卡片 `aria-label` 随度量（`spending.title` / `spending.title.tokens`）；缺能力时按钮禁用 + `spending.stackUnsupported`（无模型明细）或 `spending.stackTokensUnsupported`（有金额无逐模型 Token）说明；tooltip/三卡/两卡/几何/键盘与滚动逻辑未改。

服务端 `server.mjs`（仅为偏好，聚合零改动）：`VIEW_PREFERENCES_FIELDS` 五字段、`defaultViewPreferencesView()` 增 `spendingMetric:'cost'`、`validateViewPreferencesDocument()` 缺省补 `cost`、存在必须 ∈`{cost,tokens}`、重建固定五字段顺序；`__proto__`/未知字段/版本规则不变。`usageSpending` 聚合与 `_buildUsageSpending` 未改。

文档：本仓 `README.md`（消费图、五项偏好、dashboard 字段示例与 `curl`）、插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`、`locale/zh.json`/`locale/en.json` 的 `meta.description`；本节。

### 23.2 测试证据（实际执行）

- `node --check server.mjs`、`node --check test.mjs`、插件 `src/core.js`/`src/client.js`/`client.js`/`scripts/test.mjs`：退出码均 **0**。
- 根 `node --test test.mjs`：**190 项 / 190 通过 / 0 失败**，退出码 **0**，`duration_ms` **48654.6799**。新增 1 项「pre-v1.1 四字段文档可读、写入时补 `cost` 且重启后读回 `tokens`」；既有偏好段更新为五字段（默认/往返/损坏与回显断言），非法矩阵新增 `spendingMetric` 的 `"Cost"`/`"usage"`/`true`/`1`/`null`/数组六条 400，`missing field` 用例仍是缺 `heatmapAccountId`（仍 400），日志泄露扫描增加 `spendingMetric`。
- `node --test scripts/test-gateway-lifecycle.mjs`：**24 / 24**，退出码 **0**，`duration_ms` **148.0464**。
- PS5.1 迁移回归 `scripts/test-migrate-ps51.ps1`：**27** 条 PASS、0 FAIL，`all checks passed`，退出码 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **385,992 字节**，SHA-256 **`CC7F935FB11981447F24298998E0834CF611745820A333E49B407664A6403210`**（连续两次构建一致，LF 无 BOM）；`node scripts/test.mjs` 退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`，含 `src/client.js`+`src/core.js` 组合与产物逐字节一致断言）。
- 插件新增断言（`scripts/test.mjs`）：core `maxTokens`（多桶取最大、未来桶不计、全零→0、账号筛选重算）、`maxCostCny`/`topModels` 仍按消费（构造 token 排序与消费排序相反的 fixture）、偏好五字段/缺省 `cost`/非法 metric 矩阵/`viewPreferencesKey` 对 metric 敏感/`includeMetric:false` 四字段体/`parse` 回显能力标志；DOM 度量组（2 原生按钮、`aria-pressed` 互斥、`role=group`、默认 cost、位于「按模型」左侧）、同一 fixture 下金额与 token 比例不同（`100%/14.29%` vs `100%/20%`）、Y 轴紧凑无 `¥`、标题/图 aria 切换、三卡与两卡切换前后逐值一致、堆叠权重 `[2,1,0.5]→[600,300,100]` 且颜色不重排、堆叠 token 柱高一致、tooltip 行序与 aria 顺序两模式一致且切换关闭旧 tooltip、`formatCompactNumber` 边界（0/999/1K/1.5M/80M/`Number.MAX_SAFE_INTEGER` 经 Y 轴渲染）、无模型明细时仍可单色 Tokens、有金额无逐模型 Token 时禁用「按模型」+专门说明+单色降级+切回金额恢复已存按模型、零 Token 桶真实 0 高且 tooltip 仍给金额、旧网关不渲染度量控件；偏好联动（一次切换恰好一次写、正文五字段、同值不写、后续范围写保留 metric、四字段回显网关不写 metric 且其余四项照常写、`tokens`+`byModel` 在能力缺失时双双保留、跨实例重启恢复 `tokens`）。
- 行尾与卫生：全部改动文件 LF、无 BOM；`git diff --check` 无告警。

### 23.3 未验证（用户人工验收）

- **页面视觉与交互手感由用户验收**（未做浏览器/截图验证）：度量组胶囊在真实主题下的观感、与「按模型」同行的换行行为、切换时柱高变化的直观程度、Tokens 模式 Y 轴 `K/M/B` 可读性、窄屏横向滚动与卡片高度不跳。
- 真实网关上的「度量切换 → 关闭页面 → 重开/重启 DSH 恢复」未做人工走查；部署阶段按要求只发只读探针、**不发合法写请求**，因此 `viewPreferences` 回显只验证默认 `cost` 与结构完整，不写入 `tokens`。
- 混合版本窗口（旧 bundle + 新网关）未实际演练，按契约兼容矩阵只保证不崩/不伪造/不写坏文档。
- 既有挂账未变：生命周期四项 E2E、真实档位命中、真实上游 402/鉴权失败场景等见 §20.6/§22.3。

### 23.4 变更文件

- `docs/contracts/usage-spending-chart.md`（v5）、`docs/contracts/view-preferences.md`（v1.1）（lead 批准，逐字落盘）
- `.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/core.js`、`src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`、`locale/zh.json`、`locale/en.json`
- `server.mjs`、`test.mjs`
- `README.md`、`docs/acceptance.md`（本节）

### 23.5 部署记录（路径 B：强制终止 → 生命周期插件 respawn，未重启 DSH）

单次脚本调用完成，全程只发只读 GET，**未发送任何合法写请求**（度量切换留给用户页面操作）：

- 旧 PID **30016**（`uptimeSec=1606`，命令行指向本项目 `server.mjs`，父进程 31484）→ `Stop-Process -Force` → 新 PID **35988**（父进程 29856，进程名 `DeepSeek Harness`，命令行同为本项目 `server.mjs`），respawn **1252 ms**（≤60s）。
- `GET /admin/status` → **200**，`version=1`、`uptimeSec=0`、**21 keys**（与部署前一致）；8788 监听者即新 PID 35988。
- `GET /api/admin/dashboard` → **200**；`viewPreferences.view` 回显五字段 `spendingRange,spendingByModel,spendingAccountId,heatmapAccountId,spendingMetric`，`spendingMetric="cost"`（默认，未写入）；`usageSpending` 结构完整（`timeZone=Asia/Shanghai`、`days[]`/`hours[]` 数组、`modelBreakdownSupported=true`、`modelTokenBreakdownSupported=true`、`futureTruncated` 布尔、窗口字段齐全）、`usageHeatmap.days[]` 数组、`accounts` **21** 条、`retiredAccounts` 数组、顶层 `asOf`/`modelPrices` 均在。
- 计划任务 `Keypool Gateway` 仍 **Disabled / Settings.Enabled=False / XML Enabled=false**。
- `git status` 干净、HEAD 为提交 **`48c2e2d`**（新进程命令行指向已提交的 `server.mjs`，运行即本轮代码）。插件新 bundle 由 client-hmr 自动推送；混合版本窗口（新网关 + 旧 bundle）按契约兼容矩阵只保证不崩、不伪造、不写坏文档，且写侧有 `spendingMetric` 能力协商兜底。

## 24. 堆叠消费图模型颜色覆盖（qwen4 系紫色 / kimi 系黑色）（2026-11-28）

用户指令要点：① 堆叠消费图的模型颜色按模型家族覆盖——`qwen4` 系固定紫色、`kimi` 系固定黑色；② 黑色在暗主题下必须可见（加 1px 主题边框）；③ 其余模型的既有确定性色板分配**逐一保持不变**；④ 覆盖只影响颜色，不改排名、比例、几何与数据。

契约先行：`docs/contracts/usage-spending-chart.md` §5.3「排序与颜色」后增补条款「模型颜色覆盖：模型名（不区分大小写）以 `qwen4` 开头者固定紫色 `#a855f7`；以 `kimi` 开头者固定黑色 `#000000`，暗主题下加 1px 主题边框（`var(--dsw-alias-border-l2)` 或等效）保证可见；其余模型沿用按名确定性色板分配，**颜色不因本覆盖而改变**。」§4「颜色」条目同步注明：命中覆盖的 `topModels[].colorIndex` 改为固定颜色字面值，其余模型仍得到与覆盖前逐一致的槽位。

### 24.1 实现

- 插件 `src/core.js`：新增 `MODEL_COLOR_OVERRIDES`（`[{prefix:'qwen4',color:'#a855f7',border:false},{prefix:'kimi',color:'#000000',border:true}]`，冻结并导出）与 `spendingModelColorOverride(model)`（大小写不敏感前缀匹配，未命中返回 `null`）；`assignSpendingModelColors` 对命中项写入固定颜色字面值，**命中项仍占用其排序位置**，因此其余模型的 `index % 12` 槽位与覆盖前逐一相同；`buildSpendingModel` 的 `topModels[].colorIndex` 经 `colorSlotOf` 优先取覆盖色，其余仍取 payload 色板槽位（hash 仅作既有兜底）。排名、`maxCostCny`/`total`/`other` 等算法零改动。
- 插件 `src/client.js`：`spendingModelColor` 识别字符串形式的 `colorIndex`（覆盖色直接作为 CSS 颜色输出，其余仍拼 `var(--qwh-spending-model-N)`）；堆叠段新增 `bordered` 标记（颜色命中 `border:true` 的覆盖项时为真），该段内联 `box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2)`。内联 inset 阴影不参与布局，柱高/段权重/间距/卡片高度不变；紫色段与普通模型段无额外边框。
- 测试：既有「产物内不得出现字面颜色」的回归保留，但允许且仅允许这两个用户指定的品牌色（先剥离这两个字符串字面量再扫描，其它硬编码 hex 仍会失败）。

### 24.2 测试证据（实际执行）

- `node --check src/core.js`、`node --check src/client.js`：退出码均 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **388,692 字节**，SHA-256 **`B2BD2373BA01A212152A56F5E15E2BD0B3AAD8431D736353F4ACBA94D85DD00B`**（连续两次构建一致，LF 无 BOM）。
- 插件 `node scripts/test.mjs`：退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`，含源码组合与产物逐字节一致断言）。
- 新增/更新断言（`scripts/test.mjs`）：`spendingModelColorOverride` 大小写不敏感命中（`qwen4-max`/`Qwen4-Max`/`qwen4`→`#a855f7`，`kimi-k3.1-pro`/`KIMI-K3`→`#000000`）、非前缀（`qwen-max`/`model-kimi`）、空/非字符串→`null`；`assignSpendingModelColors` 命中项返回固定色且**不压缩槽位**（`aaa=0, m=2, zzz=4`），并以「覆盖前 sorted index%12」的独立基线逐模型 `deepEqual` 证明其余颜色不变；`buildSpendingModel` 消费排名不变、`qwen4-max`/`kimi-k3.1-pro` 的 `colorIndex` 为固定色、普通模型槽位不变；DOM 堆叠段背景 `['#a855f7','#000000','var(--qwh-spending-model-0)']`、比例 `[2,1.5,0.5]` 不变、黑色段 `boxShadow='inset 0 0 0 1px var(--dsw-alias-border-l2)'`、紫/普通段无阴影、tooltip 模型行同名同色；切换按模型前后卡片结构、槽数、`minWidth`、y 轴与柱高完全一致（inset 阴影不影响几何）。
- 网关零改动，按要求**未运行** 网关/生命周期套件。

### 24.3 未验证（用户人工验收）

- **页面视觉由用户刷新页面验收**：紫色/黑色在真实明暗主题下的观感、黑色段的 1px 边框是否足够醒目又不抢眼、与相邻段颜色的对比、tooltip 色块与文本可读性；未做浏览器/截图验证。
- 真实台账模型名是否命中 `qwen4`/`kimi` 前缀未在本机数据上核对（规则由隔离 fixture 覆盖；大小写不敏感按前缀匹配）。
- 插件 bundle 由 client-hmr 自动推送；网关与配置零改动、**无需重启**。

### 24.4 变更文件

- `docs/contracts/usage-spending-chart.md`（§5.3 颜色覆盖条款 + §4 颜色条目同步）
- `.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/core.js`、`src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`
- `README.md`、`docs/acceptance.md`（本节）

## 25. 消费图 tooltip 隐藏「其他 ¥0.00 / Tokens 0」冗余行（2026-11-28）

用户反馈：2026-11-25 的 tooltip 显示 kimi / qwen4-max / deepseek 三个模型后，多出一行「其他 ¥0.00 / Tokens 0」；2026-11-26 只有 kimi / deepseek 两个模型时没有该行。图表堆叠段看不到这个「其他」，只有 tooltip 漏出，要求查根因并修。

### 25.1 根因（文件:行号 + 真实数据）

- 问题出在**浮点加法顺序差产生的正残差**，不是模型数阈值、overflow 或 otherTokens 判据用错：
  - `src/core.js:1611` `bucketOtherCost = Math.max(0, bucket.costCny - topCost)`；`topCost` 由 `topModels` 的逐模型成本合计（`src/core.js:1624`）。桶成本由 `recordUsage` **按记录顺序**累加，逐模型成本**按模型分组**累加，两种顺序的 IEEE-754 舍入不同，差值可能是一个远小于 1 分的正数。
  - tooltip 行判据 `src/client.js:1492` `hasOther = otherCost > 0 || otherUnpriced > 0 || (withTokens && otherTokens > 0) || otherModels.length > 0 || overflowRecords > 0`：只要残差 `> 0` 就渲染整行，`formatMoney(2.8e-14)` → `¥0.00`，`formatNumber(0)` → `0`。
  - 堆叠段判据 `src/client.js:1390` `if (otherWeight > 0)` 同样成立，但段权重只有 2.8e-14，`flex-grow` 渲染为亚像素高度，视觉上等于隐藏——于是现象看起来是「图表隐藏、tooltip 漏出」。aria-label 的同一段文案（`src/client.js:1421`）也会带上这行零值。
- 用本机真实 dashboard 只读复算（`GET /api/admin/dashboard` + 插件 core 的 `buildSpendingModel(…, '30d', 'all')`，未输出账号信息）：
  - **2026-11-25**：`bucket.costCny = 243.31741004000017`，`topCost = 243.31741004000014`，`otherCostCny = 2.842170943040401e-14`（>0 且 <0.005）；`otherTokens=0`、`overflowRecords=0`、非 top 模型数=0。四个后置条件全为 0，只有正残差触发 → `¥0.00 / Tokens 0`。
  - **2026-11-26**：`bucket.costCny = 271.50159984000015`，`topCost = 271.50159984000015`，残差恰为 `0` → `hasOther` 为假 → 没有该行。
  - 两截图的差异由此确定：同一套代码，前一日残差为正、后一日为 0；残差为负时被 `Math.max(0, …)` 截断为 0，同样不显示。

### 25.2 修复

- `src/client.js` 新增 `spendingOtherCostVisible(value)`（L1370）：`Math.round(value * 100) > 0`，即「按分舍入后仍非 0」才视为可显示的「其他」金额；非数/非有限值一律 false。
- 三处统一改用该判据：堆叠段「其他」可见性（L1408）、堆叠 aria 文案（L1441）、tooltip `hasOther`（L1515）。同时保留 `otherUnpriced > 0`、`otherTokens > 0`、`otherModels.length > 0`、`overflowRecords > 0` 任一成立即显示——真实的次分金额只要来自模型/overflow 仍会通过模型行或 overflow 提示呈现，**不静默丢弃 overflow 信息**。
- 契约 `docs/contracts/usage-spending-chart.md` §5.3 tooltip 条款增补「其他」行可显示判据：按分舍入为 0 且无未计价/其余 Tokens/其余模型/overflow 时不渲染；任一真实余量或 overflow 信息必须显示；堆叠段与 tooltip 使用同一判据，不得一处显示另一处隐藏。
- 网关零改动；颜色、排名、比例与数据结构不变。

### 25.3 测试证据（实际执行）

- `node --check src/client.js`：退出码 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **390,271 字节**，SHA-256 **`0BA13456E03D25A6EEBA8B3590AAD6E4C6C6B8BB6386FB13F4857F66F20EE60B`**（连续两次构建一致，LF 无 BOM）。
- 插件 `node scripts/test.mjs`：退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`，含源码组合与产物逐字节一致断言）。
- 新增断言：① 正次分残差 fixture（桶成本 `6.000000000000001` vs 逐模型合计 `6`）→ tooltip 文本不含 `spending.other`、模型行恰为 3 个、aria-label 不含 `spending.other`、堆叠段恰为 3 段（不再有亚像素 other 段）；② `¥0.02` 真实余量 → tooltip 显示「其他」与 `¥0.02`、堆叠段 4 段；③ 零金额零 Tokens 但 `modelOverflow.records=2` → 仍显示「其他」行与「另有 2 条模型记录未展开」提示，overflow 信息不被静默丢弃。
- 既有 tooltip/堆叠/度量/颜色断言全部继续通过（`other` 有真实金额或 token 的既有用例行为不变）。

### 25.4 未验证（用户人工验收）

- **页面视觉由用户刷新页面验收**：2026-11-25 这类日期不再出现零值「其他」行；有真实其他金额或 overflow 信息的日期仍显示对应行与提示；aria-label/键盘体验一致。
- 未在浏览器 DOM 上直接回放真实 payload（由隔离 fixture + 真实数据只读复算覆盖根因）；插件新 bundle 由 client-hmr 推送，网关无改动、**无需重启**。
- 同类浮点残差在**年度热力图** tooltip 的「其他」行（`src/client.js` 热力图分支使用 `cell.otherCostCny`）已按同一判据对齐，见 §26。

### 25.5 变更文件

- `docs/contracts/usage-spending-chart.md`（§5.3 tooltip「其他」可显示判据）
- `.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/client.js`、`client.js`（重建）、`scripts/test.mjs`
- `docs/acceptance.md`（本节）

## 26. 热力图 tooltip 与消费图对齐：隐藏零值「其他」+ 模型名色块（2026-11-28）

用户指令：① 上一轮指出的**年度热力图** tooltip「其他」行浮点残差同款问题，用与消费图相同的「按分舍入后仍非零」判据对齐修掉，保留真实余量提示；② 追加要求：热力图日浮层的模型明细列表每项名前加色块，与消费图 tooltip 一致，**复用同一套模型颜色映射**（同模型两图同色：kimi 黑、qwen4 紫等），黑色色块同样加 1px 主题边框，尺寸/间距/样式与消费图一致。

### 26.1 零值「其他」对齐

- 根因同 §25：`heatmapModelTipRows`（修复前 `src/client.js:1053`）用 `otherCost > 0 || otherUnpriced > 0 || otherTokens > 0 || cell.otherModelCount > 0` 判断；`src/core.js` 的 `attachHeatmapCellModels`（`otherCostCny = Math.max(0, 日合计 − 已列模型合计)`）同样会留下正的次分浮点残差，于是热力图日浮层出现「其他 ¥0.00 / Tokens 0」。热力图 tooltip 与 `aria-label` 共用该函数，两处一起修。
- 修复：把消费图的内部判据提升为两图共用的 `otherCostVisible(value)`（`Math.round(value * 100) > 0`，非数/非有限值 false），热力图条件改为 `otherCostVisible(otherCost) || otherUnpriced > 0 || otherTokens > 0 || otherModelCount > 0`；真实未计价请求、未归属 Tokens、超出前 12 的具名模型仍显示，不静默丢弃。

### 26.2 模型名色块

- 颜色映射共享：从 `buildSpendingModel` 中抽出 `spendingModelColorSlots(spending)`（排序后的整包模型名 + `MODEL_COLOR_OVERRIDES`，行为与原实现一致）；`buildHeatmapModel(heatmap, accounts, selectedAccountId, colorSlots)` 新增可选槽位映射，`attachHeatmapCellModels` 为每个模型行附派生 `colorIndex`：品牌覆盖 > 消费图同一槽位 > 按名确定性 hash（仅年度窗口有、消费图 30 天窗口没有的模型才走兜底）。客户端把 `data.spending` 的槽位映射传入热力图模型，因此两图对同一模型**必然同色**（kimi `#000000`、qwen4 `#a855f7`，其余同槽位）。
- 渲染：热力图模型行名称前插入消费图同款 `.qwh-pool-spending-tip-model-swatch`（8×8、2px 圆角、上边距 5px、与名称间距 5px），「其他」行使用中性色块；黑色色块复用新增的 `.qwh-pool-spending-tip-model-swatch-ink`（`inset 0 0 0 1px var(--dsw-alias-border-l2)`），消费图 tooltip 色块同步加上同一类，两图一致。热力图名称改为 `-model-name`（flex + 5px 间距）+ 新 `-model-text`（单行省略）以保证加色块后仍是一行 18px，tooltip 高度几何不变。
- 契约：`usage-heatmap.md` §2.4 注明 `models[]` 构建时附派生 `colorIndex`；§4 tooltip 条款增补「色块与消费图同色同元素、黑色 1px 主题边框」，并写入「其他」可显示判据；`usage-spending-chart.md` §5.3 tooltip 条款同步注明模型名前色块与黑色边框。

### 26.3 测试证据（实际执行）

- `node --check src/core.js`、`node --check src/client.js`：退出码均 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **394,041 字节**，SHA-256 **`F7F5616147288902142C0717F707FE8B932A03DCA97949BAF977C238FE5AA9D6`**（连续两次构建一致，LF 无 BOM）。
- 插件 `node scripts/test.mjs`：退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`，含源码组合与产物逐字节一致断言）。
- 新增断言：
  - 热力图正次分残差 fixture（日成本 `6.000000000000001` vs 已列模型 `6`）→ tooltip 不含 `spending.other`、模型行恰 3 个、aria-label 不含 `spending.other`；`¥0.02` 真实余量 → 显示「其他」与金额、aria 同步；零金额 Tokens 余量（日 tokens 650 vs 模型 600）→ 显示「其他」且 `Tokens 50` 保留。
  - 色块：热力图日浮层 3 行色块 = `['#a855f7','#000000','var(--qwh-spending-model-0)']`（qwen4 紫 / kimi 黑 / deepseek 共享槽位 0），黑色色块带 `-swatch-ink`；同一 payload 的消费图 tooltip 三行颜色逐一相同，黑色色块同样带 `-swatch-ink`；CSS 断言 8×8 尺寸、黑色边框使用 `var(--dsw-alias-border-l2)`、名称行 flex+5px 间距。
  - 更新既有断言：热力图模型行现在含派生 `colorIndex`（无消费图槽位时等于按名 hash），名称省略号断言从 `-model-name` 移到 `-model-text`；其余热力图/消费图/偏好断言全部继续通过。
- `git diff --check` 无告警；改动文件 LF 无 BOM；新增行敏感扫描 0。

### 26.4 未验证（用户人工验收）

- **页面视觉由用户刷新页面验收**：热力图日浮层每个模型名前的色块尺寸/对齐、与消费图同色；kimi 黑色色块在明暗主题下的 1px 边框观感；长模型名加色块后仍单行省略、浮层高度不变。
- 年度窗口独有、且不在 30 天消费图 payload 中的模型使用按名 hash 兜底色（可能与其他模型复用颜色，仅这两图不共见时出现）；未在真实历史数据上逐日核对颜色一致性。
- 网关零改动，无需重启；插件新 bundle 由 client-hmr 推送，用户刷新页面验收。

### 26.5 变更文件

- `docs/contracts/usage-heatmap.md`（§2.4 派生 `colorIndex`、§4 tooltip 色块与「其他」判据）
- `docs/contracts/usage-spending-chart.md`（§5.3 tooltip 色块说明）
- `.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/core.js`、`src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`
- `README.md`、`docs/acceptance.md`（本节）

### 26.6 回归修复（08d8cbd 后）：普通模型色块背景丢失

用户截图（2026-11-27 模型明细）：kimi 黑块、qwen4 紫块正常，deepseek 的蓝色块消失；08d8cbd 之前（3b146a3）消费图里该蓝块存在。

**根因（文件:行号）**

- 色块背景由 `style: { background: row.color }` 设置，`row.color = spendingModelColor(row)`：覆盖色（`qwen4*`/`kimi*`）返回字面 hex，普通模型返回 `var(--qwh-spending-model-N)`。
- 调色板的 13 个自定义属性修复前只定义在消费图卡片 `.qwh-pool-spending`（`src/client.js:754`，08d8cbd 版本）。08d8cbd 给**热力图**日浮层新增的色块渲染在 `.qwh-pool-heatmap` 卡片内（不同 DOM 子树，`src/client.js:4117`/`4169`），继承不到这些变量，普通槽位的 `background: var(--qwh-spending-model-N)` 计算值为空（透明）；覆盖色是字面 hex、与作用域无关，所以 kimi/qwen4 仍正常。截图日期/布局对应热力图日浮层（该列表在 08d8cbd 之前完全没有色块），消费图 tooltip 位于 `.qwh-pool-spending` 卡片内，本身未受影响，但共享色块必须在两图都成立。
- 原测试只断言了核心 `colorIndex` 与内联 `style.background` 字符串（`'var(--qwh-spending-model-0)'`），没有断言**调色板定义的作用域覆盖两个 tooltip 的卡片**，因此「值对、浏览器计算背景为空」没有被拦住。

**修复**

- 把调色板自定义属性从 `.qwh-pool-spending` 提升到两图共同祖先 `.qwh-pool-page`（`src/client.js` CSS），消费图 tooltip、热力图日浮层都继承同一组 `--qwh-spending-model-*`；颜色映射数值、堆叠段比例、黑色 ink 边框与几何全部不变。
- 测试强化（`scripts/test.mjs`）：CSS 断言调色板必须定义在 `.qwh-pool-page` 且**不得**再限定在 `.qwh-pool-spending`；DOM 断言消费图与热力图 tooltip 中每个色块的**实际 `style.background`**（普通槽位必须是 `var(--qwh-spending-model-N)` 非空、覆盖色为字面 hex、黑色带 `-swatch-ink`），并断言两个 tooltip 都在 page root 子树内；这直接覆盖「测试值对但渲染丢背景」的回归面。

**测试证据（实际执行）**

- `node --check src/client.js`：退出码 **0**。
- 插件 `node scripts/build.mjs`：退出码 **0**，`client.js` **394,270 字节**，SHA-256 **`6ECD84F6EF19B928CF9D202CB91877CB961EE3F75DF663ACFB2500BFCFD1375C`**（连续两次构建一致，LF 无 BOM）。
- 插件 `node scripts/test.mjs`：退出码 **0**（`All keypool dashboard, … admin-UI checks passed.`，含源码组合与产物逐字节一致断言）。

**未验证（用户人工验收）**

- 页面视觉由用户刷新页面验收：deepseek 等普通模型色块应恢复（消费图与热力图日浮层同色），kimi/qwen4 覆盖色与黑色 ink 边框不变；明暗主题下色块可读性。
- 未在浏览器 DOM 实机读取 `getComputedStyle`（由「调色板定义在 page root + tooltip 位于 page root 内 + 实际 background 字符串」三层静态断言覆盖）；网关零改动，无需重启，插件新 bundle 由 client-hmr 推送。

**变更文件**：`.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`docs/acceptance.md`（本节）。

### 26.7 颜色微调：kimi 由纯黑改为中灰 `#6b7280`（2026-11-28）

用户反馈 kimi 纯黑太黑；lead 选定中灰 `#6b7280`。`MODEL_COLOR_OVERRIDES` 中 kimi 由 `{color:'#000000',border:true}` 改为 `{color:'#6b7280',border:false}`，qwen4 紫 `#a855f7` 与普通模型色板映射均不变；颜色覆盖条款同步（`usage-spending-chart.md` §5.3、`usage-heatmap.md` §4、README/DETAIL）为「kimi 中灰、不再需要黑色专用边框」。

- 黑色专用 `-swatch-ink` 类与 CSS 规则**保留**，仅供未来 `border:true` 的深色品牌覆盖使用（当前无覆盖项触发）；测试改为断言 kimi 色块不再带 ink、所有色块均无 ink，同时保留 ink CSS 规则存在性断言。
- 测试证据：`node --check src/core.js`/`src/client.js` 均 **0**；`scripts/build.mjs` 退出码 **0**，`client.js` **394,401 字节**，SHA-256 **`9CA2912E20AFB404F58811DE36921A2DBE4EC5E401F54207D02E62AAC375CABC`**（连续两次一致，LF 无 BOM）；`scripts/test.mjs` 退出码 **0**（全部 dashboard/图表/偏好/热力图断言通过，含源码组合与产物逐字节一致）。
- 未验证：页面视觉由用户刷新页面验收 kimi 新中灰在明暗主题下的观感；覆盖色仍为字面 hex、普通模型仍为 `var(--qwh-spending-model-N)` 且两图同色。
- 变更文件：`.dsh-created-plugins/9159115b-fb67-434d-b0b2-24e3a9731747/src/core.js`、`src/client.js`、`client.js`（重建）、`scripts/test.mjs`、`docs/acceptance.md`，以及 `docs/contracts/usage-spending-chart.md`、`docs/contracts/usage-heatmap.md`、`README.md`、插件 `README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md` 的颜色描述同步。

## 27. 可分发的插件包、安装脚本与安装文档（2026-11-29）

目标：让 clone 仓库的陌生人能把自己的 keypool 网关和 DSH 插件装起来，同时不破坏本机开发插件的 `@dsh-local/view-<uuid>` 链接。

### 27.1 DSH 安装契约证据（只读，基于本机 DSH 0.2.2-rc.5）

- profile 结构：`<profile>/package.json` 的 `dsh.profile.bundles` 是**有序的包名数组**，`<profile>/cordis.patch.yml` 是 profile 自己的补丁层；bundle 必须在自己的 `package.json` 声明 `dsh.bundle.patch`，DSH 按 bundles 顺序应用补丁（`@deepseek-ai/dsh-app-boot/lib/index.js:1311-1326`、`:1800-1826`、`:1839-1841`）。
- 包名解析：每个 bundle 名先按 dsh 安装目录解析，再按 `<profile>/package.json` 解析；由 pnpm 安装进 `<profile>/node_modules` 的条目优先（`dsh-app-boot/lib/index.js:1322-1326`、`:1779-1785`）。因此 `dependencies` 必须声明该包，且 `<profile>/node_modules/keypool-dashboard` 必须能解析到包目录。
- 本地目录依赖：DSH 自己的安装器对本地目录写 `link:<绝对目录>`（`dsh-plugin-manager/lib/index.js:1093`），同时把 `file:`/`link:` 都识别为本地路径规格（`:245`）；安装通过 pnpm `add` 在 profile 内执行（`:507`、`:2897`）。本任务按要求写 `file:./plugins/keypool-dashboard`，安装脚本同时建立 junction；临时 profile 实测 pnpm 11.22 对 `file:` 目录也会建立 Junction，二者等价。
- 包与 client 入口：`dsh.client` 声明必须是对象且 `platform` 是字符串，`inject`/`external`/`immediately` 有类型约束（`dsh-client-modules/lib/index.js:78-95`）；声明 `dsh.client` 却没有导出 `./client` 会报错（`:789-792`）。client 模块图的 row id 就是包名（`:957`、`:150-153`），因此分发包改名为 `keypool-dashboard` 时，生成产物的 `__ModuleLoader__.load({id})` 必须同步改名，否则 `materialize` 找不到 factory。
- 显示资源：`locale/*.json` 的 `meta.title/description`、可选的 `meta.detail`、`./icon` 导出用于 Plugin Manager 展示（`references/host-plugin.md:31-52`）；替换已安装包需要重启 DSH 才加载新模块代（`:75`）。
- 本机真实 profile 现状（只读）：`package.json` 的 bundles 为包名数组、依赖使用 `link:` 指向开发目录；`cordis.patch.yml` 末尾已有 `keypool-gateway-lifecycle` insert 行。

### 27.2 分发包

新增 `plugin-package/keypool-dashboard/`（13 个文件）：`package.json`、`client.js`、`index.js`、`cordis.patch.yml`、`icon.svg`、`locale/en.json`、`locale/zh.json`、`README.md`、`docs/DETAIL.md`、`docs/DETAIL.zh.md`、`src/client.js`、`src/core.js`、`LICENSE`。

- `package.json`：`name: keypool-dashboard`、`version: 1.0.0`、`license: MIT`、`engines.node >= 20`；`dsh.bundle`/`dsh.client` 与开发源逐字段一致；`exports` 含 `./client`、`./locale/*.json`、`./icon`、`./package.json`；无任何依赖或本机绝对路径。
- 名称变换：开发包保留 `@dsh-local/view-…`；分发副本在 `src/client.js`（loader id、`PANEL_ID`）、`src/core.js`（`PACKAGE_NAME`/存储 key）、`cordis.patch.yml`（row id/name）和 `package.json` 中确定性地替换为 `keypool-dashboard`；其余文件逐字节复制。
- `scripts/sync-plugin-package.mjs`：从开发目录生成分发副本。默认模式重建并逐文件回读校验；`--check` 只读比较现有分发目录与重新计算的期望内容，缺文件/陈旧/多余文件均退出 1（防漂移）。脚本还先验证开发 `client.js` 与 `src` 组合结果一致（开发产物不陈旧）。
- 生成 SHA-256（`--check` 输出）：`client.js` `27F5BCBE4F268FA5491470AC1C36DB495E7B33D4B5975CC87DB725E104821759`（394,296 bytes）、`package.json` `E860B425A40FDFDCABFFC9F3531E4BA46154387B334EAD7FA4469206D04F18B6`、`cordis.patch.yml` `DF432688B47B3A6C45239C420BA1594C8EF290E497C3CB118E904481CE0AF7A2`、`src/core.js` `C5E964FF8B27E2E8DBC1FE4D12ED0EA350886901EFBBF3F072DAEEE595E0A635`。
- 分发目录扫描：本机用户标识、仓库所在盘符路径、系统用户目录前缀、开发包名与开发目录名均 0 命中；无 `keys.json`/`usage.jsonl`/`keypool.log`/`view-preferences.json`。

### 27.3 安装脚本与测试

`scripts/install-plugin.ps1`（PS 5.1 兼容，`#Requires -Version 5.1`）：`-ProfilePath`（默认 desktop）、`-PluginSource`（默认仓库分发目录）、`-GatewayDir`、`-DryRun`、`-Force`。

- 先校验 profile 与分发包，再打印计划；`-DryRun` 只打印计划，不创建备份/目录/junction/文件。
- 正式安装：备份 `package.json` 与 `cordis.patch.yml` 为 `<文件名>.<yyyyMMddHHmmss>.bak`；复制分发目录到 `<profile>\plugins\keypool-dashboard`；追加依赖 `file:./plugins/keypool-dashboard` 与 bundle 名（均幂等）；建立 `node_modules\keypool-dashboard` junction；`-GatewayDir` 时复制生命周期脚本到 `<profile>\plugins\keypool-gateway-lifecycle.mjs` 并把 `defaultProjectRoot()` 固定为 `-GatewayDir`，再向 `cordis.patch.yml` 追加幂等 insert 行。
- 失败自动回滚：用备份还原两个 profile 文件，删除本次新建的插件目录/junction/生命周期文件；不触碰其他 bundle、依赖或 patch 行。
- 测试 `scripts/test-install-plugin.ps1`（真实 `powershell.exe -File` 嵌套调用，临时假 profile）：**47 条断言通过**，覆盖首次安装写入正确、二次运行幂等（bundle/依赖/生命周期行不重复）、备份字节等于原文件、DryRun 零写入（含默认 `-PluginSource` 解析）、`-Force` 覆盖漂移目录、回滚（node_modules 被文件占用导致写后失败时恢复 package.json）、其他 bundle/依赖保留、GatewayDir 生命周期行幂等。
- 真实 profile `-DryRun`（只读）：默认打印 4 项计划（复制包、加依赖、追加 bundle、建 junction），带 `-GatewayDir .` 时第 5 项为复制生命周期脚本（真实 profile 已有 `keypool-gateway-lifecycle` 行，故不重复追加）；退出码 0。执行前后 `package.json`/`cordis.patch.yml` SHA-256 不变、`plugins` 目录/junction/`*.bak` 数量不变。

### 27.4 文档与回归

- 新增 `docs/install.md`：前置（Windows/Node≥20/DSH）→ clone → `keys.example.json` 建 `keys.json`（自己的 key、`modelPrices` 参考 `docs/pricing.md`、不要提交）→ 手动 `node server.mjs` 验证 → 安装脚本（含 `-DryRun`、手工步骤）→ 完整重启 DSH → 左侧导航验收 → 排错（网关未起/端口占用/Origin 403/插件不显示/金额为 0/账号被归档）→ 卸载 → 安全提醒。
- 根 `README.md` 增加「安装（DSH 插件）」小节指向 `docs/install.md`，并给出最短命令。
- 回归：`node --check scripts/sync-plugin-package.mjs` = 0；`sync-plugin-package.mjs --check` = 0；分发 `client.js`/`src/core.js` 语法检查 = 0；开发插件 `build.mjs` 重建后 `client.js` 仍为 **394,401 bytes / 9CA2912E…**，`scripts/test.mjs` 退出 0；`node --test scripts/test-gateway-lifecycle.mjs` 24 pass（未改生命周期源，仅安装时复制并固定 root）；`test-install-plugin.ps1` 47 pass。网关零改动，未运行 `node --test test.mjs`。

### 27.5 未验证

- 未在真实 DSH 窗口中安装并加载分发包：本机真实 profile 按要求只跑了 `-DryRun`；客户端 loader id 改名依据安装版 DSH 源码（graph row id = 包名）与 `node --check`/vm 编译校验，未做实际 DSH 启动加载。
- 未在第二台干净机器上从 clone 到 DSH 左侧入口完整演练；未验证 `file:` 依赖由 DSH 自身 pnpm 流程重装后的行为（脚本用 junction 完成等价解析）。
- 未验证 DSH Plugins 面板「添加本地目录」路径下的显示名称/图标/详情页；文档已注明该入口存在。
- 生命周期脚本仅验证复制后 `node --check` 与 root 固定文本；未在真实 DSH 退出/启动周期中观测网关启停。

### 27.6 变更文件

- 新增：`plugin-package/keypool-dashboard/**`、`scripts/sync-plugin-package.mjs`、`scripts/install-plugin.ps1`、`scripts/test-install-plugin.ps1`、`docs/install.md`
- 修改：`README.md`、`docs/acceptance.md`（本节）
- 回滚点：`3993fd8`（安装交付前的最后一次提交）