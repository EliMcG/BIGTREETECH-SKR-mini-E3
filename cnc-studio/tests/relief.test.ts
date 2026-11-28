import { describe, expect, it } from 'vitest';
import { createDesign, Design, Vector, parseDesign, serializeDesign } from '../src/core/design';
import { computeRelief, distanceTransform, roundProfile, ReliefComponent, ShapeComponent, ReliefMap, blur, labelPieces } from '../src/core/relief';

function design(vectors: Vector[], components: ReliefComponent[], stock = { width: 8, height: 6, thickness: 1 }): Design {
  const d = createDesign('r');
  d.stock = { ...d.stock, ...stock };
  d.vectors = vectors;
  d.components = components;
  d.relief = { resolution: 0.01 };
  return d;
}
const circle = (id: string, cx: number, cy: number, r: number): Vector => ({ id, type: 'ellipse', cx, cy, rx: r, ry: r });
const shape = (o: Partial<ShapeComponent>): ShapeComponent => ({ id: 'c' + Math.random(), name: 'c', type: 'shape', vectorIds: ['a'], profile: 'round', angle: 90, heightMode: 'natural', mode: 'add', ...o });
const at = (m: ReliefMap, x: number, y: number) => m.h[Math.round((y - m.y0) / m.cell) * m.nx + Math.round((x - m.x0) / m.cell)];

describe('distance transform', () => {
  it('matches exact Euclidean distance', () => {
    const nx = 50, ny = 40, mask = new Uint8Array(nx * ny).fill(1);
    mask[20 * nx + 25] = 0;
    const d = distanceTransform(mask, nx, ny);
    expect(d[20 * nx + 28]).toBeCloseTo(3, 9);
    expect(d[24 * nx + 28]).toBeCloseTo(5, 9);
    expect(d[0]).toBeCloseTo(1, 9); // the grid border counts as outside
  });
  it('labels separate pieces', () => {
    const nx = 10, ny = 3, m = new Uint8Array(nx * ny);
    m[1] = m[2] = m[7] = 1;
    expect(labelPieces(m, nx, ny).count).toBe(2);
  });
});

describe('profiles', () => {
  it('round 90deg on a circle is a hemisphere: h = sqrt(R^2 - r^2)', () => {
    const { map } = computeRelief(design([circle('a', 4, 3, 2)], [shape({})]));
    expect(map.max).toBeCloseTo(2, 1);
    for (const r of [0, 0.5, 1, 1.5, 1.9]) expect(at(map, 4 + r, 3)).toBeCloseTo(Math.sqrt(4 - r * r), 1);
    expect(at(map, 6.2, 3)).toBe(0);
  });
  it('round with a 30deg start angle is a lower dome leaving the edge at 30deg', () => {
    const { map } = computeRelief(design([circle('a', 4, 3, 2)], [shape({ angle: 30 })]));
    // top = R(1 - cos30) with R = D / sin30 = 4
    expect(map.max).toBeCloseTo(4 * (1 - Math.cos(Math.PI / 6)), 2);
    const slope = (at(map, 2.2, 3) - at(map, 2.1, 3)) / 0.1;
    expect(slope).toBeGreaterThan(Math.tan((25 * Math.PI) / 180));
    expect(slope).toBeLessThan(Math.tan((31 * Math.PI) / 180));
  });
  it('roundProfile formula: edge 0, top at D, matches circle geometry', () => {
    expect(roundProfile(0, 1, 90)).toBeCloseTo(0, 12);
    expect(roundProfile(1, 1, 90)).toBeCloseTo(1, 12);
    expect(roundProfile(5, 1, 90)).toBeCloseTo(1, 12);
  });
  it('angled 45deg is a cone h = distance to edge', () => {
    const { map } = computeRelief(design([circle('a', 4, 3, 2)], [shape({ profile: 'angled', angle: 45 })]));
    for (const r of [0, 0.7, 1.4]) expect(at(map, 4 + r, 3)).toBeCloseTo(2 - r, 1);
  });
  it('flat profile is a plateau at height', () => {
    const { map } = computeRelief(design([{ id: 'a', type: 'rect', x: 1, y: 1, width: 3, height: 2 }], [shape({ profile: 'flat', height: 0.3 })]));
    expect(at(map, 2.5, 2)).toBeCloseTo(0.3, 6);
    expect(at(map, 1.02, 1.02)).toBeCloseTo(0.3, 6);
    expect(at(map, 0.5, 0.5)).toBe(0);
  });
  it('limit caps the top; scale stretches to exact height; base raises everything', () => {
    const v = [circle('a', 4, 3, 2)];
    expect(computeRelief(design(v, [shape({ heightMode: 'limit', height: 0.5 })])).map.max).toBeCloseTo(0.5, 6);
    const sc = computeRelief(design(v, [shape({ heightMode: 'scale', height: 0.5 })])).map;
    expect(sc.max).toBeCloseTo(0.5, 6);
    expect(at(sc, 5, 3)).toBeCloseTo(0.25 * Math.sqrt(4 - 1), 1); // shape kept, just scaled
    const b = computeRelief(design(v, [shape({ heightMode: 'scale', height: 0.5, base: 0.1 })])).map;
    expect(b.max).toBeCloseTo(0.6, 6);
    expect(at(b, 2.05, 3)).toBeGreaterThan(0.1);
  });
  it('wide parts rise higher than thin parts (natural height)', () => {
    const { map } = computeRelief(design([{ id: 'a', type: 'rect', x: 1, y: 1, width: 3, height: 0.4 }, { id: 'b', type: 'rect', x: 1, y: 3, width: 3, height: 2 }], [shape({ vectorIds: ['a', 'b'], angle: 90 })]));
    expect(at(map, 2.5, 1.2)).toBeCloseTo(0.2, 1);
    expect(at(map, 2.5, 4)).toBeCloseTo(1, 1);
  });
});

