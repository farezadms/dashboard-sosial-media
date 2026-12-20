@echo off
title Dashboard Pengaturan Sosial Media Stasiun Geofisika Saumlaki
color 0B

cd /d "%~dp0"

echo ===================================================================
echo   DASHBOARD PENGATURAN SOSIAL MEDIA STASIUN GEOFISIKA SAUMLAKI
echo ===================================================================
echo.

set "PYTHON_CMD="

where python >nul 2>&1
if %errorlevel%==0 set "PYTHON_CMD=python"
if defined PYTHON_CMD goto :VERIFY_PYTHON

where py >nul 2>&1
if %errorlevel%==0 set "PYTHON_CMD=py -3"
if defined PYTHON_CMD goto :VERIFY_PYTHON

if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" set "PYTHON_CMD=%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
if defined PYTHON_CMD goto :VERIFY_PYTHON
if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYTHON_CMD=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if defined PYTHON_CMD goto :VERIFY_PYTHON
if exist "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" set "PYTHON_CMD=%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
if defined PYTHON_CMD goto :VERIFY_PYTHON
if exist "%LOCALAPPDATA%\Programs\Python\Python310\python.exe" set "PYTHON_CMD=%LOCALAPPDATA%\Programs\Python\Python310\python.exe"
if defined PYTHON_CMD goto :VERIFY_PYTHON

goto :INSTALL_PYTHON

:VERIFY_PYTHON
%PYTHON_CMD% --version >nul 2>&1
if %errorlevel%==0 goto :PYTHON_FOUND
set "PYTHON_CMD="

:INSTALL_PYTHON
echo [INFO] Environment Python tidak terdeteksi di PC ini.
echo [INFO] Memulai instalasi Python 3.12 secara otomatis...
echo        Pastikan koneksi internet aktif, mohon tunggu...
echo.

where winget >nul 2>&1
if %errorlevel%==0 (
    echo [STEP] Mencoba install Python via winget...
    winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements --silent
)

if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYTHON_CMD=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if defined PYTHON_CMD goto :PYTHON_FOUND

echo [STEP] Mengunduh installer resmi Python 3.12.7 dari python.org...
set "PY_INSTALLER=%TEMP%\python-3.12.7-amd64.exe"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.12.7/python-3.12.7-amd64.exe' -OutFile '%PY_INSTALLER%'"

if not exist "%PY_INSTALLER%" (
    echo [ERROR] Gagal mengunduh Python. Periksa koneksi internet Anda.
    pause
    exit /b 1
)

echo [STEP] Menginstal Python secara otomatis...
"%PY_INSTALLER%" /quiet InstallAllUsers=0 PrependPath=1 Include_test=0
del "%PY_INSTALLER%" >nul 2>&1

if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" (
    set "PYTHON_CMD=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
    goto :PYTHON_FOUND
)

echo [ERROR] Instalasi Python selesai tetapi python.exe belum terdeteksi.
echo         Tutup jendela ini dan jalankan ulang JALANKAN_APLIKASI.bat.
pause
exit /b 1

:PYTHON_FOUND
echo [OK] Python terdeteksi: %PYTHON_CMD%
%PYTHON_CMD% --version
echo.

if exist "venv\Scripts\python.exe" goto :INSTALL_DEPS

echo [STEP] Membuat virtual environment lokal...
%PYTHON_CMD% -m venv venv
if %errorlevel% neq 0 (
    echo [ERROR] Gagal membuat virtual environment.
    pause
    exit /b 1
)

:INSTALL_DEPS
echo [STEP] Memeriksa dan memasang dependensi Flask dan Requests...
"venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>&1
"venv\Scripts\python.exe" -m pip install -r requirements.txt
if %errorlevel% neq 0 (
    echo [ERROR] Gagal memasang library dari requirements.txt.
    pause
    exit /b 1
)

echo.
echo [OK] Semua siap! Membuka Dashboard di browser...
echo      URL: http://127.0.0.1:5050
echo      Jangan tutup jendela hitam ini selama aplikasi digunakan.
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && 
echo [INFO] Memeriksa apakah server sudah berjalan di port 5050...
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":5050 " ^| findstr "LISTENING"') do (
    if not "%%a"=="0" (
        echo [INFO] Menutup server lama ^(PID %%a^) untuk restart...
        taskkill /F /PID %%a >nul 2>&1
    )
)
timeout /t 1 /nobreak >nul

start http://127.0.0.1:5050"
"venv\Scripts\python.exe" app.py

echo.
echo [INFO] Server berhenti.
pause
