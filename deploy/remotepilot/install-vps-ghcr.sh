#!/usr/bin/env bash
# RemotePilot 德国 VPS 零编译极简部署脚本（方案 2：直接拉取 GHCR 预构建镜像）
# 无需在 VPS 安装 git、无需克隆源码、无需编译 Rust，15 秒部署到 /docker/remotePilot
#
# 用法（默认配合 Lucky 单条反代，内部 Caddy 监听 127.0.0.1:21180，不占 443）：
#   sudo bash install-vps-ghcr.sh <您的域名>
# 示例：
#   sudo bash install-vps-ghcr.sh <your-domain.example.com>
# 可选环境变量：
#   TARGET_DIR=/docker/remotePilot   # 安装目录（默认 /docker/remotePilot）
#   LUCKY_PORT=21180                 # 内部反代端口（设为 0 则使用内置 Caddy 占用 443）
#   ADMIN_PUB_KEY=""                 # 管理员公钥（可后续写入 api.env）
#   IMAGE_OWNER=berry-blog           # GHCR 镜像命名空间（小写）
set -euo pipefail

DOMAIN="${1:-}"
TARGET_DIR="${TARGET_DIR:-/docker/remotePilot}"
LUCKY_PORT="${LUCKY_PORT:-21180}"
ADMIN_PUB_KEY="${ADMIN_PUB_KEY:-}"
IMAGE_OWNER="${IMAGE_OWNER:-berry-blog}"

if [ -z "$DOMAIN" ]; then
  echo "用法: sudo bash install-vps-ghcr.sh <您的域名>" >&2
  exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "错误: 请使用 root 或 sudo 运行此脚本。" >&2
  exit 1
fi

command -v docker >/dev/null 2>&1 || { echo "错误: 未检测到 docker。" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "错误: 未检测到 docker compose 插件。" >&2; exit 1; }

echo "=== [1/5] 初始化极简运行目录: ${TARGET_DIR} ==="
install -d -m 0755 "$TARGET_DIR"
install -d -m 0700 -o 65532 -g 65532 "$TARGET_DIR/data/relay"
install -d -m 0750 -o 65532 -g 65532 "$TARGET_DIR/data/api"
install -d -m 0755 "$TARGET_DIR/data/caddy_data" "$TARGET_DIR/data/caddy_config"

echo "=== [2/5] 写入 docker-compose.yml (GHCR 预构建镜像) ==="
cat > "$TARGET_DIR/docker-compose.yml" <<YAML
services:
  hbbs:
    image: ghcr.io/${IMAGE_OWNER}/remotepilot-relay:latest
    container_name: remotepilot-hbbs
    command: hbbs -r \${RELAY_HOST:?请设置 RELAY_HOST 为您的自有域名} -k _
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
    image: ghcr.io/${IMAGE_OWNER}/remotepilot-relay:latest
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
    image: ghcr.io/${IMAGE_OWNER}/remotepilot-api:latest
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

echo "=== [3/5] 写入 Caddyfile 与环境配置 ==="
if [ "$LUCKY_PORT" != "0" ]; then
cat > "$TARGET_DIR/Caddyfile" <<'CADDY'
{
	admin off
	auto_https off
	servers {
		trusted_proxies static 127.0.0.1/32 ::1/128
	}
}

http://:{$LUCKY_PORT:21180} {
	bind 127.0.0.1
	handle /peer-pk* {
		respond "Not Found" 404
	}
	handle /ws/id {
		reverse_proxy 127.0.0.1:21118 {
			header_up X-Real-IP {client_ip}
			flush_interval -1
		}
	}
	handle /ws/relay {
		reverse_proxy 127.0.0.1:21119 {
			header_up X-Real-IP {client_ip}
			flush_interval -1
		}
	}
	handle /readyz/relay {
		rewrite * /readyz
		reverse_proxy 127.0.0.1:21121
	}
	handle /rendezvous/pubkey {
		rewrite * /pubkey
		reverse_proxy 127.0.0.1:21122
	}
	handle /api/* {
		reverse_proxy 127.0.0.1:21120 {
			request_buffers 600KiB
			transport http {
				keepalive 20s
			}
		}
	}
	handle /q/* {
		reverse_proxy 127.0.0.1:21120 {
			request_buffers 600KiB
			transport http {
				keepalive 20s
			}
			header_up X-Tether-Accel 1
			@accel header X-Accel-Redirect *
			handle_response @accel {
				root * /var/lib/tether-api
				rewrite * {rp.header.X-Accel-Redirect}
				header Content-Type {rp.header.Content-Type}
				header Content-Disposition {rp.header.Content-Disposition}
				header Cache-Control no-store
				header X-Content-Type-Options nosniff
				file_server
			}
		}
	}
	handle /download/* {
		@index path_regexp ^/download/[a-z0-9-]+/(releases(-v2)?|monitor)\.json$
		handle @index {
			reverse_proxy 127.0.0.1:21120 {
				request_buffers 600KiB
				transport http {
					keepalive 20s
				}
			}
		}
		handle {
			root * /var/lib/tether-api
			@manifest path */latest.json
			header @manifest Cache-Control "no-cache"
			file_server
		}
	}
	handle / {
		root * /var/lib/tether-api/download
		@page file /index.html
		handle @page {
			rewrite * /index.html
			file_server
		}
		handle {
			respond "RemotePilot relay ready" 200
		}
	}
	handle {
		respond "RemotePilot relay ready" 200
	}
}
CADDY
fi

