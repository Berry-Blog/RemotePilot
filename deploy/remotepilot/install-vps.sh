#!/usr/bin/env bash
# RemotePilot 德国 VPS 一键部署脚本（方式 B，极简运行目录版）
# 用法（在克隆的源码仓库根目录执行）：
#   sudo bash deploy/remotepilot/install-vps.sh <您的域名> [ADMIN_PUB_KEY] [部署目录]
# 已有 Lucky 占用 443 端口时（推荐办法 B）：加 LUCKY_PORT=21180，Lucky 只需配 1 条反代指向 127.0.0.1:21180
#   sudo LUCKY_PORT=21180 bash deploy/remotepilot/install-vps.sh <您的域名>
# 已有 Nginx 自行做全部路径分流时，加 NO_CADDY=1 仅部署 3 个后端容器：
#   sudo NO_CADDY=1 bash deploy/remotepilot/install-vps.sh <您的域名>
# 默认部署目录：/docker/remotePilot
set -euo pipefail

DOMAIN="${1:-}"
ADMIN_PUB_KEY="${2:-}"
TARGET_DIR="${3:-/docker/remotePilot}"
NO_CADDY="${NO_CADDY:-0}"
LUCKY_PORT="${LUCKY_PORT:-}"

if [ -z "$DOMAIN" ]; then
  echo "用法: sudo bash deploy/remotepilot/install-vps.sh <您的域名> [ADMIN_PUB_KEY] [部署目录(默认 /docker/remotePilot)]" >&2
  exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "错误: 请使用 root 或 sudo 运行此脚本。" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC_DEPLOY="$REPO_ROOT/deploy/remotepilot"
cd "$REPO_ROOT"

echo "=== [1/7] 检查基础依赖 (git, docker, compose) ==="
for cmd in git docker; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "错误: 未检测到 $cmd，请先安装 Docker Engine 与 Git。" >&2
    exit 1
  fi
done
docker compose version >/dev/null 2>&1 || { echo "错误: 未检测到 docker compose 插件。" >&2; exit 1; }

echo "=== [2/7] 拉取固定提交 rustdesk-server 并应用 Tether 服务端补丁 ==="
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

echo "=== [3/7] 构建 Docker 镜像 (remotepilot-relay & remotepilot-api) ==="
docker build -f "$REPO_ROOT/server/Dockerfile" -t remotepilot-relay:latest "$REPO_ROOT"
docker build -f "$SRC_DEPLOY/Dockerfile.api" -t remotepilot-api:latest "$REPO_ROOT"

echo "=== [4/7] 初始化极简运行目录: ${TARGET_DIR} ==="
install -d -m 0755 "$TARGET_DIR"
install -d -m 0700 -o 65532 -g 65532 "$TARGET_DIR/data/relay"
install -d -m 0750 -o 65532 -g 65532 "$TARGET_DIR/data/api"
if [ "$NO_CADDY" != "1" ]; then
  install -d -m 0755 "$TARGET_DIR/data/caddy_data" "$TARGET_DIR/data/caddy_config"
  if [ -n "$LUCKY_PORT" ]; then
    cp "$SRC_DEPLOY/Caddyfile.lucky" "$TARGET_DIR/Caddyfile"
  else
    cp "$SRC_DEPLOY/Caddyfile" "$TARGET_DIR/Caddyfile"
  fi
fi
cp "$SRC_DEPLOY/verify-vps.sh" "$TARGET_DIR/verify.sh"
chmod +x "$TARGET_DIR/verify.sh"

