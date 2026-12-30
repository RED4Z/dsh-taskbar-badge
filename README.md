# dsh-taskbar-badge

为 **DeepSeek Harness Desktop** 提供 Windows 任务栏数字角标：任务完成时显示绿色未读角标，需要你确认时显示橙色角标。类似桌面 IM 的任务栏未读提醒，不用切回应用也能看到状态。

> 社区第三方插件，不是 DeepSeek 官方项目。已在 **Windows 11 + DSH Desktop 0.4.0-rc.1** 上实际使用并验证。

## 效果

| 会话状态 | 任务栏图标上显示 |
|---|---|
| 正常完成 / 取消，且你还没查看（DSH「完成未读」） | 🟢 绿色圆底 + 白色数字 = 未读完成会话数 |
| 等待工具审批授权、回答提问或审阅计划 | 🟠 橙色圆底 + 白色数字 = 待确认会话数 |
| 两者同时存在 | 优先显示**橙色**；待确认处理完后若仍有未读完成，再显示绿色 |
| 已查看 / 已标为已读 / 待确认已处理 / 无任务 | 角标自动清除 |

- 只统计侧边栏可见的普通会话，不统计子代理、旁路（side）会话和空白会话。
- 打开对应会话、在会话行菜单中「标为已读」，或处理完审批/提问后，角标自动更新或消失。
- 支持多会话聚合（例如 3 个会话待确认显示 `3`，超过 99 显示 `99+`）。

## 环境要求

- Windows 10 / 11（x64）
- DeepSeek Harness Desktop（本项目按 `0.4.0-rc.1` 的插件与会话状态接口编写）
- 无需安装 Node.js、.NET SDK 或管理员权限；Windows 自带的 .NET Framework 4.x 即可运行辅助程序

> DSH 仍在快速迭代。如果升级 DSH 后角标不再工作，多半是上游会话状态接口发生变化，请带上 DSH 版本提 Issue。

## 安装

仓库已包含预编译的 `bin/DshTaskbarBadge.exe` 和全部角标资源，**克隆后即可直接安装**。

1. 克隆本仓库到本地任意目录：`git clone https://github.com/RED4Z/dsh-taskbar-badge.git`
2. 打开 DSH Desktop → **插件（Plugins）** → **添加插件（Add plugin）** → 选择仓库目录 `dsh-taskbar-badge`（`package.json` 所在目录）。
3. 启用后随便切到另一个窗口，让一个任务在你离开期间完成，即可看到任务栏图标出现绿色数字角标；有待确认请求时显示橙色。

也可以直接用 DSH CLI 安装本地目录（将 `<路径>` 换成实际路径）：

```powershell
dsh plugin --profile desktop add "<路径>\dsh-taskbar-badge"
```

### 卸载

在 DSH 的插件页停用或移除此插件即可，角标会立即清除。之后可选删除运行时副本和诊断文件：

```powershell
Remove-Item -Recurse "$env:LOCALAPPDATA\dsh-taskbar-badge" -ErrorAction SilentlyContinue
Remove-Item "$env:TEMP\dsh-taskbar-badge-status.json" -ErrorAction SilentlyContinue
```

## 工作方式

