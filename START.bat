@echo off
echo ========================================
echo  FundsNest - Starting...
echo ========================================
cd /d "%~dp0server"
echo Installing dependencies...
py -3.12 -m pip install -r requirements.txt --quiet
echo.
echo Starting on http://localhost:5000
py -3.12 app.py
pause
