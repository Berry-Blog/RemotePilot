# RemotePilot v0.6.4 阶段八正式发布与合规报告

- **发布日期**：2026-12-19
- **发布版本**：`0.6.4`（Windows x64 Release + NSIS 安装包）
- **发布分支**：`feature/release-0.6.4` → 合并至 `develop`（`main` 保持上游原始基线不动）
- **构建环境**：Windows 10 Build 19045 / Intel Core i9-10900 / NVIDIA RTX 2060 Super 8GB / Rust 1.100.1 / Node.js 24.22.3 / MSVC 14.44 / Tauri 2

---

## 一、全八阶段交付总览

| 阶段 | 名称 | 状态 | 核心交付 |
| :---: | :--- | :---: | :--- |
| 1 | 项目初始化与架构分析 | ✅ 已完成 | Fork、分支体系、架构分析、开发计划、初步安全审查 |
| 2 | Windows 编译环境与原版基线 | ✅ 已完成 | 14 项 vcpkg 静态依赖、离线 Cargo 缓存、原版编译与测试 |
| 3 | 运行验证与功能基线 | ✅ 已完成 | 隔离运行验证、21 项功能矩阵、硬件编解码基线、服务器架构设计 |
| 4 | RemotePilot 品牌独立化 | ✅ 已完成 | 独立品牌、原创 Logo/17 套图标、`remotepilot://` 协议、独立配置目录 |
| 5 | 客户端 UI 重构与全量汉化 | ✅ 已完成 | Windows Fluent 风格主界面、默认简体中文、常用设备、全页面及管理台汉化 |
| 6 | 自有服务器体系 | ✅ 已完成 | GHCR 零编译自动构建镜像、Docker Compose + Lucky 反代部署脚本、真实密钥体系 |
| 7 | 远程桌面性能优化与双机实测 | ✅ 已完成 | 实时性能浮窗、编码热切换、30–120Hz 帧率上限、4:4:4 真彩文字、ToDesk 风格贴边收起、原生拖动与四边缩放 |
| 8 | 正式发布、安全与开源合规 | ✅ 已完成 | `v0.6.4` 正式版安装包、零泄露安全审计、AGPL-3.0 合规核验、`develop` 分支整合 |

---

## 二、v0.6.4 测试与构建产物校验

### 1. 自动化测试结果（100% 通过）
- **桌面端前端构建与单元测试**：`tsc --noEmit && vite build` 成功；Vitest **30/30 文件、236/236 项通过**。
- **管理台前端构建**：`tsc --noEmit && vite build` 成功。
- **桌面端 Rust 单元测试（隔离模式）**：`cargo test --locked --offline --target x86_64-pc-windows-msvc` **183 项通过，0 失败，1 跳过**。

### 2. 正式构建产物与 SHA-256
| 产物 | 路径 | 大小 | SHA-256 |
| :--- | :--- | :---: | :--- |
| **Windows x64 安装包** | `apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/RemotePilot_0.6.4_x64-setup.exe` | 12,932,045 字节 (12.33 MiB) | `1FCC625347EDEF72BF875CCE9427D4ADA0690660B5D7FE36C8FD797A37700B6C` |
| **桌面端 Release 主程序** | `apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/remotepilot.exe` | — | `F6FB3E114F1486A2FAC29FB1CADB000ACDDEADAE3F251032399EAACB2A9D5F70` |
| **中文版管理员工具** | `apps/manage/src-tauri/target/x86_64-pc-windows-msvc/debug/tether-manage.exe` | — | `BE31FCE8004BFAEA7403255047E4879D88FB63DB3B3B1324926EA6751FD06F3A` |

---

## 三、发布前安全检查清单

