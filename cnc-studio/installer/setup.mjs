/**
 * Second half of the installer (runs on Windows, Mac and Linux once Node.js is present
 * and the app files are in place):
 *   1. projects folder (Documents/CNC Studio) recorded in cnc-studio.config.json
 *   2. npm install
 *   3. desktop / Start-menu icons
 *   4. optional: connect the Claude desktop app
 * Flags: --skip-npm  --skip-shortcuts  --claude=yes|no|ask  --projects=<folder>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const win = process.platform === 'win32';
const step = (n, t) => console.log(`\n[${n}/4] ${t}`);

function documentsFolder() {
  if (win) {
    try {
      // the real Documents folder (may be redirected to OneDrive)
      return execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('MyDocuments')"], { encoding: 'utf8' }).trim();
    } catch { /* fall through */ }
  }
  return path.join(os.homedir(), 'Documents');
}

async function ask(q, def = true) {
  if (!process.stdin.isTTY) return def;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await new Promise((r) => rl.question(`${q} [${def ? 'Y/n' : 'y/N'}] `, r));
  rl.close();
  return a.trim() === '' ? def : /^y/i.test(a.trim());
}

// 1. projects folder
step(1, 'Projects folder');
const cfgFile = path.join(app, 'cnc-studio.config.json');
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* first install */ }
if (args.projects) cfg.projectsDir = path.resolve(String(args.projects));
if (!cfg.projectsDir) cfg.projectsDir = path.join(documentsFolder(), 'CNC Studio');
fs.mkdirSync(cfg.projectsDir, { recursive: true });
// move projects from an older install that kept them inside the app folder
const oldDir = path.join(app, 'projects');
if (fs.existsSync(oldDir) && path.resolve(oldDir) !== path.resolve(cfg.projectsDir)) {
  for (const f of fs.readdirSync(oldDir)) {
    const to = path.join(cfg.projectsDir, f);
    if (f !== '.gitkeep' && !fs.existsSync(to)) fs.cpSync(path.join(oldDir, f), to, { recursive: true });
  }
}
fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
console.log(`    Your projects will be in: ${cfg.projectsDir}`);

// 2. npm install
step(2, 'Installing the parts CNC Studio needs (this can take a few minutes)...');
if (!args['skip-npm']) {
  const npm = win ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['install', '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error'], { cwd: app, stdio: 'inherit', shell: win });
  if (r.status !== 0) {
    console.error('\n    npm install failed. Check the internet connection and run the installer again.');
    process.exit(1);
  }
} else console.log('    (skipped)');

// 3. icons
step(3, 'Adding CNC Studio icons');
const made = [];
if (!args['skip-shortcuts']) {
  if (win) {
    const icon = path.join(app, 'installer', 'windows', 'cnc-studio.ico');
    const vbs = path.join(app, 'installer', 'windows', 'launch.vbs');
    const start = path.join(app, 'installer', 'windows', 'start.cmd');
    const update = path.join(app, 'installer', 'windows', 'update.cmd');
    const ps = (s) => s.replace(/'/g, "''");
    const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
    const cmd = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
    const script = `
$sh = New-Object -ComObject WScript.Shell
$desk = [Environment]::GetFolderPath('Desktop')
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'CNC Studio'
New-Item -ItemType Directory -Force -Path $menu | Out-Null
# remove icons made by older versions of the installer
foreach ($old in @((Join-Path $menu 'CNC Studio.lnk'), (Join-Path $desk 'CNC Studio.lnk'))) { if (Test-Path $old) { Remove-Item $old -Force } }
function Make($path, $exe, $arguments, $desc, $style) {
  $l = $sh.CreateShortcut($path); $l.TargetPath = $exe; $l.Arguments = $arguments
  $l.WorkingDirectory = '${ps(app)}'; $l.IconLocation = '${ps(icon)}'
  $l.Description = $desc; $l.WindowStyle = $style; $l.Save(); Write-Output $path
}
$run = '"${ps(vbs)}" "${ps(process.execPath)}"'
Make (Join-Path $desk 'CNC Studio.lnk') '${ps(wscript)}' $run 'CNC Studio' 1
Make (Join-Path $menu 'CNC Studio.lnk') '${ps(wscript)}' $run 'CNC Studio' 1
Make (Join-Path $menu 'CNC Studio (with log window).lnk') '${ps(cmd)}' '/c "${ps(start)}"' 'Start CNC Studio showing the black log window (for troubleshooting)' 7
Make (Join-Path $menu 'Update CNC Studio.lnk') '${ps(cmd)}' '/c "${ps(update)}"' 'Download the latest CNC Studio' 1
`;
    try {
      made.push(...execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' }).trim().split(/\r?\n/));
    } catch (e) {
      console.log('    Could not create icons: ' + e.message);
    }
  } else if (process.platform === 'darwin') {
    const f = path.join(os.homedir(), 'Desktop', 'CNC Studio.command');
    fs.writeFileSync(f, `#!/bin/bash\ncd "${app}"\n"${process.execPath}" scripts/start.mjs --app\n`);
    fs.chmodSync(f, 0o755);
    made.push(f);
  } else {
    const dirs = [path.join(os.homedir(), '.local', 'share', 'applications'), path.join(os.homedir(), 'Desktop')];
    for (const d of dirs) {
      if (!fs.existsSync(d)) continue;
      const f = path.join(d, 'cnc-studio.desktop');
      fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=CNC Studio\nExec="${process.execPath}" "${path.join(app, 'scripts', 'start.mjs')}" --app\nPath=${app}\nTerminal=false\nIcon=${path.join(app, 'installer', 'cnc-studio.png')}\n`);
      fs.chmodSync(f, 0o755);
      made.push(f);
    }
  }
}
for (const m of made) console.log('    ' + m);

// 4. Claude
step(4, 'Claude desktop app');
const claudeHome = win ? path.join(process.env.APPDATA || '', 'Claude') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'Claude') : path.join(os.homedir(), '.config', 'Claude');
const hasClaude = fs.existsSync(claudeHome);
let doClaude = args.claude === 'yes' ? true : args.claude === 'no' ? false : await ask(hasClaude ? '    Connect CNC Studio to the Claude desktop app?' : '    Claude desktop does not seem to be installed yet. Set up the connection anyway (it will work once Claude is installed)?', hasClaude);
if (doClaude) {
  const r = spawnSync(process.execPath, [path.join(app, 'scripts', 'setup-claude.mjs')], { stdio: 'inherit', env: { ...process.env, CNC_PROJECTS_DIR: '' } });
  if (r.status !== 0) console.log('    Claude setup did not finish; you can run it later with:  npm run setup-claude');
} else console.log('    Skipped. Later: open the cnc-studio folder and run  npm run setup-claude');

console.log(`\nDone! Start CNC Studio with the "CNC Studio" icon${win ? ' on your Desktop' : ''}.`);
