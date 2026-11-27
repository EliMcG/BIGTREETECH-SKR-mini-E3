/**
 * Server-side preview pictures (PNG) so Claude can SEE the design:
 *  - "design": stock, shapes (filled), toolpaths (cuts coloured by depth)
 *  - "result": shaded top view of the simulated, machined stock (or of the 3D model)
 */
import type { Design } from '../core/design';
import type { FontProvider } from '../core/fonts';
import type { ToolpathResult } from '../core/cam/generate';
import type { HeightMap } from '../core/cam/sim';
import { createHeightMap, simulate } from '../core/cam/sim';
import { vectorContours } from '../core/shapes';
import { rasterize, Grid } from '../core/relief';
import { contoursToRings, normalize } from '../core/clip';
import { encodePng } from '../server/images';

type RGB = [number, number, number];

class Canvas {
  px: Uint8Array;
  constructor(public w: number, public h: number, bg: RGB) {
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) this.px.set(bg, i * 3);
  }
  set(x: number, y: number, c: RGB, a = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const k = (y * this.w + x) * 3;
    for (let i = 0; i < 3; i++) this.px[k + i] = Math.round(this.px[k + i] * (1 - a) + c[i] * a);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB, width = 1, a = 1) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    const r = (width - 1) / 2;
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
      if (r <= 0) this.set(x, y, c, a);
      else for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) this.set(x + dx, y + dy, c, a);
    }
  }
  png() {
    return encodePng(this.w, this.h, this.px, 3);
  }
}

function frame(d: Design, maxPx: number) {
  const s = d.stock;
  const margin = 0.06 * Math.max(s.width, s.height);
  const W = s.width + 2 * margin, H = s.height + 2 * margin;
  const scale = maxPx / Math.max(W, H);
  const w = Math.round(W * scale), h = Math.round(H * scale);
  const X = (x: number) => (x + margin) * scale;
  const Y = (y: number) => h - (y + margin) * scale;
  return { w, h, scale, margin, X, Y };
}

/** Top view of the design: stock, filled shapes, toolpaths. */
export function renderDesign(d: Design, fonts: FontProvider | undefined, results: ToolpathResult[] | null, maxPx = 1000): Buffer {
  const f = frame(d, maxPx);
  const c = new Canvas(f.w, f.h, [233, 235, 238]);
  const s = d.stock;
  for (let y = Math.floor(f.Y(s.height)); y <= f.Y(0); y++) for (let x = Math.ceil(f.X(0)); x <= f.X(s.width); x++) c.set(x, y, [243, 228, 204]);
  // 1" grid
  for (let gx = 0; gx <= s.width + 1e-9; gx += 1) c.line(f.X(gx), f.Y(0), f.X(gx), f.Y(s.height), [215, 195, 160]);
  for (let gy = 0; gy <= s.height + 1e-9; gy += 1) c.line(f.X(0), f.Y(gy), f.X(s.width), f.Y(gy), [215, 195, 160]);
  // filled shapes
  const g: Grid = { nx: f.w, ny: f.h, cell: 1 / f.scale, x0: -f.margin + 0.5 / f.scale, y0: -f.margin + 0.5 / f.scale };
  for (const v of d.vectors) {
    if (v.hidden) continue;
    const cs = vectorContours(v, fonts, 0.5 / f.scale);
    if (!cs) continue;
    const region = normalize(contoursToRings(cs), v.type === 'text' ? 'nonzero' : 'evenodd');
    const mask = rasterize(region, g);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) if (mask[j * g.nx + i]) c.set(i, f.h - 1 - j, [60, 90, 190], 0.18);
    for (const ct of cs) {
      const pts = ct.closed ? [...ct.points, ct.points[0]] : ct.points;
      for (let k = 1; k < pts.length; k++) c.line(f.X(pts[k - 1][0]), f.Y(pts[k - 1][1]), f.X(pts[k][0]), f.Y(pts[k][1]), [26, 35, 126], 2);
    }
  }
  if (results) {
    const maxDepth = Math.max(0.01, ...results.flatMap((r) => r.ops.flatMap((o) => o.moves.map((m) => -m.z))));
    for (const r of results) for (const op of r.ops) {
      let p: { x: number; y: number; z: number } | null = null;
      for (const m of op.moves) {
        if (p && !Number.isNaN(p.x) && m.k === 1 && (m.x !== p.x || m.y !== p.y)) {
          const t = Math.min(1, -Math.min(m.z, p.z) / maxDepth);
          c.line(f.X(p.x), f.Y(p.y), f.X(m.x), f.Y(m.y), [Math.round(80 + 10 * t), Math.round(170 - 150 * t), Math.round(255 - 115 * t)], 1, 0.9);
        }
        p = m;
      }
    }
  }
  // machine zero marker
  const zx = { 'lower-left': 0, 'lower-right': s.width, 'upper-left': 0, 'upper-right': s.width, center: s.width / 2 }[s.zeroXY];
  const zy = { 'lower-left': 0, 'lower-right': 0, 'upper-left': s.height, 'upper-right': s.height, center: s.height / 2 }[s.zeroXY];
  c.line(f.X(zx), f.Y(zy), f.X(zx) + 20, f.Y(zy), [229, 57, 53], 3);
  c.line(f.X(zx), f.Y(zy), f.X(zx), f.Y(zy) - 20, [67, 160, 71], 3);
  return c.png();
}

/** Shaded top view of a height map (Z, 0 = stock top). */
export function renderHeightMap(d: Design, hm: HeightMap, maxPx = 1000): Buffer {
  const f = frame(d, maxPx);
  const c = new Canvas(f.w, f.h, [233, 235, 238]);
  const L = [-0.45, 0.55, 0.7];
  const ln = Math.hypot(...L);
  const z = (i: number, j: number) => hm.z[Math.min(hm.ny - 1, Math.max(0, j)) * hm.nx + Math.min(hm.nx - 1, Math.max(0, i))];
  for (let py = 0; py < f.h; py++) for (let px = 0; px < f.w; px++) {
    const x = px / f.scale - f.margin, y = (f.h - py) / f.scale - f.margin;
    if (x < 0 || y < 0 || x > d.stock.width || y > d.stock.height) continue;
    const i = Math.round((x - hm.x0) / hm.cell), j = Math.round((y - hm.y0) / hm.cell);
    const dzdx = (z(i + 1, j) - z(i - 1, j)) / (2 * hm.cell), dzdy = (z(i, j + 1) - z(i, j - 1)) / (2 * hm.cell);
    const n = [-dzdx, -dzdy, 1], nl = Math.hypot(...n);
    const shade = Math.max(0, (n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / (nl * ln));
    const depth = Math.min(1, -z(i, j) / Math.max(0.01, hm.thickness));
    const through = z(i, j) <= -hm.thickness + 1e-6;
    c.set(px, py, through ? [70, 70, 70] : [Math.min(255, (90 + 165 * shade) * (1 - 0.35 * depth)), Math.min(255, (70 + 140 * shade) * (1 - 0.35 * depth)), Math.min(255, (45 + 100 * shade) * (1 - 0.35 * depth))]);
  }
  return c.png();
}

/** Simulate all toolpaths on fresh stock. */
export function simulateAll(d: Design, results: ToolpathResult[], maxCells = 800_000): HeightMap {
  const s = d.stock;
  const hm = createHeightMap(s.width, s.height, s.thickness, maxCells);
  for (const r of results) for (const op of r.ops) simulate(hm, op.moves, op.tool);
  return hm;
}
