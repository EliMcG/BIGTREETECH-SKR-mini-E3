import { describe, expect, it } from 'vitest';
import { createDesign, Design, Toolpath, Vector } from '../src/core/design';
import { generateToolpath, generateAll } from '../src/core/cam/generate';
import { writeGcode, parseGcode, verifyGcode } from '../src/core/cam/gcode';
import { runChecks, hasErrors } from '../src/core/cam/checks';
import { createHeightMap, simulate, heightAt } from '../src/core/cam/sim';
import { estimateSeconds } from '../src/core/cam/estimate';
import { distToSegment, signedArea, Vec2 } from '../src/core/geom';
import type { Move } from '../src/core/cam/moves';
import { testFonts } from './helpers';

function design(vectors: Vector[], toolpaths: Toolpath[], stock = { width: 12, height: 8, thickness: 0.75 }): Design {
  const d = createDesign('t');
  d.stock = { ...d.stock, ...stock };
  d.vectors = vectors;
  d.toolpaths = toolpaths;
  d.machine!.spindle = 'pwm'; // most tests use a speed-controlled spindle; spindle modes are tested separately
  return d;
}
const rect = (id: string, x: number, y: number, w: number, h: number): Vector => ({ id, type: 'rect', x, y, width: w, height: h });
const cuts = (ms: Move[]) => ms.filter((m) => m.k === 1);
function distToRect(p: Vec2, x: number, y: number, w: number, h: number) {
  const c: Vec2[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return Math.min(...c.map((a, i) => distToSegment(p, a, c[(i + 1) % 4])));
}

describe('profile', () => {
  const tp: Toolpath = { id: 'p', name: 'Cut out', type: 'profile', toolId: 'em-250', vectorIds: ['r'], side: 'outside', depth: 0.5, stepdown: 0.125 };
  it('outside: tool centre stays exactly 0.125" (bit radius) from the outline, 4 passes, conventional = clockwise', () => {
    const d = design([rect('r', 2, 2, 4, 2)], [tp]);
    const res = generateToolpath(d, tp);
    expect(res.errors).toEqual([]);
    const ms = cuts(res.ops[0].moves);
    const zs = [...new Set(ms.map((m) => +m.z.toFixed(6)))].sort((a, b) => b - a);
    expect(zs).toEqual([-0.125, -0.25, -0.375, -0.5]);
    for (const m of ms) expect(distToRect([m.x, m.y], 2, 2, 4, 2)).toBeCloseTo(0.125, 3);
    const lap = ms.filter((m) => m.z === -0.5).map((m): Vec2 => [m.x, m.y]);
    expect(signedArea(lap)).toBeLessThan(0); // clockwise around the part
  });
  it('inside circle with 1/8" bit: path radius = 1 - 1/16; climb reverses direction', () => {
    const c: Vector = { id: 'c', type: 'ellipse', cx: 5, cy: 4, rx: 1, ry: 1 };
    const t2: Toolpath = { id: 'p', name: 'Hole', type: 'profile', toolId: 'em-125', vectorIds: ['c'], side: 'inside', depth: 0.2 };
    const d = design([c], [t2]);
    const ms = cuts(generateToolpath(d, t2).ops[0].moves);
    for (const m of ms) expect(Math.hypot(m.x - 5, m.y - 4)).toBeCloseTo(0.9375, 3);
    const lap = (mm: Move[]) => signedArea(cuts(mm).filter((m) => m.z === -0.2).map((m): Vec2 => [m.x, m.y]));
    expect(lap(generateToolpath(d, t2).ops[0].moves)).toBeGreaterThan(0);
    expect(lap(generateToolpath(d, { ...t2, direction: 'climb' }).ops[0].moves)).toBeLessThan(0);
  });
  it('tabs: material left at the right height and total length', () => {
    const t3: Toolpath = { ...tp, depth: 0.75, stepdown: 0.25, tabs: { enabled: true, count: 4, width: 0.25, height: 0.125 } };
    const d = design([rect('r', 2, 2, 4, 2)], [t3]);
    const ms = generateToolpath(d, t3).ops[0].moves;
    // final pass: points at the tab top -0.625 vs floor -0.75
    expect(Math.min(...ms.map((m) => m.z))).toBeCloseTo(-0.75, 9);
    const hm = createHeightMap(12, 8, 0.75, 0, 0.01);
    simulate(hm, ms, d.tools[0]);
    // walk around the cut centreline and measure how much of it is still a tab (z > -0.75)
    let tabLen = 0, total = 0;
    const P = 2 * (4.25 + 2.25), N = 2000;
    for (let i = 0; i < N; i++) {
      const s = (i / N) * P;
      let x: number, y: number;
      if (s < 4.25) { x = 1.875 + s; y = 1.875; } else if (s < 6.5) { x = 6.125; y = 1.875 + s - 4.25; } else if (s < 10.75) { x = 6.125 - (s - 6.5); y = 4.125; } else { x = 1.875; y = 4.125 - (s - 10.75); }
      const z = heightAt(hm, x, y);
      total++;
      if (z > -0.7) { tabLen++; expect(z).toBeCloseTo(-0.625, 2); }
    }
    // 4 tabs x 0.25" of material each along the centreline
    expect((tabLen / total) * P).toBeGreaterThan(0.9);
    expect((tabLen / total) * P).toBeLessThan(1.1);
  });
  it('ramp: never descends steeper than the ramp angle, no straight plunges into material', () => {
    const t4: Toolpath = { ...tp, ramp: { enabled: true, angle: 10 } };
    const d = design([rect('r', 2, 2, 4, 2)], [t4]);
    const ms = generateToolpath(d, t4).ops[0].moves;
    for (let i = 1; i < ms.length; i++) {
      const a = ms[i - 1], b = ms[i];
      if (b.k === 1 && b.z < a.z - 1e-9 && b.z < 0) {
        const h = Math.hypot(b.x - a.x, b.y - a.y);
        expect((a.z - b.z) / h).toBeLessThanOrEqual(Math.tan((10 * Math.PI) / 180) + 1e-6);
      }
    }
    // full depth is reached and a full lap is cut at it
    const atBottom = cuts(ms).filter((m) => Math.abs(m.z + 0.5) < 1e-9);
    expect(atBottom.length).toBeGreaterThan(4);
  });
  it('on-line engraving of an open line goes back and forth without lifting', () => {
    const l: Vector = { id: 'l', type: 'polyline', points: [[1, 1], [5, 1]], closed: false };
    const t5: Toolpath = { id: 'e', name: 'Engrave', type: 'profile', toolId: 'v-60', vectorIds: ['l'], side: 'on', depth: 0.1, stepdown: 0.05 };
    const ms = generateToolpath(design([l], [t5]), t5).ops[0].moves;
    expect(ms.filter((m) => m.k === 0 && m.z > 0).length).toBeLessThanOrEqual(3);
    expect(Math.min(...ms.map((m) => m.z))).toBeCloseTo(-0.1, 9);
  });
});

describe('pocket', () => {
  it('clears the whole rectangle to exact depth, never touches outside or goes deeper', () => {
    const tp: Toolpath = { id: 'k', name: 'Pocket', type: 'pocket', toolId: 'em-250', vectorIds: ['r'], depth: 0.25 };
    const d = design([rect('r', 2, 2, 3, 2)], [tp]);
    const res = generateToolpath(d, tp);
    expect(res.errors).toEqual([]);
    const hm = createHeightMap(12, 8, 0.75, 0, 0.01);
    simulate(hm, res.ops[0].moves, d.tools[0]);
    let inside = 0, bad = 0;
    for (let j = 0; j < hm.ny; j++) for (let i = 0; i < hm.nx; i++) {
      const x = hm.x0 + i * hm.cell, y = hm.y0 + j * hm.cell, z = hm.z[j * hm.nx + i];
      expect(z).toBeGreaterThanOrEqual(-0.25 - 1e-6);
      const inRect = x > 2 && x < 5 && y > 2 && y < 4;
      const dWall = inRect ? distToRect([x, y], 2, 2, 3, 2) : 0;
      if (!inRect && distToRect([x, y], 2, 2, 3, 2) > 0.006) expect(z).toBe(0);
      // away from the 4 corners (bit radius leaves round corners) everything must be at depth
      const nearCorner = [[2, 2], [5, 2], [5, 4], [2, 4]].some(([cx, cy]) => Math.abs(x - cx) < 0.13 && Math.abs(y - cy) < 0.13);
      if (inRect && dWall > 0.006 && !nearCorner) { inside++; if (Math.abs(z + 0.25) > 1e-6) bad++; }
    }
    expect(inside).toBeGreaterThan(50000);
    expect(bad).toBe(0);
  });
  it('island stays untouched', () => {
    const tp: Toolpath = { id: 'k', name: 'Pocket', type: 'pocket', toolId: 'em-125', vectorIds: ['f'], depth: 0.1 };
    const frame: Vector = { id: 'f', type: 'path', d: 'M 1 1 L 5 1 L 5 4 L 1 4 Z M 2 2 L 2 3 L 4 3 L 4 2 Z' };
    const d = design([frame], [tp]);
    const hm = createHeightMap(12, 8, 0.75, 0, 0.01);
    simulate(hm, generateToolpath(d, tp).ops[0].moves, d.tools[1]);
    for (let x = 2.02; x < 3.98; x += 0.05) for (let y = 2.02; y < 2.98; y += 0.05) expect(heightAt(hm, x, y)).toBe(0);
    expect(heightAt(hm, 1.5, 1.5)).toBeCloseTo(-0.1, 6);
    expect(heightAt(hm, 4.5, 3.5)).toBeCloseTo(-0.1, 6);
  });
});

describe('v-carve', () => {
  function checkAgainstIdeal(d: Design, tp: Toolpath, poly: Vec2[], halfWidth: number) {
    const res = generateToolpath(d, tp);
    expect(res.errors).toEqual([]);
    const tool = d.tools.find((t) => t.id === tp.toolId)!;
    const tan = Math.tan(((tool.angle!) * Math.PI) / 360);
    const hm = createHeightMap(12, 8, 0.75, 0, 0.005);
    for (const op of res.ops) simulate(hm, op.moves, op.tool);
    let worstGouge = 0, worstUnder = 0, n = 0;
    for (let j = 0; j < hm.ny; j++) for (let i = 0; i < hm.nx; i++) {
      const x = hm.x0 + i * hm.cell, y = hm.y0 + j * hm.cell;
      let inside = false;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) if ((poly[a][1] > y) !== (poly[b][1] > y) && x < ((poly[b][0] - poly[a][0]) * (y - poly[a][1])) / (poly[b][1] - poly[a][1]) + poly[a][0]) inside = !inside;
      let dist = Infinity;
      for (let a = 0; a < poly.length; a++) dist = Math.min(dist, distToSegment([x, y], poly[a], poly[(a + 1) % poly.length]));
      const z = hm.z[j * hm.nx + i];
      if (!inside) { if (dist > 0.004) expect(z).toBe(0); continue; }
      const ideal = -Math.min(dist / tan, (tp as any).maxDepth ?? Infinity);
      worstGouge = Math.max(worstGouge, ideal - z); // cut deeper than ideal
      worstUnder = Math.max(worstUnder, z - ideal);
      n++;
    }
    expect(n).toBeGreaterThan(1000);
    return { worstGouge, worstUnder, res };
  }
  it('90deg bit in a 0.3" strip: matches the ideal V within grid tolerance, never gouges', () => {
    const tp: Toolpath = { id: 'v', name: 'V', type: 'vcarve', toolId: 'v-90', vectorIds: ['r'] };
    const d = design([rect('r', 2, 3, 4, 0.3)], [tp]);
    const { worstGouge, worstUnder, res } = checkAgainstIdeal(d, tp, [[2, 3], [6, 3], [6, 3.3], [2, 3.3]], 0.15);
    expect(worstGouge).toBeLessThan(0.006); // grid quantisation only
    expect(worstUnder).toBeLessThan(0.02); // thin spine ridge <= 2*step/tan
    // efficient: path is spine + corners, not a raster of the whole area
    const len = cuts(res.ops[0].moves).reduce((s, m, i, a) => (i ? s + Math.hypot(m.x - a[i - 1].x, m.y - a[i - 1].y) : 0), 0);
    // spine + corners, 2 depth passes; clearing the 1.2 sq in strip by raster at 0.005" would be ~240"
    expect(len).toBeLessThan(30);
    expect(Math.min(...res.ops[0].moves.map((m) => m.z))).toBeCloseTo(-0.15, 2);
  });
  it('max depth makes a flat bottom that is cleared; wall still exact', () => {
    const tp: Toolpath = { id: 'v', name: 'V', type: 'vcarve', toolId: 'v-90', vectorIds: ['r'], maxDepth: 0.1 };
    const d = design([rect('r', 2, 3, 3, 0.8)], [tp]);
    const { worstGouge, worstUnder, res } = checkAgainstIdeal(d, tp, [[2, 3], [5, 3], [5, 3.8], [2, 3.8]], 0.4);
    expect(worstGouge).toBeLessThan(0.006);
    // clearing a flat floor with a pointed V-bit leaves ridges ~ stepover/(2 tan) + grid
    expect(worstUnder).toBeLessThan(0.026);
    expect(res.warnings.join(' ')).toMatch(/flat/);
  });
  it('flat bottom with a clearance end mill goes into a separate tool op', () => {
    const tp: Toolpath = { id: 'v', name: 'V', type: 'vcarve', toolId: 'v-90', vectorIds: ['r'], maxDepth: 0.1, clearToolId: 'em-125' };
    const d = design([rect('r', 2, 3, 3, 0.8)], [tp]);
    const res = generateToolpath(d, tp);
    expect(res.ops.map((o) => o.tool.id)).toEqual(['em-125', 'v-90']);
    const files = writeGcode(d, res.ops, 'sign');
    expect(files.map((f) => f.name)).toEqual(['sign_01_1-8in-flat-end-mill.nc', 'sign_02_90deg-v-bit.nc']);
    const { worstGouge, worstUnder } = checkAgainstIdeal(d, tp, [[2, 3], [5, 3], [5, 3.8], [2, 3.8]], 0.4);
    expect(worstGouge).toBeLessThan(0.006);
    expect(worstUnder).toBeLessThan(0.026);
  });
  it('carves real text (weld of overlapping script letters, letter holes kept)', () => {
    const fonts = testFonts();
    const t: Vector = { id: 't', type: 'text', text: 'Hello', font: 'Lobster', size: 1.5, x: 1, y: 3 };
    const tp: Toolpath = { id: 'v', name: 'V', type: 'vcarve', toolId: 'v-60', vectorIds: ['t'] };
    const d = design([t], [tp]);
    const res = generateToolpath(d, tp, fonts);
    expect(res.errors).toEqual([]);
    expect(res.ops.at(-1)!.moves.length).toBeGreaterThan(100);
    const files = writeGcode(d, res.ops, 'hello');
    expect(verifyGcode(d, files[0]).ok).toBe(true);
  });
});

