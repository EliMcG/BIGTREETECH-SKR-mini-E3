/**
 * Polygon boolean operations and offsetting (wraps Clipper 6).
 * A Region is a list of closed rings in inches: outer rings counter-clockwise,
 * holes clockwise (Y up). Internally coordinates are scaled to integers with
 * 0.00001" resolution.
 */
import ClipperLib from 'clipper-lib';
import type { Contour, Vec2 } from './geom';
import { signedArea } from './geom';

export type Ring = Vec2[];
export type Region = Ring[];

export interface PolyWithHoles {
  outer: Ring;
  holes: Ring[];
}

const SCALE = 1e5;
/** max deviation when approximating round offset corners, inches */
export const ARC_TOL = 0.0002;

type IPath = { X: number; Y: number }[];

function toPath(r: Ring): IPath {
  return r.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
}
function fromPath(p: IPath): Ring {
  return p.map((q) => [q.X / SCALE, q.Y / SCALE]);
}
function toPaths(rs: Ring[]): IPath[] {
  return rs.filter((r) => r.length >= 2).map(toPath);
}
function fromPaths(ps: IPath[]): Region {
  return ps.filter((p) => p.length >= 3).map(fromPath);
}

export type FillRule = 'evenodd' | 'nonzero';
const fillType = (f: FillRule) => (f === 'evenodd' ? ClipperLib.PolyFillType.pftEvenOdd : ClipperLib.PolyFillType.pftNonZero);

/** Clean up arbitrary rings into a proper region (resolves overlaps / self-intersections). */
export function normalize(rings: Ring[], fill: FillRule = 'nonzero'): Region {
  return boolean('union', rings, [], fill);
}

export function boolean(op: 'union' | 'difference' | 'intersection' | 'xor', subject: Ring[], clip: Ring[], fill: FillRule = 'nonzero'): Region {
  const c = new ClipperLib.Clipper();
  c.AddPaths(toPaths(subject), ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(toPaths(clip), ClipperLib.PolyType.ptClip, true);
  const sol: IPath[] = [];
  const ct = { union: ClipperLib.ClipType.ctUnion, difference: ClipperLib.ClipType.ctDifference, intersection: ClipperLib.ClipType.ctIntersection, xor: ClipperLib.ClipType.ctXor }[op];
  c.Execute(ct, sol, fillType(fill), fillType(fill));
  return fromPaths(sol);
}

export const union = (a: Region, b: Region = []) => boolean('union', a, b);
export const difference = (a: Region, b: Region) => boolean('difference', a, b);
export const intersection = (a: Region, b: Region) => boolean('intersection', a, b);

/**
 * Offset a region: delta > 0 grows it, delta < 0 shrinks it (round corners).
 * The input must be a normalized region (use normalize() first).
 */
export function offset(region: Region, delta: number): Region {
  if (!region.length) return [];
  if (Math.abs(delta) < 1e-9) return region.map((r) => r.slice());
  const co = new ClipperLib.ClipperOffset(2, ARC_TOL * SCALE);
  co.AddPaths(toPaths(region), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const sol: IPath[] = [];
  co.Execute(sol, delta * SCALE);
  return fromPaths(sol);
}

/** Thicken open polylines into a region (used for "keep-out" zones etc.). */
export function offsetOpen(lines: Vec2[][], delta: number): Region {
  const co = new ClipperLib.ClipperOffset(2, ARC_TOL * SCALE);
  co.AddPaths(toPaths(lines), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etOpenRound);
  const sol: IPath[] = [];
  co.Execute(sol, delta * SCALE);
  return fromPaths(sol);
}

/** Split a region into polygons with their holes. */
export function toPolys(region: Region): PolyWithHoles[] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(toPaths(region), ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const out: PolyWithHoles[] = [];
  const visit = (node: any) => {
    for (const ch of node.Childs()) {
      if (!ch.IsHole()) {
        const poly: PolyWithHoles = { outer: fromPath(ch.Contour()), holes: [] };
        for (const h of ch.Childs()) {
          poly.holes.push(fromPath(h.Contour()));
          visit(h); // islands inside holes
        }
        out.push(poly);
      }
    }
  };
  visit(tree);
  return out;
}

/** Clip open polylines against a region. keep='outside' returns the parts outside it. */
export function clipLines(lines: Vec2[][], region: Region, keep: 'inside' | 'outside'): Vec2[][] {
  if (!region.length) return keep === 'outside' ? lines.map((l) => l.slice()) : [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(toPaths(lines), ClipperLib.PolyType.ptSubject, false);
  c.AddPaths(toPaths(region), ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(keep === 'inside' ? ClipperLib.ClipType.ctIntersection : ClipperLib.ClipType.ctDifference, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return (ClipperLib.Clipper.OpenPathsFromPolyTree(tree) as IPath[]).filter((p) => p.length >= 2).map(fromPath);
}

export function regionArea(region: Region): number {
  return region.reduce((s, r) => s + signedArea(r), 0);
}

/** Closed contours -> rings */
export function contoursToRings(cs: Contour[]): Ring[] {
  return cs.filter((c) => c.closed && c.points.length >= 3).map((c) => c.points);
}

/** Even-odd point test against a region. */
export function pointInRegion(p: Vec2, region: Region): boolean {
  let inside = false;
  for (const r of region) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i];
      const [xj, yj] = r[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Does the straight segment a-b stay inside the region? (sampled every `step` inches) */
export function segmentInRegion(a: Vec2, b: Vec2, region: Region, step = 0.005): boolean {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(L / step));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (!pointInRegion([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], region)) return false;
  }
  return true;
}
