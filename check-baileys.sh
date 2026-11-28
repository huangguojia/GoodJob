#!/bin/bash
set -euo pipefail

echo "========== [1] 检测 7897 代理端口 =========="
if curl -s --connect-timeout 3 http://127.0.0.1:7897 >/dev/null; then
  echo "✅ 代理 127.0.0.1:7897 连通正常"
else
  echo "❌ 代理 127.0.0.1:7897 无法访问！Baileys 会卡在 connecting"
fi

echo -e "\n========== [2] 检测 CRM 5188 服务 =========="
if curl -s --connect-timeout 3 http://127.0.0.1:5188 >/dev/null; then
  echo "✅ CRM 5188 服务正常可访问"
else
  echo "❌ CRM 5188 服务未启动"
fi

echo -e "\n========== [3] 检测 raw.githubusercontent.com（走代理） =========="
if curl -s --connect-timeout 5 -x http://127.0.0.1:7897 https://raw.githubusercontent.com >/dev/null; then
  echo "✅ 通过代理访问 raw.githubusercontent.com 正常"
else
  echo "❌ 代理无法连通 raw.githubusercontent.com，Baileys 拉取版本会失败"
fi

echo -e "\n========== [4] 读取 .env.development.local 关键配置 =========="
ENV_PATH="./config/.env.development.local"
if [ -f "$ENV_PATH" ]; then
  grep -E "WHATSAPP_OFFICIAL_ONLY|WHATSAPP_ENABLE_WEB_SCAN|BAILEYS_PROXY_URL" "$ENV_PATH"
else
  echo "⚠️ 未找到 $ENV_PATH"
fi

echo -e "\n========== [5] 端口占用快速检查 =========="
echo "7897 端口占用："
lsof -i :7897 || echo "无进程占用7897"
echo "5188 端口占用："
lsof -i :5188 || echo "无进程占用5188"

echo -e "\n========== 自检完成 =========="