describe('drill', () => {
  it('pecks to depth at each circle centre', () => {
    const c = (id: string, x: number): Vector => ({ id, type: 'ellipse', cx: x, cy: 2, rx: 0.125, ry: 0.125 });
    const tp: Toolpath = { id: 'd', name: 'Holes', type: 'drill', toolId: 'em-250', vectorIds: ['a', 'b'], depth: 0.5, peck: 0.2 };
    const d = design([c('a', 1), c('b', 3)], [tp]);
    const res = generateToolpath(d, tp);
    expect(res.errors).toEqual([]);
    const ms = res.ops[0].moves;
    const bottoms = ms.filter((m) => m.k === 1 && Math.abs(m.z + 0.5) < 1e-9);
    expect(bottoms.map((m) => [m.x, m.y])).toEqual([[1, 2], [3, 2]]);
    expect(ms.filter((m) => m.k === 1).every((m) => (m.x === 1 || m.x === 3) && m.y === 2)).toBe(true);
    // 3 pecks per hole: -0.1667, -0.3333, -0.5
    expect(ms.filter((m) => m.k === 1 && m.x === 1).length).toBe(3);
  });
  it('refuses a hole smaller than the bit', () => {
    const tp: Toolpath = { id: 'd', name: 'Holes', type: 'drill', toolId: 'em-250', vectorIds: ['a'], depth: 0.2 };
    const d = design([{ id: 'a', type: 'ellipse', cx: 1, cy: 1, rx: 0.05, ry: 0.05 }], [tp]);
    expect(hasErrors(runChecks(d, generateAll(d)))).toBe(true);
  });
});

