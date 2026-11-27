/**
 * Turn design vectors into exact geometry (path commands / polylines) and
 * apply edits (move, resize) to vector parameters.
 */
import type { BorderVector, Design, EllipseVector, PathVector, PolygonVector, RectVector, Vector } from './design';
import type { FontProvider } from './fonts';
import { BBox, Contour, Vec2, bboxCenter, bboxHeight, bboxOfContours, bboxValid, bboxWidth, matMul, matRotateAbout, matScale, matTranslate } from './geom';
import { PathCmd, flattenPath, parsePathData, serializePathData, transformPath } from './pathdata';
import { layoutText } from './text';

/** Default flattening tolerance, inches (0.0005" = 1/2 thou) */
export const DEFAULT_TOL = 0.0005;

// ---------- arc helpers ----------

/** Cubic bezier approximation of an elliptical arc, angles in radians (CCW), split into <=45deg pieces. */
export function arcCubics(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): PathCmd[] {
  const out: PathCmd[] = [];
  const total = a1 - a0;
  const n = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI / 4) - 1e-9));
  const da = total / n;
  const k = (4 / 3) * Math.tan(da / 4);
  for (let i = 0; i < n; i++) {
    const t0 = a0 + i * da;
    const t1 = t0 + da;
    const c0 = Math.cos(t0), s0 = Math.sin(t0), c1 = Math.cos(t1), s1 = Math.sin(t1);
    out.push({
      c: 'C',
      c1: [cx + rx * (c0 - k * s0), cy + ry * (s0 + k * c0)],
      c2: [cx + rx * (c1 + k * s1), cy + ry * (s1 - k * c1)],
      p: [cx + rx * c1, cy + ry * s1],
    });
  }
  return out;
}

function rectPath(x: number, y: number, w: number, h: number, r = 0): PathCmd[] {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (r <= 1e-9) {
    return [{ c: 'M', p: [x, y] }, { c: 'L', p: [x + w, y] }, { c: 'L', p: [x + w, y + h] }, { c: 'L', p: [x, y + h] }, { c: 'Z' }];
  }
  const P = Math.PI;
  return [
    { c: 'M', p: [x + r, y] },
    { c: 'L', p: [x + w - r, y] },
    ...arcCubics(x + w - r, y + r, r, r, -P / 2, 0),
    { c: 'L', p: [x + w, y + h - r] },
    ...arcCubics(x + w - r, y + h - r, r, r, 0, P / 2),
    { c: 'L', p: [x + r, y + h] },
    ...arcCubics(x + r, y + h - r, r, r, P / 2, P),
    { c: 'L', p: [x, y + r] },
    ...arcCubics(x + r, y + r, r, r, P, (3 * P) / 2),
    { c: 'Z' },
  ];
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): PathCmd[] {
  return [{ c: 'M', p: [cx + rx, cy] }, ...arcCubics(cx, cy, rx, ry, 0, 2 * Math.PI), { c: 'Z' }];
}

function polygonPath(v: PolygonVector): PathCmd[] {
  const pts: Vec2[] = [];
  const n = v.sides;
  const star = v.starInner && v.starInner > 0 && v.starInner < 1;
  const count = star ? n * 2 : n;
  for (let i = 0; i < count; i++) {
    const a = Math.PI / 2 + (i * 2 * Math.PI) / count; // first corner points straight up
    const r = star && i % 2 === 1 ? v.r * v.starInner! : v.r;
    pts.push([v.cx + r * Math.cos(a), v.cy + r * Math.sin(a)]);
  }
  return [{ c: 'M', p: pts[0] }, ...pts.slice(1).map((p): PathCmd => ({ c: 'L', p })), { c: 'Z' }];
}

/** One border outline. Corner features are CCW from lower-left. */
function borderOutline(x: number, y: number, w: number, h: number, style: BorderVector['style'], c: number): PathCmd[] {
  c = Math.max(0, Math.min(c, w / 2, h / 2));
  if (c <= 1e-9 || style === 'plain') return rectPath(x, y, w, h, 0);
  if (style === 'rounded') return rectPath(x, y, w, h, c);
  const X1 = x + w, Y1 = y + h;
  if (style === 'chamfered') {
    const pts: Vec2[] = [[x + c, y], [X1 - c, y], [X1, y + c], [X1, Y1 - c], [X1 - c, Y1], [x + c, Y1], [x, Y1 - c], [x, y + c]];
    return [{ c: 'M', p: pts[0] }, ...pts.slice(1).map((p): PathCmd => ({ c: 'L', p })), { c: 'Z' }];
  }
  if (style === 'notched') {
    // square step cut into each corner
    const pts: Vec2[] = [
      [x + c, y], [X1 - c, y], [X1 - c, y + c], [X1, y + c],
      [X1, Y1 - c], [X1 - c, Y1 - c], [X1 - c, Y1], [x + c, Y1],
      [x + c, Y1 - c], [x, Y1 - c], [x, y + c], [x + c, y + c],
    ];
    return [{ c: 'M', p: pts[0] }, ...pts.slice(1).map((p): PathCmd => ({ c: 'L', p })), { c: 'Z' }];
  }
  return scallopedOutline(x, y, w, h, c, 0);
}

