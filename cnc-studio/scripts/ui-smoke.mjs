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
fs.copyFileSync(path.join(root, 'examples/welcome-sign.cnc.json'), path.join(projDir, 'welcome-sign.cnc.json'));
const PORT = 5199;
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort'], {
  cwd: root, env: { ...process.env, CNC_PROJECTS_DIR: projDir }, stdio: ['ignore', 'pipe', 'pipe'],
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
  await page.getByRole('button', { name: '3D' }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, '4-3d-view.png') });
  check(await page.locator('#view3d canvas').count() === 1, '3D view created a WebGL canvas');
  await page.getByRole('button', { name: '2D' }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(out, '5-final-2d.png') });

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
}
console.log(failures ? `\n${failures} UI check(s) FAILED` : '\nAll UI checks passed');
process.exit(failures ? 1 : 0);