describe('G-code', () => {
  const tp: Toolpath = { id: 'p', name: 'Cut out', type: 'profile', toolId: 'em-250', vectorIds: ['r'], side: 'outside', depth: 0.5, tabs: { enabled: true, count: 4, width: 0.25, height: 0.1 }, ramp: { enabled: true, angle: 15 } };
  it('writes GRBL inch G-code that parses back to exactly the planned moves', () => {
    const d = design([rect('r', 2, 2, 4, 2)], [tp]);
    const res = generateAll(d);
    const files = writeGcode(d, res.flatMap((r) => r.ops), 'test sign');
    expect(files.length).toBe(1);
    const g = files[0].text;
    expect(g).toMatch(/^\(CNC Studio - t\)/);
    expect(g).toContain('G20 G90 G17 G94');
    expect(g.indexOf('S10000 M3')).toBeLessThan(g.indexOf('G1 '));
    expect(g.trim().split('\n').slice(-3)).toEqual(['M5', 'G0 X0 Y0', 'M30']);
    expect(g).not.toMatch(/NaN|undefined|Infinity/);
    const v = verifyGcode(d, files[0]);
    expect(v.problems).toEqual([]);
    expect(v.comparedMoves).toBeGreaterThan(20);
    const p = parseGcode(g);
    expect(Math.min(...p.moves.map((m) => m.z))).toBeCloseTo(-0.5, 4);
    expect(Math.max(...p.moves.map((m) => m.z))).toBeCloseTo(0.2, 4);
  });
  it('zero choice shifts the coordinates (centre zero, Z at spoilboard)', () => {
    const d = design([rect('r', 2, 2, 4, 2)], [tp]);
    d.stock.zeroXY = 'center';
    d.stock.zeroZ = 'bottom';
    const files = writeGcode(d, generateAll(d).flatMap((r) => r.ops), 'x');
    const p = parseGcode(files[0].text);
    const minX = Math.min(...p.moves.filter((m) => !Number.isNaN(m.x)).map((m) => m.x));
    expect(minX).toBeCloseTo(2 - 0.125 - 6, 4);
    expect(Math.min(...p.moves.map((m) => m.z))).toBeCloseTo(0.25, 4); // 0.75 thick - 0.5 deep
    expect(verifyGcode(d, files[0]).ok).toBe(true);
  });
  it('verification catches a tampered file', () => {
    const d = design([rect('r', 2, 2, 4, 2)], [tp]);
    const f = writeGcode(d, generateAll(d).flatMap((r) => r.ops), 'x')[0];
    const bad = { ...f, text: f.text.replace(/Z-0\.5\b/, 'Z-0.6') };
    expect(verifyGcode(d, bad).ok).toBe(false);
    const mm = { ...f, text: f.text.replace('G20', 'G21') };
    expect(verifyGcode(d, mm).ok).toBe(false);
  });
});

