// Draws the CNC Studio icon (blue tile, white V-carve groove + bit) -> installer/cnc-studio.png and windows/cnc-studio.ico
import fs from 'node:fs';
import { encodePng } from '../src/server/images';

function draw(N: number): Buffer {
  const px = new Uint8Array(N * N * 4);
  const ss = 4; // supersampling
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const u = (x + (sx + 0.5) / ss) / N, v = (y + (sy + 0.5) / ss) / N;
      // rounded tile
      const rad = 0.18, cx = Math.min(Math.max(u, rad), 1 - rad), cy = Math.min(Math.max(v, rad), 1 - rad);
      if (Math.hypot(u - cx, v - cy) > rad) continue;
      let c = [30, 136, 229];
      // wood strip at the bottom
      if (v > 0.62) c = [217, 179, 130];
      // V groove in the wood
      if (v > 0.62 && Math.abs(u - 0.5) < (v - 0.62) * -1.2 + 0.22) c = [120, 80, 40];
      // V-bit: shank + cone, pointing into the groove
      if (u > 0.43 && u < 0.57 && v > 0.14 && v < 0.42) c = [245, 245, 245];
      if (v >= 0.42 && v < 0.66 && Math.abs(u - 0.5) < (0.66 - v) * 0.3) c = [255, 255, 255];
      r += c[0]; g += c[1]; b += c[2]; a += 255;
    }
    const n = ss * ss, k = (y * N + x) * 4;
    if (a) { px[k] = r / (a / 255); px[k + 1] = g / (a / 255); px[k + 2] = b / (a / 255); }
    px[k + 3] = a / n;
  }
  return encodePng(N, N, px, 4);
}

const sizes = [256, 48, 32, 16];
const pngs = sizes.map(draw);
fs.writeFileSync('installer/cnc-studio.png', pngs[0]);
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let off = header.length;
sizes.forEach((s, i) => {
  const e = 6 + i * 16;
  header[e] = s === 256 ? 0 : s; header[e + 1] = s === 256 ? 0 : s;
  header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(pngs[i].length, e + 8); header.writeUInt32LE(off, e + 12);
  off += pngs[i].length;
});
fs.writeFileSync('installer/windows/cnc-studio.ico', Buffer.concat([header, ...pngs]));
console.log('icon written');