/**
 * Scalloped outline: concave quarter circles of radius c centred on the corners of
 * box (x,y,w,h). With inset d > 0 this returns the exact parallel line d inside:
 * straight edges move in by d, arcs keep their centres and grow to radius c + d.
 */
export function scallopedOutline(x: number, y: number, w: number, h: number, c: number, d: number): PathCmd[] {
  const R = c + d;
  const s = Math.sqrt(Math.max(0, R * R - d * d)); // where each arc meets the inset edge
  const X1 = x + w, Y1 = y + h;
  const a = Math.atan2(d, s); // small angle offset caused by the inset
  const P = Math.PI;
  return [
    { c: 'M', p: [x + s, y + d] },
    { c: 'L', p: [X1 - s, y + d] },
    ...arcCubics(X1, y, R, R, P - a, P / 2 + a),
    { c: 'L', p: [X1 - d, Y1 - s] },
    ...arcCubics(X1, Y1, R, R, (3 * P) / 2 - a, P + a),
    { c: 'L', p: [x + s, Y1 - d] },
    ...arcCubics(x, Y1, R, R, -a, -P / 2 + a),
    { c: 'L', p: [x + d, y + s] },
    ...arcCubics(x, y, R, R, P / 2 - a, a),
    { c: 'Z' },
  ];
}

/** Corner size of the inner line of a double border, so the inner line is a true parallel offset. */
export function innerBorderCorner(style: BorderVector['style'], c: number, d: number): number {
  switch (style) {
    case 'rounded':
      return Math.max(0, c - d);
    case 'scalloped':
      return c + d;
    case 'chamfered':
      return Math.max(0, c - d * (2 - Math.SQRT2));
    default:
      return c;
  }
}

function borderPath(v: BorderVector): PathCmd[] {
  const out = borderOutline(v.x, v.y, v.width, v.height, v.style, v.corner);
  const d = v.double ?? 0;
  if (d > 0 && v.style === 'scalloped' && v.corner > 0) {
    const c = Math.max(0, Math.min(v.corner, v.width / 2, v.height / 2));
    out.push(...scallopedOutline(v.x, v.y, v.width, v.height, c, d));
  } else if (d > 0 && v.width - 2 * d > 0 && v.height - 2 * d > 0) {
    out.push(...borderOutline(v.x + d, v.y + d, v.width - 2 * d, v.height - 2 * d, v.style, innerBorderCorner(v.style, v.corner, d)));
  }
  return out;
}

/** Path of a vector WITHOUT its rotation. Returns null if a needed font isn't loaded. */
export function vectorLocalPath(v: Vector, fonts?: FontProvider): PathCmd[] | null {
  switch (v.type) {
    case 'rect':
      return rectPath(v.x, v.y, v.width, v.height, v.cornerRadius ?? 0);
    case 'ellipse':
      return ellipsePath(v.cx, v.cy, v.rx, v.ry);
    case 'polygon':
      return polygonPath(v);
    case 'polyline': {
      const cmds: PathCmd[] = v.points.map((p, i): PathCmd => ({ c: i === 0 ? 'M' : 'L', p: [p[0], p[1]] }));
      if (v.closed) cmds.push({ c: 'Z' });
      return cmds;
    }
    case 'path':
      return parsePathData(v.d);
    case 'text': {
      const font = fonts?.get(v.font, v.style);
      if (!font) return null;
      return layoutText(v, font).cmds;
    }
    case 'border':
      return borderPath(v);
  }
}

export function localBBox(v: Vector, fonts?: FontProvider): BBox | null {
  const p = vectorLocalPath(v, fonts);
  if (!p) return null;
  const b = bboxOfContours(flattenPath(p, 0.002));
  return bboxValid(b) ? b : null;
}

/** Path of a vector in design coordinates (rotation applied). */
export function vectorPath(v: Vector, fonts?: FontProvider): PathCmd[] | null {
  const p = vectorLocalPath(v, fonts);
  if (!p) return null;
  if (!v.rotation) return p;
  const b = bboxOfContours(flattenPath(p, 0.002));
  if (!bboxValid(b)) return p;
  const [cx, cy] = bboxCenter(b);
  return transformPath(p, matRotateAbout(v.rotation, cx, cy));
}