describe('spindle control per machine', () => {
  const tp: Toolpath = { id: 'p', name: 'Cut out', type: 'profile', toolId: 'em-250', vectorIds: ['r'], side: 'outside', depth: 0.25 };
  const gcodeFor = (mode: 'manual' | 'onoff' | 'pwm') => {
    const d = design([rect('r', 2, 2, 4, 2)], [tp]);
    d.machine!.spindle = mode;
    const f = writeGcode(d, generateAll(d).flatMap((r) => r.ops), 'x')[0];
    return { d, f, g: f.text };
  };
  it('manual spindle: no S/M3/M5, pauses with M0 and tells you the speed, verifies OK', () => {
    const { d, f, g } = gcodeFor('manual');
    expect(g).not.toMatch(/\bM3\b|\bM5\b|\bS\d/);
    expect(g).toMatch(/START THE SPINDLE BY HAND at about 10000 RPM/);
    expect(g.indexOf('M0')).toBeLessThan(g.indexOf('G1 '));
    expect(verifyGcode(d, f).problems).toEqual([]);
  });
  it('on/off spindle: M3 without S, dwell, M5 at the end', () => {
    const { d, f, g } = gcodeFor('onoff');
    expect(g).toMatch(/^M3$/m);
    expect(g).not.toMatch(/\bS\d/);
    expect(g).toMatch(/^M5$/m);
    expect(verifyGcode(d, f).ok).toBe(true);
  });
  it('a manual-spindle file without the pause would be flagged', () => {
    const { d, f } = gcodeFor('manual');
    expect(verifyGcode(d, { ...f, text: f.text.replace(/^M0$/m, '') }).ok).toBe(false);
  });
  it('machine travel limits come from the design\'s machine', () => {
    const d = design([rect('r', 1, 1, 26, 2)], [{ ...tp, vectorIds: ['r'] }], { width: 28, height: 8, thickness: 0.75 });
    d.machine = { ...d.machine!, name: 'Big router', workX: 48, workY: 48 };
    expect(runChecks(d, generateAll(d)).filter((c) => c.severity === 'error')).toEqual([]);
  });
});

