/**
 * 3D relief modelling (like Carbide Create Pro / Vectric modelling).
 *
 * The model is a height map M(x, y) >= 0 in inches on a regular grid covering
 * the stock. Components are applied in list order:
 *   - "shape": closed vectors become a sculpted 3D shape whose height depends
 *     on the distance from the outline:
 *       round : circular-arc profile that leaves the edge at `angle` (90 = full
 *               dome). Wide areas rise higher than thin ones, as in a real carving.
 *       angled: straight slope at `angle` degrees (a chamfered / pyramid look)
 *       flat  : constant height
 *     then optionally "limit" (cap at height) or "scale" (stretch so the top = height),
 *     plus a base height added under the whole shape.
 *   - "heightmap": a grayscale picture (white = high) placed on the stock.
 *   - "smooth": blurs the model inside some shapes (or everywhere) to blend joints.
 * Combine modes: add (stack on top), subtract (carve into), merge (keep the higher).
 *
 * Machining (Stage 4) places the model so its highest point is at the stock top
 * unless relief.depth says otherwise: Z = M - depth.
 */
import type { Design } from './design';
import type { FontProvider } from './fonts';
import type { RGBAImage } from './trace';
import type { Region } from './clip';
import { selectionGeometry } from './cam/regions';

export type CombineMode = 'add' | 'subtract' | 'merge';
export type ReliefProfile = 'round' | 'angled' | 'flat';

interface ComponentBase {
  id: string;
  name: string;
  hidden?: boolean;
}

export interface ShapeComponent extends ComponentBase {
  type: 'shape';
  vectorIds: string[];
  profile: ReliefProfile;
  /** round: start angle at the edge (1..90 deg). angled: slope (1..89 deg). */
  angle: number;
  /** natural = height comes from the shape's width; limit = cap at `height`; scale = top exactly at `height` */
  heightMode: 'natural' | 'limit' | 'scale';
  height?: number;
  /** extra height added under the whole shape (a plinth), inches */
  base?: number;
  mode: CombineMode;
  /** soften this component by this blur radius, inches */
  smooth?: number;
}

export interface HeightmapComponent extends ComponentBase {
  type: 'heightmap';
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** height of pure white, inches */
  maxHeight: number;
  invert?: boolean;
  mode: CombineMode;
  smooth?: number;
  base?: number;
}

export interface SmoothComponent extends ComponentBase {
  type: 'smooth';
  /** shapes that limit where smoothing happens; empty = whole model */
  vectorIds: string[];
  /** blur radius, inches */
  radius: number;
}

export type ReliefComponent = ShapeComponent | HeightmapComponent | SmoothComponent;

export interface ReliefSettings {
  /** grid cell size, inches (default 0.01) */
  resolution: number;
  /** depth of the model's zero below the stock top; default = model's max height */
  depth?: number;
}

export function defaultRelief(): ReliefSettings {
  return { resolution: 0.01 };
}

export interface ReliefMap {
  nx: number;
  ny: number;
  cell: number;
  /** design coords of the centre of cell (0, 0) */
  x0: number;
  y0: number;
  /** model height per cell, inches (>= 0) */
  h: Float32Array;
  max: number;
}

export interface Grid { nx: number; ny: number; cell: number; x0: number; y0: number }

export function reliefGrid(width: number, height: number, resolution = 0.01, maxCells = 2_000_000): Grid {
  const cell = Math.max(resolution, Math.sqrt((width * height) / maxCells));
  const nx = Math.max(2, Math.round(width / cell));
  const ny = Math.max(2, Math.round(height / cell));
  return { nx, ny, cell, x0: cell / 2, y0: cell / 2 };
}

// ---------------- raster helpers ----------------

