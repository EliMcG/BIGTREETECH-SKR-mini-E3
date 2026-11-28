/**
 * SVG import: read an SVG file and turn its shapes into CNC Studio path vectors
 * (real curves, not a traced picture). No DOM needed, so it runs in the browser,
 * in Node (MCP server) and in tests.
 *
 * Supported: <path>, <rect> (rounded too), <circle>, <ellipse>, <line>, <polyline>,
 * <polygon>, groups and transforms (matrix, translate, scale, rotate, skewX, skewY),
 * viewBox + real-world units (in, mm, cm, pt, pc; plain numbers = CSS pixels, 96 per inch),
 * fill/display from attributes, style="" and simple <style> classes.
 * Not supported (reported as warnings): <text> (convert to outlines first), <image>, <use>,
 * clip paths and masks.
 */
import { newId, PathVector } from './design';
import { BBox, Mat, bboxOfContours, bboxValid, matMul, matScale, matTranslate } from './geom';
import { PathCmd, flattenPath, parsePathData, serializePathData, transformPath } from './pathdata';

export interface SvgShape {
  name: string;
  /** commands in inches, Y up, in the file's own coordinates (not yet placed) */
  cmds: PathCmd[];
}

export interface SvgImport {
  shapes: SvgShape[];
  /** bounding box of everything, inches */
  bbox: BBox;
  /** size written in the file (width/height with real units), if any */
  physical: { width: number; height: number } | null;
  warnings: string[];
}

const IN_PER_UNIT: Record<string, number> = { in: 1, mm: 1 / 25.4, cm: 1 / 2.54, pt: 1 / 72, pc: 1 / 6, px: 1 / 96, '': 1 / 96 };

/** "2in" -> {value: 2, unit: 'in'} (percentages are not understood and return null) */
function parseLen(s: string | undefined): { v: number; unit: string } | null {
  if (!s) return null;
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([a-zA-Z%]*)\s*$/.exec(s);
  if (!m || m[2] === '%' || !(m[2].toLowerCase() in IN_PER_UNIT)) return null;
  return { v: Number(m[1]), unit: m[2].toLowerCase() };
}

function parseTransform(t: string | undefined): Mat {
  let m: Mat = [1, 0, 0, 1, 0, 0];
  if (!t) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let r: RegExpExecArray | null;
  while ((r = re.exec(t))) {
    const a = r[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some((x) => !Number.isFinite(x))) continue;
    let n: Mat;
    switch (r[1]) {
      case 'matrix': if (a.length < 6) continue; n = [a[0], a[1], a[2], a[3], a[4], a[5]]; break;
      case 'translate': n = matTranslate(a[0] ?? 0, a[1] ?? 0); break;
      case 'scale': n = matScale(a[0] ?? 1, a[1] ?? a[0] ?? 1); break;
      case 'rotate': {
        const rad = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
        const rot: Mat = [c, s, -s, c, 0, 0];
        n = a.length >= 3 ? matMul(matTranslate(a[1], a[2]), matMul(rot, matTranslate(-a[1], -a[2]))) : rot;
        break;
      }
      case 'skewX': n = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      default: n = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    m = matMul(m, n);
  }
  return m;
}

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out[m[1]] = (m[2] ?? m[3] ?? '').trim();
  return out;
}

