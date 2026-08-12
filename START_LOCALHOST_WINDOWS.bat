@echo off
title CSEC.303 - Pixel Art Creator
cd /d "%~dp0"
echo.
echo CSEC.303 - Pixel Art Creator is starting at http://localhost:8000
echo Press Ctrl+C to stop the local server.
echo.
where py >nul 2>nul
if %errorlevel%==0 (
    start "" http://localhost:8000
    py -m http.server 8000
) else (
    start "" http://localhost:8000
    python -m http.server 8000
)
pause