/** Rasterize a region (even-odd) at cell centres: 1 = inside. */
export function rasterize(region: Region, g: Grid): Uint8Array {
  const mask = new Uint8Array(g.nx * g.ny);
  const xs: number[] = [];
  for (let j = 0; j < g.ny; j++) {
    const y = g.y0 + j * g.cell;
    xs.length = 0;
    for (const r of region) {
      for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
        const [x1, y1] = r[k], [x2, y2] = r[i];
        if (y1 > y !== y2 > y) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let n = 0; n + 1 < xs.length; n += 2) {
      const i0 = Math.max(0, Math.ceil((xs[n] - g.x0) / g.cell));
      const i1 = Math.min(g.nx - 1, Math.floor((xs[n + 1] - g.x0) / g.cell));
      for (let i = i0; i <= i1; i++) mask[j * g.nx + i] = 1;
    }
  }
  return mask;
}

/** 1D squared distance transform (Felzenszwalb & Huttenlocher). */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** 1D squared distance transform that also reports the nearest site index. */
function edt1dArg(f: Float64Array, n: number, d: Float64Array, arg: Int32Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    arg[q] = v[k];
  }
}

/**
 * EXACT distance (inches) from each inside cell centre to the region outline.
 * A distance transform with "nearest outside cell" tracking finds where the
 * outline is; then the true distance is measured to the outline segments near
 * that spot. This gives smooth, stair-free domes (a plain pixel distance
 * transform leaves visible pixel steps on thin shapes).
 */
export function outlineDistance(region: Region, g: Grid, mask: Uint8Array): Float32Array {
  const { nx, ny } = g;
  const W = nx + 2, H = ny + 2;
  const INF = 1e20;
  const grid = new Float64Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const inside = i > 0 && j > 0 && i <= nx && j <= ny && mask[(j - 1) * nx + (i - 1)];
    grid[j * W + i] = inside ? INF : 0;
  }
  const n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n), arg = new Int32Array(n);
  const colArg = new Int32Array(W * H);
  for (let i = 0; i < W; i++) {
    for (let j = 0; j < H; j++) f[j] = grid[j * W + i];
    edt1dArg(f, H, d, arg, v, z);
    for (let j = 0; j < H; j++) { grid[j * W + i] = d[j]; colArg[j * W + i] = arg[j]; }
  }
  // segments of the outline bucketed by padded-grid cell
  const segs: number[] = [];
  const buckets = new Map<number, number[]>();
  const toCell = (x: number, y: number): [number, number] => [Math.round((x - g.x0) / g.cell) + 1, Math.round((y - g.y0) / g.cell) + 1];
  for (const r of region) for (let a = 0; a < r.length; a++) {
    const p = r[a], q = r[(a + 1) % r.length];
    const si = segs.length / 4;
    segs.push(p[0], p[1], q[0], q[1]);
    const [i0, j0] = toCell(Math.min(p[0], q[0]), Math.min(p[1], q[1]));
    const [i1, j1] = toCell(Math.max(p[0], q[0]), Math.max(p[1], q[1]));
    for (let jj = j0 - 1; jj <= j1 + 1; jj++) for (let ii = i0 - 1; ii <= i1 + 1; ii++) {
      const key = jj * W + ii;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = []));
      b.push(si);
    }
  }
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) f[i] = grid[j * W + i];
    edt1dArg(f, W, d, arg, v, z);
    if (j === 0 || j === H - 1) continue;
    for (let i = 1; i <= nx; i++) {
      if (!mask[(j - 1) * nx + (i - 1)]) continue;
      const si = arg[i], sj = colArg[j * W + si]; // nearest outside cell
      const px = g.x0 + (i - 1) * g.cell, py = g.y0 + (j - 1) * g.cell;
      // stock edge (padding) is an outline too
      let best = Math.min(px, py, nx * g.cell - px, ny * g.cell - py);
      const approx = Math.sqrt(d[i]) * g.cell;
      if (best > approx + 2 * g.cell) best = Infinity;
      const b = buckets.get(sj * W + si);
      if (b) for (const s of b) {
        const ax = segs[s * 4], ay = segs[s * 4 + 1], bx = segs[s * 4 + 2], by = segs[s * 4 + 3];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const e = Math.hypot(px - ax - t * dx, py - ay - t * dy);
        if (e < best) best = e;
      }
      out[(j - 1) * nx + (i - 1)] = Number.isFinite(best) ? best : Math.max(0, Math.sqrt(d[i]) - 0.5) * g.cell;
    }
  }
  return out;
}

