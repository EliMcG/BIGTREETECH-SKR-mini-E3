import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseDesign } from '../src/core/design';
import { parseGcode } from '../src/core/cam/gcode';
import { decodeImage } from '../src/server/images';

const root = path.resolve(__dirname, '..');
let client: Client;
let dir: string;
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r: any = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(r.content[0].text);
  return r.content[0].type === 'text' ? JSON.parse(r.content[0].text) : r.content[0];
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-mcp-'));
  // started exactly the way the Claude desktop app starts it
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'mcp.mjs')], env: { ...process.env, CNC_PROJECTS_DIR: dir } as Record<string, string>, stderr: 'ignore' });
  client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
}, 60000);
afterAll(async () => {
  await client?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('MCP server', () => {
  it('lists the tools Claude can use', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    for (const n of ['create_project', 'open_project', 'set_stock', 'add_text', 'add_shape', 'add_border', 'trace_image', 'add_relief', 'add_heightmap', 'add_smoothing', 'add_toolpath', 'run_checks', 'preview', 'export_gcode', 'undo', 'add_tool', 'set_machine']) expect(names).toContain(n);
  });

  it('builds a sign from a description: "16x8 pine sign, Smith Family / Est 2026, border, cut out with tabs"', async () => {
    const p = await call('create_project', { name: 'smith sign', width: 18, height: 10, thickness: 0.75, material: 'Pine' });
    expect(p.project).toBe('smith-sign');
    // Claude asks the app to open it (control file for the running app)
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.studio-control.json'), 'utf8')).name).toBe('smith-sign.cnc.json');
    const outline = await call('add_shape', { shape: 'rectangle', width: 16, height: 8, corner_radius: 0.75, name: 'Outline' });
    expect(outline.bbox).toMatchObject({ left: 1, bottom: 1, width: 16, height: 8 });
    const border = await call('add_shape', { shape: 'rectangle', width: 14.5, height: 6.5, corner_radius: 0.5, name: 'Border line' });
    const title = await call('add_text', { text: 'Smith Family', font: 'Lobster', size: 2, center_y: 5.9 });
    expect(title.bbox.height).toBeGreaterThan(1.9);
    expect(Math.abs((title.bbox.left + title.bbox.right) / 2 - 9)).toBeLessThan(1e-3); // centred on the stock
    const est = await call('add_text', { text: 'EST. 2026', font: 'Oswald', style: 'Medium', size: 0.8, center_y: 3.2, letter_spacing: 0.08 });
    expect(est.bbox.height).toBeCloseTo(0.8, 1);
    await call('add_toolpath', { type: 'vcarve', vector_ids: [title.id, est.id], tool: '60 v-bit', name: 'Lettering' });
    await call('add_toolpath', { type: 'profile', vector_ids: [border.id], side: 'on', depth: 0.08, tool: '60 v-bit', name: 'Border groove' });
    const cut = await call('add_toolpath', { type: 'profile', vector_ids: [outline.id], side: 'outside', tool: '1/4 flat', name: 'Cut out' });
    expect(cut.tool).toBe('1/4" flat end mill');
    const checks = await call('run_checks');
    expect(checks.errors).toEqual([]);
    expect(checks.ok_to_export).toBe(true);
    // the design file is valid and has tabs on the through cut
    const d = parseDesign(fs.readFileSync(path.join(dir, 'smith-sign.cnc.json'), 'utf8'));
    const tp = d.toolpaths.find((t) => t.name === 'Cut out') as any;
    expect(tp.depth).toBeCloseTo(0.77, 6);
    expect(tp.tabs.enabled).toBe(true);
    // preview picture
    const img = await call('preview', { view: 'design' });
    expect(img.type).toBe('image');
    const png = decodeImage(Buffer.from(img.data, 'base64'));
    expect(png.width).toBeGreaterThan(500);
    fs.mkdirSync(path.join(root, 'test-output'), { recursive: true });
    fs.writeFileSync(path.join(root, 'test-output', 'mcp-preview-design.png'), Buffer.from(img.data, 'base64'));
    const res = await call('preview', { view: 'result' });
    fs.writeFileSync(path.join(root, 'test-output', 'mcp-preview-result.png'), Buffer.from(res.data, 'base64'));
    // export
    const ex = await call('export_gcode');
    expect(ex.exported).toBe(true);
    expect(ex.files.length).toBe(2);
    for (const f of ex.files) {
      const g = parseGcode(fs.readFileSync(f.file, 'utf8'), true);
      expect(g.problems).toEqual([]);
      expect(Math.min(...g.moves.map((m) => m.z))).toBeGreaterThanOrEqual(-0.77 - 1e-9);
    }
    expect(ex.how_to_run.join(' ')).toMatch(/pauses/);
  }, 120000);

  it('refuses dangerous or broken requests with a clear message', async () => {
    await expect(call('add_text', { text: 'x', font: 'Comic Sans Nope', size: 1 })).rejects.toThrow(/not installed/);
    await expect(call('add_toolpath', { type: 'pocket', vector_ids: ['nope'] })).rejects.toThrow(/Unknown vector ids/);
    const s = await call('get_project');
    const out = s.toolpaths.find((t: any) => t.name === 'Cut out');
    await call('update_object', { id: out.id, changes: { depth: 1.2 } });
    const c = await call('run_checks');
    expect(c.ok_to_export).toBe(false);
    const ex = await call('export_gcode');
    expect(ex.exported).toBe(false);
    expect(ex.blocked_by.join(' ')).toMatch(/deep/);
    // invalid edits never reach the file
    await expect(call('update_object', { id: out.id, changes: { side: 'sideways' } })).rejects.toThrow(/side must be/);
    await call('undo');
    expect((await call('run_checks')).ok_to_export).toBe(true);
  }, 120000);

  it('makes a 3D relief with toolpaths', async () => {
    await call('create_project', { name: 'relief', width: 6, height: 4, thickness: 1, material: 'Foam' });
    const oval = await call('add_shape', { shape: 'ellipse', width: 5, height: 3 });
    const star = await call('add_shape', { shape: 'star', radius: 1.2 });
    await call('add_relief', { vector_ids: [oval.id], profile: 'round', angle: 30, height: 0.15 });
    const r = await call('add_relief', { vector_ids: [star.id], profile: 'round', angle: 70, height: 0.3, mode: 'add' });
    expect(r.model_height).toBeGreaterThan(0.4);
    expect(r.model_height).toBeLessThan(0.46);
    await call('add_smoothing', { radius: 0.05 });
    await call('add_toolpath', { type: 'rough3d', tool: '1/4 flat', stepdown: 0.15, feed: 80 });
    await call('add_toolpath', { type: 'finish3d', tool: 'ball', stepover: 0.15, feed: 80 });
    const c = await call('run_checks');
    expect(c.errors).toEqual([]);
    const m = await call('preview', { view: 'model' });
    fs.writeFileSync(path.join(root, 'test-output', 'mcp-preview-model.png'), Buffer.from(m.data, 'base64'));
    expect((await call('export_gcode')).files.length).toBe(2);
  }, 180000);

  it('traces a picture file and adds a custom bit', async () => {
    // a PNG made on the fly: black circle on white
    const { encodePng } = await import('../src/server/images');
    const w = 120, h = 120, px = new Uint8Array(w * h * 3).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 60, y - 60) < 40) px.fill(0, (y * w + x) * 3, (y * w + x) * 3 + 3);
    const f = path.join(dir, 'dot.png');
    fs.writeFileSync(f, encodePng(w, h, px, 3));
    const t = await call('trace_image', { source: f, width: 3 });
    expect(t.shapes).toBe(1);
    const s = await call('get_project');
    const traced = s.vectors.find((v: any) => v.id === t.ids[0]);
    expect(traced.bbox.width).toBeCloseTo(2, 1); // 80 px circle in a 120 px image at 3" wide
    const tool = await call('add_tool', { type: 'flat', diameter: 0.1875, material: 'softwood' });
    expect(tool.name).toBe('3/16" flat end mill');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'tool-library.json'), 'utf8')).some((x: any) => x.name === '3/16" flat end mill')).toBe(true);
  }, 60000);
});

