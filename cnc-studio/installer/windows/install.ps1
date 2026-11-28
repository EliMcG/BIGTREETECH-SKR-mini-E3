# CNC Studio installer / updater for Windows.
# Normally started by double-clicking CNC-Studio-Setup.bat (or the "Update CNC Studio" icon).
# Installs Node.js if needed, downloads the latest CNC Studio, and sets it up.
# Your projects (Documents\CNC Studio) are never touched by updates.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Repo   = 'EliMcG/BIGTREETECH-SKR-mini-E3'
# 'master' once CNC Studio is merged there; the development branch as a fallback
$Branches = @('master', 'claude/cnc-design-cam-app-cyv7jh')
$Dest   = Join-Path $env:LOCALAPPDATA 'Programs\CNC Studio'

function Say($t) { Write-Host $t -ForegroundColor Cyan }
function Fail($t) { Write-Host "`n$t" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

Say '=== CNC Studio setup ==='
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Node-Ok {
  try {
    $v = (& node -v) 2>$null
    if ($v -match '^v(\d+)\.') { return [int]$Matches[1] -ge 20 }
  } catch {}
  return $false
}

# --- 1. Node.js -------------------------------------------------------------
if (-not (Node-Ok)) {
  Say 'Installing Node.js (the engine CNC Studio runs on)...'
  $done = $false
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    & winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
    Refresh-Path
    $done = Node-Ok
  }
  if (-not $done) {
    # fall back to the official installer from nodejs.org
    $index = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
    $lts = $index | Where-Object { $_.lts } | Select-Object -First 1
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $msi = Join-Path $env:TEMP "node-$($lts.version)-$arch.msi"
    Invoke-WebRequest "https://nodejs.org/dist/$($lts.version)/node-$($lts.version)-$arch.msi" -OutFile $msi
    Start-Process msiexec.exe -ArgumentList '/i', "`"$msi`"", '/passive' -Wait
    Refresh-Path
  }
  if (-not (Node-Ok)) { Fail 'Node.js could not be installed. Install the LTS version from https://nodejs.org and run this setup again.' }
}
Say ("Node.js " + (& node -v) + ' is ready.')

# --- 2. Download CNC Studio ---------------------------------------------------
Say 'Downloading CNC Studio...'
$tmp = Join-Path $env:TEMP ('cnc-studio-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$src = $null
foreach ($Branch in $Branches) {
  $zip = Join-Path $tmp 'app.zip'
  $out = Join-Path $tmp ('x' + [guid]::NewGuid().ToString('N'))
  try {
    Invoke-WebRequest "https://codeload.github.com/$Repo/zip/refs/heads/$Branch" -OutFile $zip
    Expand-Archive -Path $zip -DestinationPath $out -Force
  } catch { continue }
  $src = Get-ChildItem -Path $out -Directory | ForEach-Object { Join-Path $_.FullName 'cnc-studio' } | Where-Object { Test-Path (Join-Path $_ 'package.json') } | Select-Object -First 1
  if ($src) { break }
}
if (-not $src) { Fail 'Could not download CNC Studio. Check the internet connection and try again.' }

# --- 3. Copy into place (keeps settings, installed parts and any old projects) -
Say "Installing to $Dest ..."
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
& robocopy $src $Dest /MIR /NFL /NDL /NJH /NJS /NP /XD node_modules projects test-output /XF cnc-studio.config.json .font-cache.json | Out-Null
if ($LASTEXITCODE -ge 8) { Fail "Copying files failed (robocopy code $LASTEXITCODE). Close CNC Studio if it is running and try again." }
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue

# --- 4. Finish (projects folder, parts, icons, Claude) ------------------------
Push-Location $Dest
& node installer\setup.mjs
$ok = $LASTEXITCODE -eq 0
Pop-Location
if (-not $ok) { Fail 'Setup did not finish. See the messages above.' }

Write-Host ''
$start = Read-Host 'Start CNC Studio now? [Y/n]'
if ($start -eq '' -or $start -match '^[Yy]') {
  $node = (Get-Command node).Source
  Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wscript.exe') -ArgumentList ('"{0}\installer\windows\launch.vbs"' -f $Dest), ('"{0}"' -f $node)
}
