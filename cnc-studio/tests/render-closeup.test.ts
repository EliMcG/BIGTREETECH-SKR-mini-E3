// Writes test-output/vcarve-closeup.png: shaded close-up of the simulated test-sign title (visual check).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { it } from 'vitest';
import { parseDesign } from '../src/core/design';
import { generateAll } from '../src/core/cam/generate';
import { createHeightMap, simulate } from '../src/core/cam/sim';
import { testFonts, loadFontFile } from './helpers';

function png(w: number, h: number, rgb: Uint8Array): Buffer {
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b: Buffer) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

it('render V-carve close-up', () => {
  const fonts = testFonts();
  fonts.add('Roboto Slab', 'Bold', loadFontFile(path.resolve(__dirname, '../node_modules/@fontsource/roboto-slab/files/roboto-slab-latin-700-normal.woff')));
  const d = parseDesign(fs.readFileSync(path.resolve(__dirname, '../examples/test-sign.cnc.json'), 'utf8'));
  const hm = createHeightMap(12, 5.5, 0.75, 0, 0.004);
  for (const r of generateAll(d, fonts)) for (const op of r.ops) simulate(hm, op.moves, op.tool);
  const x0 = 2.6, x1 = 6.4, y0 = 2.0, y1 = 3.5; // "CNC"
  const i0 = Math.round(x0 / hm.cell), i1 = Math.round(x1 / hm.cell), j0 = Math.round(y0 / hm.cell), j1 = Math.round(y1 / hm.cell);
  const w = i1 - i0, h = j1 - j0;
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = j1 - 1 - y, i = i0 + x;
    const z = (a: number, b: number) => hm.z[Math.min(hm.ny - 1, Math.max(0, b)) * hm.nx + Math.min(hm.nx - 1, Math.max(0, a))];
    const dzdx = (z(i + 1, j) - z(i - 1, j)) / (2 * hm.cell), dzdy = (z(i, j + 1) - z(i, j - 1)) / (2 * hm.cell);
    const n = [-dzdx, -dzdy, 1], L = Math.hypot(...n), lx = -0.5, ly = 0.6, lz = 0.62;
    const shade = Math.max(0, (n[0] * lx + n[1] * ly + n[2] * lz) / L);
    const k = (y * w + x) * 3;
    rgb[k] = Math.min(255, 70 + 180 * shade); rgb[k + 1] = Math.min(255, 50 + 150 * shade); rgb[k + 2] = Math.min(255, 30 + 110 * shade);
  }
  fs.mkdirSync(path.resolve(__dirname, '../test-output'), { recursive: true });
  fs.writeFileSync(path.resolve(__dirname, '../test-output/vcarve-closeup.png'), png(w, h, rgb));
}, 180000); // fine 0.004" simulation of the whole sign