- **客户端半边（`client.js`）**：订阅 DSH 自带的会话状态表 `uiSession.sessionStatus`（侧边栏橙点、绿点、「等待审批」使用的同一份数据），通过 `sessions.list` 过滤出普通可见会话，统计 `pending`（待确认）和 `completed`（未读完成）两个数字，节流后 POST 到本机宿主路由 `/__dsh-taskbar-badge/report`。
- **宿主半边（`index.js`）**：在 DSH 自带的 HTTP 服务器上注册路由，要求已认证的 owner 页面，校验请求体大小和 JSON，再把聚合结果转成 `set orange N` / `set green N` / `clear` 发给辅助进程。
- **Windows 辅助程序（`bin/DshTaskbarBadge.exe`）**：调用 `ITaskbarList3.SetOverlayIcon`，给 DSH 的可见主窗口任务栏按钮叠加图标。窗口优先按可执行文件完整路径匹配，仅在无法读取进程信息时才退化为标题后缀匹配。
- **为什么复制到 LocalAppData**：DSH 工作区中的文件在本机带有低完整性（Low Mandatory Level）标签，从低完整性可执行文件启动的进程调用任务栏 API 会得到 `E_ACCESSDENIED`。因此宿主插件首次需要显示角标时，会把辅助程序和 `icons/` 从包内复制到 `%LOCALAPPDATA%\dsh-taskbar-badge\runtime-<size>-<mtime>\` 再启动（正常中完整性）。旧版本的运行目录会在下次部署时尽量清理。
- 图标在构建时由 `tools/build-icons.ps1` 预渲染为 16/20/24/32/40/48 多分辨率的 ICO（绿色和橙色各 1–99 及 `99+` 共 200 个），运行时无需 GDI+ 绘制。

### 隐私与安全

- 不发起模型请求，不访问网络，不修改会话历史。
- 不监听额外端口，复用 DSH 自身 Web 服务；路由需要已认证的 owner Peer，未认证请求返回 `401`。
- 只向本机辅助进程发送颜色和计数，不发送会话标题、内容或凭据；辅助进程只继承最小必要环境变量。
- 唯一的磁盘写入：把自带辅助程序/图标复制到 `%LOCALAPPDATA%\dsh-taskbar-badge\`，以及计数诊断文件 `%TEMP%\dsh-taskbar-badge-status.json`。

诊断文件可用于排障，记录当前聚合计数、最近一次发给辅助程序的指令、辅助程序返回结果和错误信息，不包含聊天内容：

```json
{
  "state": { "pending": 1, "completed": 0 },
  "command": "set orange 1",
  "helper": { "ok": true, "color": "orange", "count": 1, "windows": 1, "selfIL": "0x2000" },
  "error": null
}
```

## 已知限制

- 仅支持 **Windows 10/11 桌面任务栏**。DSH Web 在普通浏览器中打开时不会影响系统任务栏；Linux/macOS 上宿主路由会返回 `supported: false`，不产生角标。
- 绿色沿用 DSH 自身的「完成未读」语义：窗口可见且聚焦、DSH 认为当前会话已被自动标记为已读时，不会显示绿色。某些覆盖在会话主视图上的设置/辅助面板也可能触发这种自动已读（DSH 会话状态的限制）；橙色待确认不受此影响。
- 未读状态与 DSH 侧边栏一致：宿主重启后历史重置为已读；插件被禁用/卸载时角标立即清除。
- 角标覆盖在 DSH 自己的任务栏按钮上，不会修改应用图标文件，也不影响其他应用。

## 开发

要求：Windows、PowerShell 5.1+、.NET Framework 4.x 自带的 `csc.exe`；运行测试需要 Node.js 20+。

```powershell
# 重新生成 200 个 ICO 并编译 x64 辅助程序
npm run build
# 等价于：
# powershell -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1

# 运行不依赖 DSH 的单元测试（计数归一化、颜色优先级、客户端会话过滤与上报）
npm test
```

项目结构：

```text
.
├─ index.js                  Host 插件：鉴权上报路由 + 辅助进程生命周期
├─ client.js                 Client 插件：订阅会话状态并聚合上报
├─ cordis.patch.yml          DSH bundle 插入声明
├─ package.json              DSH 插件清单与脚本
├─ locale/{en,zh}.json       插件市场标题与描述
├─ icon.svg                  插件图标
├─ native/DshTaskbarBadge.cs Windows 任务栏辅助程序源码（C# 5）
├─ tools/build-icons.ps1     预渲染多分辨率 ICO
├─ tools/build.ps1           一键构建脚本
├─ bin/DshTaskbarBadge.exe   预编译辅助程序（x64）
├─ bin/icons/                200 个 ICO 角标资源
└─ tests/plugin.test.mjs     Node 内置测试
```

修改后重新加载：在 DSH 插件页对该插件重新启用，或重启 DSH。由于插件以本地目录链接安装，宿主代码和客户端代码变更后需要重新加载/刷新页面；升级辅助程序源码后务必先执行 `npm run build`。

## License

[MIT](LICENSE)
