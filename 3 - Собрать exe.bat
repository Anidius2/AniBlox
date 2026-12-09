@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AniBlox — сборка установщика
if not exist node_modules (echo Сначала запусти "1 - Установить зависимости.bat". & pause & exit /b 1)
echo Собираю релизную версию. Это займёт 5-20 минут на первой сборке.
call npm run tauri build
if errorlevel 1 (echo. & echo Сборка упала — скопируй текст ошибки выше и пришли Claude. & pause & exit /b 1)
echo.
echo Готово! Открываю папку с установщиком...
explorer "%~dp0src-tauri\target\release\bundle\nsis"
pause
