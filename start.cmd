@echo off
rem Windows: double-click to start crowd-watch and open it in the browser. Close the window to stop.
cd /d "%~dp0"
if "%PORT%"=="" set PORT=8787
where node >nul 2>nul || (echo Node.js 18 or newer is required: https://nodejs.org & pause & exit /b 1)
curl -s -o nul "http://localhost:%PORT%/api/state" 2>nul && (start "" "http://localhost:%PORT%" & exit /b 0)
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start "" http://localhost:%PORT%"
node server.mjs
pause
