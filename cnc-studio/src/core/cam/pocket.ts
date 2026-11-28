/**
 * Pocket toolpath: clear everything inside the shapes with contour-parallel
 * (offset) loops, working from the centre out so each pass finishes on the wall.
 */
import type { PocketToolpath } from '../design';
import type { Tool } from '../tools';
import type { Vec2 } from '../geom';
import { PolyWithHoles, Region, offset, pointInRegion, segmentInRegion, toPolys } from '../clip';
import { MoveBuilder, passDepths } from './moves';
import { cutClosedLoop } from './profile';

interface Node {
  poly: PolyWithHoles;
  level: number;
  children: Node[];
}

/** Offset levels as a containment tree: each polygon's parent is the polygon one level out that contains it. */
export function pocketTree(region: Region, firstOffset: number, step: number, maxLevels = 5000): Node[] {
  const roots: Node[] = [];
  let prev: Node[] = [];
  for (let level = 0; level < maxLevels; level++) {
    const off = offset(region, -(firstOffset + level * step));
    if (!off.length) break;
    const nodes = toPolys(off).map((poly) => ({ poly, level, children: [] as Node[] }));
    for (const n of nodes) {
      const parent = prev.find((p) => pointInRegion(n.poly.outer[0], [p.poly.outer, ...p.poly.holes]));
      if (parent) parent.children.push(n);
      else roots.push(n);
    }
    prev = nodes;
  }
  return roots;
}

/** Post-order: children (inner loops) before the parent (outer loop). */
function postOrder(nodes: Node[], out: Node[] = []): Node[] {
  for (const n of nodes) {
    postOrder(n.children, out);
    out.push(n);
  }
  return out;
}

/** Rotate a closed ring so it starts at the vertex nearest to p. */
function startNearest(ring: Vec2[], p: Vec2 | null): Vec2[] {
  if (!p || Number.isNaN(p[0])) return ring;
  let best = 0, bd = Infinity;
  ring.forEach((q, i) => {
    const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return [...ring.slice(best), ...ring.slice(0, best)];
}

export interface ClearOptions {
  climb?: boolean;
  rampAngle?: number;
  /** depth of the material surface before the first level (default 0 = stock top) */
  startZ?: number;
}

/**
 * Clear a region with offset loops at each depth in `depths`.
 * firstOffset = how far the tool centre stays inside the region (tool radius + allowance,
 * or 0 if the region is already the allowed tool-centre area).
 */
export function clearLevels(region: Region, firstOffset: number, stepover: number, depths: number[], b: MoveBuilder, o: ClearOptions = {}): boolean {
  const tree = pocketTree(region, firstOffset, stepover);
  if (!tree.length) return false;
  const centreZone = offset(region, -firstOffset + 1e-4);
  const order = postOrder(tree);
  for (let di = 0; di < depths.length; di++) {
    const z = depths[di];
    const zAbove = di === 0 ? o.startZ ?? 0 : depths[di - 1];
    let first = true;
    for (const n of order) {
      for (const ring0 of [n.poly.outer, ...n.poly.holes]) {
        let ring = o.climb ? ring0.slice().reverse() : ring0;
        ring = startNearest(ring, first ? null : [b.x, b.y]);
        const here: Vec2 = [b.x, b.y];
        const linkOk = !first && b.z <= z + 1e-9 && segmentInRegion(here, ring[0], centreZone);
        if (!linkOk) {
          b.retract();
          b.travelTo(ring[0][0], ring[0][1]);
          if (o.rampAngle && o.rampAngle > 0) {
            b.plungeTo(zAbove);
            cutClosedLoop(b, ring, { depths: [z], rampAngle: o.rampAngle, startZ: zAbove });
            first = false;
            continue;
          }
          b.plungeTo(z);
        } else {
          b.cutTo(ring[0][0], ring[0][1], z);
        }
        for (let i = 1; i < ring.length; i++) b.cutTo(ring[i][0], ring[i][1], z);
        b.cutTo(ring[0][0], ring[0][1], z);
        first = false;
      }
    }
  }
  b.retract();
  return true;
}

export function pocketMoves(tp: PocketToolpath, tool: Tool, region: Region, b: MoveBuilder): { warnings: string[] } {
  const warnings: string[] = [];
  const r = tool.diameter / 2;
  const stepover = Math.min(0.9, Math.max(0.05, tp.stepover ?? tool.stepover)) * tool.diameter;
  const ok = clearLevels(region, r + (tp.allowance ?? 0), stepover, passDepths(tp.depth, tp.stepdown || tool.stepdown), b, {
    climb: (tp.direction ?? 'conventional') === 'climb',
    rampAngle: tp.ramp?.enabled ? tp.ramp.angle : 0,
  });
  if (!ok && region.length) warnings.push(`The ${tool.name} (Ø${tool.diameter}") is too big to fit inside these shapes, so nothing was pocketed.`);
  return { warnings };
}
