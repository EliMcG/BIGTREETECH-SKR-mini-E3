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

interface Stamp { di: Int32Array; dj: Int32Array; dz: Float32Array }

function makeStamp(hm: HeightMap, t: Tool): Stamp {
  const prof = toolProfile(t);
  const r = t.diameter / 2;
  const n = Math.ceil(r / hm.cell);
  const di: number[] = [], dj: number[] = [], dz: number[] = [];
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
    const d = Math.hypot(i * hm.cell, j * hm.cell);
    const z = prof(d);
    if (Number.isFinite(z)) { di.push(i); dj.push(j); dz.push(z); }
  }
  return { di: Int32Array.from(di), dj: Int32Array.from(dj), dz: Float32Array.from(dz) };
}

function stampAt(hm: HeightMap, s: Stamp, x: number, y: number, z: number): void {
  const ci = Math.round((x - hm.x0) / hm.cell);
  const cj = Math.round((y - hm.y0) / hm.cell);
  // exact offset of the tool centre from the cell centre is ignored -> error <= cell/2 in XY
  const { nx, ny } = hm;
  const floor = -hm.thickness;
  for (let k = 0; k < s.di.length; k++) {
    const i = ci + s.di[k], j = cj + s.dj[k];
    if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
    const v = Math.max(floor, z + s.dz[k]);
    const idx = j * nx + i;
    if (v < hm.z[idx]) hm.z[idx] = v;
  }
}

/** Apply a move list. Only moves below the stock top remove material. */
export function simulate(hm: HeightMap, moves: Move[], tool: Tool, onProgress?: (frac: number) => void): void {
  const st = makeStamp(hm, tool);
  let px = NaN, py = NaN, pz = Infinity;
  const step = hm.cell * 0.7;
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
