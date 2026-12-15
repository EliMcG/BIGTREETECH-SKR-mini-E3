/**
 * Automated UI check: starts the app against a temp projects folder, drives it in
 * headless Chromium, and verifies drawing, editing, saving, live reload and tracing.
 * Run:  npm run test:ui     (screenshots land in test-output/)
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'test-output');
fs.mkdirSync(out, { recursive: true });
const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-ui-'));
fs.copyFileSync(path.join(root, 'examples/test-sign.cnc.json'), path.join(projDir, 'test-sign.cnc.json'));
fs.copyFileSync(path.join(root, 'examples/relief-demo.cnc.json'), path.join(projDir, 'relief-demo.cnc.json'));
fs.copyFileSync(path.join(root, 'examples/foam-relief.cnc.json'), path.join(projDir, 'foam-relief.cnc.json'));
fs.utimesSync(path.join(projDir, 'foam-relief.cnc.json'), new Date(Date.now() - 120000), new Date(Date.now() - 120000));
fs.utimesSync(path.join(projDir, 'relief-demo.cnc.json'), new Date(Date.now() - 90000), new Date(Date.now() - 90000));
fs.copyFileSync(path.join(root, 'examples/welcome-sign.cnc.json'), path.join(projDir, 'welcome-sign.cnc.json'));
fs.utimesSync(path.join(projDir, 'test-sign.cnc.json'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
const PORT = 5199;
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort'], {
  cwd: root, env: { ...process.env, CNC_PROJECTS_DIR: projDir, CNC_CONFIG_DIR: projDir + '-cfg' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
const url = `http://127.0.0.1:${PORT}/`;
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(url)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 150));
}

let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };
// cloud test machines have a pre-installed Chromium; on your PC run "npx playwright install chromium" once
let browser;
try {
  browser = await chromium.launch(fs.existsSync('/opt/pw-browsers/chromium') ? { executablePath: '/opt/pw-browsers/chromium' } : {});
} catch (e) {
  server.kill();
  console.log('Could not start Chromium. On your own PC run once:  npx playwright install chromium\n' + e.message);
  process.exit(1);
}
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
try {
  await page.goto(url);
  await page.waitForFunction(() => window.cncStudio?.store.state.fileName === 'welcome-sign.cnc.json');
  // wait for fonts to render the text
  await page.waitForFunction(() => { const s = window.cncStudio; return s.store.state.design.vectors.length === 5 && !s.fonts.isLoading('Lobster') && !s.fonts.isLoading('Oswald', 'Medium'); });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, '1-welcome-sign.png') });
  check(true, 'opened example project with fonts');

  const S = () => page.evaluate(() => window.cncStudio.store.state);
  const box = await page.locator('canvas.design-canvas').boundingBox();
  const toScreen = (x, y) => page.evaluate(([x, y]) => window.cncStudio.canvas.toScreen([x, y]), [x, y]);

  // draw a rectangle from (1,1) to (4,3) inches with the Rect tool
  await page.keyboard.press('r');
  let a = await toScreen(1, 1), b = await toScreen(4, 3);
  await page.mouse.move(box.x + a[0], box.y + a[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + b[0], box.y + b[1], { steps: 8 });
  await page.mouse.up();
  let st = await S();
  const rect = st.design.vectors.at(-1);
  check(rect.type === 'rect' && Math.abs(rect.x - 1) < 1e-9 && Math.abs(rect.y - 1) < 1e-9 && Math.abs(rect.width - 3) < 1e-9 && Math.abs(rect.height - 2) < 1e-9,
    `rectangle drawn exactly 3" x 2" at (1,1): got ${JSON.stringify({ x: rect.x, y: rect.y, w: rect.width, h: rect.height })}`);

  // set width via the properties panel using a fraction
  const wInput = page.locator('[data-k="w"]');
  await wInput.fill('4 1/2');
  await wInput.press('Enter');
  st = await S();
  const r2 = st.design.vectors.find((v) => v.id === rect.id);
  check(Math.abs(r2.width - 4.5) < 1e-9 && Math.abs(r2.x + r2.width / 2 - 2.5) < 1e-9, `typed width "4 1/2" -> ${r2.width}", centre kept at X 2.5`);

  // autosave reaches the disk
  await page.waitForFunction(() => window.cncStudio.store.state.saveStatus === 'saved', null, { timeout: 5000 });
  const onDisk = JSON.parse(fs.readFileSync(path.join(projDir, 'welcome-sign.cnc.json'), 'utf8'));
  check(onDisk.vectors.some((v) => v.id === rect.id && v.width === 4.5), 'autosaved to the .cnc.json file');

  // circle tool: drag from centre (8,4) to radius 1.5
  await page.keyboard.press('c');
  a = await toScreen(12, 6); b = await toScreen(13.5, 6);
  await page.mouse.move(box.x + a[0], box.y + a[1]); await page.mouse.down();
  await page.mouse.move(box.x + b[0], box.y + b[1], { steps: 5 }); await page.mouse.up();
  st = await S();
  const circ = st.design.vectors.at(-1);
  check(circ.type === 'ellipse' && Math.abs(circ.rx - 1.5) < 1e-9 && circ.cx === 12, `circle r=1.5 at (12,6): got r=${circ.rx}`);

  // line tool: 3 clicks + Enter
  await page.keyboard.press('l');
  for (const [x, y] of [[1, 6], [3, 7], [5, 6]]) { const p = await toScreen(x, y); await page.mouse.click(box.x + p[0], box.y + p[1]); }
  await page.keyboard.press('Enter');
  st = await S();
  const line = st.design.vectors.at(-1);
  check(line.type === 'polyline' && line.points.length === 3 && !line.closed, `polyline with 3 points: ${JSON.stringify(line.points)}`);

  // pen tool: smooth node via drag, close on first point
  await page.keyboard.press('b');
  const p1 = await toScreen(6, 1), p2 = await toScreen(7, 2), p2h = await toScreen(7.5, 2), p3 = await toScreen(8, 1);
  await page.mouse.click(box.x + p1[0], box.y + p1[1]);
  await page.mouse.move(box.x + p2[0], box.y + p2[1]); await page.mouse.down(); await page.mouse.move(box.x + p2h[0], box.y + p2h[1], { steps: 4 }); await page.mouse.up();
  await page.mouse.click(box.x + p3[0], box.y + p3[1]);
  await page.mouse.click(box.x + p1[0], box.y + p1[1]);
  st = await S();
  const pen = st.design.vectors.at(-1);
  check(pen.type === 'path' && pen.d.includes('C') && pen.d.trim().endsWith('Z'), `closed bezier path: ${pen.d}`);

  // move the circle with the mouse by exactly 1" (snap 1/16)
  await page.keyboard.press('v');
  a = await toScreen(12, 6); b = await toScreen(13, 6);
  await page.mouse.move(box.x + a[0], box.y + a[1]); await page.mouse.down();
  await page.mouse.move(box.x + b[0], box.y + b[1], { steps: 6 }); await page.mouse.up();
  st = await S();
  check(st.design.vectors.find((v) => v.id === circ.id).cx === 13, 'dragged circle 1" to the right');

  // undo/redo
  await page.keyboard.press('Control+z');
  st = await S();
  check(st.design.vectors.find((v) => v.id === circ.id).cx === 12, 'undo restored the circle position');
  await page.keyboard.press('Control+y');

  // text tool + typing
  await page.keyboard.press('t');
  const tp = await toScreen(1, 0.5);
  await page.mouse.click(box.x + tp[0], box.y + tp[1]);
  await page.locator('textarea.text-edit').fill('OPEN');
  await page.waitForTimeout(500);
  st = await S();
  check(st.design.vectors.at(-1).type === 'text' && st.design.vectors.at(-1).text === 'OPEN', 'text object created and edited');
  await page.keyboard.press('Escape');
  await page.evaluate((id) => window.cncStudio.store.select([id]), st.design.vectors.at(-1).id);
  await page.waitForTimeout(100);
  check((await page.locator('textarea.text-edit').inputValue()) === 'OPEN', 'text box in the panel shows the text when re-selected');
  const capH = await page.evaluate(() => { const c = window.cncStudio.canvas; return c.selectionBBox(); });
  // flat capitals (E, N) are exactly 1"; the round O overshoots ~1.4% above and below by design
  const hgt = capH.maxY - capH.minY;
  check(hgt > 1 && hgt < 1.04, `1" letter height: "OPEN" is ${hgt.toFixed(4)}" tall incl. the O's overshoot`);

  // external change to the file -> app reloads it
  await page.waitForFunction(() => window.cncStudio.store.state.saveStatus === 'saved', null, { timeout: 5000 });
  const f = path.join(projDir, 'welcome-sign.cnc.json');
  const ext = JSON.parse(fs.readFileSync(f, 'utf8'));
  ext.stock.width = 18;
  ext.vectors.push({ id: 'ext-added', type: 'rect', x: 15, y: 0.25, width: 2, height: 1 });
  fs.writeFileSync(f, JSON.stringify(ext, null, 2));
  await page.waitForFunction(() => window.cncStudio.store.state.design.vectors.some((v) => v.id === 'ext-added'), null, { timeout: 8000 });
  st = await S();
  check(st.design.stock.width === 18, 'file changed outside the app was reloaded live (stock 18" wide, new rect present)');
  await page.screenshot({ path: path.join(out, '2-after-edits.png') });

  // broken external edit is rejected, app keeps working design
  fs.writeFileSync(f, '{ "broken": ');
  await page.waitForTimeout(1200);
  st = await S();
  check(st.design.stock.width === 18, 'broken file on disk is NOT loaded (design kept)');
  const msg = await page.locator('#statusbar .msg').textContent();
  check(/error/i.test(msg ?? ''), `user is told about the broken file: "${msg?.slice(0, 80)}…"`);

  // image trace: make a picture of a black ring + bar in the page and open the trace dialog
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 200;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 400, 200);
    g.fillStyle = '#000'; g.beginPath(); g.arc(100, 100, 80, 0, Math.PI * 2); g.arc(100, 100, 40, 0, Math.PI * 2, true); g.fill('evenodd');
    g.fillRect(220, 60, 160, 80);
    const blob = await new Promise((r) => c.toBlob(r));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'logo.png', { type: 'image/png' }));
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt }));
  });
  await page.waitForSelector('.modal .trace-preview');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, '3-trace-dialog.png') });
  const traceInfo = await page.locator('.modal .hint').first().textContent();
  check(/2 shapes/.test(traceInfo), `trace found the 2 shapes: "${traceInfo}"`);
  const before = (await S()).design.vectors.length;
  await page.getByRole('button', { name: 'Add vectors' }).click();
  st = await S();
  const traced = st.design.vectors.slice(before);
  check(traced.length === 2 && traced.every((v) => v.type === 'path'), 'trace added 2 path vectors');
  const bb = await page.evaluate((ids) => ids.map((id) => window.cncStudio.canvas.selectionBBox && (window.cncStudio.store.select([id]), window.cncStudio.canvas.selectionBBox())), traced.map((v) => v.id));
  const wTotal = Math.max(...bb.map((b) => b.maxX)) - Math.min(...bb.map((b) => b.minX));
  // default placement width = min(0.8*18, 0.8*8/0.5) = 12.8" for the 400px image; ring spans px 20..180, bar 220..380 => 360px of 400 => 11.52"
  check(Math.abs(wTotal - 11.52) < 0.05, `traced artwork width ${wTotal.toFixed(3)}" (expected 11.52")`);
  await page.keyboard.press('Escape');

  // 3D view renders
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, '4-3d-view.png') });
  check(await page.locator('#view3d canvas').count() === 1, '3D view created a WebGL canvas');
  await page.getByRole('button', { name: '2D', exact: true }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(out, '5-final-2d.png') });

  // ---------------- Stage 2: toolpaths ----------------
  // make a cut-out toolpath for the rectangle drawn earlier, through the UI
  await page.evaluate((id) => window.cncStudio.store.select([id]), rect.id);
  await page.getByRole('button', { name: 'Toolpaths', exact: true }).click();
  await page.getByRole('button', { name: 'Cut-out / Profile' }).click();
  st = await S();
  const newTp = st.design.toolpaths.at(-1);
  check(newTp?.type === 'profile' && newTp.vectorIds[0] === rect.id && Math.abs(newTp.depth - 0.77) < 1e-9, `cut-out toolpath created for the rectangle, depth ${newTp?.depth}" (stock + 0.02)`);
  await page.waitForFunction(() => !document.querySelector('.checks')?.textContent?.includes('Calculating'), null, { timeout: 15000 });

  // open the test sign
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: /^test-sign/ }).click();
  await page.waitForFunction(() => window.cncStudio.store.state.fileName === 'test-sign.cnc.json');
  await page.waitForFunction(() => document.querySelector('.checks .ok')?.textContent?.includes('All safety checks passed'), null, { timeout: 30000 });
  const est = await page.locator('.big-num').textContent();
  check(/min/.test(est), `test sign: all safety checks pass, ${est}`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, '6-test-sign-toolpaths.png') });

  // simulate
  await page.getByRole('button', { name: 'Simulate in 3D' }).click();
  await page.waitForFunction(() => window.cncStudio.camState?.heightmap, null, { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(out, '7-test-sign-simulation.png') });
  check(await page.evaluate(() => !!window.cncStudio.camState?.heightmap), 'material-removal simulation finished and is shown in 3D');
  await page.getByRole('button', { name: '2D', exact: true }).click();

  // export
  await page.getByRole('button', { name: 'Export G-code' }).click();
  await page.waitForSelector('.modal .files', { timeout: 30000 });
  await page.screenshot({ path: path.join(out, '8-export.png') });
  const gdir = path.join(projDir, 'test-sign-gcode');
  const ncs = fs.existsSync(gdir) ? fs.readdirSync(gdir).sort() : [];
  check(ncs.join(',') === 'test-sign_01_60deg-v-bit.nc,test-sign_02_1-4in-flat-end-mill.nc', `G-code files saved next to the project: ${ncs.join(', ')}`);
  const g1 = ncs.length ? fs.readFileSync(path.join(gdir, ncs[1]), 'utf8') : '';
  check(g1.includes('G20 G90') && /START THE SPINDLE BY HAND at about 10000 RPM/.test(g1) && /^M0$/m.test(g1) && g1.trim().endsWith('M30'), 'G-code has G20 G90, a pause to start the hand-set spindle (10000 RPM), ends with M30');
  await page.keyboard.press('Escape');

  // a dangerous change is blocked: make the cut-out deeper than the board
  await page.evaluate(() => { const s = window.cncStudio.store; s.commit((d) => ({ ...d, toolpaths: d.toolpaths.map((t) => (t.id === 'tp-cutout' ? { ...t, depth: 0.9 } : t)) })); });
  await page.waitForFunction(() => document.querySelector('.checks .err'), null, { timeout: 30000 });
  const blocked = await page.getByRole('button', { name: 'Export G-code' }).isDisabled();
  const errText = await page.locator('.checks .err').first().textContent();
  check(blocked && /deep/.test(errText), `too-deep cut blocks export: "${errText}"`);
  await page.keyboard.press('Control+z');

  // ---------------- Stage 3: relief ----------------
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: /^relief-demo/ }).click();
  await page.waitForFunction(() => window.cncStudio.store.state.fileName === 'relief-demo.cnc.json');
  await page.getByRole('button', { name: '3D Relief', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.big-num')?.textContent?.includes('Model height'), null, { timeout: 60000 });
  const mh = await page.locator('.big-num').textContent();
  const mhv = parseFloat(mh.replace(/[^0-9.]/g, ''));
  check(mhv > 0.55 && mhv < 0.66, `relief demo model built: ${mh}`);
  await page.getByRole('button', { name: 'View in 3D' }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, '9-relief-demo-3d.png') });
  // make a new 3D shape through the UI: select a dimple circle and click "Make 3D shape"
  await page.getByRole('button', { name: '2D', exact: true }).click();
  const nComp = (await S()).design.components.length;
  await page.evaluate(() => window.cncStudio.store.select(['dimple-r']));
  await page.getByRole('button', { name: 'Make 3D shape' }).click();
  st = await S();
  check(st.design.components.length === nComp + 1 && st.design.components.at(-1).type === 'shape' && st.view === '3d', 'Make 3D shape adds a component and shows the 3D view');
  await page.keyboard.press('Control+z');

  // ---------------- Stage 4: 3D machining + machines + tools ----------------
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: /^foam-relief/ }).click();
  await page.waitForFunction(() => window.cncStudio.store.state.fileName === 'foam-relief.cnc.json');
  await page.getByRole('button', { name: 'Toolpaths', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.checks .ok')?.textContent?.includes('All safety checks passed'), null, { timeout: 120000 });
  check(true, `foam relief: all safety checks pass, ${await page.locator('.big-num').textContent()}`);
  await page.screenshot({ path: path.join(out, '10-foam-relief-toolpaths.png') });
  await page.getByRole('button', { name: 'Simulate in 3D' }).click();
  await page.waitForFunction(() => window.cncStudio.camState?.heightmap, null, { timeout: 180000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, '11-foam-relief-simulation.png') });
  check(await page.evaluate(() => !!window.cncStudio.camState?.heightmap), 'foam relief roughing + finishing simulated');
  await page.getByRole('button', { name: 'Export G-code' }).click();
  await page.waitForSelector('.modal .files', { timeout: 60000 });
  const fdir = path.join(projDir, 'foam-relief-gcode');
  const fnc = fs.existsSync(fdir) ? fs.readdirSync(fdir).sort() : [];
  const fg = fnc.length ? fs.readFileSync(path.join(fdir, fnc[0]), 'utf8') : '';
  check(fnc.length === 2 && /START THE SPINDLE BY HAND/.test(fg) && /^M0$/m.test(fg) && !/\bM3\b/.test(fg), `foam G-code exported (${fnc.join(', ')}) with a manual-spindle pause, no M3`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '2D', exact: true }).click();

  // new tool through the dialog: a 3/16" flat end mill
  const nTools = (await S()).design.tools.length;
  await page.getByRole('button', { name: '+ New tool' }).click();
  const dia = page.locator('.modal input.num').first();
  await dia.fill('3/16');
  await dia.press('Enter');
  await page.getByRole('button', { name: 'Add tool' }).click();
  await page.waitForFunction((n) => window.cncStudio.store.state.design.tools.length > n, nTools, { timeout: 5000 }).catch(() => {});
  for (let i = 0; i < 50 && !fs.existsSync(path.join(projDir, 'tool-library.json')); i++) await page.waitForTimeout(100);
  st = await S();
  const nt = st.design.tools.at(-1);
  check(st.design.tools.length === nTools + 1 && nt.name === '3/16" flat end mill' && Math.abs(nt.diameter - 0.1875) < 1e-9 && nt.feed > 0, `new tool added: ${nt.name}, ${nt.feed} in/min`);
  const lib = JSON.parse(fs.readFileSync(path.join(projDir, 'tool-library.json'), 'utf8'));
  check(lib.some((t) => t.name === '3/16" flat end mill'), 'new tool saved to the shared tool library');

  // machine profiles: the stock panel shows the machine; add a second machine and switch to it
  await page.getByRole('button', { name: 'Design', exact: true }).click();
  await page.getByRole('button', { name: '⚙', exact: true }).click();
  await page.getByRole('button', { name: '+ New machine' }).click();
  const mName = page.locator('.modal input[type=text]').first();
  await mName.fill('Shop router 4x4');
  await mName.press('Tab');
  await page.getByRole('button', { name: 'Save & use for this project' }).click();
  await page.waitForTimeout(300);
  st = await S();
  const machines = JSON.parse(fs.readFileSync(path.join(projDir, 'machines.json'), 'utf8'));
  check(machines.length === 2 && st.design.machine.name === 'Shop router 4x4', `second machine saved and selected for the project (${machines.map((m) => m.name).join(' + ')})`);
  await page.screenshot({ path: path.join(out, '12-machines.png') });
  const fitOk = await page.evaluate(() => { const c = window.cncStudio.canvas; const [x0, y0] = c.toScreen([0, 0]); const [x1, y1] = c.toScreen([6, 4]); return x0 > 0 && y1 > 0 && x1 < c.el.clientWidth && y0 < c.el.clientHeight && x1 - x0 > 300; });
  check(fitOk, 'after opening a project in the 3D view, the 2D view is zoomed to the stock');

  // ---------------- Stage 5: Claude (MCP) drives the open app live ----------------
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const mcp = new Client({ name: 'ui-test', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'mcp.mjs')], env: { ...process.env, CNC_PROJECTS_DIR: projDir, CNC_CONFIG_DIR: projDir + '-cfg' }, stderr: 'ignore' }));
  const call = async (name, args = {}) => { const r = await mcp.callTool({ name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return JSON.parse(r.content[0].text); };
  await call('create_project', { name: 'claude-sign', width: 14, height: 7, thickness: 0.75 });
  await page.waitForFunction(() => window.cncStudio.store.state.fileName === 'claude-sign.cnc.json', null, { timeout: 15000 });
  check(true, 'create_project from Claude: the open app switched to the new project');
  const ttl = await call('add_text', { text: 'Welcome', font: 'Lobster', size: 2 });
  await call('add_border', { style: 'scalloped', corner: 0.6 });
  await page.waitForFunction((id) => window.cncStudio.store.state.design.vectors.some((v) => v.id === id), ttl.id, { timeout: 15000 });
  check(true, 'text and border added by Claude appear live in the app');
  await call('add_toolpath', { type: 'vcarve', vector_ids: [ttl.id], tool: '60 v-bit' });
  await page.getByRole('button', { name: 'Toolpaths', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.checks .ok')?.textContent?.includes('All safety checks passed'), null, { timeout: 60000 });
  await page.getByRole('button', { name: '2D', exact: true }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, '13-claude-made-this.png') });
  check(true, 'toolpath added by Claude shows in the app with checks passing');
  await mcp.close();

  // ---------------- getting back from the 3D view (reported bug) ----------------
  const viewNow = () => page.evaluate(() => window.cncStudio.store.state.view);
  const goTo3d = async () => { await page.getByRole('button', { name: '3D', exact: true }).click(); await page.waitForFunction(() => window.cncStudio.store.state.view === '3d'); };
  await goTo3d();
  check(await page.locator('#back2d').isVisible(), '3D view shows a big "Back to design" button');
  await page.locator('#back2d').click();
  check((await viewNow()) === '2d', 'Back to design button returns to the design window');
  await goTo3d(); await page.getByRole('button', { name: 'Design', exact: true }).click();
  check((await viewNow()) === '2d', 'clicking the Design tab from the 3D view returns to the design window');
  await goTo3d(); await page.getByRole('button', { name: /Rectangle/ }).click();
  check((await viewNow()) === '2d', 'picking a drawing tool from the 3D view returns to the design window');
  await goTo3d(); await page.keyboard.press('Escape');
  check((await viewNow()) === '2d', 'Esc in the 3D view returns to the design window');
  await goTo3d(); await page.keyboard.press('r');
  check((await viewNow()) === '2d', 'a tool shortcut key in the 3D view returns to the design window');
  await page.keyboard.press('v');

  // ---------------- Settings menu ----------------
  const topModal = () => page.locator('.modal-back').last();
  await page.getByRole('button', { name: '⚙ Settings' }).click();
  await page.waitForSelector('.settings-modal');
  await page.waitForSelector('.bit-list .obj');
  const factory = await page.locator('.bit-list .obj').count();
  check(factory >= 5, `Settings opens on the bit library (${factory} bits listed)`);
  await page.screenshot({ path: path.join(out, '14-settings-bits.png') });
  // add a new bit through the dialog
  await page.getByRole('button', { name: '+ New bit' }).click();
  const diaIn = topModal().locator('input.num').first();
  await diaIn.fill('5/32'); await diaIn.press('Enter');
  await topModal().getByRole('button', { name: 'Add tool', exact: true }).click();
  const libPath = path.join(projDir, 'tool-library.json');
  for (let i = 0; i < 50; i++) { if (fs.existsSync(libPath) && JSON.parse(fs.readFileSync(libPath, 'utf8')).some((t) => t.name === '5/32" flat end mill')) break; await page.waitForTimeout(100); }
  let lib2 = JSON.parse(fs.readFileSync(libPath, 'utf8'));
  const nb = lib2.find((t) => t.name === '5/32" flat end mill');
  check(!!nb && Math.abs(nb.diameter - 0.15625) < 1e-9 && nb.feed > 0, `new bit saved to the library: ${nb?.name}, ${nb?.feed} in/min`);
  // edit its feed in the form
  const feedIn = page.locator('.tool-form .row', { hasText: 'Feed (in/min)' }).locator('input');
  await feedIn.fill('33'); await feedIn.press('Enter');
  for (let i = 0; i < 50; i++) { lib2 = JSON.parse(fs.readFileSync(libPath, 'utf8')); if (lib2.find((t) => t.id === nb.id).feed === 33) break; await page.waitForTimeout(100); }
  check(lib2.find((t) => t.id === nb.id).feed === 33, 'editing a bit in Settings saves it right away (feed 33)');
  await page.getByRole('button', { name: 'Add to this project' }).click();
  check((await S()).design.tools.some((t) => t.id === nb.id && t.feed === 33), 'Add to this project copies the bit into the open project');
  // preferences
  await page.locator('.snav', { hasText: 'Preferences' }).click();
  const widthIn = page.locator('.settings-content .row', { hasText: 'Width (X)' }).locator('input');
  await widthIn.fill('20'); await widthIn.press('Enter');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  for (let i = 0; i < 50 && !fs.existsSync(path.join(projDir, 'settings.json')); i++) await page.waitForTimeout(100);
  check(JSON.parse(fs.readFileSync(path.join(projDir, 'settings.json'), 'utf8')).newProject.width === 20, 'preferences saved (new projects 20" wide)');
  await page.screenshot({ path: path.join(out, '15-settings-preferences.png') });
  // G-code folder
  await page.locator('.snav', { hasText: 'Folders' }).click();
  const gdirPath = path.join(os.tmpdir(), 'cnc-ui-gcode-' + process.pid);
  const gcodeIn = page.locator('.settings-content input[type=text]').nth(1);
  await gcodeIn.fill(gdirPath);
  await page.locator('.settings-content .btns').nth(1).getByRole('button', { name: 'Save' }).click();
  for (let i = 0; i < 50 && !fs.existsSync(path.join(projDir + '-cfg', 'cnc-studio.config.json')); i++) await page.waitForTimeout(100);
  check(JSON.parse(fs.readFileSync(path.join(projDir + '-cfg', 'cnc-studio.config.json'), 'utf8')).gcodeDir === gdirPath, 'G-code folder setting saved');
  await page.screenshot({ path: path.join(out, '16-settings-folders.png') });
  // Claude + fonts + machines pages load
  await page.locator('.snav', { hasText: 'Claude' }).click();
  await page.waitForSelector('.settings-content .section-title');
  check(/Claude/.test(await page.locator('.settings-content').textContent()), 'Claude page loads and shows the connection status');
  await page.locator('.snav', { hasText: 'Fonts' }).click();
  await page.waitForSelector('.settings-content .section-title');
  check(/font families/.test(await page.locator('.settings-content').textContent()), 'Fonts page loads');
  await page.locator('.snav', { hasText: 'Machines' }).click();
  await page.waitForSelector('.settings-content .obj');
  check(await page.locator('.settings-content .obj').count() >= 2, 'Machines page lists the machines');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  // new project dialog now uses the preferences
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const widthDefault = await page.locator('.modal .row', { hasText: 'Width (X)' }).locator('input').inputValue();
  check(widthDefault === '20', `New project dialog starts with the preferred width (${widthDefault}")`);
  await page.keyboard.press('Escape');
  // export now goes to the chosen G-code folder
  await page.getByRole('button', { name: 'Toolpaths', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.checks .ok')?.textContent?.includes('All safety checks passed'), null, { timeout: 60000 });
  await page.getByRole('button', { name: 'Export G-code' }).click();
  await page.waitForSelector('.modal .files', { timeout: 60000 });
  const exported = fs.existsSync(gdirPath) ? fs.readdirSync(gdirPath) : [];
  check(exported.some((f) => f.endsWith('.nc')) && !!(await page.getByRole('button', { name: 'Open G-code folder' }).count()), `export went to the chosen G-code folder (${exported.join(', ')}) and offers Open G-code folder`);
  await page.keyboard.press('Escape');
  fs.rmSync(gdirPath, { recursive: true, force: true });

  // ---------------- image library + SVG import ----------------
  const ringPng = Buffer.from((await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 200; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 200, 200); g.fillStyle = '#000'; g.beginPath(); g.arc(100, 100, 80, 0, 7); g.arc(100, 100, 40, 0, 7, true); g.fill('evenodd'); return c.toDataURL('image/png'); })).split(',')[1], 'base64');
  const houseSvg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="3in" height="2in" viewBox="0 0 300 200"><path id="roof" d="M 20 100 L 150 10 L 280 100 Z"/><rect id="wall" x="50" y="100" width="200" height="90" rx="10"/><circle id="window" cx="150" cy="140" r="25" fill="none" stroke="black"/><text x="10" y="10">hi</text></svg>';
  const libDir = path.join(projDir, 'images');
  await page.getByRole('button', { name: '🖼 Images' }).click();
  await page.waitForSelector('.lib-modal');
  // the picture pasted and traced earlier in this run was kept automatically ("save a copy" is on by default)
  await page.waitForSelector('.lib-card, .lib-empty');
  const base0 = await page.locator('.lib-card').count();
  check(base0 === 1 && fs.readdirSync(libDir).some((f) => /\.png$/.test(f)), `the earlier pasted picture was kept in the library automatically (${base0} picture)`);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '+ Add pictures…' }).click()]);
  await chooser.setFiles([{ name: 'ring.png', mimeType: 'image/png', buffer: ringPng }, { name: 'house.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(houseSvg) }]);
  await page.waitForFunction((n) => document.querySelectorAll('.lib-card').length === n + 2, base0, { timeout: 10000 });
  check(fs.existsSync(path.join(libDir, 'ring.png')) && fs.existsSync(path.join(libDir, 'house.svg')), 'added pictures are stored on disk in <projects>/images');
  const thumbsOk = await page.evaluate(() => new Promise((res) => setTimeout(() => res([...document.querySelectorAll('.lib-thumb img')].every((i) => i.complete && i.naturalWidth > 0)), 800)));
  check(thumbsOk, 'thumbnails of the PNG and the SVG both load');
  await page.screenshot({ path: path.join(out, '17-image-library.png') });
  // search
  await page.locator('.lib-bar input[type=text]').fill('house');
  check((await page.locator('.lib-card').count()) === 1, 'search narrows the library to matching pictures');
  await page.locator('.lib-bar input[type=text]').fill('');
  // SVG -> real vectors
  await page.locator('.lib-card', { hasText: 'house.svg' }).click();
  await page.locator('.lib-actions').getByRole('button', { name: 'Import as vectors…' }).click();
  await page.waitForSelector('.modal .trace-preview');
  const svgInfo = await page.locator('.modal .hint').first().textContent();
  check(/3 shapes found/.test(svgInfo) && /3" × 2"/.test(svgInfo), `SVG import finds the 3 shapes and reads its 3" x 2" size: "${svgInfo.slice(0, 90)}…"`);
  check(/text/.test(await page.locator('.modal .warn').allTextContents().then((a) => a.join(' '))), 'SVG import warns that text is not imported');
  await page.screenshot({ path: path.join(out, '18-svg-import.png') });
  const nBefore = (await S()).design.vectors.length;
  await page.getByRole('button', { name: 'Import shapes' }).click();
  st = await S();
  const svgVecs = st.design.vectors.slice(nBefore);
  const sb = await page.evaluate(() => window.cncStudio.canvas.selectionBBox());
  // the drawing inside the 3" x 2" page spans x 20..280 and y 10..190 of 300 x 200 units = 2.6" x 1.8"
  check(svgVecs.length === 3 && svgVecs.every((v) => v.type === 'path') && Math.abs(sb.maxX - sb.minX - 2.6) < 0.01 && Math.abs(sb.maxY - sb.minY - 1.8) < 0.01 && Math.abs((sb.minX + sb.maxX) / 2 - 7) < 0.01, `SVG imported as 3 curve shapes at the file's real size, 2.6" x 1.8", centred on the stock (${(sb.maxX - sb.minX).toFixed(3)} x ${(sb.maxY - sb.minY).toFixed(3)})`);
  // picture -> trace
  await page.getByRole('button', { name: '🖼 Images' }).click();
  await page.locator('.lib-card', { hasText: 'ring.png' }).click();
  await page.locator('.lib-actions').getByRole('button', { name: 'Trace to vectors…' }).click();
  await page.waitForSelector('.modal .trace-preview');
  check((await page.locator('.modal', { hasText: 'Save a copy in my image library' }).count()) === 0, 'tracing a picture that is already in the library does not offer to save it again');
  const nB2 = (await S()).design.vectors.length;
  await page.getByRole('button', { name: 'Add vectors' }).click();
  check((await S()).design.vectors.length === nB2 + 1, 'library picture traced into 1 shape (ring with its hole)');
  // reference picture, rename, delete
  await page.getByRole('button', { name: '🖼 Images' }).click();
  await page.locator('.lib-card', { hasText: 'ring.png' }).click();
  const nImg = (await S()).design.images.length;
  await page.locator('.lib-actions').getByRole('button', { name: 'Add as reference picture' }).click();
  await page.waitForFunction((n) => window.cncStudio.store.state.design.images.length === n + 1, nImg, { timeout: 5000 }).catch(() => {});
  check((await S()).design.images.length === nImg + 1, 'Add as reference picture puts it under the drawing');
  await page.getByRole('button', { name: '🖼 Images' }).click();
  await page.locator('.lib-card', { hasText: 'house.svg' }).click();
  page.once('dialog', (d) => d.accept('castle'));
  await page.locator('.lib-actions').getByRole('button', { name: 'Rename' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.lib-name')].some((e) => e.textContent === 'castle.svg'), null, { timeout: 5000 });
  check(fs.existsSync(path.join(libDir, 'castle.svg')) && !fs.existsSync(path.join(libDir, 'house.svg')), 'renaming "castle" keeps the .svg extension');
  page.once('dialog', (d) => d.accept());
  await page.locator('.lib-actions').getByRole('button', { name: 'Delete' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.lib-card').length === n + 1, base0, { timeout: 5000 });
  check(!fs.existsSync(path.join(libDir, 'castle.svg')), 'deleting removes the file from the computer');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  // toolbar "Import picture" with an SVG offers to keep a copy, and does by default
  const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Import picture' }).click()]);
  await chooser2.setFiles([{ name: 'badge.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>') }]);
  await page.waitForSelector('.modal .trace-preview');
  check(await page.locator('.modal input[type=checkbox]').last().isChecked(), 'Import picture with an SVG: "save a copy in my library" is ticked by default');
  await page.getByRole('button', { name: 'Import shapes' }).click();
  for (let i = 0; i < 50 && !fs.existsSync(path.join(libDir, 'badge.svg')); i++) await page.waitForTimeout(100);
  check(fs.existsSync(path.join(libDir, 'badge.svg')), 'the imported SVG was also kept in the library');
  // pasting SVG text (e.g. copied from Inkscape)
  await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="5"/></svg>'); window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt })); });
  await page.waitForSelector('.modal .trace-preview', { timeout: 5000 });
  check(/1 shape found/.test(await page.locator('.modal .hint').first().textContent()), 'pasting SVG text opens the SVG import window');
  await page.keyboard.press('Escape');

  check(errors.length === 0, `no browser errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
} catch (e) {
  failures++;
  console.log('FAIL  exception: ' + e.stack);
  await page.screenshot({ path: path.join(out, 'error.png') }).catch(() => {});
  console.log(log);
} finally {
  await browser.close();
  server.kill();
  fs.rmSync(projDir, { recursive: true, force: true });
  fs.rmSync(projDir + '-cfg', { recursive: true, force: true });
}
console.log(failures ? `\n${failures} UI check(s) FAILED` : '\nAll UI checks passed');
process.exit(failures ? 1 : 0);
