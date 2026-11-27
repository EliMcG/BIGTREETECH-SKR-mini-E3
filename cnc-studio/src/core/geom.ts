/**
 * Basic 2D geometry. Coordinates are inches, Y axis points UP
 * (math / machine convention, NOT screen convention).
 */

export type Vec2 = [number, number];

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A flattened contour (polyline). Closed contours do NOT repeat the first point. */
export interface Contour {
  points: Vec2[];
  closed: boolean;
}

export const EMPTY_BBOX: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

export function bboxOfPoints(points: Iterable<Vec2>, into: BBox = { ...EMPTY_BBOX }): BBox {
  for (const [x, y] of points) {
    if (x < into.minX) into.minX = x;
    if (y < into.minY) into.minY = y;
    if (x > into.maxX) into.maxX = x;
    if (y > into.maxY) into.maxY = y;
  }
  return into;
}

export function bboxOfContours(contours: Contour[]): BBox {
  const b = { ...EMPTY_BBOX };
  for (const c of contours) bboxOfPoints(c.points, b);
  return b;
}

export function bboxUnion(a: BBox, b: BBox): BBox {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function bboxValid(b: BBox): boolean {
  return Number.isFinite(b.minX) && Number.isFinite(b.maxX) && b.maxX >= b.minX && b.maxY >= b.minY;
}

export function bboxWidth(b: BBox): number {
  return b.maxX - b.minX;
}
export function bboxHeight(b: BBox): number {
  return b.maxY - b.minY;
}
export function bboxCenter(b: BBox): Vec2 {
  return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
}

/** Signed area (shoelace). Positive = counter-clockwise (Y up). */
export function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

export function polylineLength(pts: Vec2[], closed: boolean): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  if (closed && pts.length > 1) L += dist(pts[pts.length - 1], pts[0]);
  return L;
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Distance from point p to segment ab. */
export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function distToContour(p: Vec2, c: Contour): number {
  const pts = c.points;
  if (pts.length === 1) return dist(p, pts[0]);
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, distToSegment(p, pts[i - 1], pts[i]));
  if (c.closed && pts.length > 2) d = Math.min(d, distToSegment(p, pts[pts.length - 1], pts[0]));
  return d;
}

/** Even-odd point in polygon test. */
export function pointInPolygon(p: Vec2, pts: Vec2[]): boolean {
  let inside = false;
  const [x, y] = p;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Even-odd fill test over several closed contours (handles holes like the middle of "O"). */
export function pointInContours(p: Vec2, contours: Contour[]): boolean {
  let inside = false;
  for (const c of contours) if (c.closed && pointInPolygon(p, c.points)) inside = !inside;
  return inside;
}

// ---------- affine transforms ----------
/** 2D affine matrix [a, b, c, d, e, f]:  x' = a*x + c*y + e ; y' = b*x + d*y + f */
export type Mat = [number, number, number, number, number, number];
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export function matMul(m: Mat, n: Mat): Mat {
  // returns m * n (apply n first, then m)
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
export function matTranslate(tx: number, ty: number): Mat {
  return [1, 0, 0, 1, tx, ty];
}
export function matScale(sx: number, sy: number = sx): Mat {
  return [sx, 0, 0, sy, 0, 0];
}
/** Counter-clockwise rotation in degrees. */
export function matRotate(deg: number): Mat {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}
/** Rotate about a point. */
export function matRotateAbout(deg: number, cx: number, cy: number): Mat {
  return matMul(matTranslate(cx, cy), matMul(matRotate(deg), matTranslate(-cx, -cy)));
}
export function applyMat(m: Mat, p: Vec2): Vec2 {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

// ---------- curve flattening ----------
/** Number of segments so that chord error <= tol for a cubic bezier (conservative bound). */
function cubicSegments(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, tol: number): number {
  // second-difference bound: max |B''| <= 6 * max(|p0-2p1+p2|, |p1-2p2+p3|)
  const ddx = Math.max(Math.abs(p0[0] - 2 * p1[0] + p2[0]), Math.abs(p1[0] - 2 * p2[0] + p3[0]));
  const ddy = Math.max(Math.abs(p0[1] - 2 * p1[1] + p2[1]), Math.abs(p1[1] - 2 * p2[1] + p3[1]));
  const dd = Math.hypot(ddx, ddy);
  // error of piecewise-linear with n segments <= (1/8) * (6*dd) / n^2
  const n = Math.ceil(Math.sqrt((0.75 * dd) / tol));
  return Math.max(1, Math.min(n, 1000));
}

export function flattenCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, tol: number, out: Vec2[]): void {
  const n = cubicSegments(p0, p1, p2, p3, tol);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const d = t * t * t;
    out.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
}

export function flattenQuad(p0: Vec2, p1: Vec2, p2: Vec2, tol: number, out: Vec2[]): void {
  // elevate to cubic
  const c1: Vec2 = [p0[0] + (2 / 3) * (p1[0] - p0[0]), p0[1] + (2 / 3) * (p1[1] - p0[1])];
  const c2: Vec2 = [p2[0] + (2 / 3) * (p1[0] - p2[0]), p2[1] + (2 / 3) * (p1[1] - p2[1])];
  flattenCubic(p0, c1, c2, p2, tol, out);
}

/** Ramer–Douglas–Peucker simplification of an open polyline. */
export function simplifyRDP(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = -1;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(pts[i], pts[s], pts[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** RDP for a closed ring: split at the two farthest-apart points so the seam doesn't bias the result. */
export function simplifyClosed(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 4) return pts.slice();
  let far = 0;
  let farD = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[0], pts[i]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = simplifyRDP(pts.slice(0, far + 1), tol);
  const b = simplifyRDP([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
