/**
 * V-carving.
 *
 * Ideal V-carve surface: every point p inside the shape is cut to depth
 * dist(p, outline) / tan(half-angle). We cut constant-depth "level" loops:
 * the loop at inset distance d runs at depth z(d) = (d - tipRadius) / tan.
 * A pass at inset d cuts every point that is closer to the outline than d
 * EXACTLY to its ideal depth (never deeper), wherever the pass passes by.
 * So a portion of the level-d loop only needs cutting where the next deeper
 * loop (d + step) does not come within `step` of it. What remains is the
 * centre-line ("spine") of each stroke plus the corners, like Vectric's V-carve.
 * The only approximation is a hair-thin ridge on the spine, at most 2*step/tan high.
 *
 * With a max depth, the area deeper than that is flat. It gets its outline loop
 * plus a clearing pocket, using the clearance tool if one is given, else the V-bit itself.
 */
import type { VCarveToolpath } from '../design';
import { Tool, maxCutDepth, vTan } from '../tools';
import type { Vec2 } from '../geom';
import { Region, clipLines, offset } from '../clip';
import { MoveBuilder, passDepths } from './moves';
import { pocketTree } from './pocket';

export const VCARVE_STEP = 0.005;

export interface VSegment {
  pts: Vec2[];
  closed: boolean;
  z: number; // negative
  /** index into plan.levels */
  level: number;
}

export interface VCarvePlan {
  segments: VSegment[];
  /** flat-bottom area (needs clearing), at depth flatZ */
  flat: Region;
  flatZ: number;
  maxDepthUsed: number;
  /** inset distance of each level */
  levels: number[];
  /** region shrunk by each level's inset = where the tool centre may travel at that level's depth */
  eroded: Region[];
  tipR: number;
  tan: number;
}

export function planVCarve(region: Region, tool: Tool, maxDepth?: number, step = VCARVE_STEP): VCarvePlan {
  const t = vTan(tool);
  const tipR = (tool.tipDiameter ?? 0) / 2;
  const bitLimit = maxCutDepth(tool);
  const zLimit = Math.min(bitLimit, maxDepth && maxDepth > 0 ? maxDepth : Infinity);
  const dCap = tipR + zLimit * t;
  const segments: VSegment[] = [];
  // levels d = step, 2*step, ... (a flat-tipped bit starts at its tip radius)
  const levels: number[] = [];
  for (let d = Math.max(step, tipR); d < dCap - 1e-9; d += step) levels.push(d);
  levels.push(dCap);
  let maxZ = 0;
  let cur = offset(region, -levels[0]);
  const eroded: Region[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (!cur.length) break;
    eroded.push(cur);
    const d = levels[i];
    const z = -(d - tipR) / t;
    const isCap = i === levels.length - 1;
    const next = isCap ? [] : offset(region, -levels[i + 1]);
    const loops = cur.map((r) => [...r, r[0]]);
    let keep: Vec2[][];
    if (isCap || !next.length) keep = loops;
    else {
      const gap = levels[i + 1] - d;
      // margin absorbs Clipper arc approximation noise (ARC_TOL); costs <= margin/tan of extra material
      const cover = offset(next, gap + 0.3 * step);
      keep = clipLines(loops, cover, 'outside');
    }
    for (const k of keep) {
      if (k.length < 2) continue;
      const first = k[0], last = k[k.length - 1];
      const closed = k.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6;
      segments.push({ pts: closed ? k.slice(0, -1) : k, closed, z, level: i });
      maxZ = Math.min(maxZ, z);
    }
    cur = next;
  }
  // anything left at the cap level is flat bottom
  const flat = levels.length && zLimit < Infinity ? offset(region, -dCap) : [];
  return { segments, flat, flatZ: -zLimit, maxDepthUsed: -maxZ, levels: levels.slice(0, eroded.length), eroded, tipR, tan: t };
}

