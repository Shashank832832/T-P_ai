@echo off
setlocal
cd /d "%~dp0"
echo Installing backend dependencies...
cd server
call npm install
if errorlevel 1 goto :error
cd ..
echo Installing frontend dependencies...
cd client
call npm install
if errorlevel 1 goto :error
cd ..
echo.
echo Setup complete.
echo Start backend:  cd server ^&^& npm run dev
echo Start frontend: cd client ^&^& npm run dev
echo.
pause
exit /b 0
:error
echo.
echo Setup failed. Copy the error above and send it to me.
pause
exit /b 1
