@echo off
chcp 65001 >nul
echo Encerrando todos os servicos do Totem...

taskkill /FI "WINDOWTITLE eq Totem API (8001)*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq Totem Backend (8000)*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq Totem Frontend (5173)*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq Totem Cloudflare Tunnel*" /T /F >nul 2>&1

echo Servicos encerrados.
pause
