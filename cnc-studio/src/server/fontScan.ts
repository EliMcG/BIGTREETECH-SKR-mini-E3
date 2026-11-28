/**
 * Finds fonts on this computer (Node only):
 *  - bundled open-source fonts (Roboto, Roboto Slab, Oswald, Lobster, Bebas Neue)
 *  - anything you drop into cnc-studio/fonts/
 *  - the system font folders (Windows, macOS, Linux)
 * Results are cached in .font-cache.json so startup stays fast.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import opentype from 'opentype.js';
import type { FontInfo } from '../core/fonts';

const FONT_EXT = /\.(ttf|otf|woff)$/i;
const MAX_FONT_BYTES = 30 * 1024 * 1024;

export function systemFontDirs(): string[] {
  const home = os.homedir();
  switch (process.platform) {
    case 'win32': {
      const win = process.env.WINDIR || 'C:\\Windows';
      const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      return [path.join(win, 'Fonts'), path.join(local, 'Microsoft', 'Windows', 'Fonts')];
    }
    case 'darwin':
      return ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', path.join(home, 'Library', 'Fonts')];
    default:
      return ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.fonts'), path.join(home, '.local', 'share', 'fonts')];
  }
}

function walk(dir: string, out: string[], depth = 0): void {
  if (depth > 4) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, depth + 1);
    else if (FONT_EXT.test(e.name)) out.push(p);
  }
}

const WEIGHT_NAMES: Record<string, string> = {
  '100': 'Thin', '200': 'ExtraLight', '300': 'Light', '400': 'Regular', '500': 'Medium', '600': 'SemiBold', '700': 'Bold', '800': 'ExtraBold', '900': 'Black',
};

/**
 * Read family/style names straight from the "name" table of a TTF/OTF file
 * without parsing the whole font (about 100x faster than a full parse).
 */
export function readSfntNames(buf: Buffer): { family?: string; style?: string; prefFamily?: string; prefStyle?: string } | null {
  if (buf.length < 12) return null;
  const tag = buf.toString('latin1', 0, 4);
  if (tag === 'ttcf' || tag === 'wOFF' || tag === 'wOF2') return null;
  const numTables = buf.readUInt16BE(4);
  let nameOff = -1;
  for (let i = 0; i < numTables; i++) {
    const r = 12 + i * 16;
    if (r + 16 > buf.length) return null;
    if (buf.toString('latin1', r, r + 4) === 'name') nameOff = buf.readUInt32BE(r + 8);
  }
  if (nameOff < 0 || nameOff + 6 > buf.length) return null;
  const count = buf.readUInt16BE(nameOff + 2);
  const strBase = nameOff + buf.readUInt16BE(nameOff + 4);
  const best = new Map<number, { score: number; text: string }>();
  for (let i = 0; i < count; i++) {
    const r = nameOff + 6 + i * 12;
    if (r + 12 > buf.length) break;
    const platform = buf.readUInt16BE(r), encoding = buf.readUInt16BE(r + 2), lang = buf.readUInt16BE(r + 4);
    const nameId = buf.readUInt16BE(r + 6), len = buf.readUInt16BE(r + 8), off = buf.readUInt16BE(r + 10);
    if (![1, 2, 16, 17].includes(nameId)) continue;
    const start = strBase + off;
    if (start + len > buf.length) continue;
    let text: string, score: number;
    if (platform === 3 || platform === 0) {
      // UTF-16 big-endian
      const chars: number[] = [];
      for (let k = 0; k + 1 < len; k += 2) chars.push(buf.readUInt16BE(start + k));
      text = String.fromCharCode(...chars);
      score = platform === 3 && (encoding === 1 || encoding === 10) ? (lang === 0x409 ? 3 : 2) : 1;
    } else if (platform === 1 && encoding === 0) {
      text = buf.toString('latin1', start, start + len);
      score = lang === 0 ? 1.5 : 0.5;
    } else continue;
    const prev = best.get(nameId);
    if (!prev || score > prev.score) best.set(nameId, { score, text });
  }
  return { family: best.get(1)?.text, style: best.get(2)?.text, prefFamily: best.get(16)?.text, prefStyle: best.get(17)?.text };
}

