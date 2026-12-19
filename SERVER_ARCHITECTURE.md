# RemotePilot 自有服务器架构分析（架构设计阶段）

- **分析日期**：2026-12-18
- **代码基线**：`feature/runtime-validation`（基线 `6bd4e30`，Tether `0.6.3`）
- **阶段边界声明**：本文档**仅作架构分析与迁移规划**；第三阶段不修改任何现有服务器配置、不生成/替换生产密钥、不连接或部署德国 VPS。

---

## 1. Tether 原有服务端组件与通信拓扑

基于 `server/docker-compose.yml`、`server/caddy/Caddyfile`、`docs/deployment.md`、`docs/stun-turn.md`、`docs/encryption.md` 与 `docs/updates.md` 的源码分析，Tether 服务端由 4 个核心进程组成，统一前置在单一 HTTPS 反向代理（Caddy 或 Nginx）之后：

```mermaid
flowchart LR
    Client["RemotePilot 客户端<br/>(Desktop / Quick)"]
    Manage["管理工具<br/>(Manage + 离线密钥库)"]

    subgraph VPS["德国 VPS (单节点 / 多节点 HA)"]
        Proxy["Caddy / Nginx<br/>TCP 443 (TLS 1.2/1.3)"]
        HBBS["hbbs<br/>ID 会合 + STUN/TURN<br/>内部 WS :21118 / 公网 UDP :21116"]
        HBBR["hbbr<br/>会话密文中继<br/>内部 WS :21119"]
        API["tether-api<br/>策略 / 更新索引 / 心跳 / 审计 / 团队<br/>内部 HTTP :21120"]
    end

    Client -- "WSS /ws/id, /ws/relay<br/>HTTPS /api/*, /download/*" --> Proxy
    Client -. "STUN / TURN / ICE<br/>UDP 21116 (无代理时)" .-> HBBS
    Manage -- "Tether-Sig v2 签名管理请求" --> Proxy
    Proxy --> HBBS
    Proxy --> HBBR
    Proxy --> API
    API -- "127.0.0.1:21122<br/>/peer-pk 校验" --> HBBS
```

---

## 2. 核心子系统深度分析

### 2.1 `hbbs`（会合服务、STUN、内嵌 TURN 与 WebRTC 信令）

- **会合与信令**：客户端通过 `wss://<domain>/ws/id`（Caddy 反代至 `127.0.0.1:21118`）注册设备与交换连接请求。
- **内置 STUN 与 TURN**：Tether 在 `vendor/rustdesk-server/src/turn.rs` 中基于 `webrtc-rs turn 0.10`（配合 `server/patched/turn` 修复 nonce 表无限增长问题）直接在 `hbbs` 的 **UDP 21116 单端口**同时提供 STUN 与 TURN，无需额外部署 `coturn`，避免其高危 CVE 与海量端口暴露。
- **WebRTC 与传输阶梯（4 级竞速）**：
  1. 局域网直连（LAN TCP 21118）
  2. WebRTC P2P（IPv6 / NAT 打洞，经 `hbbs` UDP 21116 STUN，使用定制 `crates/webrtc-sctp` RACK + 40ms RTO）
  3. WebRTC TURN 中继（经 `hbbs` UDP 21116，每节点启动生成 32 字节内存临时密钥签发 300s REST 凭证，自带私网地址 SSRF 防护与配额限流）
  4. `hbbr` WSS 中继（TCP 443，穿透企业代理与 TLS 审查）

### 2.2 `hbbr`（TCP 443 密文中继）

- 监听内部 `127.0.0.1:21119`，由 Caddy 反代 `/ws/relay`。
- 仅按 `uuid` 配对两端的密文流并转发字节，**无法解密**端到端会话内容（XSalsa20-Poly1305 / DTLS）。
- 支持健康检查接口 `/readyz/relay`（`127.0.0.1:21121`），用于多节点 HA 与优雅排空（drain）。

### 2.3 `tether-api`（控制面 API Server）