describe('safety checks', () => {
  const prof = (o: Partial<Toolpath> = {}): Toolpath => ({ id: 'p', name: 'Cut', type: 'profile', toolId: 'em-250', vectorIds: ['r'], side: 'outside', depth: 0.5, ...o } as Toolpath);
  const errs = (d: Design) => runChecks(d, generateAll(d)).filter((i) => i.severity === 'error').map((i) => i.message).join('\n');
  it('a normal cut-out passes', () => {
    expect(errs(design([rect('r', 2, 2, 4, 2)], [prof({ depth: 0.77 })]))).toBe('');
  });
  it('blocks a cut deeper than stock + 0.03"', () => {
    expect(errs(design([rect('r', 2, 2, 4, 2)], [prof({ depth: 0.79 })]))).toMatch(/deep/);
  });
  it('blocks when the bit is too short', () => {
    const d = design([rect('r', 2, 2, 4, 2)], [prof({ toolId: 'em-125', depth: 0.6 })], { width: 12, height: 8, thickness: 1.5 });
    expect(errs(d)).toMatch(/too short/);
  });
  it('blocks cuts outside the stock', () => {
    expect(errs(design([rect('r', 14, 2, 2, 2)], [prof()]))).toMatch(/outside the stock/);
  });
  it('blocks a job bigger than the machine travel', () => {
    const d = design([rect('r', 1, 1, 26, 2)], [prof()], { width: 28, height: 8, thickness: 0.75 });
    expect(errs(d)).toMatch(/travels only 23.62/);
  });
  it('blocks a pocket feature too small for the bit, warns about narrow gaps', () => {
    const small: Vector = { id: 'c', type: 'ellipse', cx: 3, cy: 3, rx: 0.1, ry: 0.1 };
    const d = design([small], [{ id: 'k', name: 'Pocket', type: 'pocket', toolId: 'em-250', vectorIds: ['c'], depth: 0.1 }]);
    expect(errs(d)).toMatch(/too small/);
    const d2 = design([rect('a', 2, 2, 2, 2), rect('b', 4.1, 2, 2, 2)], [prof({ vectorIds: ['a', 'b'] })]);
    const w = runChecks(d2, generateAll(d2)).filter((i) => i.severity === 'warning').map((i) => i.message).join(' ');
    expect(w).toMatch(/narrower than the bit/);
  });
  it('blocks a missing tool or empty selection', () => {
    expect(errs(design([rect('r', 2, 2, 4, 2)], [prof({ toolId: 'nope' })]))).toMatch(/not in the tool list/);
    expect(errs(design([rect('r', 2, 2, 4, 2)], [prof({ vectorIds: [] })]))).toMatch(/No shapes/);
  });
});

