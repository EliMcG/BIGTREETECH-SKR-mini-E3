import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');

describe('installer setup step', () => {
  it('records the projects folder, moves old projects, makes a launcher, wires Claude', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-inst-'));
    const app = path.join(tmp, 'app'), home = path.join(tmp, 'home');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(home, '.local', 'share', 'applications'), { recursive: true });
    fs.cpSync(path.join(root, 'installer'), path.join(app, 'installer'), { recursive: true });
    fs.copyFileSync(path.join(root, 'scripts', 'setup-claude.mjs'), path.join(app, 'scripts', 'setup-claude.mjs'));
    fs.writeFileSync(path.join(app, 'mcp.mjs'), '');
    // an older install kept projects inside the app folder
    fs.mkdirSync(path.join(app, 'projects'));
    fs.writeFileSync(path.join(app, 'projects', 'old.cnc.json'), '{}');
    const r = spawnSync(process.execPath, [path.join(app, 'installer', 'setup.mjs'), '--skip-npm', '--claude=yes'], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const cfg = JSON.parse(fs.readFileSync(path.join(app, 'cnc-studio.config.json'), 'utf8'));
    expect(cfg.projectsDir).toBe(path.join(home, 'Documents', 'CNC Studio'));
    expect(fs.existsSync(path.join(cfg.projectsDir, 'old.cnc.json'))).toBe(true);
    if (process.platform === 'linux') {
      const desk = fs.readFileSync(path.join(home, '.local', 'share', 'applications', 'cnc-studio.desktop'), 'utf8');
      expect(desk).toContain('scripts/start.mjs');
    }
    const claudeCfg = path.join(home, process.platform === 'darwin' ? 'Library/Application Support/Claude' : '.config/Claude', 'claude_desktop_config.json');
    expect(JSON.parse(fs.readFileSync(claudeCfg, 'utf8')).mcpServers['cnc-studio'].args[0]).toBe(path.join(app, 'mcp.mjs'));
    // re-running (an update) keeps the chosen folder
    fs.writeFileSync(path.join(app, 'cnc-studio.config.json'), JSON.stringify({ projectsDir: path.join(tmp, 'OneDrive', 'CNC') }));
    spawnSync(process.execPath, [path.join(app, 'installer', 'setup.mjs'), '--skip-npm', '--claude=no', '--skip-shortcuts'], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    expect(JSON.parse(fs.readFileSync(path.join(app, 'cnc-studio.config.json'), 'utf8')).projectsDir).toBe(path.join(tmp, 'OneDrive', 'CNC'));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('start script', () => {
  it('starts the app once; a second start just opens the browser', async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-start-'));
    const env = { ...process.env, CNC_PORT: '5193', CNC_NO_BROWSER: '1', CNC_PROJECTS_DIR: proj, CNC_CONFIG_DIR: proj + '-cfg', VITEST: '' };
    const first = spawn(process.execPath, [path.join(root, 'scripts', 'start.mjs')], { env, cwd: root });
    let out = '';
    first.stdout.on('data', (d) => (out += d));
    try {
      for (let i = 0; i < 100 && !/is running at/.test(out); i++) await new Promise((r) => setTimeout(r, 200));
      expect(out).toMatch(/CNC Studio is running at http:\/\/127\.0\.0\.1:5193\//);
      const info = await (await fetch('http://127.0.0.1:5193/api/info')).json();
      expect(info.projectsDir).toBe(proj);
      const second = spawnSync(process.execPath, [path.join(root, 'scripts', 'start.mjs')], { env, encoding: 'utf8', timeout: 10000 });
      expect(second.status).toBe(0);
      expect(second.stdout).toMatch(/already running/);
    } finally {
      // stopping the launcher must also stop the server it started
      first.kill();
      await new Promise((r) => first.on('exit', r));
      await new Promise((r) => setTimeout(r, 500));
      let stillUp = true;
      try { await fetch('http://127.0.0.1:5193/api/info', { signal: AbortSignal.timeout(1000) }); } catch { stillUp = false; }
      expect(stillUp).toBe(false);
      fs.rmSync(proj, { recursive: true, force: true });
    }
  }, 60000);
});

describe('app window launcher (--app)', () => {
  if (process.platform === 'win32') return; // the fake "browser" below is a shell script
  const PORT = 5190;
  const up = async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/api/info`, { signal: AbortSignal.timeout(800) })).ok; } catch { return false; } };
  const mk = () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-app-'));
    const argsFile = path.join(tmp, 'args.txt');
    const fake = (sleep: number) => { const f = path.join(tmp, `browser-${sleep}.sh`); fs.writeFileSync(f, `#!/bin/sh\necho "$@" > "${argsFile}"\nsleep ${sleep}\n`, { mode: 0o755 }); return f; };
    const env = (extra: Record<string, string>) => ({ ...process.env, CNC_PORT: String(PORT), CNC_NO_BROWSER: '1', CNC_PROJECTS_DIR: path.join(tmp, 'p'), CNC_CONFIG_DIR: path.join(tmp, 'c'), HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: path.join(tmp, 'd'), LOCALAPPDATA: path.join(tmp, 'd'), VITEST: '', ...extra });
    return { tmp, argsFile, fake, env };
  };
  const run = (env: NodeJS.ProcessEnv) => {
    const p = spawn(process.execPath, [path.join(root, 'scripts', 'start.mjs'), '--app'], { cwd: root, env, stdio: 'ignore' });
    const done = new Promise<number | null>((r) => p.on('exit', (c) => r(c)));
    return { p, done };
  };
  const waitFor = async (cond: () => Promise<boolean>, ms: number) => { for (let i = 0; i < ms / 200; i++) { if (await cond()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };

  it('opens the app window with its own profile, and closing the window stops CNC Studio', async () => {
    const t = mk();
    const { p, done } = run(t.env({ CNC_BROWSER: t.fake(4), CNC_HANDOFF_MS: '1500' }));
    try {
      expect(await waitFor(up, 20000)).toBe(true);
      expect(await waitFor(async () => fs.existsSync(t.argsFile), 5000)).toBe(true);
      const args = fs.readFileSync(t.argsFile, 'utf8');
      expect(args).toContain(`--app=http://127.0.0.1:${PORT}/`);
      expect(args).toContain('--user-data-dir=');
      expect(args).toContain(path.join(t.tmp, 'd', 'cnc-studio-data', 'browser-profile'));
      expect(await up()).toBe(true); // still running while the window is open
      expect(await done).toBe(0); // window closed -> launcher exits
      expect(await up()).toBe(false); // ... and so does the server
      expect(fs.readFileSync(path.join(t.tmp, 'd', 'cnc-studio-data', 'cnc-studio.log'), 'utf8')).toMatch(/started/);
    } finally { p.kill(); fs.rmSync(t.tmp, { recursive: true, force: true }); }
  }, 60000);

  it('if the browser hands the window to another process, CNC Studio stays up until the window goes quiet', async () => {
    const t = mk();
    const { p, done } = run(t.env({ CNC_BROWSER: t.fake(0), CNC_HANDOFF_MS: '60000', CNC_HANDOFF_WAIT_MS: '4000' }));
    try {
      expect(await waitFor(up, 20000)).toBe(true);
      await waitFor(async () => fs.existsSync(t.argsFile), 5000);
      await new Promise((r) => setTimeout(r, 1000));
      expect(await up()).toBe(true); // the "browser" already exited, but no window has gone quiet yet
      await fetch(`http://127.0.0.1:${PORT}/api/ping`); // the real window pings
      expect(await done).toBe(0); // after it stops pinging, we shut down
      expect(await up()).toBe(false);
    } finally { p.kill(); fs.rmSync(t.tmp, { recursive: true, force: true }); }
  }, 60000);

  it('with no Chrome or Edge it stops and does not leave a hidden server running', async () => {
    const t = mk();
    const empty = path.join(t.tmp, 'empty'); fs.mkdirSync(empty);
    const { p, done } = run(t.env({ PATH: empty }));
    try {
      expect(await done).toBe(1);
      expect(await up()).toBe(false);
    } finally { p.kill(); fs.rmSync(t.tmp, { recursive: true, force: true }); }
  }, 60000);
});
