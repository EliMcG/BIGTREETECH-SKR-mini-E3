import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng } from '../src/server/images';

const root = path.resolve(__dirname, '..');
const PORT = 5189;
const base = `http://127.0.0.1:${PORT}`;
let proc: ReturnType<typeof spawn>;
let tmp: string, proj: string;
const png = (c: number) => encodePng(4, 4, new Uint8Array(4 * 4 * 3).fill(c), 3);
const put = (name: string, body: Buffer | string, q = '') => fetch(`${base}/api/library/file?name=${encodeURIComponent(name)}${q}`, { method: 'PUT', body: body as BodyInit });
const list = async () => (await (await fetch(`${base}/api/library`)).json()) as { name: string; size: number }[];
const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', body: JSON.stringify(body) });

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-lib-'));
  proj = path.join(tmp, 'projects');
  proc = spawn(process.execPath, [path.join(root, 'scripts', 'start.mjs')], { cwd: root, env: { ...process.env, CNC_PORT: String(PORT), CNC_NO_BROWSER: '1', CNC_PROJECTS_DIR: proj, CNC_CONFIG_DIR: path.join(tmp, 'cfg'), VITEST: '' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/info')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 200)); }
}, 60000);
afterAll(async () => {
  proc.kill();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('image library API', () => {
  it('starts empty, stores pictures in <projects>/images, serves them back unchanged', async () => {
    expect(await list()).toEqual([]);
    const r = await (await put('My Logo.png', png(10))).json();
    expect(r.name).toBe('My Logo.png');
    expect(fs.existsSync(path.join(proj, 'images', 'My Logo.png'))).toBe(true);
    expect((await list()).map((f) => f.name)).toEqual(['My Logo.png']);
    const g = await fetch(`${base}/api/library/file?name=${encodeURIComponent('My Logo.png')}`);
    expect(g.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await g.arrayBuffer()).equals(png(10))).toBe(true);
  });

  it('never overwrites by accident: the second "logo" becomes "logo (2)"; overwrite=1 replaces', async () => {
    expect((await (await put('My Logo.png', png(20))).json()).name).toBe('My Logo (2).png');
    expect((await (await put('My Logo.png', png(30), '&overwrite=1')).json()).name).toBe('My Logo.png');
    const g = await fetch(`${base}/api/library/file?name=${encodeURIComponent('My Logo.png')}`);
    expect(Buffer.from(await g.arrayBuffer()).equals(png(30))).toBe(true);
  });

  it('SVG is served as an image with a sandbox policy so it can never run scripts', async () => {
    await put('evil.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const g = await fetch(`${base}/api/library/file?name=evil.svg`);
    expect(g.headers.get('content-type')).toBe('image/svg+xml');
    expect(g.headers.get('content-security-policy')).toMatch(/sandbox/);
    expect(g.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('refuses other file types, empty files, and cannot escape the folder', async () => {
    expect((await put('notes.txt', 'hi')).status).toBe(400);
    expect((await put('script.exe', 'MZ')).status).toBe(400);
    expect((await put('empty.png', Buffer.alloc(0))).status).toBe(400);
    const r = await put('../../outside.png', png(1)); // folders in the name are dropped
    expect(r.status).toBe(200);
    expect((await r.json()).name).toBe('outside.png');
    expect(fs.existsSync(path.join(tmp, 'outside.png'))).toBe(false);
    expect(fs.existsSync(path.join(proj, 'images', 'outside.png'))).toBe(true);
    for (const bad of ['../projects/x.png', '/etc/passwd', '..\\x.png', '.hidden.png']) expect((await fetch(`${base}/api/library/file?name=${encodeURIComponent(bad)}`)).status).toBe(404);
    expect((await fetch(`${base}/api/library/file?name=${encodeURIComponent('../x.png')}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('rename keeps the extension, avoids clashes, and 404s for unknown names', async () => {
    expect((await (await post('/api/library/rename', { from: 'outside.png', to: 'logo' })).json()).name).toBe('logo.png');
    expect((await (await post('/api/library/rename', { from: 'logo.png', to: 'My Logo' })).json()).name).toBe('My Logo (3).png');
    expect((await post('/api/library/rename', { from: 'nope.png', to: 'x' })).status).toBe(404);
    expect((await post('/api/library/rename', { from: 'My Logo.png', to: '../../steal.png' })).status).toBe(200);
    expect(fs.existsSync(path.join(proj, 'images', 'steal.png'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'steal.png'))).toBe(false);
  });

  it('delete removes the file; open-folder knows the images folder', async () => {
    expect((await fetch(`${base}/api/library/file?name=steal.png`, { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(`${base}/api/library/file?name=steal.png`, { method: 'DELETE' })).status).toBe(404);
    expect((await list()).some((f) => f.name === 'steal.png')).toBe(false);
    const o = await (await post('/api/open-folder', { which: 'images' })).json();
    expect(o.path).toBe(path.join(proj, 'images'));
  });
});
