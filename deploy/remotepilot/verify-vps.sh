#!/usr/bin/env bash
# RemotePilot 德国 VPS 部署后一键自检脚本
# 用法: bash deploy/remotepilot/verify-vps.sh <您的域名>
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  echo "用法: bash deploy/remotepilot/verify-vps.sh <您的域名>" >&2
  exit 1
fi

echo "=== [1/5] 容器运行状态 ==="
docker ps --filter "name=remotepilot-" --format "table {{.Names}}\t{{.Status}}\t{{.Image}}"

echo "=== [2/5] 本地健康端口检查 (hbbs :21122 / hbbr :21121) ==="
curl -fsS http://127.0.0.1:21122/readyz && echo ""
curl -fsS http://127.0.0.1:21121/readyz && echo ""

echo "=== [3/5] 公网 HTTPS 证书与路由检查 ==="
curl -fsSI "https://${DOMAIN}/" | head -n 5
echo -n "公钥端点 (/rendezvous/pubkey): "
curl -fsS "https://${DOMAIN}/rendezvous/pubkey" && echo ""
echo -n "中继就绪 (/readyz/relay): "
curl -fsS "https://${DOMAIN}/readyz/relay" && echo ""

echo "=== [4/5] 安全隔离检查 (/peer-pk 严禁公网可达) ==="
CODE="$(curl -s -o /dev/null -w "%{http_code}" "https://${DOMAIN}/peer-pk/123456789")"
if [ "$CODE" = "200" ]; then
  echo "严重警告: /peer-pk 居然从公网返回 200，请立即检查 Caddyfile！" >&2
  exit 1
else
  echo "通过: 公网访问 /peer-pk 返回 HTTP ${CODE}（未暴露）"
fi

echo "=== [5/5] UDP 21116 监听检查 (STUN/TURN) ==="
if command -v ss >/dev/null 2>&1; then
  ss -lunp | grep ":21116" || echo "警告: 未检测到 UDP 21116 监听"
else
  echo "跳过: 未安装 ss 工具"
fi

echo "=== 自检完成 ==="
