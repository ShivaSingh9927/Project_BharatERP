@echo off
setlocal
title BharatERP - Local development
cd /d "%~dp0app"
if errorlevel 1 goto fail
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install a supported Node.js version, then rerun.
  goto fail
)
where npm >nul 2>nul
if errorlevel 1 goto fail
if not exist ".env" (
  copy ".env.example" ".env" >nul
  if errorlevel 1 goto fail
)
if not exist "node_modules\.bin\tsx.cmd" (
  call npm ci
  if errorlevel 1 goto fail
)
echo Checking that the configured database is local...
node --import tsx src/db/localPreview.ts validate
if errorlevel 1 goto fail
echo Starting the development database with Docker...
call docker compose up -d
if errorlevel 1 (
  echo Start Docker Desktop and wait until it reports that the engine is running.
  goto fail
)
node --import tsx src/db/wait.ts
if errorlevel 1 goto fail
echo Applying pending migrations...
node --import tsx src/db/migrate.ts
if errorlevel 1 goto fail
node --import tsx src/db/localPreview.ts seed-if-empty
if errorlevel 1 goto fail
set "WHATSAPP_LOCAL_PREVIEW=1"
set "GST_LOCAL_PREVIEW=1"
set "PORT=4321"
echo.
echo Full ERP will be available at http://127.0.0.1:4321/
echo WhatsApp: http://127.0.0.1:4321/whatsapp
echo Open the URL only after the review server prints that it is running.
echo Keep this terminal open. Press Ctrl+C to stop.
echo.
node --import tsx src/web/server.ts
if errorlevel 1 goto fail
goto done

:fail
echo.
echo BharatERP did not start. Read the error above or share a screenshot.
echo No database reset or deletion has been performed.
pause
exit /b 1

:done
echo Server stopped.
pause
