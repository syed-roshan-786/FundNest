$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location "$dir\server"
Write-Host "Installing dependencies..." -ForegroundColor Yellow
py -3.12 -m pip install -r requirements.txt --quiet
Write-Host ""
Write-Host "Starting FundsNest on http://localhost:5000" -ForegroundColor Green
py -3.12 app.py