export function readFontNames(file: string): { family: string; style: string } | null {
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_FONT_BYTES) return null;
    const buf = fs.readFileSync(file);
    let n = readSfntNames(buf);
    if (!n) {
      // WOFF (bundled fonts): fall back to a full parse
      const f = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      const names: any = f.names;
      const pick = (o: any) => (o ? o.en ?? Object.values(o)[0] : undefined) as string | undefined;
      n = { family: pick(names.fontFamily), style: pick(names.fontSubfamily), prefFamily: pick(names.preferredFamily), prefStyle: pick(names.preferredSubfamily) };
    }
    // prefer "typographic" names (they group Light/Medium/Bold under one family)
    let family = (n.prefFamily ?? n.family)?.trim();
    let style = (n.prefStyle ?? n.style ?? 'Regular').trim();
    if (!family) return null;
    // fontsource files are named family-latin-700-normal.woff and report a generic subfamily
    const m = path.basename(file).match(/-(\d00)-(normal|italic)\.woff$/);
    if (m) style = (WEIGHT_NAMES[m[1]] ?? m[1]) + (m[2] === 'italic' ? ' Italic' : '');
    // "Oswald Light" + style "Light"  ->  family "Oswald"
    const firstStyleWord = style.split(' ')[0];
    if (style.toLowerCase() !== 'regular' && family.toLowerCase().endsWith(' ' + firstStyleWord.toLowerCase())) family = family.slice(0, -firstStyleWord.length - 1).trim();
    return { family, style };
  } catch {
    return null; // unsupported / broken font: skip it
  }
}

interface CacheEntry { mtime: number; size: number; family: string | null; style: string | null }

export class FontRegistry {
  private fonts: FontInfo[] | null = null;
  private byId = new Map<string, FontInfo>();
  /** extra folders with your own fonts (e.g. <projects>/fonts, which survives updates) */
  extraDirs: string[] = [];
  constructor(private appRoot: string) {}

  private sources(): { dir: string; source: string; filter?: (f: string) => boolean }[] {
    const nm = path.join(this.appRoot, 'node_modules', '@fontsource');
    return [
      { dir: nm, source: 'bundled', filter: (f) => /-latin-\d00-normal\.woff$/.test(f) },
      ...this.extraDirs.map((dir) => ({ dir, source: 'user' })),
      { dir: path.join(this.appRoot, 'fonts'), source: 'user' },
      ...systemFontDirs().map((dir) => ({ dir, source: 'system' })),
    ];
  }

  list(): FontInfo[] {
    if (this.fonts) return this.fonts;
    const cacheFile = path.join(this.appRoot, '.font-cache.json');
    let cache: Record<string, CacheEntry> = {};
    try {
      cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } catch {
      /* no cache yet */
    }
    const newCache: Record<string, CacheEntry> = {};
    const seen = new Set<string>();
    const out: FontInfo[] = [];
    for (const src of this.sources()) {
      const files: string[] = [];
      walk(src.dir, files);
      for (const file of files) {
        if (src.filter && !src.filter(file)) continue;
        let st: fs.Stats;
        try {
          st = fs.statSync(file);
        } catch {
          continue;
        }
        let entry = cache[file];
        if (!entry || entry.mtime !== st.mtimeMs || entry.size !== st.size) {
          const names = readFontNames(file);
          entry = { mtime: st.mtimeMs, size: st.size, family: names?.family ?? null, style: names?.style ?? null };
        }
        newCache[file] = entry;
        if (!entry.family) continue;
        const key = `${entry.family.toLowerCase()}|${entry.style!.toLowerCase()}`;
        if (seen.has(key)) continue; // first source wins (bundled > user > system)
        seen.add(key);
        const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 16);
        const info: FontInfo = { id, family: entry.family, style: entry.style!, source: src.source, file };
        out.push(info);
        this.byId.set(id, info);
      }
    }
    try {
      fs.writeFileSync(cacheFile, JSON.stringify(newCache));
    } catch {
      /* read-only install: fine */
    }
    out.sort((a, b) => a.family.localeCompare(b.family) || a.style.localeCompare(b.style));
    this.fonts = out;
    return out;
  }

  get(id: string): FontInfo | undefined {
    this.list();
    return this.byId.get(id);
  }

  rescan(): FontInfo[] {
    this.fonts = null;
    this.byId.clear();
    return this.list();
  }
}
