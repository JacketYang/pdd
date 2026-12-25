@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install the LTS version from https://nodejs.org/ and run again.
  pause
  exit /b 1
)

if not exist "node_modules\tsx" (
  echo First run: installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your network / proxy, then run again.
    pause
    exit /b 1
  )
)

call npm start
echo.
pause
