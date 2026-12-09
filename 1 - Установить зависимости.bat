@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AniBlox — установка зависимостей
where node >nul 2>nul || (echo Не найден Node.js. Установи его с nodejs.org и запусти снова. & pause & exit /b 1)
where cargo >nul 2>nul || (echo Не найден Rust. Установи его с rustup.rs и запусти снова. & pause & exit /b 1)
echo Устанавливаю пакеты интерфейса (npm install)...
call npm install
if errorlevel 1 (echo. & echo Ошибка npm install — пришли текст выше Claude. & pause & exit /b 1)
echo.
echo Готово. Теперь можно запускать "2 - Запустить для теста.bat".
pause
