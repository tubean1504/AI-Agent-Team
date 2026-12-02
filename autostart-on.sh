#!/usr/bin/env bash
# Bật tự khởi động cùng máy (macOS: LaunchAgent · Linux: systemd user service)
cd "$(dirname "$0")" || exit 1
exec node autostart.js on "$@"
