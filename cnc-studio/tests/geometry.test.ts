import { describe, expect, it } from 'vitest';
import { bboxOfContours, polylineLength, signedArea, pointInContours, simplifyRDP } from '../src/core/geom';
import { flattenPath, parsePathData, serializePathData } from '../src/core/pathdata';
import { vectorBBox, vectorContours, resizeVector, translateVector, convertToPath, innerBorderCorner } from '../src/core/shapes';
import type { Vector } from '../src/core/design';

const area = (v: Vector) => vectorContours(v)!.reduce((s, c) => s + signedArea(c.points), 0);

describe('path data', () => {
  it('parses absolute/relative/H/V and normalizes', () => {
    const cmds = parsePathData('m1 1 h2 v1 l-2 0 z M 5 5 L 6 5 6 6 Z');
    expect(serializePathData(cmds)).toBe('M 1 1 L 3 1 L 3 2 L 1 2 Z M 5 5 L 6 5 L 6 6 Z');
    const cs = flattenPath(cmds);
    expect(cs.length).toBe(2);
    expect(cs[0].closed).toBe(true);
    expect(signedArea(cs[0].points)).toBeCloseTo(2, 12);
  });
  it('round-trips curves', () => {
    const d = 'M 0 0 C 1 2 3 2 4 0 Q 2 -2 0 0 Z';
    expect(serializePathData(parsePathData(d))).toBe(d);
  });
  it('rejects garbage', () => {
    expect(() => parsePathData('M 1')).toThrow();
    expect(() => parsePathData('1 2')).toThrow();
  });
  it('open path stays open', () => {
    const cs = flattenPath(parsePathData('M 0 0 L 1 0 L 1 1'));
    expect(cs[0].closed).toBe(false);
    expect(polylineLength(cs[0].points, false)).toBeCloseTo(2, 12);
  });
});

describe('shapes are dimensionally exact', () => {
  it('rectangle 10 x 4 at (1,2)', () => {
    const v: Vector = { id: 'r', type: 'rect', x: 1, y: 2, width: 10, height: 4 };
    const b = vectorBBox(v)!;
    expect([b.minX, b.minY, b.maxX, b.maxY]).toEqual([1, 2, 11, 6]);
    expect(area(v)).toBeCloseTo(40, 10);
  });
  it('rounded rectangle area = wh - (4 - pi) r^2', () => {
    const v: Vector = { id: 'r', type: 'rect', x: 0, y: 0, width: 10, height: 4, cornerRadius: 1 };
    // flattening chords (<=0.0005") cut a hair of area off the arcs
    expect(area(v)).toBeCloseTo(40 - (4 - Math.PI), 2);
    const b = vectorBBox(v)!;
    expect(b.maxX - b.minX).toBeCloseTo(10, 6);
    expect(b.maxY - b.minY).toBeCloseTo(4, 6);
  });
  it('circle r=3: area, perimeter, and every point within 0.0005" of true radius', () => {
    const v: Vector = { id: 'c', type: 'ellipse', cx: 5, cy: 5, rx: 3, ry: 3 };
    const c = vectorContours(v)![0];
    expect(c.closed).toBe(true);
    for (const [x, y] of c.points) expect(Math.abs(Math.hypot(x - 5, y - 5) - 3)).toBeLessThan(0.0005);
    expect(signedArea(c.points)).toBeCloseTo(Math.PI * 9, 2);
    expect(polylineLength(c.points, true)).toBeCloseTo(6 * Math.PI, 2);
  });
  it('hexagon circumradius 2 has area (3*sqrt3/2) r^2 and a point straight up', () => {
    const v: Vector = { id: 'p', type: 'polygon', cx: 0, cy: 0, r: 2, sides: 6 };
    expect(area(v)).toBeCloseTo((3 * Math.sqrt(3) / 2) * 4, 10);
    expect(vectorBBox(v)!.maxY).toBeCloseTo(2, 10);
  });
  it('5-point star has 10 corners', () => {
    const v: Vector = { id: 's', type: 'polygon', cx: 0, cy: 0, r: 2, sides: 5, starInner: 0.4 };
    expect(vectorContours(v)![0].points.length).toBe(10);
  });
  it('rotation keeps area and rotates about centre', () => {
    const v: Vector = { id: 'r', type: 'rect', x: 0, y: 0, width: 4, height: 2, rotation: 90 };
    const b = vectorBBox(v)!;
    expect(b.minX).toBeCloseTo(1, 9); expect(b.maxX).toBeCloseTo(3, 9);
    expect(b.minY).toBeCloseTo(-1, 9); expect(b.maxY).toBeCloseTo(3, 9);
    expect(area(v)).toBeCloseTo(8, 9);
  });
  it('translate and resize', () => {
    const v: Vector = { id: 'p', type: 'path', d: 'M 0 0 L 2 0 L 2 1 L 0 1 Z' };
    const t = translateVector(v, 1, 1);
    expect(vectorBBox(t)!.minX).toBeCloseTo(1);
    const r = resizeVector(t, 4, 3);
    const b = vectorBBox(r)!;
    expect(b.maxX - b.minX).toBeCloseTo(4, 9); expect(b.maxY - b.minY).toBeCloseTo(3, 9);
    expect((b.minX + b.maxX) / 2).toBeCloseTo(2, 9); expect((b.minY + b.maxY) / 2).toBeCloseTo(1.5, 9);
  });
  it('non-uniform polygon resize becomes a path with the requested size', () => {
    const v: Vector = { id: 'p', type: 'polygon', cx: 0, cy: 0, r: 1, sides: 4 };
    const r = resizeVector(v, 3, 1);
    expect(r.type).toBe('path');
    const b = vectorBBox(r)!;
    expect(b.maxX - b.minX).toBeCloseTo(3, 9); expect(b.maxY - b.minY).toBeCloseTo(1, 9);
  });
  it('convertToPath preserves geometry', () => {
    const v: Vector = { id: 'e', type: 'ellipse', cx: 1, cy: 1, rx: 2, ry: 1, rotation: 30 };
    const p = convertToPath(v)!;
    expect(area(p)).toBeCloseTo(area(v), 6);
  });
});

