/**
 * Font access is abstracted so the same geometry code runs in the browser
 * (fonts fetched from the local server) and in Node (tests, MCP server).
 */
import type { Font } from 'opentype.js';

export interface FontInfo {
  /** stable id used to fetch the file */
  id: string;
  family: string;
  style: string;
  /** where it came from: bundled | system | user */
  source: string;
  file?: string;
}

export interface FontProvider {
  /** Return a loaded font, or undefined if it isn't available (yet). */
  get(family: string, style?: string): Font | undefined;
}

/** Normalize style names so "Bold", "bold", "700" match. */
export function normalizeStyle(style: string | undefined): string {
  const s = (style ?? 'Regular').toLowerCase().replace(/[\s_-]+/g, '');
  const map: Record<string, string> = {
    '': 'regular', normal: 'regular', book: 'regular', roman: 'regular', '400': 'regular', '400normal': 'regular',
    '700': 'bold', '700normal': 'bold', oblique: 'italic',
  };
  return map[s] ?? s;
}

export function fontKey(family: string, style?: string): string {
  return `${family.trim().toLowerCase()}|${normalizeStyle(style)}`;
}

/** Pick the best match for family/style from a list. Exact family required; style falls back to Regular then anything. */
export function matchFont<T extends { family: string; style: string }>(list: T[], family: string, style?: string): T | undefined {
  const fam = family.trim().toLowerCase();
  const cands = list.filter((f) => f.family.toLowerCase() === fam);
  if (!cands.length) return undefined;
  const want = normalizeStyle(style);
  return cands.find((f) => normalizeStyle(f.style) === want) ?? cands.find((f) => normalizeStyle(f.style) === 'regular') ?? cands[0];
}

/** Simple in-memory provider (used by tests and Node). */
export class MapFontProvider implements FontProvider {
  private fonts = new Map<string, Font>();
  private list: { family: string; style: string; key: string }[] = [];
  add(family: string, style: string, font: Font): void {
    const key = fontKey(family, style);
    this.fonts.set(key, font);
    this.list.push({ family, style, key });
  }
  get(family: string, style?: string): Font | undefined {
    const m = matchFont(this.list, family, style);
    return m ? this.fonts.get(m.key) : undefined;
  }
}
