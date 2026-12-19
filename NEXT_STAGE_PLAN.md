# RemotePilot 下一阶段开发计划（第四阶段：品牌独立化）

- **编制日期**：2026-12-18
- **前置基线**：第三阶段 `feature/runtime-validation`（原版运行验证与功能基线已建立）
- **下一阶段分支规划**：合入或基于 `develop` / `feature/runtime-validation` 审查确认后，创建独立分支 `feature/brand-independence`

---

## 1. 第四阶段目标：RemotePilot 品牌独立化

在**不修改远程控制核心协议、不降低加密等级、不破坏原有功能**的前提下，将客户端与安装包从 `Tether` 品牌完整独立为 `RemotePilot`，同时严格保留 AGPL-3.0 许可证与上游版权声明。

---

## 2. 第四阶段详细任务拆解

| 模块 | 改动范围（核对清单） | 验收标准 |
| --- | --- | --- |
| 1. 应用名称与标识符 | `apps/desktop/src-tauri/tauri.conf.json`（`productName: "RemotePilot"`、`identifier: "com.remotepilot.desktop"`、deep-link scheme `remotepilot`）；`apps/desktop/src-tauri/Cargo.toml` & `build.rs`；`apps/desktop/package.json` | 构建生成 `RemotePilot.exe`（或 `remotepilot.exe`），主窗口标题与任务栏名称为 `RemotePilot` |
| 2. 品牌视觉资源与图标 | 生成 RemotePilot 原创 Logo（SVG）与全套 Windows 图标（`32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.icns`），替换 `apps/desktop/assets/` 与 `apps/desktop/src-tauri/icons/` | 窗口左上角、任务栏、系统托盘、EXE 文件图标均显示 RemotePilot 图标 |
| 3. 独立配置目录、IPC 与服务名 | 检查 `apps/desktop/src-tauri/src/main.rs`（`APP_NAME`、`ORG`）、`instance.rs`、`netpolicy.rs`（防火墙规则名 `FIREWALL_RULE`）、`windows/hooks.nsh` 与 `installer.nsi` | 配置落地 `%APPDATA%\RemotePilot\`，IPC 管道 `\\.\pipe\RemotePilot\query`，Windows 服务名与安装目录均为 `RemotePilot`，与原版 Tether 互不冲突 |
| 4. 关于页面与开源合规声明 | 更新 `Settings -> About` 页面文本、项目仓库链接、版本号，**明确保留** Tether 与 RustDesk 上游致谢及 `AGPL-3.0` 完整许可声明 | 关于页无残余 Tether 官方支持邮箱/域名，且符合 AGPL-3.0 衍生作品声明要求 |
| 5. 便携受助端同步（预评估） | 清点 `apps/quick`（`RemotePilotQS`）对应的品牌配置项，确保与桌面端命名规范一致 | 列出变更清单，确认是否同阶段或紧随其后完成 |
| 6. 回归测试与隔离运行验证 | 复跑 `npm run build`、`vitest run`、`cargo test`、Debug 编译与隔离启动截屏 | 前端 233+ 项与 Rust 183+ 项测试全部通过；隔离启动生成 `%APPDATA%\RemotePilot-stage4-isolated`，无白屏无报错 |

---

## 3. 进入第四阶段前的确认项

1. **GitHub 同步**：先由用户在交互终端完成本机 GitHub 凭据登录，推送 `feature/windows-baseline` 与 `feature/runtime-validation`，并在 GitHub 审查后将阶段文档合入 `develop`。
2. **品牌素材确认**：确认是否由我们设计一套简约现代风格的 RemotePilot 矢量 Logo 与图标，或由用户提供现成 Logo 源文件。
3. **标识符与协议头确认**：确认最终应用标识符（建议 `com.remotepilot.desktop`）与自定义 URL Scheme（建议 `remotepilot://`）。

---

## 4. 后续阶段衔接总览

- **阶段五（客户端 UI 重构）**：基于独立品牌基线，引入默认简体中文、现代化 Windows 桌面风格、本机 ID/临时密码/远控/文件传输/常用设备/历史连接/设置中心/多屏控制栏的原创交互设计。
- **阶段六（自有服务器体系）**：基于 `SERVER_ARCHITECTURE.md` 方案，在德国 VPS 部署自有域名 HTTPS + `hbbs`(含 STUN/TURN) + `hbbr` + `tether-api`，生成正式四套密钥并开展双机真实会话与音频/弱网测试。
- **阶段七（远程桌面性能优化）**：在真实双机环境补齐 1080P/2K/4K 与 30/60FPS 延迟、NVENC/NVDEC 零拷贝、自适应码率、多屏高 DPI 及弱网 TURN 调优。
- **阶段八（安装包及正式发布）**：Windows Release 构建、NSIS 安装包、数字签名、自动更新全链路验收、安全审计与 AGPL-3.0 源码合规发布。
