@echo off
title CNC Studio setup
echo Getting the CNC Studio installer...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $f=Join-Path $env:TEMP 'cnc-studio-install.ps1'; $ok=$false; foreach ($b in @('master','claude/cnc-design-cam-app-cyv7jh')) { try { Invoke-WebRequest ('https://raw.githubusercontent.com/EliMcG/BIGTREETECH-SKR-mini-E3/refs/heads/' + $b + '/cnc-studio/installer/windows/install.ps1') -OutFile $f; $ok=$true; break } catch {} }; if (-not $ok) { Write-Host 'Could not download the installer. Check the internet connection.' -ForegroundColor Red; exit 1 }; & $f"
pause
