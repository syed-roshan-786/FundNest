#!/bin/bash
cd "$(dirname "$0")/server"
echo "Installing dependencies..."
python3 -m pip install -r requirements.txt --quiet 2>/dev/null || python -m pip install -r requirements.txt --quiet
echo "Starting FundsNest on http://localhost:5000"
python3 app.py || python app.py