describe('image library + SVG import through Claude', () => {
  const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 400 200"><path id="star" d="M 200 10 L 240 90 L 330 100 L 260 160 L 280 190 L 200 140 L 120 190 L 140 160 L 70 100 L 160 90 Z"/><text x="5" y="5">x</text></svg>';
  it('save_image copies into the library; list_images shows it; library names work as sources', async () => {
    await call('create_project', { name: 'svgtest', width: 12, height: 8, thickness: 0.75 });
    const { encodePng } = await import('../src/server/images');
    const w = 100, h = 100, px = new Uint8Array(w * h * 3).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 50, y - 50) < 30) px.fill(0, (y * w + x) * 3, (y * w + x) * 3 + 3);
    const f = path.join(dir, 'disc.png');
    fs.writeFileSync(f, encodePng(w, h, px, 3));
    const saved = await call('save_image', { source: f, name: 'my disc' });
    expect(saved.saved_as).toBe('my disc.png');
    expect(fs.existsSync(path.join(dir, 'images', 'my disc.png'))).toBe(true);
    const svgSaved = await call('save_image', { source: 'data:image/svg+xml;utf8,' + encodeURIComponent(svgText), name: 'star.svg' });
    expect(svgSaved.saved_as).toBe('star.svg');
    const list = await call('list_images');
    expect(list.map((i: any) => i.name).sort()).toEqual(['my disc.png', 'star.svg']);
    // a bare library name is enough as a source
    const t = await call('trace_image', { source: 'my disc.png', width: 2 });
    expect(t.shapes).toBe(1);
    // an SVG sent to trace_image is redirected, not mangled
    await expect(call('trace_image', { source: 'star.svg', width: 2 })).rejects.toThrow(/import_svg/);
  }, 60000);

  it('import_svg brings the shapes in as curves at the file\'s real size, or at a requested width', async () => {
    const r = await call('import_svg', { source: 'star.svg' });
    expect(r.shapes).toBe(1);
    // the star spans x 70..330 and y 10..190 of a 400 x 200 file that is 4 x 2 inches
    expect(r.width).toBeCloseTo(2.6, 3);
    expect(r.height).toBeCloseTo(1.8, 3);
    expect(r.warnings.join(' ')).toMatch(/text/);
    const proj = await call('get_project');
    const v = proj.vectors.find((x: any) => x.id === r.ids[0]);
    expect(v.type).toBe('path');
    expect(v.bbox.width).toBeCloseTo(2.6, 3);
    expect(Math.abs((v.bbox.left + v.bbox.right) / 2 - 6)).toBeLessThan(1e-3); // centred on the 12" stock
    const wide = await call('import_svg', { source: 'star.svg', width: 5, center_x: 3, center_y: 4 });
    expect(wide.width).toBe(5);
    expect(wide.height).toBeCloseTo(5 * (180 / 260), 3);
    // too big for the stock gets a warning, an unknown name a clear error
    const big = await call('import_svg', { source: 'star.svg', width: 20 });
    expect(big.warnings.join(' ')).toMatch(/outside the stock/);
    await expect(call('import_svg', { source: 'nothing-here.svg' })).rejects.toThrow(/No file/);
    await expect(call('import_svg', { source: 'disc.png'.replace('disc', 'my disc') })).rejects.toThrow(/SVG/);
  }, 60000);

  it('imported shapes can be given toolpaths and pass the safety checks', async () => {
    const proj = await call('get_project');
    const star = proj.vectors.filter((v: any) => v.name === 'path 1').slice(0, 1).concat(proj.vectors.filter((v: any) => v.type === 'path').slice(0, 1))[0];
    await call('add_toolpath', { type: 'vcarve', vector_ids: [star.id], tool: '60 v-bit' });
    const c = await call('run_checks');
    expect(c.errors).toEqual([]);
  }, 120000);
});

import { execFileSync } from 'node:child_process';
describe('setup-claude script', () => {
  it('adds cnc-studio to the Claude desktop config, keeps other servers, makes a backup', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-home-'));
    const cfgDir = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude') : path.join(home, '.config', 'Claude');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }));
    const out = execFileSync(process.execPath, [path.join(root, 'scripts/setup-claude.mjs')], { env: { ...process.env, HOME: home, USERPROFILE: home } }).toString();
    expect(out).toMatch(/Updated/);
    const cfg = JSON.parse(fs.readFileSync(path.join(cfgDir, 'claude_desktop_config.json'), 'utf8'));
    expect(cfg.theme).toBe('dark');
    expect(cfg.mcpServers.other.command).toBe('x');
    expect(cfg.mcpServers['cnc-studio'].command).toBe(process.execPath);
    expect(cfg.mcpServers['cnc-studio'].args[0]).toBe(path.join(root, 'mcp.mjs'));
    expect(fs.existsSync(path.join(cfgDir, 'claude_desktop_config.json.backup'))).toBe(true);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
