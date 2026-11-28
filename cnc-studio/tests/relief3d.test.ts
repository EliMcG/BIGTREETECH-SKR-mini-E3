import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDesign, Design, parseDesign, Toolpath } from '../src/core/design';
import { computeRelief, ReliefMap } from '../src/core/relief';
import { maxDisc, targetSurface } from '../src/core/cam/relief3d';
import { generateAll } from '../src/core/cam/generate';
import { runChecks } from '../src/core/cam/checks';
import { writeGcode, verifyGcode } from '../src/core/cam/gcode';
import { estimateSeconds, formatDuration, camFor } from '../src/core/cam/estimate';
import { createHeightMap, simulate } from '../src/core/cam/sim';

describe('max filter', () => {
  it('disc max filter equals brute force', () => {
    const nx = 37, ny = 23, src = new Float32Array(nx * ny).map((_, i) => Math.sin(i * 12.9898) * 43758.5453 % 1);
    const R = 4.3;
    const out = maxDisc(src, nx, ny, R);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      let m = -Infinity;
      for (let b = -5; b <= 5; b++) for (let a = -5; a <= 5; a++) {
        const ii = i + a, jj = j + b;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny || a * a + b * b > R * R) continue;
        m = Math.max(m, src[jj * nx + ii]);
      }
      expect(out[j * nx + i]).toBe(m);
    }
  });
});

function domeDesign(tps: Toolpath[]): Design {
  const d = createDesign('dome');
  d.stock = { ...d.stock, width: 4, height: 4, thickness: 1 };
  d.vectors = [{ id: 'c', type: 'ellipse', cx: 2, cy: 2, rx: 1.2, ry: 1.2 }];
  d.components = [{ id: 'k', name: 'dome', type: 'shape', vectorIds: ['c'], profile: 'round', angle: 45, heightMode: 'scale', height: 0.4, mode: 'add' }];
  d.toolpaths = tps;
  return d;
}

function compare(d: Design, results: ReturnType<typeof generateAll>, map: ReliefMap) {
  const S = targetSurface(d, map);
  const hm = createHeightMap(d.stock.width, d.stock.height, d.stock.thickness, 0, map.cell);
  for (const r of results) for (const op of r.ops) simulate(hm, op.moves, op.tool);
  // same grid as the relief map (cell centres line up)
  expect(hm.nx).toBe(map.nx);
  return { S, sim: hm.z };
}

describe('3D finishing', () => {
  const fin: Toolpath = { id: 'f', name: 'Finish', type: 'finish3d', toolId: 'bn-125', vectorIds: [], stepover: 0.1, direction: 'x' };
  it('ball-nose finish never gouges and matches the dome within ~0.01" where the ball can reach', () => {
    const d = domeDesign([fin]);
    const map = computeRelief(d).map;
    const res = generateAll(d);
    expect(res[0].errors).toEqual([]);
    const { S, sim } = compare(d, res, map);
    let gouge = 0, worst = 0, n = 0;
    for (let j = 0; j < map.ny; j++) for (let i = 0; i < map.nx; i++) {
      const k = j * map.nx + i;
      gouge = Math.max(gouge, S[k] - sim[k]);
      const x = map.x0 + i * map.cell, y = map.y0 + j * map.cell, r = Math.hypot(x - 2, y - 2);
      // skip the inside corner at the foot of the dome (a round bit can't reach it) and the stock edge
      if (Math.abs(r - 1.2) < 0.1 || x < 0.07 || y < 0.07 || x > 3.93 || y > 3.93) continue;
      worst = Math.max(worst, sim[k] - S[k]);
      n++;
    }
    expect(n).toBeGreaterThan(100000);
    expect(gouge).toBeLessThan(0.0015); // path smoothing tolerance (0.0005" in 3D) on slopes
    expect(worst).toBeLessThan(0.012);
  });
  it('both directions is at least as close as one', () => {
    const d1 = domeDesign([fin]), d2 = domeDesign([{ ...fin, direction: 'both' }]);
    const map = computeRelief(d1).map;
    const err = (d: Design) => { const { S, sim } = compare(d, generateAll(d), map); let s = 0; for (let k = 0; k < S.length; k++) s += sim[k] - S[k]; return s / S.length; };
    expect(err(d2)).toBeLessThanOrEqual(err(d1) + 1e-6);
  });
});