/** Order segments greedily by nearest start/end to reduce travel; segments may be reversed. */
export function orderSegments(segs: VSegment[]): VSegment[] {
  const left = segs.slice();
  const out: VSegment[] = [];
  let p: Vec2 = [0, 0];
  while (left.length) {
    let bi = 0, bd = Infinity, rev = false;
    for (let i = 0; i < left.length; i++) {
      const s = left[i];
      const d0 = (s.pts[0][0] - p[0]) ** 2 + (s.pts[0][1] - p[1]) ** 2;
      if (d0 < bd) { bd = d0; bi = i; rev = false; }
      if (!s.closed) {
        const e = s.pts[s.pts.length - 1];
        const d1 = (e[0] - p[0]) ** 2 + (e[1] - p[1]) ** 2;
        if (d1 < bd) { bd = d1; bi = i; rev = true; }
      }
    }
    const s = left.splice(bi, 1)[0];
    const seg = rev ? { ...s, pts: s.pts.slice().reverse() } : s;
    out.push(seg);
    const end = seg.closed ? seg.pts[0] : seg.pts[seg.pts.length - 1];
    p = end;
  }
  return out;
}

/**
 * Can the tool move straight from a to b at depth z without cutting deeper than
 * the ideal V anywhere? True if the whole segment lies inside the region
 * shrunk by the cut radius at that depth.
 */
function safeLink(plan: VCarvePlan, a: Vec2, b: Vec2, z: number, cache: Map<number, Region>): boolean {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.5) return false;
  const need = plan.tipR + -z * plan.tan;
  const k = plan.levels.findIndex((d) => d >= need - 1e-9);
  if (k < 0) return false;
  let zone = cache.get(k);
  if (!zone) {
    zone = offset(plan.eroded[k], 1e-4); // include the loop itself
    cache.set(k, zone);
  }
  return clipLines([[a, b]], zone, 'outside').length === 0;
}

/** Emit V-bit moves for a plan. Deep segments are cut in several passes of at most passDepth. */
export function vcarveMoves(plan: VCarvePlan, b: MoveBuilder, passDepth: number): void {
  const cache = new Map<number, Region>();
  let down = false;
  for (const seg of orderSegments(plan.segments)) {
    const depths = passDepths(-seg.z, passDepth);
    const pts = seg.closed ? [...seg.pts, seg.pts[0]] : seg.pts;
    let fwd = true;
    for (let i = 0; i < depths.length; i++) {
      const seq = fwd || seg.closed ? pts : pts.slice().reverse();
      if (i === 0) {
        // stay down if the hop to this segment is safe, else lift and travel
        const zLink = Math.max(b.z, depths[0]);
        if (down && safeLink(plan, [b.x, b.y], seq[0], zLink, cache)) {
          if (b.z < zLink) b.cutTo(b.x, b.y, zLink);
          b.cutTo(seq[0][0], seq[0][1], zLink);
          if (depths[0] < zLink) b.cutTo(seq[0][0], seq[0][1], depths[0]);
        } else {
          b.retract();
          b.enter(seq[0], depths[0]);
        }
      } else b.cutTo(seq[0][0], seq[0][1], depths[i]);
      for (let j = 1; j < seq.length; j++) b.cutTo(seq[j][0], seq[j][1], depths[i]);
      if (!seg.closed) fwd = !fwd;
    }
    down = true;
  }
  b.retract();
}

/** Clear a flat area at depth z with a tool (offset loops). centreInset = how far the tool centre must stay inside `area`. */
export function clearFlatMoves(area: Region, z: number, centreInset: number, stepover: number, b: MoveBuilder, stepdown: number): void {
  const tree = pocketTree(area, centreInset, stepover);
  const flatten = (ns: ReturnType<typeof pocketTree>, out: Vec2[][] = []): Vec2[][] => {
    for (const n of ns) {
      flatten(n.children, out);
      out.push(n.poly.outer, ...n.poly.holes);
    }
    return out;
  };
  const rings = flatten(tree);
  for (const zz of passDepths(-z, stepdown)) {
    for (const ring of rings) {
      b.retract();
      b.travelTo(ring[0][0], ring[0][1]);
      b.plungeTo(zz);
      for (let i = 1; i < ring.length; i++) b.cutTo(ring[i][0], ring[i][1], zz);
      b.cutTo(ring[0][0], ring[0][1], zz);
    }
  }
  b.retract();
}

export function vcarveDefaults(tp: VCarveToolpath, tool: Tool): { passDepth: number } {
  return { passDepth: tp.passDepth || tool.stepdown };
}