- 监听内部 `127.0.0.1:21120`，数据存放于 `/var/lib/tether-api`（`0750`）。
- 职责涵盖：策略下发（`/api/policy`）、服务器公钥列表（`/api/server-keys`）、设备心跳（`/api/heartbeat`）、签名更新索引（`/download/<channel>/releases(-v2).json`）、会话审计（`/api/audit/*`）、团队成员与 OIDC 会话（`/api/team/*`）、诊断工单上传、以及设备健康上报（`/api/status/*`）。

### 2.4 设备注册与设备 ID 分配

- 客户端本地基于 MAC 地址生成 9 位数字 ID（便携版/多实例版混入 FNV-1a 盐值防止冲突）与 Ed25519 密钥对（存于本地 `.toml` 配置）。
- 首次连接向 `hbbs` 发送 `RegisterPk{id, uuid, pk}`；`hbbs` 持久化 `(id, uuid, pk, ip)` 到 SQLite 数据库，后续拒绝不同 `uuid` 抢注同一 ID。

### 2.5 加密认证与四套公钥体系

正式 Release 构建强制要求 4 个编译期变量（`apps/desktop/src-tauri/build.rs` 校验，不可绕过）：

| 编译期变量 | 对应密钥用途 | 信任边界与保管位置 |
| --- | --- | --- |
| `TETHER_SERVER` | 自有中继域名（支持逗号分隔多节点） | 客户端固定连接域名，不硬编码 IP |
| `TETHER_PUB_KEY` | `hbbs` / `hbbr` 服务器 Ed25519 公钥 | 私钥 `id_ed25519` 存中继 `/var/lib/tether`（`0600`），用于签发主机公钥 `IdPk` |
| `TETHER_ADMIN_PUB_KEY` | 管理员 Ed25519 公钥 | 私钥存管理员离线加密保险库（Argon2id + XChaCha20-Poly1305），签发策略、密钥轮换清单、更新索引、团队映射 |
| `TETHER_UPDATER_PUB_KEY` | 更新发布 Minisign 公钥 | 私钥存离线保险库，专用于对安装包 `.exe` 签名 |

**核心安全红线**：中继若失陷且泄露 `id_ed25519`，攻击者可对新会话实施主动 MITM；但即使中继完全失陷，在没有 `ADMIN` 和 `UPDATER` 私钥的情况下，**也无法伪造策略、无法下发恶意更新包、无法篡改信任根**。

### 2.6 用户账号、远程连接授权与日志审计

- **远程连接授权**：客户端内建点击同意（Accept）、10 位一次性密码（50-bit，10 次错密自动轮换）、强永久密码（≥12 位、≥3 类字符）、TOTP 2FA、防爆破限流。
- **团队账号体系**：通过管理员签名的团队文档（`team.json`）绑定 Ed25519 成员密钥或 OIDC（支持 PKCE + RS256 校验，如自建 Authentik/Keycloak 或 Entra ID）。
- **日志管理**：
  - 会话审计日志：`/var/lib/tether-api/audit/`（默认保留 90 天 / 50MB，仅管理员签名可读）。
  - 团队操作审计日志：`/var/lib/tether-api/team-audit/<day>.jsonl`（带前向 SHA-256 哈希链防静默篡改，支持 journald 转发至外部 SIEM）。
  - 监控指标：Caddy `127.0.0.1:21125/metrics` + Prometheus/Grafana 模板。

### 2.7 更新服务与文件分发

- 客户端请求 `https://<domain>/download/<channel>/releases-v2.json`（管理员签名 + 递增序列号防回滚）。
- 安装包校验链：文件大小 -> SHA-256 -> Minisign 签名 -> 签名内嵌 `trusted comment`（绑定文件名与版本号）。
- 可选 CDN 加速：下载优先尝试 CDN，失败回退至自有中继静态目录（由 Caddy 直接 `file_server` 提供，不占用 `tether-api` 并发工作线程）。

---

## 3. 德国 VPS 带宽、延迟与规格需求评估

针对目标部署区域（德国法兰克福/纽伦堡等主流机房，服务中国大陆或跨区/欧洲客户端）：

