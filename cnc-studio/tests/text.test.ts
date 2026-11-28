import { describe, expect, it } from 'vitest';
import { vectorBBox, vectorContours } from '../src/core/shapes';
import type { TextVector } from '../src/core/design';
import { testFonts } from './helpers';

const fonts = testFonts();
const T = (o: Partial<TextVector>): TextVector => ({ id: 't', type: 'text', text: 'H', font: 'Roboto', size: 2, x: 1, y: 1, ...o });

describe('text', () => {
  it('capital H is exactly "size" tall, sitting on the baseline', () => {
    const b = vectorBBox(T({}), fonts)!;
    expect(b.minY).toBeCloseTo(1, 6);
    expect(b.maxY - b.minY).toBeCloseTo(2, 3);
  });
  it('3" bold capitals are 3" tall', () => {
    const b = vectorBBox(T({ text: 'EXIT', style: 'Bold', size: 3 }), fonts)!;
    expect(b.maxY - b.minY).toBeCloseTo(3, 2);
  });
  it('alignment: center puts the text centre on x', () => {
    const l = vectorBBox(T({ text: 'HOME', align: 'left' }), fonts)!;
    const c = vectorBBox(T({ text: 'HOME', align: 'center' }), fonts)!;
    const r = vectorBBox(T({ text: 'HOME', align: 'right' }), fonts)!;
    const w = l.maxX - l.minX;
    expect(c.maxX - c.minX).toBeCloseTo(w, 9);
    expect((c.minX + c.maxX) / 2).toBeCloseTo(1, 4);
    expect(l.minX).toBeCloseTo(1, 4);
    expect(r.maxX).toBeCloseTo(1, 4);
  });
  it('letter O has an outer contour and a hole', () => {
    const cs = vectorContours(T({ text: 'O' }), fonts)!;
    expect(cs.length).toBe(2);
    expect(cs.every((c) => c.closed)).toBe(true);
  });
  it('multi-line: second baseline is lineSpacing*size lower', () => {
    const b1 = vectorBBox(T({ text: 'H' }), fonts)!;
    const b2 = vectorBBox(T({ text: 'H\nH', lineSpacing: 1.5 }), fonts)!;
    expect(b2.minY).toBeCloseTo(b1.minY - 3, 3);
  });
  it('letter spacing widens text', () => {
    const a = vectorBBox(T({ text: 'HHH' }), fonts)!;
    const b = vectorBBox(T({ text: 'HHH', letterSpacing: 0.5 }), fonts)!;
    expect(b.maxX - b.minX - (a.maxX - a.minX)).toBeCloseTo(1, 6);
  });
  it('missing font returns null instead of crashing', () => {
    expect(vectorContours(T({ font: 'NoSuchFont' }), fonts)).toBeNull();
  });
  it('script font works', () => {
    const b = vectorBBox(T({ font: 'Lobster', text: 'Welcome' }), fonts)!;
    expect(b.maxX - b.minX).toBeGreaterThan(5);
  });
});
