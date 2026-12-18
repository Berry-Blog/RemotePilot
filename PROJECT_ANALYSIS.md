# RemotePilot 源码地图

基线为 [Tether 7b97fe2](https://github.com/fnpanic/tether/tree/7b97fe2e0dcbbc261f6e9ae73eeb299793166ac6)，Desktop 0.6.3。仅静态阅读，未生成 vendor 或运行会话。

## 模块

- apps/desktop 使用 TypeScript、Vite 和 Tauri 2。下表命令位于 src-tauri/src/commands.rs，经 Rust 会话调用核心。
- apps/manage 的 grants、keys、release、cdn 模块负责授权、密钥及发布分发。
- apps/quick 是便携受助端。按 docs/quick-support.md，显示 ID 和一次性密码，无常驻服务。
- server 包含 api、patched、代理配置、Compose 和系统服务配置。管理 API 与会话中继分开排查。
- scripts/bootstrap.sh 校验 RustDesk 1.5.3（95cca3f）和 rustdesk-server 1.1.16（73523b3），生成 vendor 并应用 patches 中两端及各自 hbb_common 的四份补丁。保留 LF。上游未跟踪 vendor。
- docs 提供协议和性能说明。以下网络行为依据 docs/stun-turn.md，未独立验证。

|能力|入口与行为|首轮验证|
|---|---|---|
|采集|docs/performance.md 指向 scrap 的 dxgi/wgc.rs，Windows 有 WGC 和 DXGI 路径|Win10 黑屏及恢复|
|编码|session_quality、session_fps 调节会话，rustdesk.patch 修改 video_service 和 video_qos。基准脚本列出 AV1、VP9、VP8|记录实际协商结果，不预设 NVENC|
|键鼠|session_mouse、session_key、session_release_keys，补丁涉及 input_service.rs|断线释放修饰键|
|文件|fs_remote_dir、fs_transfer、fs_cancel、fs_override 管理浏览、传输和冲突|双向取消及同名保护|
|剪贴板|补丁修改 libs/clipboard 的 platform/windows.rs 和 windows/wf_cliprdr.c|分测文本和文件权限|
|多屏|session_switch_display 和 session_refresh 传递显示器编号|不同 DPI 和热插拔|
|P2P|LAN TCP 21118 与 WebRTC IPv6 或 NAT 打洞竞争|日志确认实际路径|
|中继|hbbs 在 UDP 21116 提供 STUN/TURN，hbbr 支持 TCP 443 上的 WSS，代理环境倾向 WSS|分别验证 TURN 和禁 UDP 后的路径|
|设备 ID|rustdesk.patch 的 get_id 调用 ipc::get_id，主机向会合服务注册|生成与持久化待 vendor 核对|
|认证|session_login 提交凭据，hbbs 签名绑定主机公钥|区分登录、身份与操作权限|
|无人值守|desktop 的 agent.rs、agent_elevated.rs 与 docs/unattended.md 涉及 Windows 服务和提权|授权虚拟机重启、锁屏、撤权|
|更新|desktop 和 quick 的 update.rs 消费签名索引，Manage 负责发布，中继或 CDN 分发|错误签名必须拒绝|
