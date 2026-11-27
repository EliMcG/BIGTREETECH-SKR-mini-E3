/**
 * Bitmap -> vector tracing (for pasted logos / clipart / scanned drawings).
 *
 * 1. threshold the image to foreground / background
 * 2. follow the pixel-boundary "cracks" to get exact closed outlines
 * 3. take edge midpoints (turns pixel staircases into straight diagonals)
 * 4. simplify (Ramer-Douglas-Peucker) and optionally fit smooth curves
 * 5. group each outline with the holes inside it -> one path per shape
 *
 * Pure functions, no DOM: works in the browser and in Node tests.
 */
import { BBox, Vec2, bboxOfPoints, distToSegment, pointInPolygon, signedArea } from './geom';
import { PathCmd } from './pathdata';

export interface RGBAImage {
  width: number;
  height: number;
  /** RGBA bytes, row-major, top row first (like canvas ImageData) */
  data: Uint8ClampedArray | Uint8Array;
}

export interface TraceOptions {
  /** 0..255, pixels darker than this are "ink" (default 128) */
  threshold?: number;
  /** trace the light parts instead of the dark parts */
  invert?: boolean;
  /** ignore blobs smaller than this many pixels (default 8) */
  minArea?: number;
  /** simplification tolerance in pixels (default 1.0) */
  tolerance?: number;
  /** fit smooth curves (true) or keep straight segments (false). Default true */
  smooth?: boolean;
  /** turns sharper than this (degrees) stay sharp corners (default 55) */
  cornerAngle?: number;
}

/** Foreground mask: 1 = ink. Transparent pixels count as white paper. */
export function thresholdImage(img: RGBAImage, threshold = 128, invert = false): Uint8Array {
  const { width, height, data } = img;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = data[i * 4 + 3] / 255;
    const lum = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    const v = lum * a + 255 * (1 - a);
    const ink = v < threshold;
    out[i] = ink !== invert ? 1 : 0;
  }
  return out;
}

/**
 * Trace closed boundary loops of a binary mask. Returned loops are in PIXEL
 * coordinates (x right, y DOWN), vertices on pixel corners.
 */
export function traceMask(mask: Uint8Array, width: number, height: number): Vec2[][] {
  const W1 = width + 1;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : mask[y * width + x]);
  // outgoing edges per vertex: up to 2. Encode direction 0=+x,1=+y,2=-x,3=-y
  const out0 = new Int8Array(W1 * (height + 1)).fill(-1);
  const out1 = new Int8Array(W1 * (height + 1)).fill(-1);
  let edgeCount = 0;
  const add = (vx: number, vy: number, dir: number) => {
    const k = vy * W1 + vx;
    if (out0[k] < 0) out0[k] = dir;
    else out1[k] = dir;
    edgeCount++;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      // clockwise on screen around ink
      if (!at(x, y - 1)) add(x, y, 0); // top: (x,y)->(x+1,y)
      if (!at(x + 1, y)) add(x + 1, y, 1); // right: (x+1,y)->(x+1,y+1)
      if (!at(x, y + 1)) add(x + 1, y + 1, 2); // bottom: (x+1,y+1)->(x,y+1)
      if (!at(x - 1, y)) add(x, y + 1, 3); // left: (x,y+1)->(x,y)
    }
  }
  const DX = [1, 0, -1, 0];
  const DY = [0, 1, 0, -1];
  const loops: Vec2[][] = [];
  const take = (k: number, prevDir: number): number => {
    const a = out0[k];
    const b = out1[k];
    let d: number;
    if (b < 0) {
      d = a;
      out0[k] = -1;
    } else {
      // two choices (diagonal touch): prefer turning right (screen) -> keeps 4-connected blobs separate
      const right = (prevDir + 1) % 4;
      if (a === right) {
        d = a;
        out0[k] = b;
        out1[k] = -1;
      } else {
        d = b;
        out1[k] = -1;
      }
    }
    return d;
  };
  for (let vy = 0; vy <= height && edgeCount > 0; vy++) {
    for (let vx = 0; vx <= width; vx++) {
      const k0 = vy * W1 + vx;
      while (out0[k0] >= 0) {
        const loop: Vec2[] = [];
        let x = vx, y = vy;
        let dir = take(k0, 0);
        edgeCount--;
        loop.push([x, y]);
        for (let guard = 0; guard < 1e8; guard++) {
          x += DX[dir];
          y += DY[dir];
          if (x === vx && y === vy) {
            // closed — but a vertex may have a second loop through it; stop here
            break;
          }
          loop.push([x, y]);
          const k = y * W1 + x;
          if (out0[k] < 0) break; // should not happen
          dir = take(k, dir);
          edgeCount--;
        }
        if (loop.length >= 4) loops.push(loop);
      }
    }
  }
  return loops;
}

