# RemotePilot 原版客户端运行验证报告

- **测试日期**：2026-12-18
- **测试分支与提交**：`feature/runtime-validation`（基线 `6bd4e30`）
- **被测产物**：`apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/debug/tether.exe`（Tether `0.6.3`，Debug 未签名，SHA-256 `9FFACA2A7A679DCF3A8C0899FE6C57CAB2C350F93A7D4CD7EC9CDAB8B5A44115`）
- **测试环境**：Windows 10 专业版 Build 19045 / Intel Core i9-10900 / NVIDIA GeForce RTX 2060 SUPER 8GB（驱动 596.71）+ Intel UHD Graphics 630 / 64GB RAM / WebView2 Runtime `159.0.4402.55`

---

## 1. 启动前网络与安全隔离分析

静态审查 `vendor/rustdesk/libs/hbb_common/src/config.rs`（L121-146）与 `apps/desktop/src-tauri/src/netpolicy.rs`（L121-171）确认：

1. 当前 Debug 构建未传入 `TETHER_SERVER` 与 `TETHER_PUB_KEY`，编译期回退到 `rs-ny.rustdesk.com` 及 RustDesk 默认公钥。
2. `netpolicy.rs::from_env` 优先读取 `HTTPS_PROXY` / `ALL_PROXY` 环境变量；同时在有代理时强制 WebRTC/ICE 仅限 LAN（不外发公网 STUN/TURN）。
3. `main.rs` 支持 `TETHER_PROFILE` 环境变量，可将配置目录、设备 ID 和 IPC 命名管道完全隔离至独立目录 `%APPDATA%\Tether-<profile>`，不污染默认配置，且不安装 Windows 服务。

### 隔离启动可复现命令

```powershell
$exe = "D:\dddd\RemotePilot\RemotePilot\apps\desktop\src-tauri\target\x86_64-pc-windows-msvc\debug\tether.exe"
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $exe
$psi.WorkingDirectory = (Split-Path $exe)
$psi.UseShellExecute = $false
$psi.EnvironmentVariables["TETHER_PROFILE"] = "stage3-isolated"
$psi.EnvironmentVariables["HTTPS_PROXY"] = "http://127.0.0.1:1"
$psi.EnvironmentVariables["HTTP_PROXY"] = "http://127.0.0.1:1"
$psi.EnvironmentVariables["ALL_PROXY"] = "http://127.0.0.1:1"
$psi.EnvironmentVariables["RUST_LOG"] = "info"
[System.Diagnostics.Process]::Start($psi)
```

---

## 2. 启动与界面检查结果

| 检查项 | 实测结果 | 结论 |
| --- | --- | --- |
| 程序能否正常启动 | 正常启动，无报错弹窗 | 通过 |
| 主窗口显示与响应 | `146 ms` 出现窗口句柄，标题 `Tether`，尺寸 `1016×668`，`Responding=True` | 通过 |
| WebView2 可用性 | 已安装 `159.0.4402.55`，6 个子进程正常拉起 | 通过 |
| 白屏检查 | 主界面与设置页面元素、图标、字体完整渲染，无白屏 | 通过 |
| 崩溃 / DLL 缺失 | 运行期间无崩溃、无 DLL 缺失提示 | 通过 |
| 设备 ID 显示 | 独立 Profile 自动生成 9 位 ID（示例隔离 ID `497 913 908`）并正常显示；10 位一次性密码默认掩码 | 通过 |
| 网络隔离与连接状态 | 顶部状态胶囊显示 `Connecting`；`Get-NetTCPConnection` 核实外联数为 **0**；日志确认内建安全策略直接拒绝明文 `ws://rs-ny.rustdesk.com/ws/id` | 通过（安全隔离生效） |
| 设置页面 | 点击右上角设置齿轮正常打开 Settings 弹窗，左侧 7 栏（Security / Unattended access / Recording / Appearance / Network / Diagnostics / About）及右侧开关渲染正常 | 通过 |
| 系统托盘与关闭行为 | 发送 `CloseMainWindow()` 返回 `True`，2 秒后进程未退出，隐藏常驻系统托盘（符合 Tether 桌面端设计）；终止进程后无残留 | 通过 |
| 启动期资源占用 | 主进程 WorkingSet `91.21 MB`（Private `49.37 MB`），WebView2 6 个子进程合计 `342.32 MB`，总计约 `433.53 MB`；启动含硬件探测累计 CPU `1.83 s` | 已实测记录 |

---

## 3. 客户端运行截图（脱敏）

截图均采自隔离 Profile `Tether-stage3-isolated`（离线未注册、一次性密码掩码状态）：

- **主界面截图**：[tether-main-isolated.png](docs/stage3-screenshots/tether-main-isolated.png)
- **设置页面截图**：[tether-settings-isolated.png](docs/stage3-screenshots/tether-settings-isolated.png)

---

## 4. 实际运行日志与观察到的非致命错误

### 4.1 关键正常日志

```text
[INFO  librustdesk::ipc] Started ipc server at path: \\.\pipe\Tether-stage3-isolated\query
[INFO  hbb_common::config] Generated id 497913908
[INFO  clipboard::context_send] clipboard context for file transfer created.
[INFO  scrap::common::codec] cpu num: 20, cpu usage: None, available memory: 41G, codec thread: 4
[INFO  scrap::common::codec] av1 time: key: 17.214ms, non-key: 7.978244ms, consume: 318.5287ms
[INFO  hwcodec] [FFMPEG_VRAM_ENC] encoder name: h264_qsv / h264_nvenc / hevc_qsv / hevc_nvenc
[INFO  scrap::common::hwcodec] set hwcodec config
[INFO  scrap::common::hwcodec] Check hwcodec config, exit with: exit code: 0
```

### 4.2 观察到的错误信息与分析

| 日志错误 | 原因分析 | 优先级 | 建议处理 |
| --- | --- | --- | --- |
| `Refused ws://rs-ny.rustdesk.com/ws/id: servers must be reached over TLS (wss://, a host name, not an IP address)` | Debug 构建未设置 `TETHER_SERVER`，`netpolicy::enforced(None)` 未注入 `https://` 的 `api-server`，导致 `hbb_common` 尝试 `ws://` 并被 Tether 强制 TLS 安全门拦截 | P2（预期保护） | 保持强制 TLS 校验不变；第六阶段配置自有域名 `TETHER_SERVER` 后自动使用 `wss://` |
| `错误: 没有找到 "RuntimeBroker_rustdesk.exe"`（GBK 输出乱码） | RustDesk Core Windows 启动时清理旧版 `RuntimeBroker_rustdesk.exe` 的 `taskkill` 调用输出 | P3（低） | 第四阶段品牌化时评估是否需要静默或保留上游行为，不影响功能 |
| `server not started: 系统找不到指定的文件。 (os error 2), no_server: false` | 首次启动未安装 Windows 后台服务时，IPC 探测服务管道不存在，随后自动回退到进程内宿主模式（`try start server`） | P3（信息性） | 正常回退路径，无需修改 |

---

## 5. 未完成事项

- 本机隔离验证仅覆盖单机 GUI 启动、设置页、硬件编解码初始化探测、网络隔离与关闭退出行为。
- 真实双机远程连接、系统托盘右键菜单“Quit”退出、无人值守服务安装与锁屏/重启重连，留待配置自有中继服务器（第六阶段）及授权双机环境后执行。