describe('combine modes', () => {
  const v = [circle('a', 3, 3, 1.5), circle('b', 4.5, 3, 1)];
  const base = shape({ id: 'A', vectorIds: ['a'], heightMode: 'scale', height: 0.5 });
  it('add stacks heights', () => {
    const m = computeRelief(design(v, [base, shape({ id: 'B', vectorIds: ['b'], profile: 'flat', height: 0.2 })])).map;
    expect(at(m, 4, 3)).toBeCloseTo(at(computeRelief(design(v, [base])).map, 4, 3) + 0.2, 4);
  });
  it('subtract carves in and never goes below zero', () => {
    const m = computeRelief(design(v, [base, shape({ id: 'B', vectorIds: ['b'], profile: 'flat', height: 0.3, mode: 'subtract' })])).map;
    const only = computeRelief(design(v, [base])).map;
    expect(at(m, 4, 3)).toBeCloseTo(Math.max(0, at(only, 4, 3) - 0.3), 4);
    expect(at(m, 5.2, 3)).toBe(0);
  });
  it('merge keeps the higher surface', () => {
    const B = shape({ id: 'B', vectorIds: ['b'], profile: 'flat', height: 0.3, mode: 'merge' });
    const m = computeRelief(design(v, [base, B])).map;
    const only = computeRelief(design(v, [base])).map;
    for (const x of [3, 3.8, 4.4, 5]) expect(at(m, x, 3)).toBeCloseTo(Math.max(at(only, x, 3), Math.hypot(x - 4.5, 0) < 1 ? 0.3 : 0), 4);
  });
});

describe('smoothing', () => {
  it('smooth area softens the step between two shapes but keeps far areas', () => {
    const v: Vector[] = [{ id: 'a', type: 'rect', x: 1, y: 1, width: 2, height: 2 }, { id: 'b', type: 'rect', x: 3, y: 1, width: 2, height: 2 }, { id: 'z', type: 'rect', x: 2.5, y: 0.5, width: 1, height: 3 }];
    const comps: ReliefComponent[] = [shape({ id: 'A', vectorIds: ['a'], profile: 'flat', height: 0.2 }), shape({ id: 'B', vectorIds: ['b'], profile: 'flat', height: 0.5, mode: 'merge' })];
    const sharp = computeRelief(design(v, comps)).map;
    const soft = computeRelief(design(v, [...comps, { id: 'S', name: 's', type: 'smooth', vectorIds: ['z'], radius: 0.3 }])).map;
    const step = (m: ReliefMap) => at(m, 3.05, 2) - at(m, 2.95, 2);
    expect(step(sharp)).toBeCloseTo(0.3, 6);
    expect(step(soft)).toBeLessThan(0.1);
    expect(at(soft, 1.5, 2)).toBeCloseTo(0.2, 4); // far away: untouched
    expect(at(soft, 4.5, 2)).toBeCloseTo(0.5, 4);
  });
  it('blur preserves a constant field', () => {
    const f = new Float32Array(100).fill(0.7);
    const b = blur(f, 10, 10, 3);
    for (const x of b) expect(x).toBeCloseTo(0.7, 5);
  });
});

