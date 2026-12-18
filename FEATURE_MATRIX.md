# RemotePilot 核心功能评估矩阵

- **评估日期**：2026-12-18
- **代码基线**：`feature/runtime-validation`（基线 `6bd4e30`，Tether `0.6.3` / RustDesk Core `1.5.3` `95cca3f` / `hbb_common` `fae47e0`）
- **评估原则**：严格区分**已通过实际测试**、**已通过静态源码分析**、**待测试**、**当前环境无法测试**、**测试失败**；绝不虚构未实测结论。

---

## 1. 21 项核心能力评估矩阵

| 序号 | 功能项 | 源码入口与实现机制 | 当前状态 | 说明与后续测试条件 |
| --- | --- | --- | --- | --- |
| 1 | Windows 屏幕采集 | `vendor/rustdesk/libs/scrap/src/dxgi/mod.rs`、`wgc.rs` | 已通过静态源码分析 / 待测试 | GPU 主机默认走 DXGI Desktop Duplication；系统内存虚拟显卡自动切换 WGC；需双机会话验证画面与黑屏恢复 |
| 2 | DXGI 和 WGC | `libs/scrap/src/dxgi/mod.rs`、`libs/scrap/src/dxgi/wgc.rs`（`TETHER_CAPTURE_DXGI=1` 可强制 DXGI） | 已通过静态源码分析 / 待测试 | WGC 采用单缓冲 `Direct3D11CaptureFramePool` 无黄框采集；本机 RTX 2060 Super 具备完整 DXGI 硬件输出，需会话实测 |
| 3 | H.264 / H.265 / VP8 / VP9 / AV1 | 主机端 `libs/scrap/src/common/codec.rs`、`aom.rs`、`vpxcodec.rs`；控制端 `apps/desktop/src/lib/video.ts`（WebCodecs + 原生回退） | **部分已通过实际测试** / 会话传输待测试 | 实测确认：本机 `test_av1` 软件基准通过（key 17.21ms / non-key 7.98ms）；`hwcodec` 探测通过 H.264/H.265；前端 `video.test.ts` 15 项通过。端到端协商与解码流畅度待双机实测 |
| 4 | NVIDIA NVENC 硬件编码 | `apps/desktop/src-tauri/Cargo.toml` 启用 `hwcodec` + `vram`；`vendor/rustdesk/libs/scrap/src/common/hwcodec.rs` | **初始化已通过实际测试** / 编码流待测试 | 实测 `tether.exe` 启动探测生成 `hwcodec.toml`，`vram_encode` 已列出 NVIDIA `h264_nvenc` 与 `hevc_nvenc`；实际会话码率/帧率待双机实测 |
| 5 | NVIDIA NVDEC 硬件解码 | 宿主机/原生解码 `hwcodec.toml` `vram_decode` + `D3D11VA`；控制端 WebView2 WebCodecs `VideoDecoder`（`src/lib/video.ts`） | **初始化已通过实际测试** / 解码流待测试 | 实测 `vram_decode` 已识别 NVIDIA H.264/H.265 及 `ram_decode` D3D11VA；WebCodecs 实际硬解延迟待双机实测 |
| 6 | 鼠标控制 | `commands.rs::session_mouse` -> `vendor/rustdesk/src/server/input_service.rs`；含 `own_ui_guard.rs` 保护自身窗口 | 已通过静态源码分析 / 待测试 | 单元测试 `input.test.ts`（11 项）通过；真实远端点击/拖拽/滚轮待授权双机实测 |
| 7 | 键盘控制 | `commands.rs::session_key` / `session_release_keys` / `session_type_text` / `session_ctrl_alt_del`、`keys.rs`、`rdev` | 已通过静态源码分析 / 待测试 | 已知限制：`session_type_text` 走 `KEYEVENTF_UNICODE`，无法输入到 Windows 控制台（conhost），需逐键或剪贴板粘贴 |
| 8 | 多显示器 | `commands.rs::session_switch_display`、`session_refresh` | 已通过静态源码分析 / 待测试 | 本机检测到物理屏 + 虚拟显示适配器，真实多屏切换与热插拔待双机实测 |
| 9 | 分辨率切换 | `vendor/rustdesk/src/server/video_service.rs` 与 `apps/desktop/src/lib/video.ts`（`ExactRows::size` 自适应重建） | 已通过静态源码分析 / 待测试 | 需双机会话中动态变更远端分辨率验证重建与无花屏 |
| 10 | DPI 缩放 | `windows-sys` 启用 `Win32_UI_HiDpi`；前端坐标映射 `src/lib/input.ts` | 已通过静态源码分析 / 待测试 | 需在 100% / 125% / 150% / 200% 混合缩放双机环境验证光标坐标精度 |
| 11 | 剪贴板同步 | `vendor/rustdesk/libs/clipboard/src/platform/windows.rs`、`wf_cliprdr.c`；权限受 `Allow clipboard` 控制 | **初始化已通过实际测试** / 同步待测试 | 实测启动日志确认 `clipboard context for file transfer created.`；文本与多文件双向粘贴及权限禁用拦截待双机实测 |
| 12 | 文件传输 | `commands.rs::fs_local_dir` / `fs_remote_dir` / `fs_transfer` / `fs_cancel` / `fs_override` | 已通过静态源码分析 / 待测试 | 独立文件通道复用主会话 `companion_secret`；双向大文件、断点取消与同名覆盖待双机实测 |
| 13 | 音频传输 | `vendor/rustdesk/src/server/audio_service.rs`（Windows WASAPI loopback + `magnum_opus` 48kHz Stereo） | 已通过静态源码分析 / 待测试 | 默认关闭（设置页 `Share audio` 实测可见为关闭态）；编译存在 Opus `LNK4217`/`LNK4286` 链接警告，**必须**在双机会话中重点实测播放与延迟 |
| 14 | P2P 直连 | `netpolicy.rs::apply_direct`（LAN TCP 21118 广播 + WebRTC/ICE NAT 打洞），与中继竞速 | 当前环境无法测试（缺双机与自有信令） | 无代理且策略 `network.direct=auto` 时启用；存在系统代理时 ICE 仅限 LAN |
| 15 | TURN 中继 | `vendor/rustdesk/libs/hbb_common/src/webrtc.rs`（`new_with_turn`）、`crates/webrtc-sctp`（RACK + 40ms RTO） | 当前环境无法测试（缺自有 `hbbs` TURN 服务） | 需第六阶段部署自有 `hbbs`（开放 UDP 21116）并在受限 NAT 下验证 `Relay (UDP)` 路由 |
| 16 | hbbr 中继 | `netpolicy.rs` 强制 `allow-websocket=Y`，走 `wss://<relay>/ws/relay`（TCP 443） | 当前环境无法测试（缺自有 `hbbr` 服务） | 需第六阶段部署自有 `hbbr` + Caddy/Nginx TLS 前端后验证 |
| 17 | 断线重连 | `commands.rs::session_reconnect`、`apps/desktop/src/lib/reconnect.ts`、服务端 120s `resume_window` | **单元测试已通过** / 实网待测试 | 前端 `reconnect.test.ts` 8 项通过；弱网断线、远端重启后自动重连待双机实测 |
| 18 | 设备身份认证 | `client.rs::secure_connection`、`server.rs::identity_handshake`（Ed25519 + X25519 + XSalsa20-Poly1305 / DTLS） | **单元测试已通过** / 实网待测试 | 实测确认客户端强制拒绝明文 `ws://`；端到端密钥握手与防降级待双机实测 |
| 19 | 临时密码 | `security.rs`（默认 10 位 50-bit 密码，10 次错密轮换）、`commands.rs::refresh_password` | **部分已通过实际测试** / 登录验证待测试 | 实测主界面正常生成并掩码显示 10 位一次性密码；`security.rs` 单元测试通过；远端挑战-响应登录待双机实测 |
| 20 | 无人值守访问 | `commands.rs::install_service`、Windows 服务 `--service`/`--server`、持久化密码 + 2FA TOTP | 已通过静态源码分析 / 当前禁止实测 | 第三阶段明令禁止启用无人值守服务；需授权测试虚拟机验证服务安装、锁屏与重启重连 |
| 21 | 自动更新 | `apps/desktop/src-tauri/src/update.rs`、`crates/tether-trust`（管理员签名索引 + minisign 安装包验签） | **单元测试已通过** / 实网待测试 | Rust `update::tests`（8 项）全部通过；真实版本拉取、灰度、篡改拦截待自有更新源搭建后测试 |

---

## 2. 优先级风险与重点验证项

1. **P1 - Opus 音频链接警告（`LNK4217` / `LNK4286`）**：虽然编译成功，但静态 CRT/UCRT 符号导入冲突可能在音频编码运行时引发异常，双机联通后须第一时间验证 `Share audio`。
2. **P1 - 真实双机与中继缺失**：当前本机仅能完成离线 UI、单元测试及硬件探测，第 14~16 项网络传输路径与第 1~13 项真实会话体验均需等第六阶段自有服务器就绪（或受控局域网双机测试）后补齐实测数据。
3. **P2 - 控制台窗口文本输入限制**：`session_type_text` 对 `cmd.exe`/`powershell.exe` 无效，属于上游已知限制，后续在文档或优化阶段评估引入虚拟键映射。
