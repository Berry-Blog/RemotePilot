# RemotePilot 第四阶段：品牌独立化验收报告

- **完成日期**：2026-12-18
- **开发分支**：`feature/brand-independence`（基于 `feature/runtime-validation` `326411f` 创建）
- **测试环境**：Windows 10 专业版 Build 19045 / Intel Core i9-10900 / RTX 2060 SUPER 8GB / 64GB RAM / Rust 1.100.1 / Node 24.22.3

---

## 1. 品牌独立化改造清单

| 改造项 | 修改前（Tether） | 修改后（RemotePilot） | 关键文件 |
| --- | --- | --- | --- |
| 软件名称与窗口标题 | `Tether` | `RemotePilot` | `tauri.conf.json`、`index.html`、`instance.rs`、`Home.tsx`、`ConnectionManager.tsx`、`Session.tsx` |
| 可执行文件与安装包主名 | `tether.exe` / `Tether_*` | `remotepilot.exe` / `RemotePilot_*` | `apps/desktop/src-tauri/Cargo.toml`、`tauri.conf.json`、`windows/hooks.nsh`（动态跟随 `${PRODUCTNAME}`/`${MAINBINARYNAME}`） |
| 应用标识符 | `app.tether.desktop` | `com.remotepilot.desktop` | `tauri.conf.json`、`main.rs`、`policy.rs` |
| 深链接协议头 | `tether://` | `remotepilot://` | `tauri.conf.json`、`cli.rs` |
| 品牌 Logo 与全套图标 | 原版双框图标 | 原创深海蓝-天蓝渐变远控屏+领航指针 Logo（SVG + 17 个 PNG/ICO/ICNS 图标） | `apps/desktop/assets/logo.svg`、`src/components/ui.tsx`、`src-tauri/icons/*` |
| 独立配置目录与 IPC | `%APPDATA%\Tether\`、`\\.\pipe\Tether\query` | `%APPDATA%\RemotePilot\`、`\\.\pipe\RemotePilot\query` | `instance.rs` -> `build.rs` -> `main.rs` |
| 独立服务名、防火墙与策略键 | `Tether` / `HKLM\SOFTWARE\Policies\Tether` | `RemotePilot` / `HKLM\SOFTWARE\Policies\RemotePilot` | `netpolicy.rs`、`policy.rs`、`windows/hooks.nsh` |
| 系统托盘与 HTTP User-Agent | `Open Tether` / `Tether/0.6.3` | `Open RemotePilot` / `RemotePilot/0.6.3` | `app.rs`、`policy.rs` |
| 关于页面与开源合规 | Tether 版权文本 | `RemotePilot 0.6.3`，明确保留 `AGPL-3.0` 许可证及对 Tether、RustDesk 开源核心的致谢与仓库声明 | `apps/desktop/src/pages/Settings.tsx` |

> **安全与核心红线核查**：未修改 RustDesk Core 协议与加密算法；保留了 Release 构建 4 变量强制校验（`build.rs`）；保留了原始 `LICENSE`（AGPL-3.0）。

---

## 2. 编译、测试与隔离运行实测结果

### 2.1 编译产物校验

- **产物路径**：`apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/debug/remotepilot.exe`
- **文件大小**：`94194688` 字节
- **SHA-256**：`D0C376E76413C85060A7C5A455D29C5E45F721EC973398338254DC03F1FE93C6`
- **命令行实测**：`--version` 返回 `0.6.3`；`--help` 返回 `Usage: remotepilot [command]` / `start RemotePilot`。

### 2.2 全量测试复核

| 测试套件 | 结果 | 退出码 |
| --- | --- | --- |
| 前端 `npm.cmd run build` (`tsc --noEmit && vite build`) | 通过（423ms） | 0 |
| 前端 Vitest | 28 个文件，**233 通过 / 0 失败**（1.02s） | 0 |
| Rust `cargo test --locked --offline` | **183 通过 / 0 失败 / 1 跳过**（17.11s） | 0 |

### 2.3 隔离启动与独立目录实测

以 `TETHER_PROFILE=stage4-isolated` + 本地死端口代理启动 `remotepilot.exe`：

- 窗口标题：`RemotePilot`，`Responding=True`，无白屏、无崩溃、无外联注册。
- IPC 管道实测：`\\.\pipe\RemotePilot-stage4-isolated\query`。
- 独立配置目录实测落地：`%APPDATA%\RemotePilot-stage4-isolated\config\`（含 `RemotePilot-stage4-isolated.toml`、`...2.toml`、`..._hwcodec.toml`），与原版 Tether 完全隔离。
- 脱敏运行截图：
  - 主界面：[remotepilot-main-isolated.png](docs/stage4-screenshots/remotepilot-main-isolated.png)
  - 设置关于页：[remotepilot-about-isolated.png](docs/stage4-screenshots/remotepilot-about-isolated.png)

---

## 3. 下一阶段衔接

品牌独立化基线已就绪，下一阶段（**第五阶段：客户端 UI 重构**）将在保留全部核心能力的前提下，基于当前独立品牌客户端推进默认简体中文、现代化 Windows 桌面风格、本机 ID/临时密码/远控/文件传输/常用设备/历史连接/设置中心与多屏控制栏的原创界面重构。
