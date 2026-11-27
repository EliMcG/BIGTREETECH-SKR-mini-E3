/**
 * 3D machining of the relief model.
 *
 * Target surface S(x, y) = Z of the relief (0 = stock top, negative below).
 *
 * ROUGHING (flat end mill): Z-level clearing. For a flat bit of radius r the
 * lowest the bit's tip may go at (x, y) without cutting into the model plus an
 * allowance a is  T(x, y) = max over the disc of radius r + a of S, + a.
 * At each level z we clear every place where T <= z with offset loops.
 *
 * FINISHING (ball nose, or any bit): raster passes along X and/or Y. At each
 * point the bit is dropped until it touches the surface ("drop cutter"):
 *   Z = max over the bit's footprint of ( S(p) - bitShape(distance) ),
 * so the bit can never cut below the model.
 */
import type { Design } from '../design';
import type { Tool } from '../tools';
import type { Vec2 } from '../geom';
import { simplifyClosed } from '../geom';
import type { ReliefMap } from '../relief';
import { rasterize } from '../relief';
import { Region, normalize, offset } from '../clip';
import { traceMask } from '../trace';
import { MoveBuilder, passDepths } from './moves';
import { clearLevels } from './pocket';
import { toolProfile } from './sim';

export interface Rough3DToolpathLike {
  allowance?: number;
  stepdown?: number;
  stepover?: number;
}

/** Target surface Z per relief cell. */
export function targetSurface(d: Design, map: ReliefMap): Float32Array {
  const depth = d.relief?.depth ?? map.max;
  const z = new Float32Array(map.h.length);
  for (let i = 0; i < z.length; i++) z[i] = Math.min(0, map.h[i] - depth);
  return z;
}

/** 1D sliding-window max (window = 2w + 1) with a monotone deque, edges clamped to the row. */
function slidingMax(src: Float32Array, off: number, n: number, w: number, out: Float32Array): void {
  const dq = new Int32Array(n);
  let head = 0, tail = 0, next = 0;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + w);
    while (next <= hi) {
      while (tail > head && src[off + dq[tail - 1]] <= src[off + next]) tail--;
      dq[tail++] = next++;
    }
    while (dq[head] < i - w) head++;
    out[i] = src[off + dq[head]];
  }
}

/** Max filter with a disc of radius R cells (exact disc via row decomposition). */
export function maxDisc(src: Float32Array, nx: number, ny: number, R: number): Float32Array {
  const Ri = Math.floor(R);
  const out = new Float32Array(nx * ny).fill(-Infinity);
  const row = new Float32Array(nx);
  const cache = new Map<string, Float32Array>();
  for (let j = 0; j < ny; j++) {
    for (let dy = -Ri; dy <= Ri; dy++) {
      const jj = j + dy;
      if (jj < 0 || jj >= ny) continue;
      const w = Math.floor(Math.sqrt(Math.max(0, R * R - dy * dy)));
      const key = `${jj}:${w}`;
      let m = cache.get(key);
      if (!m) {
        slidingMax(src, jj * nx, nx, w, row);
        m = row.slice();
        cache.set(key, m);
      }
      const o = j * nx;
      for (let i = 0; i < nx; i++) if (m[i] > out[o + i]) out[o + i] = m[i];
    }
    // rows above j - R won't be needed again
    for (const k of cache.keys()) if (Number(k.split(':')[0]) < j - Ri) cache.delete(k);
  }
  return out;
}

/** Turn a cell mask into a clean region (inches). Cell (i, j) covers [i*c, (i+1)*c] x [j*c, (j+1)*c]. */
export function maskToRegion(mask: Uint8Array, map: { nx: number; ny: number; cell: number }): Region {
  const loops = traceMask(mask, map.nx, map.ny);
  const c = map.cell;
  const rings = loops.map((l) => simplifyClosed(l.map(([px, py]): Vec2 => [px * c, py * c]), 0.3 * c)).filter((r) => r.length >= 3);
  return normalize(rings, 'evenodd');
}

function boundaryMask(d: Design, map: ReliefMap, boundary: Region | null): Uint8Array | null {
  if (!boundary || !boundary.length) return null;
  return rasterize(boundary, map);
}

export function rough3dMoves(d: Design, map: ReliefMap, tp: Rough3DToolpathLike, tool: Tool, b: MoveBuilder, boundary: Region | null): { warnings: string[]; deepest: number } {
  const warnings: string[] = [];
  if (tool.type !== 'flat') warnings.push('Roughing works best with a flat end mill.');
  const S = targetSurface(d, map);
  const a = tp.allowance ?? 0.02;
  const r = tool.diameter / 2;
  // tool-centre limit surface (flat bit footprint, grown by the allowance)
  const T = maxDisc(S, map.nx, map.ny, (r + a) / map.cell + 0.5);
  for (let i = 0; i < T.length; i++) T[i] += a;
  let lowest = 0;
  for (let i = 0; i < T.length; i++) if (T[i] < lowest) lowest = T[i];
  const bmask = boundaryMask(d, map, boundary);
  const levels = passDepths(-lowest, tp.stepdown || tool.stepdown);
  const stepover = Math.min(0.9, Math.max(0.05, tp.stepover ?? tool.stepover)) * tool.diameter;
  let prev = 0;
  let deepest = 0;
  for (const z of levels) {
    const mask = new Uint8Array(T.length);
    let any = false;
    for (let i = 0; i < T.length; i++) if (T[i] <= z + 1e-9 && (!bmask || bmask[i])) { mask[i] = 1; any = true; }
    if (!any) break;
    // half a cell of safety for the raster staircase
    const region = offset(maskToRegion(mask, map), -0.5 * map.cell);
    if (!region.length) continue;
    clearLevels(region, 0, stepover, [z], b, { startZ: prev });
    prev = z;
    deepest = Math.min(deepest, z);
  }
  b.retract();
  return { warnings, deepest };
}

