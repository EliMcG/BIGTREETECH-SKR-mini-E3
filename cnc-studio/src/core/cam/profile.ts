/**
 * Profile toolpath: follow the outline outside / inside / on the line,
 * in several depth passes, with optional holding tabs and ramped entry.
 */
import type { ProfileToolpath } from '../design';
import type { Tool } from '../tools';
import type { Vec2 } from '../geom';
import { signedArea } from '../geom';
import { Region, offset, pointInRegion } from '../clip';
import { MoveBuilder, passDepths } from './moves';

/** Arc-length walker around a closed loop. */
export class LoopWalker {
  readonly cum: number[];
  readonly P: number;
  constructor(public pts: Vec2[]) {
    const cum = [0];
    for (let i = 1; i <= pts.length; i++) {
      const a = pts[i - 1], b = pts[i % pts.length];
      cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    this.cum = cum;
    this.P = cum[pts.length];
  }
  pointAt(s: number): Vec2 {
    const P = this.P;
    let u = ((s % P) + P) % P;
    let lo = 0, hi = this.pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cum[mid] <= u) lo = mid;
      else hi = mid - 1;
    }
    const a = this.pts[lo], b = this.pts[(lo + 1) % this.pts.length];
    const L = this.cum[lo + 1] - this.cum[lo];
    const t = L > 0 ? (u - this.cum[lo]) / L : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  /**
   * Walk from s0 to s1 (s1 > s0, may wrap several laps) calling emit at every vertex
   * and breakpoint. zAt(s, side) gives the depth just before (side=-1) / after (+1) s.
   */
  walk(s0: number, s1: number, breaks: number[], zAt: (s: number, side: -1 | 1) => number, emit: (x: number, y: number, z: number) => void): void {
    const ev: number[] = [];
    const P = this.P;
    const k0 = Math.floor(s0 / P), k1 = Math.floor(s1 / P);
    for (let k = k0; k <= k1; k++) {
      for (let i = 0; i < this.pts.length; i++) {
        const s = k * P + this.cum[i];
        if (s > s0 + 1e-9 && s < s1 - 1e-9) ev.push(s);
      }
      for (const b of breaks) {
        const s = k * P + b;
        if (s > s0 + 1e-9 && s < s1 - 1e-9) ev.push(s);
      }
    }
    ev.push(s1);
    ev.sort((a, b) => a - b);
    for (const s of ev) {
      const [x, y] = this.pointAt(s);
      const zb = zAt(s, -1), za = zAt(s, 1);
      emit(x, y, zb);
      if (Math.abs(za - zb) > 1e-9) emit(x, y, za);
    }
  }
}

export interface LoopCutOptions {
  depths: number[]; // negative Z per pass
  tabs?: { count: number; width: number; height: number; finalZ: number; toolDiameter: number };
  rampAngle?: number; // degrees, 0/undefined = plunge
  /** depth the tool is already at when it starts (default 0 = stock top) */
  startZ?: number;
}

/** Tab intervals [start, end] in arc length, evenly spaced. */
export function tabIntervals(P: number, count: number, width: number, toolDia: number): [number, number][] {
  const len = width + toolDia;
  let n = count;
  while (n > 0 && P < n * len * 2) n--; // tabs must take up at most half the loop
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const c = ((i + 0.5) * P) / n;
    out.push([c - len / 2, c + len / 2]);
  }
  return out;
}

