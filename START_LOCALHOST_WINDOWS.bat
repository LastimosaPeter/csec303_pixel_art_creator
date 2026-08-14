@echo off
setlocal
title CSEC.303 - Pixel Art Creator
cd /d "%~dp0"

echo.
echo Starting the CSEC.303 Pixel Art Creator from:
echo %CD%
echo.
echo If an older localhost server is still running, this launcher will automatically
echo use the next available port so you do not see an older copy of the site.
echo.

where py >nul 2>nul
if %errorlevel%==0 (
    py "%~dp0local_server.py" 8000
) else (
    where python >nul 2>nul
    if %errorlevel%==0 (
        python "%~dp0local_server.py" 8000
    ) else (
        echo ERROR: Python was not found on this computer.
        echo Install Python 3, then run this launcher again.
        pause
        exit /b 1
    )
)

pause
