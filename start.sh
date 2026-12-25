#!/usr/bin/env bash
# macOS / Linux / 开发环境启动脚本。Windows 用户直接双击 start.bat
set -euo pipefail
cd "$(dirname "$0")"
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js not found. Install the LTS version from https://nodejs.org/"
  exit 1
fi

if [ ! -d node_modules/tsx ]; then
  echo "First run: installing dependencies..."
  npm install
fi

npm start
