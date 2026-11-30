#!/usr/bin/env bash
# Antigravity 中文化一键脚本（macOS / Linux）
set -u
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 22 及以上版本：https://nodejs.org/"
  exit 1
fi

while true; do
  echo ""
  echo "=========================================="
  echo "         Antigravity 中文化助手"
  echo "=========================================="
  echo "  [1] 一键启动中文化客户端（首次使用选这个）"
  echo "  [2] 持续守护（刷新/新窗口自动重新汉化；客户端忘带参数启动时自动接力补参，Ctrl+C 退出）"
  echo "  [3] 附加到已在运行的客户端"
  echo "  [4] 查看状态"
  echo "  [5] 移除汉化（重开页面即恢复英文）"
  echo "  [6] 修复启动入口（让桌面图标自带调试参数，Linux 有效；macOS 请用 [2]）"
  echo "  [7] 切换中/英（原地切换，不重载页面）"
  echo "  [0] 退出"
  echo "------------------------------------------"
  read -rp "请输入数字后按回车: " choice
  case "$choice" in
    1) node cli.js launch ;;
    2) node cli.js watch ;;
    3) node cli.js attach ;;
    4) node cli.js status ;;
    5) node cli.js detach ;;
    6) node cli.js shortcut ;;
    7)
      read -rp "切到哪个语言？[zh/en/直接回车=切换] " lang
      case "${lang:-}" in
        zh) node cli.js toggle --zh ;;
        en) node cli.js toggle --en ;;
        *) node cli.js toggle ;;
      esac
      ;;
    0) exit 0 ;;
    *) echo "[提示] 请输入 0-7 的数字。" ;;
  esac
done
