# 千问号池：AI Agent 安装与配置手册

本手册写给**没有上下文的 AI agent**：按顺序执行命令、逐条核对「验收判据」即可完成安装。人类也可以照做。

- 工作目录：解压后的 `keypool-1.0.0/` 目录；下文所有相对路径都相对它。
- 目标：本机网关 `http://127.0.0.1:8788` 可用，DSH 左侧出现「千问号池」面板。
- 任何时候都不要把真实 API key 发到聊天、写进提交或截图；只写进本机 `keys.json`。

## 1. 前置检查

```powershell
# Windows 10/11 x64
[System.Environment]::OSVersion.VersionString

# Node.js >= 20
node -v

# PowerShell 5.1 可用
$PSVersionTable.PSVersion

# DSH 桌面版 profile 存在（默认 desktop）
Test-Path (Join-Path $env:USERPROFILE '.dsh\profiles\desktop\package.json')
```

验收判据：

- `node -v` 输出 `v20` 或更高；更低版本先升级 Node（本网关无第三方依赖，但仍要求 >= 20）。
- `Test-Path` 返回 `True`；如果 DSH 用的是别的 profile，先列出：
  ```powershell
  Get-ChildItem (Join-Path $env:USERPROFILE '.dsh\profiles') -Directory | Select-Object Name
  ```
  后续 `-ProfilePath` 用实际 profile 目录。
- 失败排查：DSH 没装/没启动过 → 先安装并启动一次 DSH；Node 不在 PATH → 重新安装 Node 并重开终端。

## 2. 获取千问平台 API Key

1. 打开千问 AI 平台官网/控制台（**以平台实际页面为准**；页面可能改版，本手册不写死 URL 与按钮名）。
2. 注册/登录账号。
3. 在控制台里按「API Key」「密钥管理」「密钥」等关键字找到密钥页面，创建一个新密钥。
4. 复制生成的 key。通常形如 `sk-` 开头的一长串字符；**以平台实际显示为准**。

验收判据：

- 拿到的是非空字符串；通常以 `sk-` 开头且长度明显长于普通密码（具体长度以平台为准）。
- key 只在下一步写入本机 `keys.json`；**不要**粘贴到聊天、Issue、README、截图或 git 提交里。
- 失败排查：找不到入口 → 用平台站内搜索/帮助中心搜「API Key」；平台要求实名/开通模型 → 按平台提示完成；没有创建权限 → 换有权限的账号。

## 3. 放置文件与配置 `keys.json`

**发行包内的 `keys.json` 已预填 1 个账号，解压即可直接使用。** 这是分享者的 key，会消耗分享者的额度；介意的话按下面换成自己的 key。（如果你是从源码仓库而不是发行包运行，仓库里没有预填 `keys.json`，请复制 `keys.example.json` 后再填 key。）

换自己的 key（可选）：

```powershell
# 只输出账号数、key 长度、是否 sk- 前缀；不输出 key 本身
$j = [System.IO.File]::ReadAllText((Resolve-Path .\keys.json)) | ConvertFrom-Json
"keys=$($j.keys.Count) keyLen=$($j.keys[0].key.Length) hasPrefix=$($j.keys[0].key.StartsWith('sk-'))"
```

用编辑器打开 `keys.json`，把 `keys[0].key` 替换成第 2 步拿到的真实 key；`name` 可以任意（例如 `我的号`），`id` 保持小写英文 slug。`modelPrices` 已预填 16 条基线，无需再动。

如果你想从模板完全重建 `keys.json`（会丢掉预填账号），再执行：

```powershell
Copy-Item .\keys.example.json .\keys.json
```

字段含义（来自 `keys.example.json` 与 README）：

- `upstream`：千问平台 OpenAI 兼容接口的 origin；没有特殊要求不要改。
- `port`：网关监听端口，默认 `8788`，只监听 `127.0.0.1`。
- `healthCheckIntervalMs`：健康检查间隔；`0` 表示关闭（默认 600000）。
- `maxAttempts`：单次请求最多换号尝试次数。
- `requestBodyLimitBytes` / `connectTimeoutMs` / `responseHeaderTimeoutMs` / `idleTimeoutMs`：请求体上限与各类超时。
- `cooldownBaseMs` / `cooldownMaxMs`：失败冷却的起始/上限。
- `modelPrices`：本地估算价格，单位「人民币元 / 一百万 tokens」；`model` 必须与上游返回的模型名（含别名）一致。
- `keys[]`：`id`、`name`、`key`、`enabled`、`archived`、`archiveReason`、`archivedAt`。

