@echo off
:: Garmin x Strava 本機儀錶板一鍵啟動腳本（區網連線＋自動排程同步）
chcp 65001 >nul
setlocal

set "PY_CMD="
for %%P in (
  "python"
  "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
  "%USERPROFILE%\miniconda3\python.exe"
) do (
  "%%~P" -c "import garmin_personal_mcp, garmin_personal_api, requests" >nul 2>&1
  if not errorlevel 1 (
    set "PY_CMD=%%~P"
    goto :run
  )
)

echo [Error] Cannot find Python with garmin_personal_mcp installed.
echo Please run: pip install -e .
pause
exit /b 1

:run
"%PY_CMD%" "%~dp0serve.py" --lan --auto-sync
pause
