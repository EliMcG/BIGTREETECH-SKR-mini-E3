import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const PORT = 5191;
const base = `http://127.0.0.1:${PORT}`;
let proc: ReturnType<typeof spawn>;
let proj: string, cfg: string, home: string, gcode: string;
const api = async (p: string, init?: RequestInit) => {
  const r = await fetch(base + p, init);
  return { status: r.status, json: await r.json().catch(() => null) };
};
const put = (p: string, body: unknown) => api(p, { method: 'PUT', body: JSON.stringify(body) });

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-settings-'));
  proj = path.join(tmp, 'projects'); cfg = path.join(tmp, 'cfg'); home = path.join(tmp, 'home'); gcode = path.join(tmp, 'my gcode');
  fs.mkdirSync(path.join(home, '.config', 'Claude'), { recursive: true });
  proc = spawn(process.execPath, [path.join(root, 'scripts', 'start.mjs')], { cwd: root, env: { ...process.env, CNC_PORT: String(PORT), CNC_NO_BROWSER: '1', CNC_PROJECTS_DIR: proj, CNC_CONFIG_DIR: cfg, HOME: home, USERPROFILE: home, VITEST: '' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/info')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 200)); }
}, 60000);
afterAll(async () => {
  proc.kill();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(path.dirname(proj), { recursive: true, force: true });
});

describe('settings API', () => {
  it('returns defaults, then saves valid preferences next to the projects (and refuses bad ones)', async () => {
    const s = await api('/api/settings');
    expect(s.json.projectsDir).toBe(proj);
    expect(s.json.prefs.newProject.thickness).toBe(0.75);
    const prefs = { ...s.json.prefs, newProject: { width: 20, height: 10, thickness: 1.5, material: 'Oak' }, safeZ: 0.3, snapStep: 0.125, autosave: false };
    expect((await put('/api/settings', { prefs })).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(proj, 'settings.json'), 'utf8')).newProject.material).toBe('Oak');
    expect((await api('/api/settings')).json.prefs.autosave).toBe(false);
    expect((await put('/api/settings', { prefs: { ...prefs, safeZ: -1 } })).status).toBe(400);
    expect((await put('/api/settings', { prefs: { ...prefs, newProject: { ...prefs.newProject, width: 0 } } })).status).toBe(400);
  });

  it('G-code folder: relative path refused, absolute path used for exports, empty = back to default', async () => {
    expect((await put('/api/settings', { gcodeDir: 'relative/dir' })).status).toBe(400);
    expect((await put('/api/settings', { gcodeDir: gcode })).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(cfg, 'cnc-studio.config.json'), 'utf8')).gcodeDir).toBe(gcode);
    const w = await api('/api/gcode?project=my-sign&file=my-sign_01_tool.nc', { method: 'PUT', body: 'G20\nM30\n' });
    expect(w.json.path).toBe(path.join(gcode, 'my-sign_01_tool.nc'));
    expect(fs.readFileSync(w.json.path, 'utf8')).toBe('G20\nM30\n');
    expect((await api('/api/gcode?project=x&file=../../evil', { method: 'PUT', body: 'x' })).status).toBe(400); // must end in .nc
    expect((await put('/api/settings', { gcodeDir: '' })).status).toBe(200);
    const w2 = await api('/api/gcode?project=my-sign&file=a.nc', { method: 'PUT', body: 'G20\n' });
    expect(w2.json.path).toBe(path.join(proj, 'my-sign-gcode', 'a.nc'));
  });

  it('open-folder only opens the known folders', async () => {
    expect((await api('/api/open-folder', { method: 'POST', body: JSON.stringify({ which: '/etc' }) })).status).toBe(400);
    const r = await api('/api/open-folder', { method: 'POST', body: JSON.stringify({ which: 'fonts' }) });
    expect(r.json.path).toBe(path.join(proj, 'fonts'));
    expect(fs.existsSync(r.json.path)).toBe(true);
  });

  it('user fonts: .ttc / .woff refused, a .ttf is accepted, survives in the projects folder and shows up in the font list', async () => {
    expect((await api('/api/fonts/upload?name=x.woff', { method: 'PUT', body: 'x' })).status).toBe(400);
    expect((await api('/api/fonts/upload?name=x.ttc', { method: 'PUT', body: 'x' })).status).toBe(400);
    const ttf = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 'C:\\Windows\\Fonts\\arial.ttf', '/Library/Fonts/Arial.ttf'].find((f) => fs.existsSync(f));
    if (!ttf) return; // no system font to borrow on this machine
    const up = await api('/api/fonts/upload?name=../My%20Test%20Font.ttf', { method: 'PUT', body: fs.readFileSync(ttf) });
    expect(up.status).toBe(200);
    expect(fs.existsSync(path.join(proj, 'fonts', 'My Test Font.ttf'))).toBe(true);
    const list = (await api('/api/fonts')).json as { family: string; source: string }[];
    expect(list.some((f) => f.source === 'user' && /DejaVu Sans/i.test(f.family))).toBe(true);
  });

  it('Claude: status, then connect writes the config in the (fake) home and keeps other servers', async () => {
    const cfgFile = path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    if (process.platform === 'win32' || process.platform === 'darwin') return; // fake-home layout is the Linux one
    fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    const before = (await api('/api/claude/status')).json;
    expect(before.connected).toBe(false);
    expect(before.claudeFound).toBe(true);
    const c = await api('/api/claude/connect', { method: 'POST' });
    expect(c.status).toBe(200);
    const saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    expect(saved.mcpServers.other.command).toBe('x');
    expect(saved.mcpServers['cnc-studio'].args[0]).toBe(path.join(root, 'mcp.mjs'));
    expect((await api('/api/claude/status')).json.connected).toBe(true);
    // a broken config file is reported, not overwritten
    fs.writeFileSync(cfgFile, '{ nope');
    const bad = await api('/api/claude/connect', { method: 'POST' });
    expect(bad.status).toBe(400);
    expect(fs.readFileSync(cfgFile, 'utf8')).toBe('{ nope');
  });
});
