/**
 * Start CNC Studio (used by "npm start" and the desktop icon).
 * If it's already running, just open it in the browser instead of starting twice.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.CNC_PORT || 5178);
const url = `http://127.0.0.1:${PORT}/`;

export function openBrowser(u) {
  if (process.env.CNC_NO_BROWSER) return;
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', u]] : process.platform === 'darwin' ? ['open', [u]] : ['xdg-open', [u]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref();
  } catch {
    console.log(`Open ${u} in Chrome.`);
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

if (await running()) {
  console.log(`CNC Studio is already running at ${url} - opening it.`);
  openBrowser(url);
  process.exit(0);
}

console.log('Starting CNC Studio... (keep this window open; close it to stop CNC Studio)');
const vite = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true', VITEST: '' },
});
let opened = false;
vite.stdout.on('data', (d) => {
  process.stdout.write(d);
  if (!opened && /ready in|Local:/.test(String(d))) {
    opened = true;
    console.log(`\nCNC Studio is running at ${url}`);
    openBrowser(url);
  }
});
vite.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => vite.kill());