| 评估维度 | 跨境场景（中国大陆 ↔ 德国） | 欧洲本地 / 同区域场景 | 架构建议 |
| --- | --- | --- | --- |
| 典型单向/RTT 延迟 | RTT 约 140–220 ms（普通线路可能更高且晚高峰伴随 1–5% 丢包） | RTT 约 15–45 ms | **强烈启用 `hbbs` UDP 21116 TURN 中继**；实测数据表明 2–5% 丢包下定制 SCTP+TURN 延迟远优于 TCP CUBIC |
| 单路会话带宽（1080P 30–60fps） | 办公静态 0.3–1.5 Mbps；动态拖动/视频 2–6 Mbps | 办公 0.5–2 Mbps；高刷 4–10 Mbps | 按并发中继会话数 × 5 Mbps 预留双向带宽（出/入双向计费需注意 2× 流量放大） |
| 单路会话带宽（2K / 4K） | 4–12 Mbps（2K）；8–20 Mbps（4K） | 6–15 Mbps（2K）；12–30 Mbps（4K） | 优先走 P2P 直连，中继仅做兜底；按需调整 `TURN_BANDWIDTH_MBPS`（默认 32 Mbps） |
| 最低推荐 VPS 配置（起步测试） | 2 vCPU / 2 GB RAM / 40 GB SSD / 1 Gbps 共享口（月流量 ≥ 2 TB） | 1–2 vCPU / 1–2 GB RAM / 20 GB SSD | 相比上游 1GB Micro 节点，2GB RAM 可避免 OOM 并从容承载 Caddy/Nginx + hbbs + hbbr + tether-api |
| 开放端口最小集 | **TCP 443**（必须）、**UDP 21116**（STUN/TURN 强烈建议）、TCP 80（可选跳转/兜底） | 同左 | **关闭**传统 TCP 21115–21117 避免暴露给非 TLS 客户端 |
| 长期演进建议 | 若中国大陆用户占比高，单德国节点晚高峰跨境抖动不可避免 | 欧洲单节点已足够 | 架构天然支持 `TETHER_SERVER=de.remotepilot.example,cn-hk.remotepilot.example` 多节点故障转移与就近接入 |

---

## 4. 渐进式迁移到 RemotePilot 自有服务器体系路线图

在第六阶段执行，遵循**零降级、可回滚、先隔离测试再切生产**原则：

1. **阶段 6.1：准备服务端源码与编译验证**
   - 在独立 Linux/WSL2 环境按固定提交 `73523b3` 准备 `vendor/rustdesk-server` 并应用 `patches/rustdesk-server*.patch`，编译出 `hbbs`、`hbbr` 与 `tether-api`。
2. **阶段 6.2：域名、DNS 与离线密钥体系建立**
   - 配置自有独立域名（例如 `relay-de.yourdomain.com`），启用 Let's Encrypt TLS-ALPN-01 自动签发证书。
   - 在本地管理员离线环境生成全新的 RemotePilot 专用三套密钥：`ADMIN`、`UPDATER` 与中继 `id_ed25519`（绝不复用上游任何密钥）。
3. **阶段 6.3：德国 VPS 最小化安全部署**
   - 使用非 root 专用系统用户 + `systemd` 沙箱单元（或 `uid 65532` Docker）部署 `Caddy`（或高密度场景用 `Nginx`）、`hbbs`、`hbbr`、`tether-api`。
   - 确认防火墙仅放行 TCP 443 与 UDP 21116；确认 `/peer-pk` 仅限 `127.0.0.1` 访问。
4. **阶段 6.4：客户端切换与四重验证**
   - 编译客户端时注入自有 `TETHER_SERVER`、`TETHER_PUB_KEY`、`TETHER_ADMIN_PUB_KEY`、`TETHER_UPDATER_PUB_KEY`。
   - 依次验证：TLS 握手与设备注册 -> 双机 WSS 443 中继 -> 双机 UDP 21116 TURN 中继 -> 双机 P2P 直连 -> 签名策略与签名更新包下发。
5. **阶段 6.5：监控与备份落地**
   - 备份 `/var/lib/tether/id_ed25519`（离线加密保存）与 `/var/lib/tether-api/` 核心数据；配置 Prometheus 指标与磁盘/证书告警。