describe('height map import', () => {
  it('white = maxHeight, black = 0, linear in between; invert flips', () => {
    const w = 101, h = 10, data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = (y * w + x) * 4; data[k] = data[k + 1] = data[k + 2] = Math.round((x / (w - 1)) * 255); data[k + 3] = 255; }
    const comp: ReliefComponent = { id: 'H', name: 'h', type: 'heightmap', dataUrl: 'data:image/png;base64,', x: 1, y: 1, width: 4, height: 2, maxHeight: 0.4, mode: 'add' };
    const d = design([], [comp]);
    const img = { width: w, height: h, data };
    const m = computeRelief(d, { images: () => img }).map;
    expect(at(m, 1.02, 2)).toBeLessThan(0.01);
    expect(at(m, 3, 2)).toBeCloseTo(0.2, 2);
    expect(at(m, 4.98, 2)).toBeCloseTo(0.4, 2);
    expect(at(m, 0.5, 2)).toBe(0);
    const inv = computeRelief(design([], [{ ...comp, invert: true }]), { images: () => img }).map;
    expect(at(inv, 1.05, 2)).toBeCloseTo(0.4 - 0.005, 2);
  });
});

describe('relief in the design file', () => {
  it('round-trips and validates', () => {
    const d = design([circle('a', 4, 3, 2)], [shape({ id: 'dome' })]);
    expect(parseDesign(serializeDesign(d)).components[0].id).toBe('dome');
    const bad = JSON.parse(serializeDesign(d));
    bad.components[0].profile = 'blob';
    expect(() => parseDesign(JSON.stringify(bad))).toThrow(/profile/);
  });
  it('warns when the relief is taller than the stock', () => {
    const r = computeRelief(design([circle('a', 4, 3, 2)], [shape({})], { width: 8, height: 6, thickness: 0.75 }));
    expect(r.warnings.join(" ")).toMatch(/tall but the stock/);
  });
});

import fs from 'node:fs';
import path from 'node:path';
describe('example: relief demo', () => {
  it('builds, stays inside the 1" foam, and has the expected features', () => {
    const d = parseDesign(fs.readFileSync(path.resolve(__dirname, '../examples/relief-demo.cnc.json'), 'utf8'));
    const { map, warnings } = computeRelief(d);
    expect(warnings).toEqual([]);
    // star tip of the dome sits on top of the plaque: 0.2 + 0.45 (minus a little smoothing)
    expect(map.max).toBeGreaterThan(0.55);
    expect(map.max).toBeLessThan(0.66);
    expect(at(map, 1.7, 3)).toBeLessThan(at(map, 2.2, 3)); // dimple is carved in
    expect(at(map, 0.75, 3)).toBeGreaterThan(at(map, 1.0, 3)); // ring stands proud
    expect(at(map, 0.2, 0.2)).toBe(0); // corner of the stock = background
  });
});

import { outlineDistance, rasterize, reliefGrid } from '../src/core/relief';
import { selectionGeometry } from '../src/core/cam/regions';
describe('exact outline distance', () => {
  it('is smooth and exact for a circle (no pixel steps)', () => {
    const d = design([circle('a', 4, 3, 2)], []);
    const g = reliefGrid(8, 6, 0.01);
    const region = selectionGeometry(d, ['a']).region;
    const dist = outlineDistance(region, g, rasterize(region, g));
    const pix = distanceTransform(rasterize(region, g), g.nx, g.ny);
    let worst = 0, worstPix = 0;
    for (let j = 0; j < g.ny; j += 3) for (let i = 0; i < g.nx; i += 3) {
      const x = g.x0 + i * g.cell, y = g.y0 + j * g.cell, r = Math.hypot(x - 4, y - 3);
      if (r >= 1.99) continue;
      worst = Math.max(worst, Math.abs(dist[j * g.nx + i] - (2 - r)));
      worstPix = Math.max(worstPix, Math.abs(Math.max(0, pix[j * g.nx + i] - 0.5) * g.cell - (2 - r)));
    }
    expect(worst).toBeLessThan(0.002); // includes the 0.0005" curve-flattening tolerance
    expect(worst).toBeLessThan(worstPix / 2); // at least twice as accurate as a pixel distance transform
  });
});
