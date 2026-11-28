/**
 * Material-removal simulation on a height map ("dexel" grid).
 * Each cell stores the top surface Z (0 = stock top, -thickness = through).
 * Every cutting move sweeps the real tool shape (flat / ball / V) over the grid.
 * Used for the 3D preview AND by the tests to prove cuts land where designed.
 */
import type { Tool } from '../tools';
import { vTan } from '../tools';
import type { Move } from './moves';

export interface HeightMap {
  nx: number;
  ny: number;
  /** cell size, inches */
  cell: number;
  /** design coords of the CENTRE of cell (0,0) */
  x0: number;
  y0: number;
  z: Float32Array;
  thickness: number;
}

export function createHeightMap(width: number, height: number, thickness: number, maxCells = 1_500_000, cell?: number): HeightMap {
  const c = cell ?? Math.max(0.005, Math.sqrt((width * height) / maxCells));
  const nx = Math.max(2, Math.ceil(width / c));
  const ny = Math.max(2, Math.ceil(height / c));
  return { nx, ny, cell: c, x0: c / 2, y0: c / 2, z: new Float32Array(nx * ny), thickness };
}

/** Tool bottom height relative to the tip at radial distance d (Infinity outside the tool). */
export function toolProfile(t: Tool): (d: number) => number {
  const r = t.diameter / 2;
  if (t.type === 'flat') return (d) => (d <= r ? 0 : Infinity);
  if (t.type === 'ball') return (d) => (d <= r ? r - Math.sqrt(r * r - d * d) : Infinity);
  const tan = vTan(t);
  const tipR = (t.tipDiameter ?? 0) / 2;
  return (d) => (d <= r ? Math.max(0, d - tipR) / tan : Infinity);
}

/** Tool shape as a lookup table on squared distance (fast, no sqrt per cell). */
interface Stamp { r: number; r2: number; lut: Float32Array; n: number }

function makeStamp(_hm: HeightMap, t: Tool): Stamp {
  const prof = toolProfile(t);
  const r = t.diameter / 2;
  const n = 2048;
  const lut = new Float32Array(n + 1);
  for (let k = 0; k <= n; k++) lut[k] = prof(Math.sqrt((k / n) * r * r));
  return { r, r2: r * r, lut, n };
}

/** Lower the surface under a tool whose tip is at exactly (x, y, z). */
function stampAt(hm: HeightMap, s: Stamp, x: number, y: number, z: number): void {
  const { nx, ny, cell } = hm;
  const i0 = Math.max(0, Math.ceil((x - s.r - hm.x0) / cell)), i1 = Math.min(nx - 1, Math.floor((x + s.r - hm.x0) / cell));
  const j0 = Math.max(0, Math.ceil((y - s.r - hm.y0) / cell)), j1 = Math.min(ny - 1, Math.floor((y + s.r - hm.y0) / cell));
  const floor = -hm.thickness;
  for (let j = j0; j <= j1; j++) {
    const dy = hm.y0 + j * cell - y;
    for (let i = i0; i <= i1; i++) {
      const dx = hm.x0 + i * cell - x;
      const d2 = dx * dx + dy * dy;
      if (d2 > s.r2) continue;
      const f = (d2 / s.r2) * s.n;
      const k = Math.floor(f);
      const dz = k >= s.n ? s.lut[s.n] : s.lut[k] + (s.lut[k + 1] - s.lut[k]) * (f - k);
      const v = Math.max(floor, z + dz);
      const idx = j * nx + i;
      if (v < hm.z[idx]) hm.z[idx] = v;
    }
  }
}

/** Apply a move list. Only moves below the stock top remove material. */
export function simulate(hm: HeightMap, moves: Move[], tool: Tool, onProgress?: (frac: number) => void): void {
  const st = makeStamp(hm, tool);
  let px = NaN, py = NaN, pz = Infinity;
  const step = hm.cell * 0.5;
  for (let mi = 0; mi < moves.length; mi++) {
    const m = moves[mi];
    if (!Number.isNaN(px) && (pz < 0 || m.z < 0)) {
      const L = Math.hypot(m.x - px, m.y - py);
      const n = Math.max(1, Math.ceil(L / step));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        stampAt(hm, st, px + (m.x - px) * t, py + (m.y - py) * t, pz + (m.z - pz) * t);
      }
    }
    px = m.x; py = m.y; pz = m.z;
    if (onProgress && mi % 2000 === 0) onProgress(mi / moves.length);
  }
}

export function heightAt(hm: HeightMap, x: number, y: number): number {
  const i = Math.round((x - hm.x0) / hm.cell), j = Math.round((y - hm.y0) / hm.cell);
  if (i < 0 || j < 0 || i >= hm.nx || j >= hm.ny) return 0;
  return hm.z[j * hm.nx + i];
}
