/**
 * Path data: an SVG-like list of drawing commands in INCHES, Y-UP.
 * Stored in the design file as an SVG "d" string with ABSOLUTE commands only:
 *   M x y   L x y   C x1 y1 x2 y2 x y   Q x1 y1 x y   Z
 * The parser also accepts relative (m l c q z), H/V and h/v, and normalizes them.
 */
import { Contour, Mat, Vec2, applyMat, flattenCubic, flattenQuad } from './geom';

export type PathCmd =
  | { c: 'M'; p: Vec2 }
  | { c: 'L'; p: Vec2 }
  | { c: 'C'; c1: Vec2; c2: Vec2; p: Vec2 }
  | { c: 'Q'; c1: Vec2; p: Vec2 }
  | { c: 'Z' };

const NUM_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

export function parsePathData(d: string): PathCmd[] {
  const out: PathCmd[] = [];
  const tokens = d.match(/[MmLlHhVvCcQqZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  let i = 0;
  let cur: Vec2 = [0, 0];
  let start: Vec2 = [0, 0];
  let cmd = '';
  const num = (): number => {
    const t = tokens[i++];
    if (t === undefined || !NUM_RE.test(t)) {
      NUM_RE.lastIndex = 0;
      throw new Error(`Bad path data near token ${i}: "${d.slice(0, 80)}"`);
    }
    NUM_RE.lastIndex = 0;
    return Number(t);
  };
  const isCmd = (t: string | undefined) => t !== undefined && /^[A-Za-z]$/.test(t);
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++];
    else if (!cmd) throw new Error('Path data must start with a command');
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? cur[0] : 0;
    const oy = rel ? cur[1] : 0;
    switch (C) {
      case 'M': {
        const p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'M', p });
        cur = p;
        start = p;
        cmd = rel ? 'l' : 'L'; // subsequent pairs are implicit linetos
        break;
      }
      case 'L': {
        const p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'L', p });
        cur = p;
        break;
      }
      case 'H': {
        const p: Vec2 = [num() + ox, cur[1]];
        out.push({ c: 'L', p });
        cur = p;
        break;
      }
      case 'V': {
        const p: Vec2 = [cur[0], num() + oy];
        out.push({ c: 'L', p });
        cur = p;
        break;
      }
      case 'C': {
        const c1: Vec2 = [num() + ox, num() + oy];
        const c2: Vec2 = [num() + ox, num() + oy];
        const p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'C', c1, c2, p });
        cur = p;
        break;
      }
      case 'Q': {
        const c1: Vec2 = [num() + ox, num() + oy];
        const p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'Q', c1, p });
        cur = p;
        break;
      }
      case 'Z':
        out.push({ c: 'Z' });
        cur = start;
        cmd = '';
        break;
      default:
        throw new Error(`Unsupported path command "${cmd}"`);
    }
  }
  return out;
}

function fmt(n: number): string {
  const r = Math.round(n * 1e5) / 1e5;
  return (Object.is(r, -0) ? 0 : r).toString();
}

export function serializePathData(cmds: PathCmd[]): string {
  const parts: string[] = [];
  for (const k of cmds) {
    switch (k.c) {
      case 'M':
      case 'L':
        parts.push(`${k.c} ${fmt(k.p[0])} ${fmt(k.p[1])}`);
        break;
      case 'C':
        parts.push(`C ${fmt(k.c1[0])} ${fmt(k.c1[1])} ${fmt(k.c2[0])} ${fmt(k.c2[1])} ${fmt(k.p[0])} ${fmt(k.p[1])}`);
        break;
      case 'Q':
        parts.push(`Q ${fmt(k.c1[0])} ${fmt(k.c1[1])} ${fmt(k.p[0])} ${fmt(k.p[1])}`);
        break;
      case 'Z':
        parts.push('Z');
        break;
    }
  }
  return parts.join(' ');
}

export function transformPath(cmds: PathCmd[], m: Mat): PathCmd[] {
  return cmds.map((k): PathCmd => {
    switch (k.c) {
      case 'M':
      case 'L':
        return { c: k.c, p: applyMat(m, k.p) };
      case 'C':
        return { c: 'C', c1: applyMat(m, k.c1), c2: applyMat(m, k.c2), p: applyMat(m, k.p) };
      case 'Q':
        return { c: 'Q', c1: applyMat(m, k.c1), p: applyMat(m, k.p) };
      case 'Z':
        return k;
    }
  });
}

/**
 * Flatten path commands into polylines. tol = max chord error in inches.
 * A subpath is closed only if it ends with Z (or its last point equals its first point).
 */
export function flattenPath(cmds: PathCmd[], tol = 0.001): Contour[] {
  const out: Contour[] = [];
  let pts: Vec2[] = [];
  let cur: Vec2 = [0, 0];
  const finish = (closed: boolean) => {
    if (pts.length === 0) return;
    // drop duplicate closing point
    if (pts.length > 1) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) {
        pts.pop();
        closed = true;
      }
    }
    // drop consecutive duplicates
    const clean: Vec2[] = [];
    for (const p of pts) {
      const q = clean[clean.length - 1];
      if (!q || Math.abs(q[0] - p[0]) > 1e-9 || Math.abs(q[1] - p[1]) > 1e-9) clean.push(p);
    }
    if (clean.length >= 2 || (clean.length === 1 && !closed)) out.push({ points: clean, closed: closed && clean.length >= 3 });
    pts = [];
  };
  for (const k of cmds) {
    switch (k.c) {
      case 'M':
        finish(false);
        pts = [k.p];
        cur = k.p;
        break;
      case 'L':
        if (pts.length === 0) pts.push(cur);
        pts.push(k.p);
        cur = k.p;
        break;
      case 'C':
        if (pts.length === 0) pts.push(cur);
        flattenCubic(cur, k.c1, k.c2, k.p, tol, pts);
        cur = k.p;
        break;
      case 'Q':
        if (pts.length === 0) pts.push(cur);
        flattenQuad(cur, k.c1, k.p, tol, pts);
        cur = k.p;
        break;
      case 'Z': {
        const first = pts[0];
        finish(true);
        if (first) cur = first;
        break;
      }
    }
  }
  finish(false);
  return out;
}

/** Build path commands from polylines. */
export function contoursToPath(contours: Contour[]): PathCmd[] {
  const out: PathCmd[] = [];
  for (const c of contours) {
    if (!c.points.length) continue;
    out.push({ c: 'M', p: c.points[0] });
    for (let i = 1; i < c.points.length; i++) out.push({ c: 'L', p: c.points[i] });
    if (c.closed) out.push({ c: 'Z' });
  }
  return out;
}

/** All control/anchor points (used for quick bbox of control hull). */
export function pathPoints(cmds: PathCmd[]): Vec2[] {
  const pts: Vec2[] = [];
  for (const k of cmds) {
    if (k.c === 'Z') continue;
    if (k.c === 'C') pts.push(k.c1, k.c2);
    if (k.c === 'Q') pts.push(k.c1);
    pts.push(k.p);
  }
  return pts;
}