function parseStyle(s: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (s ?? '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return out;
}

const SKIP = new Set(['defs', 'clippath', 'mask', 'symbol', 'pattern', 'marker', 'metadata', 'title', 'desc', 'style', 'script', 'filter', 'lineargradient', 'radialgradient', 'foreignobject', 'text', 'image', 'switch']);
const WARNINGS: Record<string, string> = {
  text: 'The file contains text. Text is not imported; in Inkscape use Path → Object to Path first (or add the text in CNC Studio).',
  image: 'The file contains an embedded picture, which was skipped (use Trace picture for pictures).',
  use: 'The file reuses shapes with <use>, which are skipped. In Inkscape use Edit → Clone → Unlink Clone.',
  clippath: 'Clip paths are ignored.',
  mask: 'Masks are ignored.',
};

interface Frame { name: string; m: Mat; fill: string; hidden: boolean; skip: boolean }

export function parseSvg(textIn: string): SvgImport {
  const warnings: string[] = [];
  const warned = new Set<string>();
  const warn = (key: string, msg?: string) => {
    const w = msg ?? WARNINGS[key];
    if (w && !warned.has(key)) { warned.add(key); warnings.push(w); }
  };
  // strip comments, CDATA wrappers, processing instructions and the doctype
  const text = textIn
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '');
  if (!/<\s*svg[\s>]/i.test(text)) throw new Error('This does not look like an SVG file.');

  // simple CSS classes (.cls-1 { fill:none; }) as written by Illustrator
  const classes: Record<string, Record<string, string>> = {};
  for (const sm of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    for (const r of sm[1].matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) classes[r[1]] = { ...(classes[r[1]] ?? {}), ...parseStyle(r[2]) };
  }

  const shapes: SvgShape[] = [];
  const stack: Frame[] = [];
  let physical: SvgImport['physical'] = null;
  let rootM: Mat = matScale(1 / 96);
  let sawRoot = false;
  let counter = 0;
  const FLIP: Mat = [1, 0, 0, -1, 0, 0];

  const tagRe = /<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let t: RegExpExecArray | null;
  while ((t = tagRe.exec(text))) {
    const closing = t[1] === '/';
    const name = t[2].toLowerCase().replace(/^svg:/, '');
    const selfClose = t[4] === '/';
    if (closing) {
      if (stack.length && stack[stack.length - 1].name === name) stack.pop();
      else {
        // tolerate sloppy files: pop to the matching open tag if there is one
        const i = stack.map((f) => f.name).lastIndexOf(name);
        if (i >= 0) stack.length = i;
      }
      continue;
    }
    const a = parseAttrs(t[3]);
    const parent = stack[stack.length - 1];
    const cls = (a.class ?? '').split(/\s+/).map((c) => classes[c]).filter(Boolean);
    const style = Object.assign({}, ...cls, parseStyle(a.style));
    const fillRaw = (style.fill ?? a.fill ?? parent?.fill ?? 'black').toLowerCase();
    const hidden = !!parent?.hidden || a.display === 'none' || style.display === 'none' || a.visibility === 'hidden' || style.visibility === 'hidden';
    const inSkipped = !!parent?.skip;

    if (name === 'svg' && !sawRoot) {
      sawRoot = true;
      const w = parseLen(a.width), h = parseLen(a.height);
      const vb = (a.viewBox ?? a.viewbox ?? '').trim().split(/[\s,]+/).map(Number);
      const hasVb = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
      let s = 1 / 96;
      if (hasVb && w && h) s = Math.min((w.v * IN_PER_UNIT[w.unit]) / vb[2], (h.v * IN_PER_UNIT[h.unit]) / vb[3]);
      else if (hasVb && w) s = (w.v * IN_PER_UNIT[w.unit]) / vb[2];
      else if (hasVb && h) s = (h.v * IN_PER_UNIT[h.unit]) / vb[3];
      rootM = matScale(s);
      if (w && h && w.unit !== 'px' && w.unit !== '' && h.unit !== 'px' && h.unit !== '') physical = { width: w.v * IN_PER_UNIT[w.unit], height: h.v * IN_PER_UNIT[h.unit] };
      if (!selfClose) stack.push({ name, m: matMul(rootM, parseTransform(a.transform)), fill: fillRaw, hidden: false, skip: false });
      continue;
    }

    const own = parseTransform(a.transform);
    const m = matMul(parent?.m ?? rootM, own);
    if (!selfClose) stack.push({ name, m, fill: fillRaw, hidden, skip: inSkipped || SKIP.has(name) });
    if (inSkipped || hidden) continue;
    if (SKIP.has(name) || name === 'use') {
      warn(name);
      continue;
    }

    const num = (v: string | undefined, d = 0) => { const p = parseLen(v); return p ? p.v : d; };
    let d = '';
    let open = false;
    switch (name) {
      case 'path': d = a.d ?? ''; break;
      case 'rect': {
        const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
        if (!(w > 0 && h > 0)) continue;
        let rx = a.rx !== undefined ? num(a.rx) : a.ry !== undefined ? num(a.ry) : 0;
        let ry = a.ry !== undefined ? num(a.ry) : rx;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        d = rx > 0 && ry > 0
          ? `M ${x + rx} ${y} H ${x + w - rx} A ${rx} ${ry} 0 0 1 ${x + w} ${y + ry} V ${y + h - ry} A ${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h} H ${x + rx} A ${rx} ${ry} 0 0 1 ${x} ${y + h - ry} V ${y + ry} A ${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`
          : `M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`;
        break;
      }
      case 'circle': case 'ellipse': {
        const cx = num(a.cx), cy = num(a.cy);
        const rx = name === 'circle' ? num(a.r) : num(a.rx), ry = name === 'circle' ? rx : num(a.ry);
        if (!(rx > 0 && ry > 0)) continue;
        d = `M ${cx + rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx - rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx + rx} ${cy} Z`;
        break;
      }
      case 'line': d = `M ${num(a.x1)} ${num(a.y1)} L ${num(a.x2)} ${num(a.y2)}`; open = true; break;
      case 'polyline': case 'polygon': {
        const pts = (a.points ?? '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
        if (pts.length < 4) continue;
        d = 'M ' + pts.reduce((acc: string[], v, i) => { if (i % 2 === 0) acc.push(`${v} ${pts[i + 1]}`); return acc; }, []).join(' L ');
        if (name === 'polygon') d += ' Z';
        else open = true;
        break;
      }
      default: continue; // g, svg (nested), a, ...: only containers
    }
    if (!d) continue;
    let cmds: PathCmd[];
    try {
      cmds = parsePathData(d);
    } catch (e) {
      warnings.push(`A shape with bad path data was skipped (${(e as Error).message}).`);
      continue;
    }
    if (cmds.length < 2) continue;
    // a filled shape is implicitly closed in SVG; an unfilled one (just a stroke) is a line
    const filled = fillRaw !== 'none' && fillRaw !== 'transparent';
    if (filled && !open) {
      const out: PathCmd[] = [];
      for (let i = 0; i < cmds.length; i++) {
        const next = cmds[i + 1];
        out.push(cmds[i]);
        if (cmds[i].c !== 'Z' && (!next || next.c === 'M')) out.push({ c: 'Z' });
      }
      cmds = out;
    }
    counter++;
    shapes.push({ name: a.id || a['inkscape:label'] || `${name} ${counter}`, cmds: transformPath(cmds, matMul(FLIP, m)) });
  }
  if (!sawRoot) throw new Error('This does not look like an SVG file.');
  if (!shapes.length) warnings.push('No shapes were found in this file.');
  const contours = shapes.flatMap((s) => flattenPath(s.cmds, 0.002));
  const bbox = bboxOfContours(contours);
  return { shapes, bbox, physical, warnings };
}

/**
 * Place imported shapes on the stock: scaled so the artwork is `width` (or `height`) inches wide,
 * centred on (cx, cy). Returns ready-to-add path vectors.
 */
export function svgToVectors(imp: SvgImport, o: { width?: number; height?: number; cx: number; cy: number }): { vectors: PathVector[]; width: number; height: number } {
  const b = imp.bbox;
  if (!bboxValid(b)) return { vectors: [], width: 0, height: 0 };
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const k = o.width && w > 0 ? o.width / w : o.height && h > 0 ? o.height / h : 1;
  const m = matMul(matTranslate(o.cx, o.cy), matMul(matScale(k), matTranslate(-(b.minX + b.maxX) / 2, -(b.minY + b.maxY) / 2)));
  const vectors: PathVector[] = imp.shapes.map((s) => ({ id: newId(), name: s.name, type: 'path', d: serializePathData(transformPath(s.cmds, m)) }));
  return { vectors, width: w * k, height: h * k };
}
