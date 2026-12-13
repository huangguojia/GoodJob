#!/bin/bash
# GoodJob CRM 一键常驻启动
#
# 作用：把后端(4188)与前端(5188)注册进 launchd 托管。
#       托管后 KeepAlive 会看住进程（挂了自动拉起），RunAtLoad 让它登录即启动，
#       关掉终端、退出编辑器都不影响，以后开机会自动跑起来。
#
# 用法：双击本文件即可。看到「已常驻」就能关掉窗口。

set -u
UID_NUM=$(id -u)
AGENTS="$HOME/Library/LaunchAgents"
PROJECT="$HOME/Desktop/GoodJob/GoodJob_private"

echo "== GoodJob CRM 服务启动 =="
echo

# 1) 释放端口：只清理属于本项目的残留监听进程，不动其它程序
for port in 4188 5188; do
  pid=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1)
  if [ -n "${pid:-}" ]; then
    if lsof -p "$pid" 2>/dev/null | grep -q "GoodJob_private"; then
      kill "$pid" 2>/dev/null && echo "· 释放端口 ${port}（旧进程 ${pid}）"
    else
      echo "！端口 ${port} 被其它程序占用（pid ${pid}），请先关掉它再运行本文件"
    fi
  fi
done
sleep 2

# 2) 交给 launchd 托管
echo
for label in com.goodjob.crm.backend com.goodjob.crm.frontend; do
  plist="$AGENTS/$label.plist"
  if [ ! -f "$plist" ]; then
    echo "！缺少 $plist，跳过 $label"
    continue
  fi
  launchctl bootout "gui/$UID_NUM/$label" 2>/dev/null
  if launchctl bootstrap "gui/$UID_NUM" "$plist" 2>/dev/null; then
    echo "· $label 已托管"
  elif launchctl kickstart -k "gui/$UID_NUM/$label" 2>/dev/null; then
    echo "· $label 已重启（原本就在托管中）"
  else
    echo "！$label 托管失败，日志见 ~/.goodjob-crm/logs/"
  fi
done

# 3) 等待并验收
echo
b=000
f=000
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  b=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:4188/ 2>/dev/null)
  f=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:5188/ 2>/dev/null)
  if [ "$b" = "200" ] && [ "$f" = "200" ]; then break; fi
  sleep 2
done

echo "后端 4188 => ${b:-000}"
echo "前端 5188 => ${f:-000}"
echo
if [ "$b" = "200" ] && [ "$f" = "200" ]; then
  echo "✓ 已常驻：挂掉会自动拉起，开机会自动启动，无需再双击本文件。"
  echo "  访问 http://127.0.0.1:5188/"
else
  echo "× 未完全启动，请看 ~/.goodjob-crm/logs/backend.err.log 与 frontend.err.log"
fi
echo
echo "（本窗口可以关闭）"
