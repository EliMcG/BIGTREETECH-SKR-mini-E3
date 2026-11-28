/**
 * Start CNC Studio.
 *   node scripts/start.mjs          -> start (or reuse) the server and open it in your normal browser
 *   node scripts/start.mjs --app    -> open it as its own app window (no tabs / address bar) using
 *                                      Chrome or Edge; closing that window stops CNC Studio.
 * Used by "npm start" and by the desktop / Start-menu icon.
 * Environment: CNC_PORT (default 5178), CNC_NO_BROWSER=1, CNC_BROWSER=<path to chrome/edge>
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.CNC_PORT || 5178);
const url = `http://127.0.0.1:${PORT}/`;
const appMode = process.argv.includes('--app') || process.env.CNC_APP_WINDOW === '1';
/** how long we wait for pings if the browser process handed our window to another process */
const HANDOFF_WAIT_MS = Number(process.env.CNC_HANDOFF_WAIT_MS || 60000);
/** a window that closes sooner than this after opening is treated as "handed to another process" */
const HANDOFF_MS = Number(process.env.CNC_HANDOFF_MS || 8000);

export function dataDir() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'CNC Studio');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'CNC Studio');
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'cnc-studio-data');
}

/** Chrome first (that's what CNC Studio is tested in), then Edge, Chromium, Brave. */
export function findBrowser() {
  if (process.env.CNC_BROWSER) return process.env.CNC_BROWSER;
  const c = [];
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    c.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    );
  } else if (process.platform === 'darwin') {
    c.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');
  } else {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser']) {
      for (const dir of (process.env.PATH || '').split(path.delimiter)) c.push(path.join(dir, name));
    }
  }
  return c.find((f) => f && fs.existsSync(f)) ?? null;
}

export function openBrowser(u) {
  if (process.env.CNC_NO_BROWSER) return;
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', u]] : process.platform === 'darwin' ? ['open', [u]] : ['xdg-open', [u]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref();
  } catch {
    console.log(`Open ${u} in Chrome.`);
  }
}

/** A message the user will actually see, even when there is no console window. */
function showError(text) {
  console.error(text);
  if (process.env.CNC_NO_BROWSER) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:CNC_MSG, 'CNC Studio', 'OK', 'Warning')"], { windowsHide: true, env: { ...process.env, CNC_MSG: text } });
    } else if (process.platform === 'darwin') {
      spawnSync('osascript', ['-e', `display dialog ${JSON.stringify(text)} with title "CNC Studio" buttons {"OK"} default button 1`]);
    } else {
      spawnSync('zenity', ['--error', '--title=CNC Studio', `--text=${text}`]);
    }
  } catch {
    /* no dialog available: the log file has it */
  }
}

async function running() {
  try {
    const r = await fetch(url + 'api/info', { signal: AbortSignal.timeout(1500) });
    // make sure it's really CNC Studio answering, not some other program on this port
    return r.ok && typeof (await r.json()).projectsDir === 'string';
  } catch {
    return false;
  }
}

async function pingAge() {
  try {
    const j = await (await fetch(url + 'api/ping-status', { signal: AbortSignal.timeout(1500) })).json();
    return j.ever ? j.ageMs : null;
  } catch {
    return null;
  }
}

const logFile = path.join(dataDir(), 'cnc-studio.log');
function log(line) {
  try {
    fs.appendFileSync(logFile, line);
  } catch {
    /* logging is best effort */
  }
}

// ---------------- 1. server ----------------
let vite = null;
const weStartedServer = !(await running());
if (weStartedServer) {
  fs.mkdirSync(dataDir(), { recursive: true });
  try { fs.writeFileSync(logFile, `CNC Studio started ${new Date().toISOString()}\nnode ${process.version} on ${process.platform}\n`); } catch { /* ignore */ }
  console.log('Starting CNC Studio... (keep this window open; close it to stop CNC Studio)');
  vite = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true', VITEST: '' },
  });
  vite.stderr.on('data', (d) => { process.stderr.write(d); log(String(d)); });
  const ready = new Promise((resolve) => {
    let done = false;
    vite.stdout.on('data', (d) => {
      process.stdout.write(d);
      log(String(d));
      if (!done && /ready in|Local:/.test(String(d))) { done = true; resolve(true); }
    });
    vite.on('exit', (code) => { if (!done) { done = true; resolve(false); } else process.exit(code ?? 0); });
  });
  if (!(await ready)) {
    showError(`CNC Studio could not start.\n\nIf another copy is already running, close it first.\nDetails are in:\n${logFile}`);
    process.exit(1);
  }
} else {
  console.log(`CNC Studio is already running at ${url}`);
}

const stopServer = () => { try { vite?.kill(); } catch { /* already gone */ } };
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopServer(); process.exit(0); });
process.on('exit', stopServer);

// ---------------- 2. the window ----------------
if (!appMode) {
  console.log(`\nCNC Studio is running at ${url}`);
  if (!weStartedServer) {
    console.log('(opening it)');
    openBrowser(url);
    process.exit(0);
  }
  openBrowser(url);
} else {
  const exe = findBrowser();
  if (!exe) {
    showError('CNC Studio needs Google Chrome or Microsoft Edge to open its window, and neither was found.\n\nInstall Chrome from https://www.google.com/chrome and try again.');
    stopServer();
    process.exit(1);
  }
  console.log(`\nCNC Studio is running at ${url} (opening its window)`);
  const profile = path.join(dataDir(), 'browser-profile');
  fs.mkdirSync(profile, { recursive: true });
  const started = Date.now();
  const win = spawn(exe, [`--app=${url}`, `--user-data-dir=${profile}`, '--window-size=1500,950', '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-features=Translate'], { stdio: 'ignore' });
  win.on('error', (e) => { showError(`CNC Studio could not open its window (${e.message}).`); stopServer(); process.exit(1); });
  win.on('exit', async () => {
    if (!weStartedServer) process.exit(0); // another launcher owns the server
    if (Date.now() - started > HANDOFF_MS) {
      stopServer(); // the window was closed: stop CNC Studio
      process.exit(0);
    }
    // the browser exited at once: it handed our window to an already-running browser process.
    // Keep the server up until that window goes quiet.
    const waitUntil = Date.now() + HANDOFF_WAIT_MS;
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const age = await pingAge();
      if (age === null ? Date.now() > waitUntil : age > HANDOFF_WAIT_MS) break;
    }
    stopServer();
    process.exit(0);
  });
}