/** Midpoints of consecutive vertices of a closed loop. */
function midpoints(loop: Vec2[]): Vec2[] {
  const n = loop.length;
  const out: Vec2[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    out[i] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  return out;
}

/** RDP on a closed ring, returning the kept INDICES (sorted). */
function rdpClosedIndices(pts: Vec2[], tol: number): number[] {
  const n = pts.length;
  let far = 0, farD = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > farD) { farD = d; far = i; }
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[far] = 1;
  const stack: [number, number][] = [[0, far], [far, n]]; // index n == 0 (wrap)
  const P = (i: number) => pts[i % n];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = -1, idx = -1;
    const A = P(s), B = P(e);
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(P(i), A, B);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx % n] = 1; stack.push([s, idx], [idx, e]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Least-squares line through points: returns centroid and unit direction. */
function fitLine(pts: Vec2[]): { c: Vec2; d: Vec2 } {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) { const dx = p[0] - cx, dy = p[1] - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { c: [cx, cy], d: [Math.cos(ang), Math.sin(ang)] };
}

/**
 * Simplify a closed ring of edge midpoints, then refine each kept vertex:
 * every span between kept vertices gets a least-squares line through ALL its
 * original points; at real corners (lines meet at > ~25 deg) the vertex moves
 * to the intersection of the two fitted lines. This removes the half-pixel
 * bias of plain RDP and gives crisp, correctly placed corners.
 */
export function simplifyAndRefine(pts: Vec2[], tol: number): Vec2[] {
  const n = pts.length;
  if (n < 4) return pts.slice();
  const idx = rdpClosedIndices(pts, tol);
  const m = idx.length;
  if (m < 3) return idx.map((i) => pts[i]);
  const lines = idx.map((s, k) => {
    const e = k + 1 < m ? idx[k + 1] : idx[0] + n;
    const span: Vec2[] = [];
    for (let i = s; i <= e; i++) span.push(pts[i % n]);
    return { ...fitLine(span), len: e - s };
  });
  const sinLimit = Math.sin((25 * Math.PI) / 180);
  return idx.map((vi, k) => {
    const v = pts[vi];
    const L1 = lines[(k - 1 + m) % m], L2 = lines[k];
    if (L1.len < 5 || L2.len < 5) return v;
    const den = L1.d[0] * L2.d[1] - L1.d[1] * L2.d[0];
    if (Math.abs(den) < sinLimit) return v;
    const t = ((L2.c[0] - L1.c[0]) * L2.d[1] - (L2.c[1] - L1.c[1]) * L2.d[0]) / den;
    const p: Vec2 = [L1.c[0] + t * L1.d[0], L1.c[1] + t * L1.d[1]];
    return Math.hypot(p[0] - v[0], p[1] - v[1]) < 1.0 ? p : v;
  });
}

/** Build path commands for a closed polygon; optionally smooth it with corner-aware Catmull-Rom cubics. */
export function fitClosed(pts: Vec2[], smooth: boolean, cornerAngleDeg = 55): PathCmd[] {
  const n = pts.length;
  if (n < 3) return [];
  if (!smooth) return [{ c: 'M', p: pts[0] }, ...pts.slice(1).map((p): PathCmd => ({ c: 'L', p })), { c: 'Z' }];
  const cosLimit = Math.cos((cornerAngleDeg * Math.PI) / 180);
  const corner: boolean[] = [];
  const tan: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1];
    const bx = p2[0] - p1[0], by = p2[1] - p1[1];
    const la = Math.hypot(ax, ay) || 1, lb = Math.hypot(bx, by) || 1;
    const cosTurn = (ax * bx + ay * by) / (la * lb);
    corner.push(cosTurn < cosLimit);
    const tx = ax / la + bx / lb, ty = ay / la + by / lb;
    const lt = Math.hypot(tx, ty) || 1;
    tan.push([tx / lt, ty / lt]);
  }
  const cmds: PathCmd[] = [{ c: 'M', p: pts[0] }];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const j = (i + 1) % n;
    if (corner[i] && corner[j]) {
      cmds.push({ c: 'L', p: b });
      continue;
    }
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sx = (b[0] - a[0]) / (len || 1), sy = (b[1] - a[1]) / (len || 1);
    const ta = corner[i] ? [sx, sy] : tan[i];
    const tb = corner[j] ? [sx, sy] : tan[j];
    cmds.push({ c: 'C', c1: [a[0] + (ta[0] * len) / 3, a[1] + (ta[1] * len) / 3], c2: [b[0] - (tb[0] * len) / 3, b[1] - (tb[1] * len) / 3], p: b });
  }
  cmds.push({ c: 'Z' });
  return cmds;
}

