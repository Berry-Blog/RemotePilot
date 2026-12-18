# RemotePilot 已知问题清单（第三阶段）

- **更新日期**：2026-12-18
- **代码基线**：`feature/runtime-validation`（基线 `6bd4e30`，Tether `0.6.3`）
- **优先级定义**：`P0`（阻断发布/安全红线）、`P1`（高优先需尽快解决）、`P2`（中优先/阶段性限制）、`P3`（低优先/优化项）

---

## 问题汇总表

| 编号 | 优先级 | 问题摘要 | 实际错误信息 / 现象 | 影响范围 | 修复 / 处理建议 |
| --- | --- | --- | --- | --- | --- |
| KI-01 | **P1** | 本机 GitHub 写入凭据未配置且需显式代理 | 直连报 `Empty reply from server`；经 `127.0.0.1:17891` 非交互推送报 `fatal: could not read Username for 'https://github.com': terminal prompts disabled` | `feature/windows-baseline` 与 `feature/runtime-validation` 无法自动推送到 `origin` | 用户在交互终端完成 GitHub Credential Manager 登录或配置 SSH 密钥，并为 Git 配置 `http.proxy` 后推送 |
| KI-02 | **P1** | Opus 音频库静态链接警告 | `LINK : warning LNK4217 / LNK4286: 符号“malloc/free”已由“libmagnum_opus-...rlib”导入` | 音频采集与编解码运行时可能存在 CRT 堆冲突隐患 | 保持编译参数不盲改，待第六阶段双机联通后第一时间实测 `Share audio` 端到端音频传输，如有崩溃再针对性修复 CRT 链接 |
| KI-03 | **P1** | 缺少自有中继服务器与正式四套密钥 | Debug 默认回退 `rs-ny.rustdesk.com` 且因缺 `https://` 被拒；Release 编译若缺 `TETHER_SERVER` 等 4 变量直接 `panic` | 无法产出 Release 构建、无法实测真实远程连接与自动更新 | 严禁使用虚假密钥绕过；按路线图在第六阶段部署德国 VPS 与正式密钥体系 |
| KI-04 | **P2** | PowerShell 默认执行策略拦截 `env.ps1` | `. : 无法加载文件 env.ps1，因为在此系统上禁止运行脚本 (PSSecurityException)` | 新终端直接执行 `. env.ps1` 会失败 | 每次终端先执行 `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force`，不建议永久放宽系统策略 |
| KI-05 | **P2** | `env.ps1` 依赖 Codex 内置缓存中的 Node.js 与 Git | `C:\Users\bian\.cache\codex-runtimes\...` 当前有效，但属第三方缓存目录 | 若未来清理用户 `.cache` 目录将导致构建环境失效 | 择机将独立 Node.js 22/24 与 Git 安装或解压至 `D:\dddd\1software\RemotePilotBuild`，并同步更新 `env.ps1` |
| KI-06 | **P2** | `hbb_common.patch` 受 Windows CRLF 影响 | `git -C vendor/rustdesk/libs/hbb_common apply --reverse --check` 报 `patch does not apply`；加 `--ignore-whitespace` 后退出码 `0` | 仅影响 Windows 下严格模式补丁校验 | 校验与维护补丁时统一加 `--ignore-whitespace` 或保持 `core.autocrlf=false` |
| KI-07 | **P2** | 控制台窗口无法接收 `session_type_text` 文本输入 | 上游已知问题：`KEYEVENTF_UNICODE` 被 Windows `conhost` 忽略 | 远端粘贴/批量输入文本到 PowerShell/cmd 窗口失效（逐键敲击与剪贴板粘贴有效） | 第七阶段评估引入上游 PR 16917 虚拟键映射方案 |
| KI-08 | **P2** | RustDesk Core 编译产生 144 条告警及 `LNK4098` | `warning LNK4098: 默认库“LIBCMTD”与其他库的使用冲突`、`rustdesk (lib) generated 144 warnings` | Debug 编译可正常通过，但存在调试库混链风险 | 第八阶段 Release 构建（非 Debug CRT）时重点复核是否消除 `LIBCMTD` 告警 |
| KI-09 | **P3** | Visual Studio Build Tools 遗留 `3010` 重启状态 | 第二阶段安装返回码 `3010`（待系统重启完成挂起文件替换） | 当前编译正常，但系统未完成重启收尾 | 请用户在方便时手动重启电脑，切勿由脚本自动重启 |
| KI-10 | **P3** | 启动日志打印 `RuntimeBroker_rustdesk.exe` 乱码行 | 控制台输出 GBK 编码 `错误: 没有找到 "RuntimeBroker_rustdesk.exe"` | 仅 Debug 控制台可见，不影响 GUI 与核心功能 | 第四阶段品牌化清理 RustDesk 残留命名时一并评估 |
| KI-11 | **P3** | RTX 2060 Super 硬件不支持 AV1 编解码 | `hwcodec.toml` 仅包含 H.264 / H.265 NVENC & NVDEC | 硬件架构物理限制（Turing TU106 无 AV1 硬件模块） | 默认硬件通道优先 H.265/H.264 NVENC，软件回退使用 i9-10900 AV1（已实测关键帧 17.2ms 通过） |
| KI-12 | **P3** | Node.js 版本差异（本机 24.22.3 vs 上游 CI 22） | 当前构建与 233 项前端测试均通过 | 存在极低概率与上游 CI 行为差异 | 暂不无故更换，保持现有稳定环境，后续 CI 流水线明确锁定版本 |