/** Euclidean distance (in cells) from each inside cell to the nearest outside cell centre. Cells outside the grid count as outside. */
export function distanceTransform(mask: Uint8Array, nx: number, ny: number): Float32Array {
  // pad by one cell of "outside" all round so the stock edge counts as an edge
  const W = nx + 2, H = ny + 2;
  const INF = 1e20;
  const grid = new Float64Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const inside = i > 0 && j > 0 && i <= nx && j <= ny && mask[(j - 1) * nx + (i - 1)];
    grid[j * W + i] = inside ? INF : 0;
  }
  const n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  for (let i = 0; i < W; i++) {
    for (let j = 0; j < H; j++) f[j] = grid[j * W + i];
    edt1d(f, H, d, v, z);
    for (let j = 0; j < H; j++) grid[j * W + i] = d[j];
  }
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) f[i] = grid[j * W + i];
    edt1d(f, W, d, v, z);
    for (let i = 0; i < W; i++) grid[j * W + i] = d[i];
  }
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = Math.sqrt(grid[(j + 1) * W + (i + 1)]);
  return out;
}

/** Connected pieces (4-connectivity) of the mask: label per cell (0 = outside), count. */
export function labelPieces(mask: Uint8Array, nx: number, ny: number): { labels: Int32Array; count: number } {
  const labels = new Int32Array(nx * ny);
  let count = 0;
  const stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || labels[s]) continue;
    count++;
    labels[s] = count;
    stack.push(s);
    while (stack.length) {
      const c = stack.pop()!;
      const i = c % nx, j = (c - i) / nx;
      const nb = [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1];
      for (const q of nb) if (q >= 0 && mask[q] && !labels[q]) { labels[q] = count; stack.push(q); }
    }
  }
  return { labels, count };
}

/** Separable Gaussian blur (sigma = radius / 2), edges clamped. */
export function blur(src: Float32Array, nx: number, ny: number, radiusCells: number): Float32Array {
  if (radiusCells < 0.5) return src.slice();
  const sigma = radiusCells / 2;
  const R = Math.ceil(radiusCells);
  const k = new Float32Array(2 * R + 1);
  let sum = 0;
  for (let i = -R; i <= R; i++) sum += k[i + R] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(nx * ny), out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let a = 0;
    for (let t = -R; t <= R; t++) a += k[t + R] * src[j * nx + Math.min(nx - 1, Math.max(0, i + t))];
    tmp[j * nx + i] = a;
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let a = 0;
    for (let t = -R; t <= R; t++) a += k[t + R] * tmp[Math.min(ny - 1, Math.max(0, j + t)) * nx + i];
    out[j * nx + i] = a;
  }
  return out;
}

// ---------------- component heights ----------------

/** Round profile: circular arc leaving the edge at angle theta, reaching slope 0 at the piece's widest point D. */
export function roundProfile(d: number, D: number, thetaDeg: number): number {
  const th = (Math.max(1, Math.min(90, thetaDeg)) * Math.PI) / 180;
  if (D <= 0) return 0;
  const R = D / Math.sin(th);
  const x = Math.min(d, D) - D;
  return Math.sqrt(Math.max(0, R * R - x * x)) - R * Math.cos(th);
}

