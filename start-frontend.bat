@echo off
cd /d "%~dp0client"
if not exist node_modules (
  echo Frontend dependencies missing. Running npm install...
  call npm install
)
call npm run dev
