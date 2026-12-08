#!/bin/bash
# 把专注清单（Focus To-Do）的账号密码存进 macOS Keychain。
# 密码输入不回显，不会出现在终端输出或对话里。
set -euo pipefail

SERVICE="focuslist-mcp"

read -r -p "专注清单账号（邮箱或手机号）: " ACCOUNT
read -r -s -p "密码（输入不回显）: " PASSWORD
echo
if [ -z "$ACCOUNT" ] || [ -z "$PASSWORD" ]; then
  echo "账号或密码为空，未写入。"
  exit 1
fi

security add-generic-password -U -s "$SERVICE" -a "$ACCOUNT" -w "$PASSWORD" >/dev/null
security add-generic-password -U -s "$SERVICE-account" -a "$SERVICE" -w "$ACCOUNT" >/dev/null
unset PASSWORD

echo "已写入 Keychain：service=$SERVICE account=$ACCOUNT"
echo "验证账号读取：$(security find-generic-password -s "$SERVICE-account" -w)"
echo "密码长度：$(security find-generic-password -s "$SERVICE" -a "$ACCOUNT" -w | tr -d '\n' | wc -c | tr -d ' ') 个字符（内容不显示）"
