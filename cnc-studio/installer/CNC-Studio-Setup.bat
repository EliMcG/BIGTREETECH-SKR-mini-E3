@echo off
title CNC Studio setup
echo Getting the CNC Studio installer...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $f=Join-Path $env:TEMP 'cnc-studio-install.ps1'; Invoke-WebRequest 'https://raw.githubusercontent.com/EliMcG/BIGTREETECH-SKR-mini-E3/refs/heads/claude/cnc-design-cam-app-cyv7jh/cnc-studio/installer/windows/install.ps1' -OutFile $f; & $f"
pause
