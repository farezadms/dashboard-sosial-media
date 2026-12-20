@echo off
title Dashboard Pengaturan Sosial Media - Desktop Launcher
color 0B
cd /d "%~dp0"

echo ===================================================================
echo   DASHBOARD PENGATURAN SOSIAL MEDIA STASIUN GEOFISIKA SAUMLAKI
echo   Mode Aplikasi Desktop (Tanpa Address Bar)
echo ===================================================================
echo.

set "PYTHON_CMD="
where python >nul 2>&1
if %errorlevel%==0 set "PYTHON_CMD=python"
if not defined PYTHON_CMD (
    where py >nul 2>&1
    if %errorlevel%==0 set "PYTHON_CMD=py -3"
)
if not defined PYTHON_CMD (
    echo [ERROR] Python tidak terdeteksi. Install Python 3.10+ terlebih dahulu.
    pause
    exit /b 1
)

if not exist "venv\Scripts\python.exe" (
    echo [STEP] Membuat virtual environment lokal...
    %PYTHON_CMD% -m venv venv
    if %errorlevel% neq 0 (
        echo [ERROR] Gagal membuat venv.
        pause
        exit /b 1
    )
)

echo [STEP] Memeriksa dependensi...
"venv\Scripts\python.exe" -m pip install -r requirements.txt >nul 2>&1

echo [OK] Menjalankan jendela aplikasi desktop...
start "" "venv\Scripts\pythonw.exe" desktop_app.py
if %errorlevel% neq 0 (
    start "" /min "venv\Scripts\python.exe" desktop_app.py
)
exit /b 0
