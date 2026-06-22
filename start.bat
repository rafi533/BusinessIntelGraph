@echo off
SET PATH=C:\Claude\nodejs;%PATH%
cd /d C:\Claude\BusinessIntelPrivate
echo Starting Business Intel Graph...
echo Open browser at: http://localhost:3000
echo Press Ctrl+C to stop
node server/index.js
pause