# 生成纯运行版 docker-compose.yml（不依赖源码目录）
cat > "$TARGET_DIR/docker-compose.yml" <<'YAML'
services:
  hbbs:
    image: remotepilot-relay:latest
    container_name: remotepilot-hbbs
    command: hbbs -r ${RELAY_HOST:?请设置 RELAY_HOST 为您的自有域名} -k _
    env_file:
      - ./server.env
    network_mode: host
    user: "65532:65532"
    cap_drop:
      - ALL
    security_opt:
      - "no-new-privileges:true"
    volumes:
      - "./data/relay:/data"
    restart: unless-stopped
    depends_on:
      - hbbr

  hbbr:
    image: remotepilot-relay:latest
    container_name: remotepilot-hbbr
    command: hbbr -k _
    env_file:
      - ./server.env
    network_mode: host
    user: "65532:65532"
    cap_drop:
      - ALL
    security_opt:
      - "no-new-privileges:true"
    volumes:
      - "./data/relay:/data"
    restart: unless-stopped

  api:
    image: remotepilot-api:latest
    container_name: remotepilot-api
    env_file:
      - ./server.env
      - ./api.env
    environment:
      - DATA_DIR=/var/lib/tether-api
      - LISTEN=127.0.0.1:21120
      - HBBS_PEER_URL=http://127.0.0.1:21122
    network_mode: host
    user: "65532:65532"
    cap_drop:
      - ALL
    security_opt:
      - "no-new-privileges:true"
    volumes:
      - "./data/api:/var/lib/tether-api"
    restart: unless-stopped
YAML

if [ "$NO_CADDY" != "1" ]; then
cat >> "$TARGET_DIR/docker-compose.yml" <<'YAML'

  caddy:
    image: caddy:2.9-alpine
    container_name: remotepilot-https
    env_file:
      - ./server.env
    network_mode: host
    cap_drop:
      - ALL
    cap_add:
      - NET_BIND_SERVICE
    security_opt:
      - "no-new-privileges:true"
    volumes:
      - "./Caddyfile:/etc/caddy/Caddyfile:ro"
      - "./data/api:/var/lib/tether-api:ro"
      - "./data/caddy_data:/data"
      - "./data/caddy_config:/config"
    restart: unless-stopped
    depends_on:
      - hbbs
      - hbbr
      - api
YAML
fi

echo "=== [5/7] 生成环境配置文件 ==="
cat > "$TARGET_DIR/server.env" <<EOF
RELAY_HOST=${DOMAIN}
TURN=1
TURN_MAX_ALLOCATIONS=64
TURN_MAX_ALLOCATIONS_PER_IP=16
TURN_BANDWIDTH_MBPS=32
${LUCKY_PORT:+LUCKY_PORT=${LUCKY_PORT}}
EOF
chmod 0640 "$TARGET_DIR/server.env"

if [ ! -f "$TARGET_DIR/api.env" ]; then
  cp "$SRC_DEPLOY/api.env.example" "$TARGET_DIR/api.env"
fi
if [ -n "$ADMIN_PUB_KEY" ]; then
  sed -i "s|^ADMIN_PUB_KEY=.*|ADMIN_PUB_KEY=${ADMIN_PUB_KEY}|" "$TARGET_DIR/api.env"
fi
chmod 0640 "$TARGET_DIR/api.env"

echo "=== [6/7] 配置防火墙最小端口 (TCP 443 + UDP 21116) ==="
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

echo "=== [7/7] 启动 RemotePilot 四件套容器 ==="
cd "$TARGET_DIR"
RELAY_HOST="$DOMAIN" docker compose up -d

echo "等待 hbbs 初始化并生成服务器密钥..."
for i in $(seq 1 30); do
  if [ -s "$TARGET_DIR/data/relay/id_ed25519.pub" ]; then
    break
  fi
  sleep 1
done

echo ""
echo "================================================================="
echo "RemotePilot 服务端部署完成！"
echo "运行目录: ${TARGET_DIR}"
echo "域名 (TETHER_SERVER): ${DOMAIN}"
if [ -s "$TARGET_DIR/data/relay/id_ed25519.pub" ]; then
  echo "服务器公钥 (TETHER_PUB_KEY): $(cat "$TARGET_DIR/data/relay/id_ed25519.pub")"
else
  echo "警告: 尚未检测到 id_ed25519.pub，请执行 docker logs remotepilot-hbbs 排查。"
fi
echo "私钥位置（请离线加密备份，严禁泄露）: $TARGET_DIR/data/relay/id_ed25519"
echo "一键自检: bash ${TARGET_DIR}/verify.sh ${DOMAIN}"
echo "================================================================="
