@echo off
chcp 65001 >nul
setlocal

set "PY_CMD="
for %%P in (
  "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
  "%USERPROFILE%\miniconda3\python.exe"
  "python"
) do (
  %%~P -c "import garmin_personal_mcp, garmin_personal_api, requests" >nul 2>&1
  if not errorlevel 1 (
    set "PY_CMD=%%~P"
    goto :run
  )
)

echo [錯誤] 找不到已安裝 garmin_personal_mcp 的 Python 環境。
echo 請在專案根目錄執行：pip install -e .
pause
exit /b 1

:run
"%PY_CMD%" "%~dp0serve.py" --lan --auto-sync
pause