cat > "$TARGET_DIR/server.env" <<EOF
RELAY_HOST=${DOMAIN}
TURN=1
TURN_MAX_ALLOCATIONS=64
TURN_MAX_ALLOCATIONS_PER_IP=16
TURN_BANDWIDTH_MBPS=32
LUCKY_PORT=${LUCKY_PORT}
EOF
chmod 0640 "$TARGET_DIR/server.env"
ln -sf server.env "$TARGET_DIR/.env"

if [ ! -f "$TARGET_DIR/api.env" ]; then
cat > "$TARGET_DIR/api.env" <<EOF
ADMIN_PUB_KEY=${ADMIN_PUB_KEY}
TETHER_SIG_V1=off
AUDIT_RETENTION_DAYS=90
AUDIT_MAX_MB=50
TEAM_AUDIT_RETENTION_DAYS=90
TEAM_AUDIT_MAX_MB=512
STATUS=on
STATUS_MAX_DEVICES=5000
EOF
fi
chmod 0640 "$TARGET_DIR/api.env"

cat > "$TARGET_DIR/verify.sh" <<'VERIFY'
#!/usr/bin/env bash
set -euo pipefail
DOMAIN="${1:-}"
[ -n "$DOMAIN" ] || { echo "用法: bash /docker/remotePilot/verify.sh <您的域名>" >&2; exit 1; }
echo "=== [1/5] 容器运行状态 ==="
docker ps --filter "name=remotepilot-" --format "table {{.Names}}\t{{.Status}}\t{{.Image}}"
echo "=== [2/5] 本地健康端口 (hbbs :21122 / hbbr :21121) ==="
curl -fsS http://127.0.0.1:21122/readyz && echo ""
curl -fsS http://127.0.0.1:21121/readyz && echo ""
echo "=== [3/5] 公网 HTTPS 路由检查 ==="
curl -fsSI "https://${DOMAIN}/" | head -n 5
echo -n "公钥端点 (/rendezvous/pubkey): "
curl -fsS "https://${DOMAIN}/rendezvous/pubkey" && echo ""
echo -n "中继就绪 (/readyz/relay): "
curl -fsS "https://${DOMAIN}/readyz/relay" && echo ""
echo "=== [4/5] 安全隔离检查 (/peer-pk 严禁公网可达) ==="
CODE="$(curl -s -o /dev/null -w "%{http_code}" "https://${DOMAIN}/peer-pk/123456789")"
if [ "$CODE" = "200" ]; then echo "严重警告: /peer-pk 公网返回 200！" >&2; exit 1; else echo "通过: /peer-pk 返回 HTTP ${CODE}"; fi
echo "=== [5/5] UDP 21116 监听检查 (STUN/TURN) ==="
command -v ss >/dev/null 2>&1 && (ss -lunp | grep ":21116" || echo "警告: 未检测到 UDP 21116") || true
echo "=== 自检完成 ==="
VERIFY
chmod +x "$TARGET_DIR/verify.sh"

echo "=== [4/5] 放行防火墙 UDP 21116 (STUN/TURN) ==="
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 21116/udp comment 'RemotePilot STUN/TURN'
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-port=21116/udp
  firewall-cmd --reload
fi

echo "=== [5/5] 拉取 GHCR 预构建镜像并启动容器 ==="
cd "$TARGET_DIR"
docker compose pull
docker compose up -d

echo "等待 hbbs 生成服务器密钥..."
for i in $(seq 1 30); do
  [ -s "$TARGET_DIR/data/relay/id_ed25519.pub" ] && break
  sleep 1
done

echo ""
echo "================================================================="
echo "RemotePilot 服务端部署完成！(零编译 GHCR 模式)"
echo "运行目录: ${TARGET_DIR}"
echo "域名 (TETHER_SERVER): ${DOMAIN}"
if [ -s "$TARGET_DIR/data/relay/id_ed25519.pub" ]; then
  echo "服务器公钥 (TETHER_PUB_KEY): $(cat "$TARGET_DIR/data/relay/id_ed25519.pub")"
else
  echo "警告: 尚未检测到 id_ed25519.pub，请执行 docker logs remotepilot-hbbs 排查。"
fi
echo "私钥位置（请离线备份，严禁泄露）: ${TARGET_DIR}/data/relay/id_ed25519"
echo "Lucky 反代配置: ${DOMAIN} (443 HTTPS) -> http://127.0.0.1:${LUCKY_PORT}"
echo "一键自检: bash ${TARGET_DIR}/verify.sh ${DOMAIN}"
echo "后续升级: cd ${TARGET_DIR} && docker compose pull && docker compose up -d"
echo "================================================================="