export function vectorContours(v: Vector, fonts?: FontProvider, tol = DEFAULT_TOL): Contour[] | null {
  const p = vectorPath(v, fonts);
  return p ? flattenPath(p, tol) : null;
}

export function vectorBBox(v: Vector, fonts?: FontProvider): BBox | null {
  const c = vectorContours(v, fonts, 0.001);
  if (!c) return null;
  const b = bboxOfContours(c);
  return bboxValid(b) ? b : null;
}

export function designBBox(d: Design, fonts?: FontProvider): BBox | null {
  let out: BBox | null = null;
  for (const v of d.vectors) {
    if (v.hidden) continue;
    const b = vectorBBox(v, fonts);
    if (!b) continue;
    out = out ? { minX: Math.min(out.minX, b.minX), minY: Math.min(out.minY, b.minY), maxX: Math.max(out.maxX, b.maxX), maxY: Math.max(out.maxY, b.maxY) } : b;
  }
  return out;
}

// ---------- edits (all return NEW objects) ----------

export function translateVector<T extends Vector>(v: T, dx: number, dy: number): T {
  switch (v.type) {
    case 'rect':
    case 'border':
    case 'text':
      return { ...v, x: v.x + dx, y: v.y + dy };
    case 'ellipse':
    case 'polygon':
      return { ...v, cx: v.cx + dx, cy: v.cy + dy };
    case 'polyline':
      return { ...v, points: v.points.map(([x, y]) => [x + dx, y + dy]) };
    case 'path':
      return { ...v, d: serializePathData(transformPath(parsePathData(v.d), matTranslate(dx, dy))) };
  }
  return v;
}

/**
 * Resize a vector in its own (un-rotated) frame to newW x newH, keeping the
 * centre of its un-rotated bounding box fixed. Text always scales uniformly
 * (uses the height ratio). A regular polygon scaled non-uniformly becomes a path.
 */
export function resizeVector(v: Vector, newW: number, newH: number, fonts?: FontProvider): Vector {
  const b = localBBox(v, fonts);
  if (!b) return v;
  const w = bboxWidth(b), h = bboxHeight(b);
  const [cx, cy] = bboxCenter(b);
  const sx = w > 1e-12 ? newW / w : 1;
  const sy = h > 1e-12 ? newH / h : 1;
  if (!(sx > 0) || !(sy > 0)) return v;
  const about = matMul(matTranslate(cx, cy), matMul(matScale(sx, sy), matTranslate(-cx, -cy)));
  switch (v.type) {
    case 'rect': {
      const r: RectVector = { ...v, width: v.width * sx, height: v.height * sy, x: cx + (v.x - cx) * sx, y: cy + (v.y - cy) * sy };
      return r;
    }
    case 'border': {
      const r: BorderVector = { ...v, width: v.width * sx, height: v.height * sy, x: cx + (v.x - cx) * sx, y: cy + (v.y - cy) * sy };
      return r;
    }
    case 'ellipse': {
      const e: EllipseVector = { ...v, rx: v.rx * sx, ry: v.ry * sy, cx: cx + (v.cx - cx) * sx, cy: cy + (v.cy - cy) * sy };
      return e;
    }
    case 'polygon': {
      if (Math.abs(sx - sy) < 1e-9) return { ...v, r: v.r * sx, cx: cx + (v.cx - cx) * sx, cy: cy + (v.cy - cy) * sy };
      const local = vectorLocalPath(v)!;
      const p: PathVector = { id: v.id, name: v.name, rotation: v.rotation, hidden: v.hidden, locked: v.locked, type: 'path', d: serializePathData(transformPath(local, about)) };
      return p;
    }
    case 'polyline':
      return { ...v, points: v.points.map(([x, y]) => [cx + (x - cx) * sx, cy + (y - cy) * sy]) };
    case 'path':
      return { ...v, d: serializePathData(transformPath(parsePathData(v.d), about)) };
    case 'text': {
      const s = sy;
      return { ...v, size: v.size * s, letterSpacing: v.letterSpacing ? v.letterSpacing * s : v.letterSpacing, x: cx + (v.x - cx) * s, y: cy + (v.y - cy) * s };
    }
  }
}

/** Convert any vector to a plain path (rotation baked in). Returns null if its font is missing. */
export function convertToPath(v: Vector, fonts?: FontProvider): PathVector | null {
  const p = vectorPath(v, fonts);
  if (!p) return null;
  return { id: v.id, name: v.name ?? (v.type === 'text' ? v.text : undefined), hidden: v.hidden, locked: v.locked, type: 'path', d: serializePathData(p) };
}

/** Is every subpath of this vector closed (needed for pockets, profiles, 3D)? */
export function isClosedVector(v: Vector, fonts?: FontProvider): boolean {
  const c = vectorContours(v, fonts, 0.002);
  return !!c && c.length > 0 && c.every((k) => k.closed);
}
