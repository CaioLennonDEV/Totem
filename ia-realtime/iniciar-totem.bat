@echo off
chcp 65001 >nul
setlocal

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

set "FASTAPI_DIR=%ROOT_DIR%\..\api-fastapi"
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "FRONTEND_DIR=%ROOT_DIR%\frontend"
set "CLOUDFLARED_EXE=%ROOT_DIR%\..\..\[DEL] totem-ambiente-vr\cloudflared.exe"

echo ==================================================
echo   Iniciando Totem Interativo (Todos os Servicos)
echo ==================================================
echo.

set "FASTAPI_PY=C:\Users\caiolfv\AppData\Local\Programs\Python\Python310\python.exe"
if exist "%FASTAPI_DIR%\.venv\Scripts\python.exe" set "FASTAPI_PY=%FASTAPI_DIR%\.venv\Scripts\python.exe"
if not exist "%FASTAPI_PY%" set "FASTAPI_PY=python"

echo [1/4] Subindo API FastAPI (porta 8001)...
start "Totem API (8001)" cmd /k "cd /d "%FASTAPI_DIR%" && set PORT=8001 && "%FASTAPI_PY%" -m uvicorn main:app --host 127.0.0.1 --port 8001"

echo [2/4] Subindo Backend Realtime (porta 8000)...
set "BACKEND_PY=%BACKEND_DIR%\.venv\Scripts\python.exe"
if not exist "%BACKEND_PY%" set "BACKEND_PY=%ROOT_DIR%\..\..\3totem-realtime\backend\.venv\Scripts\python.exe"
if not exist "%BACKEND_PY%" set "BACKEND_PY=%FASTAPI_PY%"
start "Totem Backend (8000)" cmd /k "cd /d "%BACKEND_DIR%" && "%BACKEND_PY%" -m uvicorn app.main:app --reload --port 8000"

echo [3/4] Subindo Frontend Vite (porta 5173)...
start "Totem Frontend (5173)" cmd /k "cd /d "%FRONTEND_DIR%" && npm.cmd run dev"

if exist "%CLOUDFLARED_EXE%" (
    echo [4/4] Subindo Tunel Cloudflare...
    start "Totem Cloudflare Tunnel" cmd /k ""%CLOUDFLARED_EXE%" tunnel --url http://127.0.0.1:5173"
) else (
    echo [4/4] AVISO: cloudflared.exe nao encontrado em "%CLOUDFLARED_EXE%".
)

echo.
echo Tudo iniciado em janelas separadas!
echo - Local: http://localhost:5173
echo - Link publico: veja a URL https://*.trycloudflare.com na janela "Totem Cloudflare Tunnel".
echo - Para encerrar tudo de uma vez, execute: parar-totem.bat
echo.
pause
