@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [Error] Node.js not detected. Please install Node.js 22+ first: https://nodejs.org/
  pause
  exit /b 1
)

:menu
cls
echo ==========================================
echo         Antigravity 中文化助手
echo ==========================================
echo   [1] 一键启动中文化客户端（首次使用选这个）
echo   [2] 持续守护（刷新/新窗口自动重新汉化；忘带参数启动时自动接力补参，Ctrl+C 退出）
echo   [3] 附加到已在运行的客户端
echo   [4] 查看状态
echo   [5] 移除汉化（重开页面即恢复英文）
echo   [6] 修复启动入口（让桌面/开始菜单图标自带调试参数）
echo   [7] 切换中/英（原地切换，不重载页面）
echo   [0] 退出
echo ------------------------------------------
set "choice="
set /p choice=请输入数字后按回车:
if "%choice%"=="1" goto act_launch
if "%choice%"=="2" goto act_watch
if "%choice%"=="3" goto act_attach
if "%choice%"=="4" goto act_status
if "%choice%"=="5" goto act_detach
if "%choice%"=="6" goto act_shortcut
if "%choice%"=="7" goto act_toggle
if "%choice%"=="0" exit /b 0
echo [提示] 请输入 0-7 的数字。
pause
goto menu

:act_launch
node cli.js launch
echo.
pause
goto menu

:act_watch
echo [提示] 守护运行中按 Ctrl+C 会连脚本一起退出，之后重新双击本脚本即可。
node cli.js watch
echo.
pause
goto menu

:act_attach
node cli.js attach
echo.
pause
goto menu

:act_status
node cli.js status
echo.
pause
goto menu

:act_detach
node cli.js detach
echo.
pause
goto menu

:act_shortcut
node cli.js shortcut
echo.
pause
goto menu

:act_toggle
set "lang="
set /p lang=切到哪个语言？[zh/en/直接回车=切换]:
if "%lang%"=="zh" goto act_toggle_zh
if "%lang%"=="en" goto act_toggle_en
goto act_toggle_toggle

:act_toggle_zh
node cli.js toggle --zh
echo.
pause
goto menu

:act_toggle_en
node cli.js toggle --en
echo.
pause
goto menu

:act_toggle_toggle
node cli.js toggle
echo.
pause
goto menu