export interface Finish3DOptions {
  /** stepover between raster lines, inches */
  stepover: number;
  direction: 'x' | 'y' | 'both';
}

/** Drop-cutter Z for the tool tip at exactly (x, y): the lowest the bit can go without touching the surface. */
export function makeDropCutter(S: Float32Array, map: ReliefMap, tool: Tool): (x: number, y: number) => number {
  const prof = toolProfile(tool);
  const r = tool.diameter / 2, r2 = r * r;
  const n = 2048;
  const lut = new Float32Array(n + 1);
  for (let k = 0; k <= n; k++) lut[k] = prof(Math.sqrt((k / n) * r2));
  return (x, y) => {
    const i0 = Math.max(0, Math.ceil((x - r - map.x0) / map.cell)), i1 = Math.min(map.nx - 1, Math.floor((x + r - map.x0) / map.cell));
    const j0 = Math.max(0, Math.ceil((y - r - map.y0) / map.cell)), j1 = Math.min(map.ny - 1, Math.floor((y + r - map.y0) / map.cell));
    let z = -Infinity;
    for (let j = j0; j <= j1; j++) {
      const dy = map.y0 + j * map.cell - y;
      for (let i = i0; i <= i1; i++) {
        const dx = map.x0 + i * map.cell - x;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        const f = (d2 / r2) * n, k = Math.floor(f);
        const dz = k >= n ? lut[n] : lut[k] + (lut[k + 1] - lut[k]) * (f - k);
        const v = S[j * map.nx + i] - dz;
        if (v > z) z = v;
      }
    }
    return z === -Infinity ? 0 : Math.min(0, z);
  };
}

/** 3D Ramer-Douglas-Peucker on a polyline. */
function simplify3(pts: [number, number, number][], tol: number): [number, number, number][] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const A = pts[s], B = pts[e];
    const AB = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const L2 = AB[0] ** 2 + AB[1] ** 2 + AB[2] ** 2;
    let md = -1, mi = -1;
    for (let i = s + 1; i < e; i++) {
      const P = pts[i];
      const AP = [P[0] - A[0], P[1] - A[1], P[2] - A[2]];
      const t = L2 > 0 ? Math.max(0, Math.min(1, (AP[0] * AB[0] + AP[1] * AB[1] + AP[2] * AB[2]) / L2)) : 0;
      const dd = Math.hypot(AP[0] - t * AB[0], AP[1] - t * AB[1], AP[2] - t * AB[2]);
      if (dd > md) { md = dd; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function finish3dMoves(d: Design, map: ReliefMap, o: Finish3DOptions, tool: Tool, b: MoveBuilder, boundary: Region | null): { warnings: string[] } {
  const warnings: string[] = [];
  if (tool.type === 'flat') warnings.push('A flat end mill leaves steps on curved surfaces; a ball nose gives a smooth finish.');
  const S = targetSurface(d, map);
  const drop = makeDropCutter(S, map, tool);
  const bmask = boundaryMask(d, map, boundary);
  const inside = (x: number, y: number) => {
    if (!bmask) return true;
    const i = Math.round((x - map.x0) / map.cell), j = Math.round((y - map.y0) / map.cell);
    return i >= 0 && j >= 0 && i < map.nx && j < map.ny && bmask[j * map.nx + i] === 1;
  };
  const W = map.nx * map.cell, H = map.ny * map.cell;
  const step = Math.min(map.cell, tool.diameter / 4);
  const dirs: ('x' | 'y')[] = o.direction === 'both' ? ['x', 'y'] : [o.direction];
  for (const dir of dirs) {
    const across = dir === 'x' ? H : W, along = dir === 'x' ? W : H;
    const nLines = Math.max(1, Math.floor(across / o.stepover) + 1);
    const nPts = Math.max(2, Math.ceil(along / step) + 1);
    let forward = true;
    let last: [number, number, number] | null = null;
    for (let k = 0; k < nLines; k++) {
      const c = Math.min(across, k * o.stepover);
      // collect this line's runs (pieces inside the boundary)
      const runs: [number, number, number][][] = [];
      let run: [number, number, number][] = [];
      for (let q = 0; q < nPts; q++) {
        const u = (q / (nPts - 1)) * along;
        const x = dir === 'x' ? u : c, y = dir === 'x' ? c : u;
        if (!inside(x, y)) {
          if (run.length > 1) runs.push(run);
          run = [];
          continue;
        }
        run.push([x, y, drop(x, y)]);
      }
      if (run.length > 1) runs.push(run);
      if (!forward) runs.reverse().forEach((r) => r.reverse());
      for (const r0 of runs) {
        const r = simplify3(r0, 0.0005);
        const start = r[0];
        // link from the previous run: stay down along a drop-cutter path if it's a short hop, else lift
        if (last && Math.hypot(start[0] - last[0], start[1] - last[1]) <= o.stepover * 1.5 + 1e-9) {
          const n = Math.max(1, Math.ceil(Math.hypot(start[0] - last[0], start[1] - last[1]) / step));
          for (let i = 1; i <= n; i++) {
            const x = last[0] + ((start[0] - last[0]) * i) / n, y = last[1] + ((start[1] - last[1]) * i) / n;
            b.cutTo(x, y, i === n ? start[2] : drop(x, y));
          }
        } else {
          b.retract();
          b.enter([start[0], start[1]], start[2]);
        }
        for (let i = 1; i < r.length; i++) b.cutTo(r[i][0], r[i][1], r[i][2]);
        last = r[r.length - 1];
      }
      forward = !forward;
    }
    b.retract();
    last = null;
  }
  return { warnings };
}