可直接粘贴的完整 `keys.json` 模板（把 `<your-api-key>` 换成你自己的 key）：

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
    { "model": "qwen4-max", "inputCnyPerMillion": 10, "outputCnyPerMillion": 30, "cachedInputCnyPerMillion": 0.5 },
    { "model": "qwen3.8-max", "inputCnyPerMillion": 12, "outputCnyPerMillion": 36, "cachedInputCnyPerMillion": 1.5 },
    { "model": "qwen3.8-flash", "inputCnyPerMillion": 0.8, "outputCnyPerMillion": 2.7, "cachedInputCnyPerMillion": 0.1 },
    { "model": "qwen3.8-2.4t-a95b", "inputCnyPerMillion": 12, "outputCnyPerMillion": 36, "cachedInputCnyPerMillion": 1.5 },
    {
      "model": "qwen3.7-plus",
      "inputCnyPerMillion": 4.8,
      "outputCnyPerMillion": 19.2,
      "cachedInputCnyPerMillion": 0.96,
      "tiers": [
        { "maxPromptTokens": 256000, "inputCnyPerMillion": 1.6, "outputCnyPerMillion": 6.4, "cachedInputCnyPerMillion": 0.32 }
      ]
    },
    { "model": "qwen3.7-max", "inputCnyPerMillion": 12, "outputCnyPerMillion": 36, "cachedInputCnyPerMillion": 2.4 },
    {
      "model": "qwen3.7-flash",
      "inputCnyPerMillion": 1.2,
      "outputCnyPerMillion": 4.8,
      "cachedInputCnyPerMillion": 0.24,
      "tiers": [
        { "maxPromptTokens": 32000, "inputCnyPerMillion": 0.2, "outputCnyPerMillion": 0.8, "cachedInputCnyPerMillion": 0.04 },
        { "maxPromptTokens": 256000, "inputCnyPerMillion": 0.6, "outputCnyPerMillion": 2.4, "cachedInputCnyPerMillion": 0.12 }
      ]
    },
    { "model": "ZHIPU/GLM-5.3-FlashX", "inputCnyPerMillion": 2, "outputCnyPerMillion": 7, "cachedInputCnyPerMillion": 0.57 },
    { "model": "ZHIPU/GLM-5.3-Flash", "inputCnyPerMillion": 0.8, "outputCnyPerMillion": 2.8, "cachedInputCnyPerMillion": 0.23 },
    { "model": "ZHIPU/GLM-5.3", "inputCnyPerMillion": 8, "outputCnyPerMillion": 28, "cachedInputCnyPerMillion": 2 },
    {
      "model": "deepseek-v4.1-flash",
      "inputCnyPerMillion": 2,
      "outputCnyPerMillion": 8,
      "cachedInputCnyPerMillion": 0.04,
      "offPeak": { "startHour": 22, "endHour": 8, "timeZone": "Asia/Shanghai", "inputCnyPerMillion": 1, "outputCnyPerMillion": 4, "cachedInputCnyPerMillion": 0.02 }
    },
    {
      "model": "deepseek-v4.1-flash-1017",
      "inputCnyPerMillion": 2,
      "outputCnyPerMillion": 8,
      "cachedInputCnyPerMillion": 0.04,
      "offPeak": { "startHour": 22, "endHour": 8, "timeZone": "Asia/Shanghai", "inputCnyPerMillion": 1, "outputCnyPerMillion": 4, "cachedInputCnyPerMillion": 0.02 }
    },
    {
      "model": "deepseek-v4-pro-0813",
      "inputCnyPerMillion": 9,
      "outputCnyPerMillion": 27,
      "cachedInputCnyPerMillion": 0.9,
      "offPeak": { "startHour": 22, "endHour": 8, "timeZone": "Asia/Shanghai", "inputCnyPerMillion": 4.5, "outputCnyPerMillion": 13.5, "cachedInputCnyPerMillion": 0.45 }
    },
    { "model": "kimi/kimi-k3.1-pro-highspeed", "inputCnyPerMillion": 26, "outputCnyPerMillion": 136, "cachedInputCnyPerMillion": 1.3 },
    { "model": "kimi/kimi-k3.1-pro", "inputCnyPerMillion": 13, "outputCnyPerMillion": 68, "cachedInputCnyPerMillion": 1.3 },
    { "model": "kimi-k3.1-pro", "inputCnyPerMillion": 13, "outputCnyPerMillion": 68, "cachedInputCnyPerMillion": 1.3 }
  ],
  "keys": [
    {
      "id": "account-a",
      "name": "我的账号",
      "key": "<your-api-key>",
      "enabled": true,
      "archived": false,
      "archiveReason": null,
      "archivedAt": null
    }
  ]
}
```

说明：

- `tiers` 与 `offPeak` 不能同时出现在同一个模型条目里（启动期配置错误）。
- 上游实际返回的模型名如果不在上表（例如别名/新模型），金额会显示未计价；把实际模型名加进 `modelPrices` 再重启网关。
- `keys.json` 是**本机密钥文件**；本包预填的 key 由分享者提供，仅供本次使用，不要再次转发，也不要提交到任何仓库。模板里的 `<your-api-key>` 不是真实 key。

验收判据：

```powershell
node -e "const c=require('./keys.json'); if(!Array.isArray(c.keys)||c.keys.length===0) process.exit(1); if(!c.keys[0].key || c.keys[0].key==='<your-api-key>') process.exit(2); console.log('keys ok', c.keys.length, 'modelPrices', c.modelPrices.length)"
```

期望输出 `keys ok 1 modelPrices 16`（数量按你实际配置）。退出码 0。失败排查：JSON 逗号/引号错误；`key` 仍是占位符；`modelPrices` 不是数组。

## 4. 先手动验证网关

在仓库目录前台启动（会阻塞当前终端）：

```powershell
node server.mjs
```

期望输出包含：

```
[keypool] listening: http://127.0.0.1:8788
```

另开一个终端验证：

```powershell
$r = Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8788/admin/status
$r.StatusCode
$r.Content | ConvertFrom-Json | Select-Object version, uptimeSec
```

验收判据：

- 状态码 `200`，返回 JSON 含 `keys` 数组与 `version`/`uptimeSec`。
- 回到网关终端按 `Ctrl+C` 停止（或关闭该终端）。确认停止后再进行下一步，避免和 DSH 生命周期插件抢 8788。

失败排查：

- `EADDRINUSE`：8788 被占用，见第 8 节。
- `fatal: ... keys.json`：`keys.json` 路径/JSON/字段错误；确认在 `server.mjs` 同目录运行，或用 `KEYPOOL_CONFIG` 指向配置文件。
- 连不上：确认网关终端没有报错退出；确认没有代理/VPN 改写 localhost。

## 5. 安装 DSH 插件

先 DryRun 看计划（不写文件）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -DryRun
```

