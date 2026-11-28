import { describe, expect, it } from 'vitest';
import { formatLength, parseLength } from '../src/core/units';

describe('parseLength', () => {
  const cases: [string, number][] = [
    ['1.5', 1.5], ['1.5in', 1.5], ['1.5"', 1.5], ['1 1/2', 1.5], ['1-1/2', 1.5], ['3/4', 0.75], ['3/4"', 0.75],
    ['-1/8', -0.125], ['.25', 0.25], ['25.4mm', 1], ['2.54cm', 1], ['2ft', 24], ["1'", 12], ['  2  ', 2], ['6 mm', 6 / 25.4],
  ];
  for (const [s, v] of cases) it(`"${s}" -> ${v}`, () => expect(parseLength(s)).toBeCloseTo(v, 10));
  for (const bad of ['', 'abc', '1/0', '1..2', '3/']) it(`rejects "${bad}"`, () => expect(parseLength(bad)).toBeNaN());
});

describe('formatLength', () => {
  it('trims zeros', () => {
    expect(formatLength(1.5)).toBe('1.5');
    expect(formatLength(0.125)).toBe('0.125');
    expect(formatLength(1 / 3)).toBe('0.3333');
    expect(formatLength(-0.00001)).toBe('0');
  });
});
