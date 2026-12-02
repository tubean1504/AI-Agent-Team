#!/usr/bin/env bash
# Khởi động AI Dev Team trên Linux / Ubuntu / macOS:  bash start.sh   (máy chủ không màn hình: bash start.sh --no-browser)
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "[LỖI] Chưa cài Node.js 18+."
  echo "  Ubuntu/Debian: https://nodejs.org/en/download (hoặc: curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - && sudo apt-get install -y nodejs)"
  echo "  macOS:         brew install node   (hoặc tải tại https://nodejs.org)"
  exit 1
fi
exec node start.js "$@"
