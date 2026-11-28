# 安装千问号池插件（DSH 桌面版）

本文面向第一次使用的人：从发行包解压到 DSH 左侧出现「千问号池」；从源码仓库 clone 只是可选路径。所有命令都在解压/仓库根目录执行（Windows PowerShell 5.1 或 PowerShell 7）。

> 只想最快跑起来：完成第 1–3 步后，执行
> `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -GatewayDir .`
> 然后完整重启 DSH。下面每一步都解释了原因和验收方式。

## 前置条件

- Windows 10/11 x64。
- **Node.js >= 20**：`node --version` 应输出 `v20` 或更高。
- **DeepSeek Harness 桌面版**（DSH）已安装，并且至少启动过一次（会生成 `%USERPROFILE%\.dsh\profiles\desktop`）。
- Git 仅在从源码仓库 clone 时需要；直接使用发行包 zip 的用户不需要 Git。

不需要 `npm install`：网关和插件都没有第三方运行时依赖。

## 1. 获取代码

使用发行包（推荐）：

```powershell
Expand-Archive .\keypool-1.0.0.zip -DestinationPath .
cd .\keypool-1.0.0
```

从源码仓库获取（可选，适合开发者）：

```powershell
git clone https://github.com/ww2186874-cyber/qianwen-keypool.git
cd qianwen-keypool
```

## 2. 创建 `keys.json`

发行包内已经带了一份预填 1 个账号的 `keys.json`，解压后可直接用；若要换成自己的 key，直接编辑 `keys[0].key` 即可，不必复制模板。从源码仓库获取时，先复制模板：

```powershell
Copy-Item keys.example.json keys.json
```

用编辑器打开 `keys.json`：

- `keys`：填入**你自己的**千问上游 key。`key` 字段是密钥；`id`/`name` 可以自定义；`enabled` 控制是否参与路由；初始 `archived` 应为 `false`。
- `upstream`：默认平台地址，通常不用改。
- `port`：网关监听端口，默认 `8788`。只监听 `127.0.0.1`，不要改成对外地址。
- `modelPrices`：**发行包已预填 16 条基线**；`keys.example.json` 模板默认是空数组，从源码仓库复制模板时需按 `docs/pricing.md` 自行填写价格。空/缺价的模型金额会显示未计价（页面可能显示 0 或「—」）；上游实际返回的别名也要加进 `modelPrices`。
- `keys.json` 是本机文件；**本包预填的 key 由分享者提供，仅供本次使用，不要再次转发，也不要提交到任何仓库**。

改完 `keys.json` 后需要重启网关才生效。

## 3. 先手动启动网关并验证

```powershell
node server.mjs
```

看到类似输出即成功：

```
[keypool] listening: http://127.0.0.1:8788
```

另开一个终端验证只读接口：

```powershell
Invoke-RestMethod http://127.0.0.1:8788/admin/status | ConvertTo-Json -Depth 3
```

应返回带 `keys` 数组、`version`/`uptimeSec` 的 JSON。确认无误后按 `Ctrl+C` 停掉手动网关（下一步若使用 `-GatewayDir`，由 DSH 负责启停；两者同时跑会端口冲突）。

## 4. 安装 DSH 插件

先 dry-run 看计划（不会写任何文件）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -DryRun
```

确认无误后正式安装：

```powershell
# 推荐：让 DSH 随应用启停网关（需要本机有 node）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -GatewayDir .