export interface TracedShape {
  /** outline + holes in the output coordinate system */
  cmds: PathCmd[];
  /** polygons (after simplification) in output coordinates, outer first */
  rings: Vec2[][];
  /** area of the shape (outer minus holes), output units^2 */
  area: number;
}

export interface TracePlacement {
  /** where the lower-left corner of the image goes, inches */
  x: number;
  y: number;
  /** width the full image should have, inches (height follows aspect) */
  width: number;
}

/**
 * Full pipeline: image -> list of shapes (each = outline + its holes), in inches, Y up.
 */
export function traceImage(img: RGBAImage, opts: TraceOptions = {}, place: TracePlacement = { x: 0, y: 0, width: img.width }): TracedShape[] {
  const threshold = opts.threshold ?? 128;
  const minArea = opts.minArea ?? 8;
  const tol = opts.tolerance ?? 1.0;
  const smooth = opts.smooth ?? true;
  const mask = thresholdImage(img, threshold, !!opts.invert);
  const loops = traceMask(mask, img.width, img.height);
  const scale = place.width / img.width;
  const H = img.height;
  // to inches, Y up
  interface Ring { pts: Vec2[]; area: number; bbox: BBox; depth: number; parent: number }
  const rings: Ring[] = [];
  for (const loop of loops) {
    const a = Math.abs(signedArea(loop));
    if (a < minArea) continue;
    let pts = midpoints(loop);
    pts = simplifyAndRefine(pts, tol);
    if (pts.length < 3) continue;
    const inch = pts.map(([px, py]): Vec2 => [place.x + px * scale, place.y + (H - py) * scale]);
    rings.push({ pts: inch, area: Math.abs(signedArea(inch)), bbox: bboxOfPoints(inch), depth: 0, parent: -1 });
  }
  // nesting: parent = smallest ring that contains this ring
  const order = rings.map((_, i) => i).sort((a, b) => rings[b].area - rings[a].area);
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi];
    const r = rings[i];
    const probe = r.pts[0];
    for (let oj = oi - 1; oj >= 0; oj--) {
      const j = order[oj];
      const q = rings[j];
      if (q.area <= r.area) continue;
      if (r.bbox.minX < q.bbox.minX || r.bbox.maxX > q.bbox.maxX || r.bbox.minY < q.bbox.minY || r.bbox.maxY > q.bbox.maxY) continue;
      if (pointInPolygon(probe, q.pts)) {
        r.parent = j;
        r.depth = q.depth + 1;
        break;
      }
    }
  }
  const shapes: TracedShape[] = [];
  rings.forEach((r, i) => {
    if (r.depth % 2 !== 0) return;
    const holes = rings.filter((h) => h.parent === i && h.depth === r.depth + 1);
    // outer CCW, holes CW (Y up) — conventional orientation
    const outer = signedArea(r.pts) < 0 ? r.pts.slice().reverse() : r.pts;
    const hs = holes.map((h) => (signedArea(h.pts) > 0 ? h.pts.slice().reverse() : h.pts));
    const cmds: PathCmd[] = [...fitClosed(outer, smooth, opts.cornerAngle), ...hs.flatMap((h) => fitClosed(h, smooth, opts.cornerAngle))];
    shapes.push({ cmds, rings: [outer, ...hs], area: r.area - holes.reduce((s, h) => s + h.area, 0) });
  });
  return shapes;
}

/** Otsu's method: the threshold (0..255) that best separates dark ink from light paper. */
export function otsuThreshold(img: RGBAImage): number {
  const hist = new Float64Array(256);
  const { width, height, data } = img;
  for (let i = 0; i < width * height; i++) {
    const a = data[i * 4 + 3] / 255;
    const lum = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    hist[Math.max(0, Math.min(255, Math.round(lum * a + 255 * (1 - a))))]++;
  }
  const total = width * height;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, bestT = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; bestT = t; }
  }
  // pixels with lum < threshold are ink; Otsu's t is the last "dark" bin
  return bestT + 1;
}
