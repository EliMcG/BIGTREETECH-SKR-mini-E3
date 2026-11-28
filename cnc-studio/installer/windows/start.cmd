@echo off
title CNC Studio - close this window to stop CNC Studio
cd /d "%~dp0..\.."
node scripts\start.mjs
if errorlevel 1 (
  echo.
  echo CNC Studio stopped with an error. Try "Update CNC Studio" from the Start menu.
  pause
)
