@echo off
title Build EXE - Dashboard Pengaturan Sosial Media
color 0A
cd /d "%~dp0"

if not exist "venv\Scripts\python.exe" (
    echo [ERROR] venv belum ada. Jalankan JALANKAN_APLIKASI.bat sekali dulu.
    pause
    exit /b 1
)

echo [STEP] Menginstall PyInstaller (jika belum ada)...
"venv\Scripts\python.exe" -m pip install --upgrade pyinstaller >nul 2>&1

echo [STEP] Membungkus aplikasi menjadi .exe (folder dist\DashboardSosmedBMKG)...
"venv\Scripts\python.exe" -m PyInstaller --noconfirm --onedir --windowed ^
  --name "DashboardSosmedBMKG" ^
  --add-data "templates;templates" ^
  --add-data "static;static" ^
  --add-data "sample_media;sample_media" ^
  desktop_app.py

echo.
echo [SELESAI] Cek folder dist\DashboardSosmedBMKG\DashboardSosmedBMKG.exe
pause
