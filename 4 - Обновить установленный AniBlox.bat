@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AniBlox — обновить установленный AniBlox
if not exist node_modules (echo Сначала запусти "1 - Установить зависимости.bat". & pause & exit /b 1)

echo Собираю новую версию. Это займёт несколько минут.
call npm run tauri build
if errorlevel 1 (echo. & echo Сборка упала — скопируй текст ошибки выше и пришли Claude. & pause & exit /b 1)

set "SETUP="
for /f "delims=" %%f in ('dir /b /o-d "src-tauri\target\release\bundle\nsis\*-setup.exe" 2^>nul') do if not defined SETUP set "SETUP=%~dp0src-tauri\target\release\bundle\nsis\%%f"
if not defined SETUP (echo Не нашёл установщик. & pause & exit /b 1)

echo Закрываю AniBlox...
taskkill /IM AniBlox.exe /F >nul 2>&1
timeout /t 2 /nobreak >nul

echo Устанавливаю %SETUP%
start "" /wait "%SETUP%" /P
start "" "%LOCALAPPDATA%\AniBlox\AniBlox.exe"
echo.
echo Готово! AniBlox обновлён и запущен.
timeout /t 4 >nul