确认计划包含：复制 `plugin-package\keypool-dashboard`、追加依赖与 bundle、建立 `node_modules` 链接。然后正式安装：

```powershell
# 推荐：让 DSH 随应用启停网关
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -GatewayDir .

# 或者：你准备自己手动运行 node server.mjs（不要与 -GatewayDir 同时用）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1
```

验收判据：

- 退出码 0，输出 `install completed successfully`（重复运行时输出 `already installed`）。
- profile 的 `package.json` 中 `dependencies.keypool-dashboard` 为 `file:./plugins/keypool-dashboard`，`dsh.profile.bundles` 含 `keypool-dashboard`。
- `<profile>\plugins\keypool-dashboard\client.js` 与 `<profile>\node_modules\keypool-dashboard\client.js` 都存在。
- 提供 `-GatewayDir .` 时，`cordis.patch.yml` 末尾有且仅有一条 `keypool-gateway-lifecycle` insert。

失败排查：`-Force` 用于覆盖内容不一致的旧目录；脚本失败会自动回滚，检查 profile 下的 `*.bak`；详见 `docs/install.md`。

## 6. 把 DSH 的模型接到本地号池

网关只是本机代理；DSH 还需要一个 provider 指向它，模型下拉里才会出现新条目，对话也才会经过网关。

### 6.1 用 DSH 的 Models 设置页（推荐）

1. 打开 DSH **Settings / 设置 → Models / 模型**，点 **Add model provider / 添加模型提供商**。
2. 选择 **Custom model API / 自定义模型 API**（不要从“第三方提供商”目录里找；这里要新建一个仓库外的 OpenAI 兼容路由）。
3. 按下面填写：
   - **Provider ID**：`keypool`
   - **Base URL / 端点**：`http://127.0.0.1:8788/compatible-mode/v1`
   - **Protocol / 协议**：`OpenAI Chat Completions`（存储值为 `openai-completions`）
   - **Model ID**：`qwen4-max`（必须与 `keys.json` 的 `modelPrices` 以及上游支持的模型名一致；也可以填你配置的其他模型，如 `qwen3.8-flash`）
   - **Display name**：`Qwen4 Max`（任意）
   - **Context window / Max output tokens**：按模型填，例如 `1000000` / `131072`
   - **Input types**：按模型勾选 Text/Image（不确定就只勾 Text）
   - **API key**：填任意非空占位，例如 `local-placeholder`。**这里不是你的千问 key**；真实 key 只在 `keys.json`，网关会用号池里的 key 覆盖 `Authorization`。
