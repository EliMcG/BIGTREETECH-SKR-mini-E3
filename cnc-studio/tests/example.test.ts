import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDesign } from '../src/core/design';
import { generateAll } from '../src/core/cam/generate';
import { runChecks } from '../src/core/cam/checks';
import { writeGcode, verifyGcode, parseGcode } from '../src/core/cam/gcode';
import { estimateSeconds, formatDuration } from '../src/core/cam/estimate';
import { vectorBBox } from '../src/core/shapes';
import { createHeightMap, simulate, heightAt } from '../src/core/cam/sim';
import { testFonts } from './helpers';

const fonts = testFonts();
// Roboto Slab Bold is a bundled font; load it for this test
import { loadFontFile } from './helpers';
fonts.add('Roboto Slab', 'Bold', loadFontFile(path.resolve(__dirname, '../node_modules/@fontsource/roboto-slab/files/roboto-slab-latin-700-normal.woff')));

describe('example: test sign (Stage 2 scrap test)', () => {
  const d = parseDesign(fs.readFileSync(path.resolve(__dirname, '../examples/test-sign.cnc.json'), 'utf8'));
  const results = generateAll(d, fonts);
  const checks = runChecks(d, results);

  it('layout fits inside the border and the board', () => {
    const t = vectorBBox(d.vectors.find((v) => v.id === 'title')!, fonts)!;
    expect(t.minX).toBeGreaterThan(2.3); // clear of the left pocket (edge at 2.15)
    expect(t.maxX).toBeLessThan(9.7);
    expect(t.minY).toBeGreaterThan(1.0);
    expect(t.maxY).toBeLessThan(4.5);
  });
  it('passes every safety check (no errors)', () => {
    expect(checks.filter((c) => c.severity === 'error')).toEqual([]);
  });
  it('writes 2 verified G-code files: V-bit first, then 1/4" end mill', () => {
    const files = writeGcode(d, results.flatMap((r) => r.ops), 'test-sign');
    expect(files.map((f) => f.name)).toEqual(['test-sign_01_60deg-v-bit.nc', 'test-sign_02_1-4in-flat-end-mill.nc']);
    for (const f of files) {
      const v = verifyGcode(d, f);
      expect(v.problems).toEqual([]);
      const p = parseGcode(f.text);
      const zMin = Math.min(...p.moves.map((m) => m.z));
      expect(zMin).toBeGreaterThanOrEqual(-0.77 - 1e-9);
      // everything stays on the 12 x 5.5 board (+ bit radius)
      for (const m of p.moves.filter((q) => !Number.isNaN(q.x))) {
        expect(m.x).toBeGreaterThanOrEqual(-0.13);
        expect(m.x).toBeLessThanOrEqual(12.13);
        expect(m.y).toBeGreaterThanOrEqual(-0.13);
        expect(m.y).toBeLessThanOrEqual(5.63);
      }
      fs.mkdirSync(path.resolve(__dirname, '../test-output'), { recursive: true });
      fs.writeFileSync(path.resolve(__dirname, '../test-output', f.name), f.text);
    }
    const total = estimateSeconds(results.flatMap((r) => r.ops), d.cam!);
    console.log(`test sign: ${files.map((f) => `${f.name} ${formatDuration(f.seconds)}`).join(', ')}; total ${formatDuration(total)}`);
    expect(total).toBeLessThan(60 * 60);
  });
  it('simulated result: pockets 0.125 deep, holes through to 0.5, part cut free except tabs', () => {
    const hm = createHeightMap(12, 5.5, 0.75, 0, 0.01);
    for (const r of results) for (const op of r.ops) simulate(hm, op.moves, op.tool);
    expect(heightAt(hm, 1.75 + 0.3, 2.75)).toBeCloseTo(-0.125, 4);
    expect(heightAt(hm, 1.75, 2.75)).toBeCloseTo(-0.5, 4);
    expect(heightAt(hm, 6, 0.5 - 0.125)).toBeLessThan(-0.7); // cut-out groove (or tab at -0.625)
    expect(heightAt(hm, 0.2, 0.2)).toBe(0); // board corner outside the cut-out untouched
    expect(heightAt(hm, 6, 4.2)).toBe(0); // between border and text untouched
  });
});