describe('run time estimate', () => {
  it('a single 10" cut at 50 in/min is about 12 s (+15% accel)', () => {
    const tool = createDesign().tools[0];
    const ops = [{ toolpathId: 'x', toolpathName: 'x', tool, rpm: 10000, region: [], targetZ: -0.1, moves: [{ k: 0, x: 0, y: 0, z: 0.2 }, { k: 1, x: 0, y: 0, z: -0.1, f: 15 }, { k: 1, x: 10, y: 0, z: -0.1, f: 50 }] as Move[] }];
    const cam = { safeZ: 0.2, rapidXY: 150, rapidZ: 60, spindleDelay: 0 };
    const t = estimateSeconds(ops, cam);
    expect(t).toBeCloseTo((12 + (0.3 / 15) * 60) * 1.15, 6);
  });
});

import { suggestFeeds, makeTool } from '../src/core/tools';
describe('feeds & speeds suggestions', () => {
  it('1/4" 2-flute at 10000 rpm in softwood = 50 in/min (matches the default library)', () => {
    expect(suggestFeeds({ type: 'flat', diameter: 0.25, flutes: 2, rpm: 10000 }).feed).toBe(50);
  });
  it('scales with size, flutes and material, within safe limits', () => {
    const s = (d: number, f = 2, m: any = 'softwood') => suggestFeeds({ type: 'flat', diameter: d, flutes: f, rpm: 10000 }, m);
    expect(s(0.125).feed).toBe(30);
    expect(s(1 / 32).feed).toBe(10); // clamped to the minimum
    expect(s(0.25, 3).feed).toBe(75);
    expect(s(0.25, 2, 'hardwood').feed).toBeLessThan(50);
    expect(s(0.25, 2, 'foam').feed).toBe(120); // clamped to the maximum
    expect(s(0.25).stepdown).toBeCloseTo(0.0625, 6);
  });
  it('makeTool names and sizes a bit sensibly', () => {
    const t = makeTool('x', 'flat', 0.1875);
    expect(t.name).toBe('3/16" flat end mill');
    const v = makeTool('v', 'vbit', 0.5, { angle: 90 });
    expect(v.name).toBe('90° V-bit 1/2"');
    expect(v.fluteLength).toBeCloseTo(0.25, 3);
  });
});
