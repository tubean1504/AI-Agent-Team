#!/usr/bin/env bash
# macOS: nhấp đúp file này trong Finder để chạy AI Dev Team (mở Terminal).
cd "$(dirname "$0")" || exit 1
# Terminal mở từ Finder có thể thiếu PATH của Homebrew / nvm
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"
bash ./start.sh "$@"
status=$?
[ $status -ne 0 ] && read -r -p "Nhấn Enter để đóng..."
exit $status