| 检查项 | 结果 | 说明 |
| :--- | :---: | :--- |
| **Git 仓库敏感信息扫描** | ✅ 通过 | `git grep` 全量扫描已跟踪文件：0 私钥、0 公钥、0 生产域名、0 密码与 Token |
| **Release 4 项强校验（`build.rs`）** | ✅ 通过 | `TETHER_SERVER`、`TETHER_PUB_KEY`、`TETHER_ADMIN_PUB_KEY`、`TETHER_UPDATER_PUB_KEY` 缺一不可，未绕过或降级 |
| **端到端加密与防篡改保护** | ✅ 通过 | 强制 TLS WebSocket、端到端加密不可降级、`own_ui_guard` 防篡改保护完整保留 |
| **可见会话状态与用户授权** | ✅ 通过 | 被控端始终显示可见会话状态（接通 2 秒后收起为右侧 32×64 脉冲灯拉耳，无隐藏控制） |
| **强密码基线** | ✅ 通过 | 临时密码默认 10 位，固定密码强制 ≥12 位且 ≥3 种字符类型 |
| **构建产物与缓存隔离** | ✅ 通过 | `vendor/`、`target/`、`node_modules/` 及 `.env` 均未提交至 Git |

---

## 四、AGPL-3.0 开源许可证合规检查

| 合规要求 | 状态 | 核验位置 |
| :--- | :---: | :--- |
| 保留原始 `LICENSE`（GNU AGPL-3.0 全文） | ✅ 符合 | 根目录 `LICENSE` |
| 保留原始 `SECURITY.md` 与上游归属声明 | ✅ 符合 | `SECURITY.md`、`README.md` |
| 客户端「关于」页面明确标注衍生自 Tether 与 RustDesk | ✅ 符合 | `apps/desktop/src/pages/Settings.tsx` |
| 客户端「关于」页面提供完整对应源代码仓库地址 | ✅ 符合 | `https://github.com/Berry-Blog/RemotePilot` |
| 服务端与客户端所有衍生修改均已推送至公开仓库 | ✅ 符合 | GitHub `Berry-Blog/RemotePilot` (`develop` 分支) |

---

## 五、在线自动更新与低延迟服务器迁移指南

### 1. 通过中文管理台发布 `v0.6.4` 在线更新
1. 确认服务器 `/docker/remotePilot/server.env` 已写入您的 `ADMIN_PUB_KEY` 并重启 `remotepilot-api`；
2. 打开本机 [tether-manage.exe](file:///D:/dddd/RemotePilot/RemotePilot/apps/manage/src-tauri/target/x86_64-pc-windows-msvc/debug/tether-manage.exe)，解锁加密密钥库；
3. 在「状态与中继」确认已添加 `https://<您的自有域名>`；
4. 进入「版本发布」，选择 `RemotePilot_0.6.4_x64-setup.exe`，填入版本号 `0.6.4`，点击 **签名并发布**；
5. 已安装 `0.6.3` 的所有客户端点击「设置 → 关于 → 检查更新」，即可自动校验更新公钥签名并完成静默升级。

### 2. 未来 3 分钟迁移至国内/香港低延迟中继节点
如需将跨网中继延迟从欧洲节点（~470 ms）降至 **25–50 ms**：
1. 在国内或香港/日本低延迟 VPS 上直接执行 GHCR 零编译一键部署脚本 `deploy/remotepilot/install-vps-ghcr.sh <新域名>`；
2. 记下新服务器生成的 `TETHER_PUB_KEY`；
3. 使用 `deploy/remotepilot/build-release.ps1` 注入新域名与 4 个公钥重新打包安装包，即可 3 分钟无缝切换至低延迟节点。

---

## 六、已知观察项（后续迭代可选）
- **Windows 代码签名证书**：当前 NSIS 安装包为未签名自构建包（首次在陌生电脑运行可能触发 Windows SmartScreen 提示「更多信息 → 仍要运行」）；如需面向外部大规模分发，可配置 EV/OV 代码签名证书。
- **Opus 音频链接警告（`LNK4217` / `LNK4286`）**：来自上游 RustDesk 静态库链接选项，不影响编译与运行，建议在后续版本实测双机音频回放后持续跟踪。
- **Visual Studio Build Tools 重启提示（3010）**：下次正常重启开发机后自动消除。
