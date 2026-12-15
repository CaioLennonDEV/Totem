@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "PORT=8080"

echo ==================================================
echo   ROBO V1 // ORBITA VR - SERVIDOR E TUNEL
echo ==================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Node.js nao encontrado no PATH.
    echo Instale o Node.js antes de executar este script.
    pause
    exit /b 1
)

:check_port
node -e "const http=require('http');const p=Number(process.argv[1]);const req=http.get({host:'127.0.0.1',port:p,path:'/api/health',timeout:800},(res)=>{let d='';res.on('data',(c)=>{d+=c;});res.on('end',()=>{try{const j=JSON.parse(d);process.exit(res.statusCode===200&&j.app==='robo-v1-vr'?0:2);}catch{process.exit(2);}});});req.on('error',(e)=>process.exit(e.code==='ECONNREFUSED'?1:2));req.on('timeout',()=>{req.destroy();process.exit(2);});" %PORT% >nul 2>&1
if errorlevel 2 (
    if %PORT% LSS 8090 (
        echo [AVISO] Porta %PORT% ocupada por outro servico ^(nao e o Robo V1 VR^). Tentando proxima porta...
        set /a PORT+=1
        goto check_port
    )
    echo [ERRO] Nenhuma porta disponivel entre 8080 e 8090.
    pause
    exit /b 1
)
if errorlevel 1 (
    echo [1/2] Iniciando servidor local na porta %PORT%...
    start "Servidor VR - Porta %PORT%" cmd /k "set PORT=%PORT%&& node server.mjs"
    node -e "const http=require('http');const p=Number(process.argv[1]);const end=Date.now()+6000;function poll(){const req=http.get({host:'127.0.0.1',port:p,path:'/api/health',timeout:600},(res)=>{let d='';res.on('data',(c)=>{d+=c;});res.on('end',()=>{try{const j=JSON.parse(d);if(res.statusCode===200&&j.app==='robo-v1-vr')process.exit(0);}catch{}retry();});});req.on('error',retry);req.on('timeout',()=>{req.destroy();retry();});}function retry(){if(Date.now()>=end)process.exit(1);setTimeout(poll,300);}poll();" %PORT% >nul 2>&1
    if errorlevel 1 (
        echo [AVISO] Servidor ainda inicializando na porta %PORT%; continuando com o tunel...
    )
) else (
    echo [1/2] Servidor local Robo V1 ja esta rodando na porta %PORT%.
)

set "CLOUDFLARED="
if exist "%~dp0cloudflared.exe" set "CLOUDFLARED=%~dp0cloudflared.exe"
if not defined CLOUDFLARED if exist "%~dp0..\totem-ambiente-vr\cloudflared.exe" set "CLOUDFLARED=%~dp0..\totem-ambiente-vr\cloudflared.exe"
if not defined CLOUDFLARED if exist "%~dp0..\totem-acelerador-ideias\cloudflared.exe" set "CLOUDFLARED=%~dp0..\totem-acelerador-ideias\cloudflared.exe"
if not defined CLOUDFLARED (
    for /f "delims=" %%I in ('where cloudflared 2^>nul') do if not defined CLOUDFLARED set "CLOUDFLARED=%%I"
)

echo.
if defined CLOUDFLARED (
    echo [2/2] Iniciando tunel Cloudflare para http://127.0.0.1:%PORT%...
    echo.
    echo   - No PC:      http://localhost:%PORT%
    echo   - No celular: aguarde o QR Code aparecer ao final abaixo
    echo   - Para encerrar o tunel, feche esta janela ou pressione Ctrl+C.
    echo.
    node "%~dp0tunnel.mjs" %PORT% "%CLOUDFLARED%"
) else (
    echo [AVISO] cloudflared.exe nao encontrado. Usando fallback via SSH localhost.run...
    echo   - No PC:      http://localhost:%PORT%
    echo   - No celular: aguarde o QR Code aparecer abaixo
    echo.
    node "%~dp0tunnel.mjs" %PORT% ""
)

echo.
pause
