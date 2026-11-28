/**
 * Path data: an SVG-like list of drawing commands in INCHES, Y-UP.
 * Stored in the design file as an SVG "d" string with ABSOLUTE commands only:
 *   M x y   L x y   C x1 y1 x2 y2 x y   Q x1 y1 x y   Z
 * The parser also reads everything an SVG file can contain (relative commands, H/V, smooth curves S/T and
 * elliptical arcs A) and normalizes it to those.
 */
import { Contour, Mat, Vec2, applyMat, flattenCubic, flattenQuad } from './geom';

export type PathCmd =
  | { c: 'M'; p: Vec2 }
  | { c: 'L'; p: Vec2 }
  | { c: 'C'; c1: Vec2; c2: Vec2; p: Vec2 }
  | { c: 'Q'; c1: Vec2; p: Vec2 }
  | { c: 'Z' };

const NUM_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

/**
 * Convert an SVG elliptical arc (endpoint form) into cubic Beziers.
 * Implements the endpoint-to-centre conversion from the SVG specification (F.6.5).
 */
export function arcToCubics(from: Vec2, rxIn: number, ryIn: number, rotDeg: number, large: boolean, sweep: boolean, to: Vec2): PathCmd[] {
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  if (rx < 1e-12 || ry < 1e-12 || (from[0] === to[0] && from[1] === to[1])) return [{ c: 'L', p: to }];
  const phi = (rotDeg * Math.PI) / 180, cosP = Math.cos(phi), sinP = Math.sin(phi);
  const dx = (from[0] - to[0]) / 2, dy = (from[1] - to[1]) / 2;
  const x1p = cosP * dx + sinP * dy, y1p = -sinP * dx + cosP * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const k = Math.sqrt(lam); rx *= k; ry *= k; }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
  if (large === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry, cyp = (-coef * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (from[0] + to[0]) / 2;
  const cy = sinP * cxp + cosP * cyp + (from[1] + to[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  else if (sweep && dth < 0) dth += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9));
  const step = dth / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: PathCmd[] = [];
  const pt = (t: number): Vec2 => [cx + rx * Math.cos(t) * cosP - ry * Math.sin(t) * sinP, cy + rx * Math.cos(t) * sinP + ry * Math.sin(t) * cosP];
  const dv = (t: number): Vec2 => [-rx * Math.sin(t) * cosP - ry * Math.cos(t) * sinP, -rx * Math.sin(t) * sinP + ry * Math.cos(t) * cosP];
  for (let i = 0; i < n; i++) {
    const t0 = th1 + i * step, t1 = t0 + step;
    const p0 = pt(t0), p1 = i === n - 1 ? to : pt(t1), d0 = dv(t0), d1 = dv(t1);
    out.push({ c: 'C', c1: [p0[0] + k * d0[0], p0[1] + k * d0[1]], c2: [p1[0] - k * d1[0], p1[1] - k * d1[1]], p: p1 });
  }
  return out;
}

/**
 * Parse SVG path data (all commands: M L H V C S Q T A Z, absolute and relative,
 * including compact forms like "a5 5 0 011 1") into M / L / C / Q / Z commands.
 */
export function parsePathData(d: string): PathCmd[] {
  const out: PathCmd[] = [];
  const n = d.length;
  let i = 0;
  let cur: Vec2 = [0, 0];
  let start: Vec2 = [0, 0];
  let cmd = '';
  let lastC2: Vec2 | null = null; // for S
  let lastQ: Vec2 | null = null; // for T
  const bad = (what: string) => new Error(`Bad path data (${what}) near "${d.slice(Math.max(0, i - 10), i + 20)}"`);
  const skip = () => { while (i < n && /[\s,]/.test(d[i])) i++; };
  const num = (): number => {
    skip();
    NUM_RE.lastIndex = i;
    const m = NUM_RE.exec(d);
    if (!m) throw bad('expected a number');
    i += m[0].length;
    return Number(m[0]);
  };
  const flag = (): boolean => {
    skip();
    const c = d[i];
    if (c !== '0' && c !== '1') throw bad('expected 0 or 1');
    i++;
    return c === '1';
  };
  while (true) {
    skip();
    if (i >= n) break;
    if (/[A-Za-z]/.test(d[i])) {
      cmd = d[i++];
      if (!/[MmLlHhVvCcSsQqTtAaZz]/.test(cmd)) throw bad(`unsupported command ${cmd}`);
      if (cmd === 'Z' || cmd === 'z') {
        out.push({ c: 'Z' });
        cur = start;
        lastC2 = lastQ = null;
        cmd = '';
        continue;
      }
    } else if (!cmd) throw bad('path must start with a command');
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? cur[0] : 0, oy = rel ? cur[1] : 0;
    switch (C) {
      case 'M': {
        const p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'M', p });
        cur = start = p;
        cmd = rel ? 'l' : 'L'; // following pairs are implicit linetos
        lastC2 = lastQ = null;
        break;
      }
      case 'L': { const p: Vec2 = [num() + ox, num() + oy]; out.push({ c: 'L', p }); cur = p; lastC2 = lastQ = null; break; }
      case 'H': { const p: Vec2 = [num() + ox, cur[1]]; out.push({ c: 'L', p }); cur = p; lastC2 = lastQ = null; break; }
      case 'V': { const p: Vec2 = [cur[0], num() + oy]; out.push({ c: 'L', p }); cur = p; lastC2 = lastQ = null; break; }
      case 'C': {
        const c1: Vec2 = [num() + ox, num() + oy], c2: Vec2 = [num() + ox, num() + oy], p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'C', c1, c2, p });
        cur = p; lastC2 = c2; lastQ = null;
        break;
      }
      case 'S': {
        const c1: Vec2 = lastC2 ? [2 * cur[0] - lastC2[0], 2 * cur[1] - lastC2[1]] : cur;
        const c2: Vec2 = [num() + ox, num() + oy], p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'C', c1, c2, p });
        cur = p; lastC2 = c2; lastQ = null;
        break;
      }
      case 'Q': {
        const c1: Vec2 = [num() + ox, num() + oy], p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'Q', c1, p });
        cur = p; lastQ = c1; lastC2 = null;
        break;
      }
      case 'T': {
        const c1: Vec2 = lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur;
        const p: Vec2 = [num() + ox, num() + oy];
        out.push({ c: 'Q', c1, p });
        cur = p; lastQ = c1; lastC2 = null;
        break;
      }
      case 'A': {
        const rx = num(), ry = num(), rot = num(), large = flag(), sweep = flag();
        const p: Vec2 = [num() + ox, num() + oy];
        out.push(...arcToCubics(cur, rx, ry, rot, large, sweep, p));
        cur = p; lastC2 = lastQ = null;
        break;
      }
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