# 或者：你打算自己手动运行 node server.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1
```

参数说明：

| 参数 | 默认值 | 作用 |
|---|---|---|
| `-ProfilePath` | `%USERPROFILE%\.dsh\profiles\desktop` | DSH profile 目录；非 desktop profile 时传入实际路径 |
| `-PluginSource` | 仓库 `plugin-package\keypool-dashboard` | 可分发包目录 |
| `-GatewayDir` | 空 | 提供仓库根目录时，安装网关生命周期宿主插件，让 DSH 启动时自动拉起网关、退出时停止 |
| `-DryRun` | 关 | 只打印将做的改动，不写文件 |
| `-Force` | 关 | 已存在 `plugins\keypool-dashboard` 且内容与分发包不同时，才允许覆盖 |

脚本实际做了什么：

1. 备份 profile 的 `package.json` 和 `cordis.patch.yml` 为 `<文件名>.<yyyyMMddHHmmss>.bak`；
2. 把 `plugin-package\keypool-dashboard` 复制到 `<profile>\plugins\keypool-dashboard`；
3. 在 profile 的 `package.json` 中追加依赖 `"keypool-dashboard": "file:./plugins/keypool-dashboard"`，并把 `keypool-dashboard` 追加进 `dsh.profile.bundles`（两者都幂等，不会重复）；
4. 在 `<profile>\node_modules\keypool-dashboard` 建立指向 `plugins\keypool-dashboard` 的目录 junction，让 DSH 的 Node 解析能按包名找到它；
5. 提供 `-GatewayDir` 时，把 `scripts\dsh-gateway-lifecycle.mjs` 复制到 `<profile>\plugins\keypool-gateway-lifecycle.mjs`（把项目根固定为 `-GatewayDir`），并在 `cordis.patch.yml` 末尾追加一条幂等的 `keypool-gateway-lifecycle` insert 行；
6. 任一步失败会自动用备份还原 `package.json`/`cordis.patch.yml`，并删除本次新建的插件目录、junction 和生命周期文件。

脚本可以重复运行：第二次会提示 `already installed`，不会重复追加 bundle、依赖或生命周期行。

### 4.1 手工安装（不想运行脚本时）

DSH 也支持在 **Plugins / 插件** 面板里添加本地插件目录；如果使用该入口，请直接选择 `plugin-package\keypool-dashboard`，让 DSH 自己完成依赖与 bundle 登记。下面是不使用面板时的等价手工步骤：

1. 复制包：把 `plugin-package\keypool-dashboard` 复制到 `<profile>\plugins\keypool-dashboard`。
2. 编辑 `<profile>\package.json`：
   - `dependencies` 增加 `"keypool-dashboard": "file:./plugins/keypool-dashboard"`；
   - `dsh.profile.bundles` 数组末尾追加 `"keypool-dashboard"`。
3. 让包能被解析（任选其一）：
   - 在 profile 目录运行 `pnpm install`（会按 `file:` 依赖建立链接）；或
   - 手工建立 junction：
     ```powershell
     cmd /c mklink /J "%USERPROFILE%\.dsh\profiles\desktop\node_modules\keypool-dashboard" "%USERPROFILE%\.dsh\profiles\desktop\plugins\keypool-dashboard"
     ```
4. 可选：把 `scripts\dsh-gateway-lifecycle.mjs` 复制到 profile，并在 `cordis.patch.yml` 末尾追加：
   ```yaml
   - insert:
       - id: keypool-gateway-lifecycle
         name: '<profile 中该文件的绝对路径>'
   ```
   注意：生命周期插件默认按「脚本所在目录的上一级」推断网关根目录；直接复制到 profile 后需要把 `defaultProjectRoot()` 返回值改成你的仓库根，或改用安装脚本（脚本会自动固定该路径）。

手工步骤的错误率更高；能用脚本时优先用脚本。

## 5. 重启 DSH

**完全退出 DSH**（托盘菜单「退出应用」，不是点右上角 X 隐藏），再重新启动。新的 bundle 在 DSH 启动时加载；只刷新页面不够。

## 6. 验收

- 左侧导航出现「千问号池」/ “Keypool Dashboard”。
- 打开后页头显示已连接本机网关；没有账号时显示空队列而不是报错。
- 点「添加账号」或右键账号行，能完成启停/排序/编辑/校准等操作。
- 若使用 `-GatewayDir .`：DSH 启动后网关应自动就绪；完全退出 DSH 后网关停止。

## 7. 排错

**插件不显示 / 左侧没有入口**

- 确认改的是 DSH 实际使用的 profile：默认 `%USERPROFILE%\.dsh\profiles\desktop\package.json`。
- 确认 `dsh.profile.bundles` 里有 `keypool-dashboard`，且 `dependencies` 里有 `file:./plugins/keypool-dashboard`。
- 确认 `<profile>\node_modules\keypool-dashboard\client.js` 存在（junction 是否断掉）。
- 确认 DSH **完全重启**过；只刷新页面不会加载新 bundle。
- 仍然不行时查看 DSH 日志，或重新执行安装脚本的 `-DryRun` 对比计划。

**网关没起来 / 页面一直未连接**

- 手动运行 `node server.mjs`，看是否有 `[keypool] fatal: ...`。
- 使用 `-GatewayDir .` 时，确认 profile 的 `cordis.patch.yml` 里有 `keypool-gateway-lifecycle` 行，且行内 `name` 指向存在的文件。
- 若改了 `keys.json` 的 `port`，生命周期行需要同样配置 `config.port`（例如 `config: { port: 8799 }`），否则它仍按 8788 探活；也可以不使用 `-GatewayDir`，自己手动运行网关。

**端口被占用**

```powershell
Get-NetTCPConnection -LocalPort 8788 -State Listen
```

停掉占用 8788 的其他程序，或修改 `keys.json` 的 `port`（同时更新生命周期行的 `config.port`），然后重启网关/DSH。

**HTTP 403 / Origin 错误**

网关的 dashboard 读取只信任回环 Origin 与 DSH 桌面 Origin（`dsh-app://app`）；管理写接口只接受 DSH 桌面 Origin 的窄例外。请从 DSH 面板内操作；从其他网页、iframe 或非回环地址直接调用会被拒绝。不要把网关暴露到局域网或公网。