describe('borders', () => {
  const base = { id: 'b', type: 'border' as const, x: 0.5, y: 0.5, width: 11, height: 7, corner: 1 };
  it('every style is closed and fits the given box', () => {
    for (const style of ['plain', 'rounded', 'chamfered', 'notched', 'scalloped'] as const) {
      const cs = vectorContours({ ...base, style })!;
      expect(cs.length).toBe(1);
      expect(cs[0].closed).toBe(true);
      const b = bboxOfContours(cs);
      expect(b.minX).toBeCloseTo(0.5, 9); expect(b.maxX).toBeCloseTo(11.5, 9);
      expect(b.minY).toBeCloseTo(0.5, 9); expect(b.maxY).toBeCloseTo(7.5, 9);
    }
  });
  it('exact areas', () => {
    const W = 11, H = 7, c = 1;
    expect(area({ ...base, style: 'chamfered' })).toBeCloseTo(W * H - 2 * c * c, 9);
    expect(area({ ...base, style: 'notched' })).toBeCloseTo(W * H - 4 * c * c, 9);
    expect(area({ ...base, style: 'scalloped' })).toBeCloseTo(W * H - Math.PI * c * c, 2);
    expect(area({ ...base, style: 'rounded' })).toBeCloseTo(W * H - (4 - Math.PI) * c * c, 2);
  });
  it('double border inner line is a true 0.25" offset', () => {
    for (const style of ['plain', 'rounded', 'chamfered', 'scalloped'] as const) {
      const cs = vectorContours({ ...base, style, double: 0.25 })!;
      expect(cs.length).toBe(2);
      // every inner point is 0.25 from the outer outline (sampled)
      const outer = cs[0], inner = cs[1];
      for (let i = 0; i < inner.points.length; i += 7) {
        const p = inner.points[i];
        let d = Infinity;
        for (let j = 0; j < outer.points.length; j++) {
          const a = outer.points[j], b = outer.points[(j + 1) % outer.points.length];
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
          d = Math.min(d, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
        }
        expect(d, `${style} point ${i}`).toBeCloseTo(0.25, 3);
      }
    }
    expect(innerBorderCorner('rounded', 1, 0.25)).toBe(0.75);
  });
});

describe('misc', () => {
  it('point in contours handles holes', () => {
    const cs = flattenPath(parsePathData('M 0 0 L 4 0 L 4 4 L 0 4 Z M 1 1 L 3 1 L 3 3 L 1 3 Z'));
    expect(pointInContours([0.5, 0.5], cs)).toBe(true);
    expect(pointInContours([2, 2], cs)).toBe(false);
  });
  it('RDP removes collinear points', () => {
    expect(simplifyRDP([[0, 0], [1, 0], [2, 0], [3, 1e-6], [4, 0]], 1e-3)).toEqual([[0, 0], [4, 0]]);
  });
});