/** Height field of one shape component (0 outside its shapes). */
export function shapeHeights(c: ShapeComponent, region: Region, g: Grid): Float32Array {
  const mask = rasterize(region, g);
  const dist = outlineDistance(region, g, mask); // exact distance to the outline, inches
  const h = new Float32Array(g.nx * g.ny);
  const toIn = (dIn: number) => dIn;
  if (c.profile === 'round') {
    const { labels, count } = labelPieces(mask, g.nx, g.ny);
    const Dmax = new Float64Array(count + 1);
    for (let i = 0; i < h.length; i++) if (labels[i]) Dmax[labels[i]] = Math.max(Dmax[labels[i]], toIn(dist[i]));
    for (let i = 0; i < h.length; i++) if (mask[i]) h[i] = roundProfile(toIn(dist[i]), Dmax[labels[i]], c.angle);
  } else if (c.profile === 'angled') {
    const t = Math.tan((Math.max(1, Math.min(89, c.angle)) * Math.PI) / 180);
    for (let i = 0; i < h.length; i++) if (mask[i]) h[i] = toIn(dist[i]) * t;
  } else {
    const H = c.height ?? 0.25;
    for (let i = 0; i < h.length; i++) if (mask[i]) h[i] = H;
  }
  if (c.profile !== 'flat' && c.height && c.height > 0) {
    if (c.heightMode === 'limit') for (let i = 0; i < h.length; i++) h[i] = Math.min(h[i], c.height);
    if (c.heightMode === 'scale') {
      let mx = 0;
      for (let i = 0; i < h.length; i++) mx = Math.max(mx, h[i]);
      if (mx > 0) for (let i = 0; i < h.length; i++) h[i] *= c.height / mx;
    }
  }
  if (c.base) for (let i = 0; i < h.length; i++) if (mask[i]) h[i] += c.base;
  return c.smooth && c.smooth > 0 ? blur(h, g.nx, g.ny, c.smooth / g.cell) : h;
}

/** Height field of a grayscale image component (white = maxHeight unless inverted; transparent = 0). */
export function heightmapHeights(c: HeightmapComponent, img: RGBAImage, g: Grid): { h: Float32Array; mask: Uint8Array } {
  const h = new Float32Array(g.nx * g.ny);
  const mask = new Uint8Array(g.nx * g.ny);
  const lum = (px: number, py: number) => {
    const xi = Math.max(0, Math.min(img.width - 1, px)), yi = Math.max(0, Math.min(img.height - 1, py));
    const k = (yi * img.width + xi) * 4;
    const a = img.data[k + 3] / 255;
    const v = (0.299 * img.data[k] + 0.587 * img.data[k + 1] + 0.114 * img.data[k + 2]) / 255;
    return { v: c.invert ? 1 - v : v, a };
  };
  for (let j = 0; j < g.ny; j++) {
    const y = g.y0 + j * g.cell;
    if (y < c.y || y > c.y + c.height) continue;
    for (let i = 0; i < g.nx; i++) {
      const x = g.x0 + i * g.cell;
      if (x < c.x || x > c.x + c.width) continue;
      // bilinear sample; image row 0 is the TOP
      const u = ((x - c.x) / c.width) * img.width - 0.5;
      const w = ((c.y + c.height - y) / c.height) * img.height - 0.5;
      const u0 = Math.floor(u), w0 = Math.floor(w), fu = u - u0, fw = w - w0;
      const s00 = lum(u0, w0), s10 = lum(u0 + 1, w0), s01 = lum(u0, w0 + 1), s11 = lum(u0 + 1, w0 + 1);
      const v = (s00.v * s00.a * (1 - fu) + s10.v * s10.a * fu) * (1 - fw) + (s01.v * s01.a * (1 - fu) + s11.v * s11.a * fu) * fw;
      h[j * g.nx + i] = v * c.maxHeight + (c.base ?? 0);
      mask[j * g.nx + i] = 1;
    }
  }
  return { h: c.smooth && c.smooth > 0 ? blur(h, g.nx, g.ny, c.smooth / g.cell) : h, mask };
}

export function combine(model: Float32Array, h: Float32Array, mode: CombineMode): void {
  for (let i = 0; i < model.length; i++) {
    const v = h[i];
    if (mode === 'add') model[i] += v;
    else if (mode === 'subtract') model[i] -= v;
    else if (v > model[i]) model[i] = v; // merge = keep the higher surface
  }
}

export interface ReliefInputs {
  fonts?: FontProvider;
  /** decoded pixels of a heightmap component (by component id) */
  images?: (c: HeightmapComponent) => RGBAImage | undefined;
}

export interface ReliefResult {
  map: ReliefMap;
  warnings: string[];
}

