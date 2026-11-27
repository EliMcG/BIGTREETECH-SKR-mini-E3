import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import opentype from 'opentype.js';
import { readFontNames, readSfntNames, FontRegistry, systemFontDirs } from '../src/server/fontScan';
import { NodeFontProvider } from '../src/server/nodeFonts';
import { matchFont, normalizeStyle } from '../src/core/fonts';

function sysFonts(): string[] {
  const out: string[] = [];
  const walk = (d: string) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ttf|otf)$/i.test(e.name)) out.push(p); } } catch { /* none */ } };
  systemFontDirs().forEach(walk);
  return out;
}

describe('font scanning', () => {
  it('fast name reader agrees with a full opentype parse', () => {
    const files = sysFonts().slice(0, 60);
    let compared = 0;
    for (const f of files) {
      const buf = fs.readFileSync(f);
      let font: opentype.Font;
      try { font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)); } catch { continue; }
      const n = readSfntNames(buf)!;
      expect(n, f).not.toBeNull();
      expect(n.family, f).toBe((font.names as any).fontFamily.en);
      expect(n.style, f).toBe((font.names as any).fontSubfamily.en);
      compared++;
    }
    if (files.length) expect(compared).toBeGreaterThan(0);
  });
  it('bundled fonts are grouped into families with weights', () => {
    const root = path.resolve(__dirname, '..');
    const reg = new FontRegistry(root);
    const list = reg.list().filter((f) => f.source === 'bundled');
    const fam = (n: string) => list.filter((f) => f.family === n).map((f) => f.style).sort();
    expect(fam('Oswald')).toEqual(['Bold', 'ExtraLight', 'Light', 'Medium', 'Regular', 'SemiBold']);
    expect(fam('Lobster')).toEqual(['Regular']);
    expect(fam('Roboto Slab')).toContain('Bold');
    expect(readFontNames(path.join(root, 'node_modules/@fontsource/oswald/files/oswald-latin-500-normal.woff'))).toEqual({ family: 'Oswald', style: 'Medium' });
  });
  it('style matching and Node provider', () => {
    expect(normalizeStyle('400')).toBe('regular');
    expect(normalizeStyle('Semi Bold')).toBe('semibold');
    const list = [{ family: 'Oswald', style: 'Regular' }, { family: 'Oswald', style: 'Medium' }];
    expect(matchFont(list, 'oswald', 'medium')?.style).toBe('Medium');
    expect(matchFont(list, 'Oswald', 'Black')?.style).toBe('Regular');
    expect(matchFont(list, 'Nope')).toBeUndefined();
    const fp = new NodeFontProvider(new FontRegistry(path.resolve(__dirname, '..')));
    expect(fp.get('Lobster')).toBeDefined();
  });
});