4. 保存/Apply。DSH 会把这个 provider 写入当前 profile 的 `cordis.patch.yml`（由 DSH 管理，不要手工去改这一段）。
5. 在模型下拉里选择 `keypool` → `qwen4-max`，发一条普通对话；回到「千问号池」看今日 tokens/请求数是否增长。

> 设置保存后下一次请求即生效，不需要为模型接入单独重启 DSH；如果下拉没刷新，重开设置页或重启 DSH。

### 6.2 手改 profile patch（备选，仅适合已有 `llm-pi-ai` 行的 profile）

文件：`%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`。**先备份**，只改 `providers` 字典，不要覆盖整个文件。

找到 `id: llm-pi-ai` 的条目（`name: '@deepseek-ai/dsh-llm-pi-ai'`），在它的 `config.providers:` 下追加一个与现有 provider 同级的 `keypool:` 条目，保留原有条目不动：

```yaml
      keypool:
        displayName: 本地号池
        apiKeyEnv: KEYPOOL_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:8788/compatible-mode/v1
        compat:
          supportsDeveloperRole: false
        models:
          - id: qwen4-max
            name: Qwen4 Max
            contextWindow: 1000000
            maxTokens: 131072
            input: [text, image]
```

说明：

- `api`、`baseURL`、非空 `models` 是仓库外路由的必需项；`models[].id` 必须与 `keys.json` 的 `modelPrices`/上游模型名一致。
- `apiKeyEnv: KEYPOOL_API_KEY` 是凭据引用，不是密钥值。保存后重启 DSH，在 Models 页面给 `keypool` 填一个非空占位（如 `local-placeholder`）即可；也可以设置同名环境变量，但不要填真实千问 key。
- 若 profile 里**没有** `llm-pi-ai` 行：优先用 6.1 让 DSH 自己创建正确的配置；手写一条新的同包 row 是否被当前 DSH 版本接受尚未验证，不要照抄猜测。
- 手改后需要**完整重启 DSH** 才会重新读取 patch；改坏了就恢复备份。

### 6.3 回退

- 6.1：在 Models 页面删除 `keypool` provider。
- 6.2：从 `cordis.patch.yml` 删除 `keypool:` 块，或恢复备份；重启 DSH。
- 回退只影响 DSH 的模型入口，不会删除网关的 `keys.json`/台账。

## 7. 完整重启 DSH 并验收

**完全退出 DSH**（托盘菜单「退出应用」，不是点 X 隐藏），再启动。

验收清单：

1. 左侧导航出现「千问号池」/ “Keypool Dashboard”，打开不报错。
2. 页面账号列表里有你配置的账号；状态显示可用（不是冷却/禁用/余额用尽）。
3. 右键账号 → 「校准余额」，填平台当前真实余额并保存；页面余额随之更新。
4. 发一条 DSH 对话（模型选第 6 步创建的 `keypool` 条目），回到「千问号池」看今日 tokens/请求数是否增长。
5. 若使用 `-GatewayDir .`：确认 DSH 启动后网关自动就绪；完全退出 DSH 后网关停止（任务管理器或 `Get-NetTCPConnection -LocalPort 8788` 可查）。

失败排查：

- 没有左侧入口：确认 DSH 是**完整重启**；检查 profile 的 bundle/依赖/junction；见第 8 节。
- 有面板但账号为空：`keys.json` 的 `keys` 为空或全部禁用/归档；检查后重启网关。
- 有账号但请求不经过网关：DSH 模型配置的 baseURL 仍指向别处；改成上面的本地地址。

## 8. 常见问题

**端口 8788 被占用**

```powershell
Get-NetTCPConnection -LocalPort 8788 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess
```

停掉占用进程，或把 `keys.json` 的 `port` 改成其他端口；若使用 `-GatewayDir`，还要给生命周期行加 `config: { port: 新端口 }`（生命周期插件不会读 `keys.json`）。改完重启网关/DSH。

**HTTP 403 / Origin 错误**

网关只信任回环 Origin 与 DSH 桌面 Origin（`dsh-app://app`）；管理写接口只接受 DSH 桌面 Origin 的窄例外。请从 DSH 面板内操作，不要从其他网页/iframe 直接调管理接口；不要把网关暴露到局域网。

**金额全为 0 / 显示未计价**