/** Build the whole relief model. */
export function computeRelief(d: Design, inputs: ReliefInputs = {}, maxCells = 2_000_000): ReliefResult {
  const s = d.stock;
  const settings = { ...defaultRelief(), ...(d.relief ?? {}) };
  const g = reliefGrid(s.width, s.height, settings.resolution, maxCells);
  const model = new Float32Array(g.nx * g.ny);
  const warnings: string[] = [];
  for (const c of d.components) {
    if (c.hidden) continue;
    if (c.type === 'shape') {
      const geo = selectionGeometry(d, c.vectorIds, inputs.fonts);
      if (geo.missing.length) warnings.push(`${c.name}: ${geo.missing.length} shape(s) missing or font not loaded.`);
      if (!geo.region.length) {
        warnings.push(`${c.name}: needs closed shapes.`);
        continue;
      }
      combine(model, shapeHeights(c, geo.region, g), c.mode);
    } else if (c.type === 'heightmap') {
      const img = inputs.images?.(c);
      if (!img) {
        warnings.push(`${c.name}: picture not loaded.`);
        continue;
      }
      const { h, mask } = heightmapHeights(c, img, g);
      void mask;
      combine(model, h, c.mode);
    } else if (c.type === 'smooth') {
      const blurred = blur(model, g.nx, g.ny, c.radius / g.cell);
      let weight: Float32Array;
      if (c.vectorIds.length) {
        const geo = selectionGeometry(d, c.vectorIds, inputs.fonts);
        const m = rasterize(geo.region, g);
        // feather the area so the smoothing fades in instead of leaving a step
        weight = blur(Float32Array.from(m), g.nx, g.ny, c.radius / g.cell);
      } else weight = new Float32Array(model.length).fill(1);
      for (let i = 0; i < model.length; i++) model[i] = model[i] * (1 - weight[i]) + blurred[i] * weight[i];
    }
  }
  let max = 0;
  for (let i = 0; i < model.length; i++) {
    if (model[i] < 0) model[i] = 0;
    if (model[i] > max) max = model[i];
  }
  const depth = settings.depth ?? max;
  if (max > s.thickness) warnings.push(`The relief is ${max.toFixed(3)}" tall but the stock is only ${s.thickness}" thick.`);
  if (depth < max - 1e-9) warnings.push(`Relief depth ${depth}" is less than its height ${max.toFixed(3)}". The top will be cut off flat.`);
  return { map: { ...g, h: model, max }, warnings };
}

/** Machining surface Z (0 = stock top) at a model height. */
export function reliefZ(d: Design, map: ReliefMap, h: number): number {
  const depth = d.relief?.depth ?? map.max;
  return Math.min(0, h - depth);
}

export function validateComponent(c: any): string[] {
  const e: string[] = [];
  if (typeof c?.id !== 'string' || !c.id) e.push('id is required');
  if (!['shape', 'heightmap', 'smooth'].includes(c?.type)) e.push('type must be shape, heightmap or smooth');
  if (c?.type !== 'smooth' && !['add', 'subtract', 'merge'].includes(c?.mode)) e.push('mode must be add, subtract or merge');
  if (c?.type === 'shape') {
    if (!Array.isArray(c.vectorIds)) e.push('vectorIds must be a list');
    if (!['round', 'angled', 'flat'].includes(c.profile)) e.push('profile must be round, angled or flat');
    if (c.profile !== 'flat' && !(c.angle > 0 && c.angle <= 90)) e.push('angle must be between 0 and 90 degrees');
    if (!['natural', 'limit', 'scale'].includes(c.heightMode)) e.push('heightMode must be natural, limit or scale');
    if ((c.heightMode !== 'natural' || c.profile === 'flat') && !(c.height > 0)) e.push('height must be > 0');
  }
  if (c?.type === 'heightmap') {
    if (typeof c.dataUrl !== 'string' || !c.dataUrl.startsWith('data:image/')) e.push('dataUrl must be a data:image/... URL');
    for (const k of ['x', 'y', 'width', 'height', 'maxHeight']) if (typeof c[k] !== 'number') e.push(`${k} must be a number`);
  }
  if (c?.type === 'smooth' && !(c.radius > 0)) e.push('radius must be > 0');
  return e;
}
