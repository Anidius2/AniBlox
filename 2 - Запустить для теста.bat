@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AniBlox — тестовый запуск
if not exist node_modules (echo Сначала запусти "1 - Установить зависимости.bat". & pause & exit /b 1)
echo Первый запуск собирает Rust-часть — это может занять 5-15 минут. Дальше быстрее.
echo Весь вывод пишется в dev-log.txt — Claude прочитает его сам.
echo Чтобы остановить, закрой это окно.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$OutputEncoding=[Console]::OutputEncoding=[Text.Encoding]::UTF8; npm run tauri dev 2>&1 | ForEach-Object { \"$_\" } | Tee-Object -FilePath 'dev-log.txt'"
echo.
echo Если была ошибка — просто напиши Claude, лог лежит в dev-log.txt.
pause