- `modelPrices` 为空、价格缺失，或上游实际返回的模型名不在 `modelPrices` 中（含别名）。
- 按 `docs/pricing.md` 补价格，重启网关；旧历史会按新价重估，之后在插件里重新校准余额。

**账号被自动禁用（鉴权失败 3 次）**

连续 3 次上游 401 会把账号运行时禁用（不是删除）。在「已归档」视图找到该账号，右键启用/换 key；或直接改 `keys.json` 后重启。余额用尽（402）会归档为「余额用尽」，充值后在已归档视图恢复。

**插件不显示**

```powershell
$profile = Join-Path $env:USERPROFILE '.dsh\profiles\desktop'
(Get-Content (Join-Path $profile 'package.json') -Raw | ConvertFrom-Json).dsh.profile.bundles
Test-Path (Join-Path $profile 'node_modules\keypool-dashboard\client.js')
Test-Path (Join-Path $profile 'plugins\keypool-dashboard\client.js')
```

三条都应正常；若 bundle 缺失或路径不存在，重跑安装脚本（必要时 `-Force`）并完整重启 DSH。

**如何卸载**

1. 完整退出 DSH。
2. 从 profile 的 `package.json` 删除 `dependencies.keypool-dashboard` 与 `dsh.profile.bundles` 中的 `keypool-dashboard`。
3. 删除 `<profile>\plugins\keypool-dashboard` 和 `<profile>\node_modules\keypool-dashboard` junction（`cmd /c rmdir "<路径>"`）。
4. 若装过生命周期插件：删除 `<profile>\plugins\keypool-gateway-lifecycle.mjs`，并从 `cordis.patch.yml` 删除 `keypool-gateway-lifecycle` 那条 insert。
5. 重启 DSH。

`keys.json`、`usage.jsonl`、`keypool.log` 不会被卸载脚本删除；需要时自行清理。

## 9. 安全与边界

- 网关只监听 `127.0.0.1`，单实例；不要做端口转发、反向代理或公网暴露。
- `keys.json`、`usage.jsonl`、`keypool.log` 都是本机文件；本包预填的 key 由分享者提供，仅供本次使用，**不要再次转发、不要提交到任何仓库，也不要截图分享**。
- 本手册/安装包里的 `<your-api-key>` 只是占位符，不是真实 key；不要把它当真 key 使用。
- 页面金额是根据本地价格表估算的，不是上游账单/真实余额；校准值只保存在本机浏览器 `localStorage` 中（不上传云端），网关不保存这个数值。
- 共享电脑：给 Windows 账户设密码，限制 profile 目录权限；key 在 `keys.json` 中是明文。

## 10. Agent 验收清单

逐条勾选；任一失败先按对应章节排查，不要跳过：

- [ ] `node -v` 为 v20 或更高。
- [ ] DSH profile 的 `package.json` 存在（默认 desktop）。
- [ ] `keys.json` 存在、JSON 可解析，`keys` 非空且 `key` 已替换为真实 key（不是 `<your-api-key>`）。
- [ ] `modelPrices` 为数组且至少包含实际会用的模型（推荐 16 条基线，数量按需）。
- [ ] `node server.mjs` 启动后输出包含 `listening: http://127.0.0.1:8788`。
- [ ] `GET http://127.0.0.1:8788/admin/status` 返回 200 且含 `keys` 数组。
- [ ] 手动验证后网关已停止（若准备用 `-GatewayDir`）。
- [ ] `install-plugin.ps1 -DryRun` 退出码 0 且计划合理。
- [ ] 正式安装退出码 0，profile 的 `dependencies` 与 `dsh.profile.bundles` 含 `keypool-dashboard`。
- [ ] `<profile>\plugins\keypool-dashboard\client.js` 与 `<profile>\node_modules\keypool-dashboard\client.js` 存在。
- [ ] 使用 `-GatewayDir` 时 `cordis.patch.yml` 中 `keypool-gateway-lifecycle` 恰好一条。
- [ ] DSH 已完整重启，左侧导航出现「千问号池」。
- [ ] 面板账号列表包含已配置账号，状态可用。
- [ ] 已用「校准余额」填入平台真实余额并保存。
- [ ] 已按第 6 步创建 `keypool` provider（Base URL 指向 `http://127.0.0.1:8788/compatible-mode/v1`），模型下拉能选到 `qwen4-max`。
- [ ] 发送一条 DSH 对话后今日 tokens/请求数增长。
- [ ] 包内 `keys.json` 已预填 1 个账号（或已替换为自己的 key），且没有再次转发或提交 `keys.json`。