**金额为 0 / 显示「—」**

- `modelPrices` 为空或没有覆盖上游实际返回的模型名（包括别名）。按 `docs/pricing.md` 补价格，重启网关后再刷新。
- 校准余额、缓存价、忙闲时价也都会影响估算；页面的金额是本地估算，不是上游账单。

**账号被自动禁用 / 显示「余额用尽」**

上游明确返回 402 时，账号会自动归档为「余额用尽」，不再参与路由。充值/恢复上游余额后，在「已归档」视图右键该账号选择恢复；也可以先在 `keys.json` 中核对账号状态。

**安装脚本报错**

- 脚本失败会自动回滚；profile 目录下保留 `package.json.<时间>.bak` 和 `cordis.patch.yml.<时间>.bak`，可手工对比/还原。
- 提示 `plugins\keypool-dashboard already exists and differs`：确认是旧版本后再加 `-Force`。
- 不要手工删除 `node_modules\keypool-dashboard` 指向的目标目录，否则 junction 会断。

## 8. 卸载

1. 完全退出 DSH。
2. 编辑 `<profile>\package.json`：删除 `dependencies` 里的 `keypool-dashboard`，并从 `dsh.profile.bundles` 删除 `keypool-dashboard`。
3. 删除 `<profile>\plugins\keypool-dashboard`，以及 `node_modules\keypool-dashboard` junction：
   ```powershell
   cmd /c rmdir "%USERPROFILE%\.dsh\profiles\desktop\node_modules\keypool-dashboard"
   ```
4. 若安装过生命周期插件：删除 `<profile>\plugins\keypool-gateway-lifecycle.mjs`，并从 `cordis.patch.yml` 删除 `keypool-gateway-lifecycle` 那条 insert。
5. 重启 DSH。

网关的 `keys.json`、`usage.jsonl`、`keypool.log` 等本地文件不会被安装脚本改动；需要时自行删除。

## 9. 安全提醒

- 网关只绑定 `127.0.0.1`，不要做端口转发或反向代理到公网。
- `keys.json`、`usage.jsonl`、`keypool.log` 都是本地文件；`keys.json` **不要再次转发、不要提交到任何仓库，也不要截图分享**。
- 插件页面显示的是本地估算，不查询上游真实余额；校准值只保存在本机浏览器 `localStorage` 中（不上传云端），网关不保存这个数值。
- 使用共享电脑时，给 Windows 账户设置密码并限制 profile 目录权限；key 在 `keys.json` 中是明文。