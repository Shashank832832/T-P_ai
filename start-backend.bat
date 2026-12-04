@echo off
cd /d "%~dp0server"
if not exist node_modules (
  echo Backend dependencies missing. Running npm install...
  call npm install
)
call npm run dev