/** Cut one closed loop with all its passes. Leaves the tool down at the end. */
export function cutClosedLoop(b: MoveBuilder, pts: Vec2[], o: LoopCutOptions): void {
  const w = new LoopWalker(pts);
  if (w.P < 1e-6) return;
  const P = w.P;
  const tabs = o.tabs && o.tabs.count > 0 && o.tabs.height > 0 ? tabIntervals(P, o.tabs.count, o.tabs.width, o.tabs.toolDiameter) : [];
  const tabTop = o.tabs ? o.tabs.finalZ + o.tabs.height : -Infinity;
  const breaks = tabs.flatMap(([a, c]) => [((a % P) + P) % P, ((c % P) + P) % P]);
  const inTab = (s: number) => {
    const u = ((s % P) + P) % P;
    return tabs.some(([a, c]) => (a < 0 ? u >= a + P || u <= c : c > P ? u >= a || u <= c - P : u >= a && u <= c));
  };
  const withTabs = (s: number, side: -1 | 1, z: number) => (z < tabTop && inTab(s + side * 1e-7) ? tabTop : z);
  let s = 0;
  let zPrev = o.startZ ?? 0;
  const start = w.pointAt(0);
  b.enter(start, o.rampAngle ? withTabs(0, 1, zPrev) : withTabs(0, 1, o.depths[0]));
  for (const zp of o.depths) {
    const ramp = o.rampAngle && o.rampAngle > 0 ? (zPrev - zp) / Math.tan((o.rampAngle * Math.PI) / 180) : 0;
    if (ramp > 1e-6) {
      const s0 = s, zp0 = zPrev;
      const rampZ = (q: number) => (q >= s0 + ramp ? zp : zp0 + ((zp - zp0) * (q - s0)) / ramp);
      w.walk(s0, s0 + ramp + P, [...breaks, ((s0 + ramp) % P + P) % P], (q, side) => withTabs(q, side, rampZ(q)), (x, y, z) => b.cutTo(x, y, z));
      s = s0 + ramp + P;
    } else {
      // plunge here (onto the tab top if we are standing on a tab)
      const [x, y] = w.pointAt(s);
      b.cutTo(x, y, withTabs(s, 1, zp));
      w.walk(s, s + P, breaks, (q, side) => withTabs(q, side, zp), (x2, y2, z) => b.cutTo(x2, y2, z));
      s += P;
    }
    zPrev = zp;
  }
}

/** Cut an open polyline: passes go back and forth so the tool never has to lift. */
export function cutOpenPath(b: MoveBuilder, pts: Vec2[], depths: number[]): void {
  if (pts.length < 2) return;
  b.enter(pts[0], depths[0]);
  let fwd = true;
  for (let i = 0; i < depths.length; i++) {
    const seq = fwd ? pts : [...pts].reverse();
    b.cutTo(seq[0][0], seq[0][1], depths[i]);
    for (let j = 1; j < seq.length; j++) b.cutTo(seq[j][0], seq[j][1], depths[i]);
    fwd = !fwd;
  }
}

/** Order loops so inner loops (holes, small parts inside others) are cut before the loops that contain them. */
export function orderInnerFirst(loops: Vec2[][]): Vec2[][] {
  const depth = loops.map((l, i) => loops.reduce((n, o, j) => (j !== i && Math.abs(signedArea(o)) > Math.abs(signedArea(l)) && pointInRegion(l[0], [o]) ? n + 1 : n), 0));
  return loops.map((l, i) => ({ l, d: depth[i] })).sort((a, b) => b.d - a.d).map((x) => x.l);
}

export interface ProfileInput {
  region: Region;
  /** closed contours as drawn (for side "on") */
  closed: Vec2[][];
  open: Vec2[][];
}

export function profileMoves(tp: ProfileToolpath, tool: Tool, input: ProfileInput, b: MoveBuilder): { warnings: string[] } {
  const warnings: string[] = [];
  const r = tool.diameter / 2;
  const allowance = tp.allowance ?? 0;
  const depths = passDepths(tp.depth, tp.stepdown || tool.stepdown);
  let loops: Vec2[][];
  if (tp.side === 'on') loops = input.closed.map((c) => c.slice());
  else {
    const off = offset(input.region, tp.side === 'outside' ? r + allowance : -(r + allowance));
    loops = off.map((ring) => ring.slice());
    if (!loops.length && input.region.length) warnings.push(`The ${tool.name} (Ø${tool.diameter}") is too big to fit inside these shapes, so nothing was cut.`);
    // natural ring orientation = conventional milling for inside cuts; outside cuts need the reverse
    const climb = (tp.direction ?? 'conventional') === 'climb';
    const reverse = (tp.side === 'outside') !== climb;
    if (reverse) loops = loops.map((l) => l.reverse());
  }
  if (tp.side === 'on' && (tp.direction ?? 'conventional') === 'climb') loops = loops.map((l) => l.reverse());
  const tabs = tp.tabs?.enabled ? { count: tp.tabs.count, width: tp.tabs.width, height: tp.tabs.height, finalZ: -tp.depth, toolDiameter: tool.diameter } : undefined;
  for (const loop of orderInnerFirst(loops)) {
    cutClosedLoop(b, loop, { depths, tabs, rampAngle: tp.ramp?.enabled ? tp.ramp.angle : 0 });
    b.retract();
  }
  if (tp.side === 'on') {
    for (const l of input.open) {
      cutOpenPath(b, l, depths);
      b.retract();
    }
  } else if (input.open.length) warnings.push(`${input.open.length} open line(s) were skipped. Inside/outside cuts need closed shapes.`);
  return { warnings };
}