describe('3D roughing', () => {
  const rough: Toolpath = { id: 'r', name: 'Rough', type: 'rough3d', toolId: 'em-250', vectorIds: [], allowance: 0.02, stepdown: 0.1 };
  it('never cuts into the finishing allowance; background is cleared to target + allowance', () => {
    const d = domeDesign([rough]);
    const map = computeRelief(d).map;
    const res = generateAll(d);
    expect(res[0].errors).toEqual([]);
    const { S, sim } = compare(d, res, map);
    let intoAllowance = 0;
    // (where the model touches the stock top there is no material to leave, hence min(.., 0))
    for (let k = 0; k < S.length; k++) intoAllowance = Math.max(intoAllowance, Math.min(S[k] + 0.02, 0) - sim[k]);
    expect(intoAllowance).toBeLessThan(0.003);
    // flat background well away from the dome: exactly target + allowance (= -0.4 + 0.02)
    const k = Math.round((0.5 - map.y0) / map.cell) * map.nx + Math.round((0.5 - map.x0) / map.cell);
    expect(sim[k]).toBeCloseTo(-0.38, 3);
    // the dome top (highest point) is not touched
    const top = Math.round((2 - map.y0) / map.cell) * map.nx + Math.round((2 - map.x0) / map.cell);
    expect(sim[top]).toBe(0);
  });
  it('rough + finish = the model; G-code verifies', () => {
    const d = domeDesign([rough, { id: 'f', name: 'Finish', type: 'finish3d', toolId: 'bn-125', vectorIds: [], stepover: 0.1, direction: 'x' }]);
    const res = generateAll(d);
    const files = writeGcode(d, res.flatMap((r) => r.ops), 'dome');
    expect(files.length).toBe(2);
    for (const f of files) expect(verifyGcode(d, f).problems).toEqual([]);
    expect(runChecks(d, res).filter((c) => c.severity === 'error')).toEqual([]);
  });
  it('a 3D toolpath without a model is an error', () => {
    const d = domeDesign([rough]);
    d.components = [];
    expect(runChecks(d, generateAll(d)).some((c) => /no 3D model/.test(c.message))).toBe(true);
  });
  it('a boundary limits roughing to that area', () => {
    const d = domeDesign([{ ...rough, vectorIds: ['b'] }]);
    d.vectors.push({ id: 'b', type: 'rect', x: 0, y: 0, width: 2, height: 4 });
    const res = generateAll(d);
    for (const m of res[0].ops[0].moves) if (m.z < 0) expect(m.x).toBeLessThanOrEqual(2.001);
  });
});

describe('example: foam test relief', () => {
  const d = parseDesign(fs.readFileSync(path.resolve(__dirname, '../examples/foam-relief.cnc.json'), 'utf8'));
  const res = generateAll(d);
  it('passes all checks, 2 verified files, sensible run time', () => {
    expect(runChecks(d, res).filter((c) => c.severity === 'error')).toEqual([]);
    const files = writeGcode(d, res.flatMap((r) => r.ops), 'foam-relief');
    expect(files.map((f) => f.name)).toEqual(['foam-relief_01_1-4in-flat-end-mill.nc', 'foam-relief_02_1-8in-ball-nose.nc']);
    for (const f of files) {
      expect(verifyGcode(d, f).problems).toEqual([]);
      expect(f.text).toMatch(/START THE SPINDLE BY HAND/);
      fs.mkdirSync(path.resolve(__dirname, '../test-output'), { recursive: true });
      fs.writeFileSync(path.resolve(__dirname, '../test-output', f.name), f.text);
    }
    const t = estimateSeconds(res.flatMap((r) => r.ops), camFor(d));
    console.log(`foam relief: ${files.map((f) => `${f.name} ${formatDuration(f.seconds)}`).join(', ')}; total ${formatDuration(t)}`);
    expect(t).toBeLessThan(60 * 60);
  });
  it('finished result matches the model (no gouges) within 0.02" away from the dome feet', () => {
    const map = computeRelief(d).map;
    const { S, sim } = compare(d, res, map);
    let gouge = 0, sum = 0;
    for (let k = 0; k < S.length; k++) { gouge = Math.max(gouge, S[k] - sim[k]); sum += sim[k] - S[k]; }
    expect(gouge).toBeLessThan(0.0015);
    expect(sum / S.length).toBeLessThan(0.004); // average leftover (scallops + unreachable corners)
  });
});
