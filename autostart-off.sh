#!/usr/bin/env bash
# Tắt tự khởi động cùng máy
cd "$(dirname "$0")" || exit 1
exec node autostart.js off "$@"
