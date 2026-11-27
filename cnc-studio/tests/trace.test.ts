import { describe, expect, it } from 'vitest';
import { traceImage, thresholdImage, traceMask } from '../src/core/trace';
import { bboxOfPoints, signedArea } from '../src/core/geom';
import { flattenPath } from '../src/core/pathdata';

function makeImage(w: number, h: number, ink: (x: number, y: number) => boolean) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = ink(x + 0.5, y + 0.5) ? 0 : 255;
    const i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

describe('trace', () => {
  it('square: one loop, exact pixel area', () => {
    const img = makeImage(20, 20, (x, y) => x > 5 && x < 15 && y > 5 && y < 15);
    const loops = traceMask(thresholdImage(img), 20, 20);
    expect(loops.length).toBe(1);
    expect(Math.abs(signedArea(loops[0]))).toBe(100);
  });
  it('square traced to inches at requested width, Y up', () => {
    // 100px image, 40x20 px black rect at px (10..50, 10..30) => top-left region
    const img = makeImage(100, 50, (x, y) => x > 10 && x < 50 && y > 10 && y < 30);
    const shapes = traceImage(img, { smooth: false }, { x: 0, y: 0, width: 10 }); // 0.1 in / px
    expect(shapes.length).toBe(1);
    const b = bboxOfPoints(shapes[0].rings[0]);
    // corners are refined to within 0.05 px = 0.005"
    expect(b.minX).toBeCloseTo(1, 2); expect(b.maxX).toBeCloseTo(5, 2);
    // image y 10..30 from top in a 50px tall image => Y up 2..4
    expect(b.minY).toBeCloseTo(2, 2); expect(b.maxY).toBeCloseTo(4, 2);
    expect(shapes[0].area).toBeCloseTo(8, 1);
    expect(shapes[0].rings[0].length).toBe(4);
  });
  it('ring (donut) becomes one shape with a hole, area ~ pi(R^2 - r^2)', () => {
    const img = makeImage(200, 200, (x, y) => { const d = Math.hypot(x - 100, y - 100); return d < 80 && d > 40; });
    const shapes = traceImage(img, { smooth: true }, { x: 0, y: 0, width: 200 });
    expect(shapes.length).toBe(1);
    expect(shapes[0].rings.length).toBe(2);
    const cs = flattenPath(shapes[0].cmds, 0.01);
    expect(cs.length).toBe(2);
    const a = cs.reduce((s, c) => s + signedArea(c.points), 0);
    expect(a / (Math.PI * (80 * 80 - 40 * 40))).toBeGreaterThan(0.98);
    expect(a / (Math.PI * (80 * 80 - 40 * 40))).toBeLessThan(1.02);
    // smooth circle: points stay near radius 80
    for (const [x, y] of cs[0].points) expect(Math.abs(Math.hypot(x - 100, y - 100) - 80)).toBeLessThan(1.2);
  });
  it('rotated square keeps exactly 4 sharp corners', () => {
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const img = makeImage(200, 200, (x, y) => { const u = (x - 100) * c + (y - 100) * s, v = -(x - 100) * s + (y - 100) * c; return Math.abs(u) < 50 && Math.abs(v) < 50; });
    const sh = traceImage(img, { smooth: true }, { x: 0, y: 0, width: 200 });
    expect(sh[0].rings[0].length).toBe(4);
    expect(sh[0].area / 10000).toBeCloseTo(1, 2);
  });
  it('island inside a hole is its own shape; specks removed', () => {
    const img = makeImage(100, 100, (x, y) => {
      const d = Math.hypot(x - 50, y - 50);
      return (d < 45 && d > 30) || d < 15 || (x < 2 && y < 2);
    });
    const shapes = traceImage(img, { minArea: 10 });
    expect(shapes.length).toBe(2);
  });
  it('invert traces the light parts; transparent = paper', () => {
    const img = makeImage(10, 10, () => false);
    expect(traceImage(img).length).toBe(0);
    expect(traceImage(img, { invert: true }).length).toBe(1);
    const clear = { width: 4, height: 4, data: new Uint8ClampedArray(64) };
    expect(traceImage(clear).length).toBe(0);
  });
  it('diagonal-touching pixels do not crash and give closed loops', () => {
    const img = makeImage(40, 40, (x, y) => (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0);
    const shapes = traceImage(img, { minArea: 1 });
    expect(shapes.length).toBeGreaterThan(10);
  });
});

import { otsuThreshold } from '../src/core/trace';
describe('otsu', () => {
  it('finds a threshold between two grey levels', () => {
    const w = 10, h = 10, data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { const v = i < 30 ? 60 : 200; data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; }
    const t = otsuThreshold({ width: w, height: h, data });
    expect(t).toBeGreaterThan(60);
    expect(t).toBeLessThanOrEqual(200);
    expect(traceImage({ width: w, height: h, data }, { threshold: t, minArea: 1 }).length).toBe(1);
  });
});
