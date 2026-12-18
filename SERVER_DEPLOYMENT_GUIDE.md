# RemotePilot 第六阶段：自有服务器与密钥体系部署指南（方式 B）

- **编制日期**：2026-12-18
- **开发分支**：`feature/server-infra`
- **适用模式**：方式 B（用户自行在德国 VPS 执行一键脚本部署，零 SSH 私钥/密码外泄风险）

---

## 1. 部署前准备清单

1. **德国 VPS**：推荐 Ubuntu 22.04/24.04 LTS 或 Debian 12（x86_64），规格 ≥ `2 vCPU / 2 GB RAM / 40 GB SSD`，已安装 `git` 与 `docker`（含 `docker compose` 插件）。
2. **云厂商安全组 / 防火墙最小开放端口**：
   - `TCP 443`（必须：HTTPS / WSS 信令、密文中继、API、更新分发）
   - `UDP 21116`（强烈建议：`hbbs` 内嵌 STUN/TURN 跨境弱网加速）
   - `TCP 22`（SSH 管理）
   - 保持关闭传统 `TCP 21115–21117`，避免非 TLS 明文入口暴露。
3. **自有域名 DNS**：
   - 添加 A 记录：`relay-de.yourdomain.com -> <德国VPS公网IP>`
   - 若使用 Cloudflare 等 DNS，务必**关闭橙云代理（仅 DNS / 灰云）**，以确保 TLS-ALPN-01 证书自动申请及 UDP 21116 正常连通。

---

## 2. 第一步：在本地离线生成管理员与更新密钥（`apps/manage`）

正式 Release 客户端强制要求四项生产配置（由 `apps/desktop/src-tauri/build.rs` 强校验）：
- `TETHER_SERVER`：您的自有域名（如 `relay-de.yourdomain.com`）
- `TETHER_PUB_KEY`：VPS 上 `hbbs` 生成的服务器公钥（`id_ed25519.pub`）
- `TETHER_ADMIN_PUB_KEY`：管理员 Ed25519 公钥（私钥仅留在本机离线加密保险库）
- `TETHER_UPDATER_PUB_KEY`：更新签名 Minisign 公钥（私钥仅留在本机离线加密保险库）

在管理员电脑运行 `apps/manage` 创建本地加密密钥库（Argon2id + XChaCha20-Poly1305），复制出**管理员公钥**与**更新公钥**（均为公开公钥，私钥永不上传服务器）。

---

## 3. 第二步：在德国 VPS 一键部署四件套（方式 B）

登录您的德国 VPS 终端，拉取本仓库代码后执行一键部署脚本：

```bash
git clone https://github.com/Berry-Blog/RemotePilot.git
cd RemotePilot
git checkout feature/server-infra

# 若已有管理员公钥，直接作为第二个参数传入（也可稍后写入 deploy/remotepilot/api.env）
sudo bash deploy/remotepilot/install-vps.sh relay-de.yourdomain.com "<您的TETHER_ADMIN_PUB_KEY>"
```

脚本将自动完成：
1. 拉取固定提交 `73523b3` 的 `rustdesk-server` 并应用 Tether 服务端补丁（含 `patched/turn`）。
2. 创建 `uid 65532` 非 root 最小权限数据目录（`deploy/remotepilot/data/relay` 权限 `0700`）。
3. 生成 `server.env`（默认开启 `TURN=1`、`TURN_MAX_ALLOCATIONS=64`、`TURN_BANDWIDTH_MBPS=32`）与 `api.env`（默认 `TETHER_SIG_V1=off`）。
4. 自动放行本地防火墙 `TCP 443` 与 `UDP 21116`。
5. 构建并启动 4 个容器：`remotepilot-hbbs`、`remotepilot-hbbr`、`remotepilot-api`、`remotepilot-https`（Caddy）。
6. 自动输出您的服务器公钥 `TETHER_PUB_KEY`。

### 部署后一键自检

```bash
bash deploy/remotepilot/verify-vps.sh relay-de.yourdomain.com
```

确认以下 5 项全部通过：
- 4 个 `remotepilot-*` 容器均为 `Up`
- `127.0.0.1:21122/readyz` 与 `127.0.0.1:21121/readyz` 返回就绪
- `https://<您的域名>/rendezvous/pubkey` 返回有效公钥且 TLS 证书有效
- 公网访问 `https://<您的域名>/peer-pk/123456789` **不返回 200**（防止内部校验接口外泄）
- `ss -lunp` 可见 `UDP 21116` 正常监听

> **离线备份提醒**：请立即将 VPS 上 `deploy/remotepilot/data/relay/id_ed25519` 离线加密备份；切勿将该私钥提交到任何 Git 仓库。

---

## 4. 第三步：在本机 Windows 构建正式 Release 客户端与 NSIS 安装包

将前两步获取的四项生产值填入当前 PowerShell 会话环境变量（不写入源码），运行安全构建脚本：

```powershell
$env:TETHER_SERVER          = "relay-de.yourdomain.com"
$env:TETHER_PUB_KEY         = "<VPS 输出的 id_ed25519.pub>"
$env:TETHER_ADMIN_PUB_KEY   = "<apps/manage 管理员公钥>"
$env:TETHER_UPDATER_PUB_KEY = "<apps/manage 更新公钥>"

powershell -ExecutionPolicy Bypass -File .\deploy\remotepilot\build-release.ps1
```

脚本将依次执行：
1. 强制校验 4 个环境变量非空（缺一即终止，绝不使用虚假密钥）。
2. 自动运行前端 `npm run build` + `vitest run`（236 项）+ Rust `cargo test`（183 项）。
3. 离线打包 `RemotePilot_0.6.3_x64-setup.exe`（NSIS 安装包）与 `remotepilot.exe`（Release）并输出 SHA-256 校验值。

---

## 5. 第四步：双机联调与进入第七阶段验收项

在两台授权测试机安装新构建的 `RemotePilot` 后，依次验收：
1. 状态栏变为绿色“服务已就绪”（验证 TLS 443 + `hbbs` 注册成功）。
2. 发起远程控制：核实路由徽章（直连 / `Relay (UDP)` TURN / `Relay` WSS 443）及端到端加密盾牌。
3. 重点实测 **Opus 音频传输**（关闭 `KI-02` 风险项）、**RTX 2060 Super NVENC/NVDEC 硬件编解码**、多显示器切换、文件传输、剪贴板同步与断线重连。
4. 验收通过后进入 **第七阶段（远程桌面性能优化）** 与 **第八阶段（数字签名与正式发布）**。
