import { describe, expect, it } from 'vitest';
import { createDesign, parseDesign, serializeDesign, validateDesign } from '../src/core/design';

describe('design file', () => {
  it('round-trips through JSON', () => {
    const d = createDesign('Test');
    d.vectors.push({ id: 'a', type: 'rect', x: 1, y: 1, width: 2, height: 3 });
    d.vectors.push({ id: 'b', type: 'polyline', points: [[0, 0], [1, 1]], closed: false });
    d.vectors.push({ id: 'c', type: 'text', text: 'Hi', font: 'Roboto', size: 1, x: 0, y: 0 });
    const s = serializeDesign(d);
    expect(s).toContain('[0, 0]');
    expect(parseDesign(s)).toEqual(d);
  });
  it('fills defaults for hand-written minimal files', () => {
    const d = parseDesign('{"stock":{"width":10,"height":5,"thickness":0.5}}');
    expect(d.stock.zeroXY).toBe('lower-left');
    expect(d.vectors).toEqual([]);
  });
  it('reports readable errors', () => {
    expect(() => parseDesign('{nope')).toThrow(/not valid JSON/);
    expect(() => parseDesign('{"stock":{"width":-1,"height":5,"thickness":0.5}}')).toThrow(/stock.width/);
    const bad = createDesign() as any;
    bad.vectors.push({ id: 'x', type: 'rect', x: 0, y: 0, width: 0, height: 1 }, { id: 'x', type: 'blob' });
    const msgs = validateDesign(bad).map((i) => i.path + ' ' + i.message).join('\n');
    expect(msgs).toMatch(/width must be > 0/);
    expect(msgs).toMatch(/duplicate id/);
    expect(msgs).toMatch(/unknown vector type/);
  });
  it('warns when stock is bigger than the machine', () => {
    const d = createDesign();
    d.stock.width = 30;
    const w = validateDesign(d);
    expect(w.some((i) => i.severity === 'warning' && i.path === 'stock.width')).toBe(true);
  });
});

import { toMachine, zeroPoint } from '../src/core/zero';
describe('machine zero', () => {
  it('maps design coords to machine coords for every zero choice', () => {
    const d = createDesign();
    d.stock = { ...d.stock, width: 12, height: 8, thickness: 0.75 };
    expect(toMachine(d.stock, 1, 2, -0.25)).toEqual([1, 2, -0.25]);
    d.stock.zeroXY = 'center';
    expect(zeroPoint(d.stock)).toEqual([6, 4]);
    expect(toMachine(d.stock, 6, 4, 0)).toEqual([0, 0, 0]);
    d.stock.zeroXY = 'upper-right';
    expect(toMachine(d.stock, 0, 0, 0)).toEqual([-12, -8, 0]);
    d.stock.zeroZ = 'bottom';
    // stock top is 0.75 above the spoilboard zero; a 0.25" deep cut is at Z=0.5
    expect(toMachine(d.stock, 12, 8, -0.25)[2]).toBeCloseTo(0.5, 12);
  });
});
