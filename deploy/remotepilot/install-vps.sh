#!/usr/bin/env bash
# RemotePilot 德国 VPS 一键部署脚本（方式 B）
# 用法（在仓库根目录执行）：
#   sudo bash deploy/remotepilot/install-vps.sh <您的域名> [ADMIN_PUB_KEY]
# 示例：
#   sudo bash deploy/remotepilot/install-vps.sh relay-de.yourdomain.com
set -euo pipefail

DOMAIN="${1:-}"
ADMIN_PUB_KEY="${2:-}"

if [ -z "$DOMAIN" ]; then
  echo "用法: sudo bash deploy/remotepilot/install-vps.sh <您的域名> [ADMIN_PUB_KEY]" >&2
  exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "错误: 请使用 root 或 sudo 运行此脚本。" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEPLOY_DIR="$REPO_ROOT/deploy/remotepilot"
cd "$REPO_ROOT"

echo "=== [1/6] 检查基础依赖 (git, docker, compose) ==="
for cmd in git docker; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "错误: 未检测到 $cmd，请先安装 Docker Engine 与 Git。" >&2
    exit 1
  fi
done
docker compose version >/dev/null 2>&1 || { echo "错误: 未检测到 docker compose 插件。" >&2; exit 1; }

echo "=== [2/6] 拉取固定提交 rustdesk-server 并应用 Tether 服务端补丁 ==="
if [ ! -d "vendor/rustdesk-server/.git" ]; then
  git -c core.autocrlf=false clone -q --depth 1 --branch 1.1.16 --recurse-submodules --shallow-submodules \
    https://github.com/rustdesk/rustdesk-server.git vendor/rustdesk-server
fi
HEAD_COMMIT="$(git -C vendor/rustdesk-server rev-parse HEAD)"
EXPECTED="73523b31cfd25d77dee862e6fc9f5e1fb5e485ef"
if [ "$HEAD_COMMIT" != "$EXPECTED" ]; then
  echo "错误: vendor/rustdesk-server 当前提交为 $HEAD_COMMIT，预期 $EXPECTED。" >&2
  exit 1
fi

apply_patch() {
  local dir="$1" patch="$REPO_ROOT/$2"
  if git -C "$dir" apply --check "$patch" 2>/dev/null; then
    git -C "$dir" apply "$patch" && echo "已应用补丁: $2"
  elif git -C "$dir" apply --reverse --check "$patch" 2>/dev/null \
    || git -C "$dir" apply --reverse --check --ignore-whitespace "$patch" 2>/dev/null; then
    echo "补丁已存在，跳过: $2"
  else
    echo "错误: 无法干净应用补丁 $2" >&2
    exit 1
  fi
}

apply_patch vendor/rustdesk-server patches/rustdesk-server.patch
apply_patch vendor/rustdesk-server/libs/hbb_common patches/rustdesk-server-hbb_common.patch
rm -rf vendor/rustdesk-server/patched && cp -r server/patched vendor/rustdesk-server/patched

echo "=== [3/6] 准备最小权限持久化数据目录 (uid 65532) ==="
install -d -m 0700 -o 65532 -g 65532 "$DEPLOY_DIR/data/relay"
install -d -m 0750 -o 65532 -g 65532 "$DEPLOY_DIR/data/api"
install -d -m 0755 "$DEPLOY_DIR/data/caddy_data" "$DEPLOY_DIR/data/caddy_config"

echo "=== [4/6] 生成环境配置文件 ==="
cat > "$DEPLOY_DIR/server.env" <<EOF
RELAY_HOST=${DOMAIN}
TURN=1
TURN_MAX_ALLOCATIONS=64
TURN_MAX_ALLOCATIONS_PER_IP=16
TURN_BANDWIDTH_MBPS=32
EOF
chmod 0640 "$DEPLOY_DIR/server.env"

if [ ! -f "$DEPLOY_DIR/api.env" ]; then
  cp "$DEPLOY_DIR/api.env.example" "$DEPLOY_DIR/api.env"
fi
if [ -n "$ADMIN_PUB_KEY" ]; then
  sed -i "s|^ADMIN_PUB_KEY=.*|ADMIN_PUB_KEY=${ADMIN_PUB_KEY}|" "$DEPLOY_DIR/api.env"
fi
chmod 0640 "$DEPLOY_DIR/api.env"

echo "=== [5/6] 配置防火墙最小端口 (TCP 443 + UDP 21116) ==="
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 443/tcp comment 'RemotePilot HTTPS/WSS'
  ufw allow 21116/udp comment 'RemotePilot STUN/TURN'
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-port=443/tcp
  firewall-cmd --permanent --add-port=21116/udp
  firewall-cmd --reload
else
  echo "提示: 未检测到激活的 ufw/firewalld，请在云厂商安全组手动放行 TCP 443 与 UDP 21116。"
fi

echo "=== [6/6] 构建并启动 RemotePilot 四件套容器 ==="
cd "$DEPLOY_DIR"
RELAY_HOST="$DOMAIN" docker compose up -d --build

echo "等待 hbbs 初始化并生成服务器密钥..."
for i in $(seq 1 30); do
  if [ -s "$DEPLOY_DIR/data/relay/id_ed25519.pub" ]; then
    break
  fi
  sleep 1
done

echo ""
echo "================================================================="
echo "RemotePilot 服务端部署完成！"
echo "域名 (TETHER_SERVER): ${DOMAIN}"
if [ -s "$DEPLOY_DIR/data/relay/id_ed25519.pub" ]; then
  echo "服务器公钥 (TETHER_PUB_KEY): $(cat "$DEPLOY_DIR/data/relay/id_ed25519.pub")"
else
  echo "警告: 尚未检测到 id_ed25519.pub，请执行 docker logs remotepilot-hbbs 排查。"
fi
echo "私钥位置（请离线加密备份，严禁泄露）: $DEPLOY_DIR/data/relay/id_ed25519"
echo "下一步可运行自检: bash deploy/remotepilot/verify-vps.sh ${DOMAIN}"
echo "================================================================="
