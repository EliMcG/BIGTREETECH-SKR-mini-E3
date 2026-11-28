/**
 * Text -> vector outlines.
 * "size" = height of a capital letter in inches (what sign makers mean by "3 inch letters").
 * Alignment uses the visible ink: align "left" puts the left edge of the first
 * letter exactly at x; "center" centres the ink on x; "right" puts the right edge on x.
 * We do our own simple layout (glyph advance + kerning) instead of OpenType shaping:
 * it is predictable and never crashes on unusual fonts.
 */
import type { Font } from 'opentype.js';
import type { TextVector } from './design';
import { PathCmd, flattenPath, transformPath } from './pathdata';
import { bboxOfContours } from './geom';

/** Cap height of a font in font units. */
export function capHeightUnits(font: Font): number {
  const os2 = (font.tables as any).os2;
  if (os2 && os2.sCapHeight > 0) return os2.sCapHeight;
  const g = font.charToGlyph('H');
  const bb = g?.getBoundingBox();
  if (bb && bb.y2 > 0) return bb.y2;
  return font.unitsPerEm * 0.7;
}

export interface TextLayout {
  cmds: PathCmd[];
  /** per-line visible (ink) widths in inches */
  lineWidths: number[];
}

export function layoutText(t: Pick<TextVector, 'text' | 'size' | 'x' | 'y' | 'align' | 'letterSpacing' | 'lineSpacing'>, font: Font): TextLayout {
  const scale = t.size / capHeightUnits(font); // inches per font unit
  const fontSize = scale * font.unitsPerEm; // opentype "font size" so that 1 unit = scale
  const lines = t.text.split(/\r?\n/);
  const lineGap = (t.lineSpacing ?? 1.5) * t.size;
  const ls = t.letterSpacing ?? 0;
  const cmds: PathCmd[] = [];
  const lineWidths: number[] = [];
  lines.forEach((line, li) => {
    const glyphs = font.stringToGlyphs(line);
    // measure
    const xs: number[] = [];
    let x = 0;
    for (let i = 0; i < glyphs.length; i++) {
      xs.push(x);
      x += (glyphs[i].advanceWidth ?? 0) * scale;
      if (i < glyphs.length - 1) {
        x += font.getKerningValue(glyphs[i], glyphs[i + 1]) * scale;
        x += ls;
      }
    }
    const advance = x;
    const baseY = t.y - li * lineGap;
    const lineCmds: PathCmd[] = [];
    glyphs.forEach((g, i) => {
      // opentype paths are Y-down; flip to Y-up
      const p = g.getPath(0, 0, fontSize);
      const ox = xs[i];
      for (const c of p.commands as any[]) {
        switch (c.type) {
          case 'M':
            lineCmds.push({ c: 'M', p: [ox + c.x, baseY - c.y] });
            break;
          case 'L':
            lineCmds.push({ c: 'L', p: [ox + c.x, baseY - c.y] });
            break;
          case 'C':
            lineCmds.push({ c: 'C', c1: [ox + c.x1, baseY - c.y1], c2: [ox + c.x2, baseY - c.y2], p: [ox + c.x, baseY - c.y] });
            break;
          case 'Q':
            lineCmds.push({ c: 'Q', c1: [ox + c.x1, baseY - c.y1], p: [ox + c.x, baseY - c.y] });
            break;
          case 'Z':
            lineCmds.push({ c: 'Z' });
            break;
        }
      }
    });
    // Align on the visible ink (not the font's advance box) so "centre" really is centred
    const bb = bboxOfContours(flattenPath(lineCmds, 0.0005));
    const inkL = Number.isFinite(bb.minX) ? bb.minX : 0;
    const inkR = Number.isFinite(bb.maxX) ? bb.maxX : advance;
    lineWidths.push(inkR - inkL);
    const align = t.align ?? 'left';
    const anchor = align === 'center' ? (inkL + inkR) / 2 : align === 'right' ? inkR : inkL;
    cmds.push(...transformPath(lineCmds, [1, 0, 0, 1, t.x - anchor, 0]));
  });
  return { cmds, lineWidths };
}
