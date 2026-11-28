/** Turn the design's toolpaths into machine moves (one or more "ops" per toolpath, each with one tool). */
import type { Design, Toolpath } from '../design';
import { defaultCam } from '../design';
import type { FontProvider } from '../fonts';
import type { Tool } from '../tools';
import { bboxCenter, bboxOfPoints } from '../geom';
import type { Vec2 } from '../geom';
import type { Region } from '../clip';
import { Move, MoveBuilder, passDepths, CLEARANCE } from './moves';
import { selectionGeometry } from './regions';
import { profileMoves } from './profile';
import { pocketMoves } from './pocket';
import { planVCarve, vcarveMoves, clearFlatMoves } from './vcarve';
import { computeRelief, ReliefInputs, ReliefMap } from '../relief';
import { finish3dMoves, rough3dMoves } from './relief3d';

export interface Op {
  toolpathId: string;
  toolpathName: string;
  tool: Tool;
  rpm: number;
  moves: Move[];
  /** the machined region (for checks) */
  region: Region;
  /** deepest Z this op is meant to reach (negative) */
  targetZ: number;
}

export interface ToolpathResult {
  toolpath: Toolpath;
  ops: Op[];
  warnings: string[];
  errors: string[];
}

export function findTool(d: Design, id: string | undefined): Tool | undefined {
  return d.tools.find((t) => t.id === id);
}

export function generateToolpath(d: Design, tp: Toolpath, fonts?: FontProvider, relief?: () => ReliefMap | null): ToolpathResult {
  const res: ToolpathResult = { toolpath: tp, ops: [], warnings: [], errors: [] };
  const cam = { ...defaultCam(), ...(d.cam ?? {}) };
  const tool = findTool(d, tp.toolId);
  if (!tool) {
    res.errors.push(`Tool "${tp.toolId}" is not in the tool list.`);
    return res;
  }
  const is3d = tp.type === 'rough3d' || tp.type === 'finish3d';
  if (!tp.vectorIds.length && !is3d) {
    res.errors.push('No shapes are selected for this toolpath.');
    return res;
  }
  const g = selectionGeometry(d, tp.vectorIds, fonts);
  if (g.missing.length) res.warnings.push(`${g.missing.length} shape(s) could not be used (deleted, or font not loaded).`);
  const feed = tp.feed || tool.feed;
  const plunge = tp.plunge || tool.plunge;
  const rpm = tp.rpm || tool.rpm;
  const mk = () => new MoveBuilder(cam.safeZ, feed, plunge);
  const op = (b: MoveBuilder, t: Tool, targetZ: number, region: Region, r = rpm): Op => ({ toolpathId: tp.id, toolpathName: tp.name, tool: t, rpm: r, moves: b.moves, region, targetZ });

  switch (tp.type) {
    case 'rough3d':
    case 'finish3d': {
      const map = relief?.() ?? null;
      if (!map || map.max <= 0) {
        res.errors.push('There is no 3D model to machine. Add components in the 3D Relief tab.');
        break;
      }
      const boundary = tp.vectorIds.length ? g.region : null;
      if (tp.vectorIds.length && !g.region.length) res.warnings.push('The boundary shapes are not closed; machining the whole model.');
      const b = mk();
      if (tp.type === 'rough3d') {
        const r = rough3dMoves(d, map, tp, tool, b, boundary);
        res.warnings.push(...r.warnings);
        res.ops.push(op(b, tool, r.deepest, g.region));
      } else {
        const stepover = Math.max(0.01, Math.min(0.9, tp.stepover ?? tool.stepover)) * tool.diameter;
        res.warnings.push(...finish3dMoves(d, map, { stepover, direction: tp.direction ?? 'x' }, tool, b, boundary).warnings);
        res.ops.push(op(b, tool, -(d.relief?.depth ?? map.max), g.region));
      }
      break;
    }
    case 'profile': {
      if (tp.side !== 'on' && !g.region.length) {
        res.errors.push('Inside/outside profiles need closed shapes.');
        break;
      }
      if (tool.type === 'vbit' && tp.side !== 'on') res.warnings.push('A V-bit makes slanted walls; use a flat end mill for cut-outs.');
      const b = mk();
      const { warnings } = profileMoves(tp, tool, { region: g.region, closed: g.closed.map((c) => c.points), open: g.open.map((c) => c.points) }, b);
      res.warnings.push(...warnings);
      res.ops.push(op(b, tool, -tp.depth, g.region));
      break;
    }
    case 'pocket': {
      if (!g.region.length) {
        res.errors.push('Pockets need closed shapes.');
        break;
      }
      if (tool.type === 'vbit') res.warnings.push('Pocketing with a V-bit leaves ridges; use a flat end mill.');
      const b = mk();
      res.warnings.push(...pocketMoves(tp, tool, g.region, b).warnings);
      res.ops.push(op(b, tool, -tp.depth, g.region));
      break;
    }
    case 'vcarve': {
      if (tool.type !== 'vbit') {
        res.errors.push('V-carve needs a V-bit.');
        break;
      }
      if (!g.region.length) {
        res.errors.push('V-carving needs closed shapes (letters, outlines).');
        break;
      }
      const plan = planVCarve(g.region, tool, tp.maxDepth);
      const passDepth = tp.passDepth || tool.stepdown;
      if (plan.flat.length) {
        const clear = findTool(d, tp.clearToolId);
        if (clear) {
          const cb = new MoveBuilder(cam.safeZ, clear.feed, clear.plunge);
          clearFlatMoves(plan.flat, plan.flatZ, clear.diameter / 2, clear.diameter * clear.stepover, cb, clear.stepdown);
          if (cb.moves.length) res.ops.push(op(cb, clear, plan.flatZ, plan.flat, clear.rpm));
          else res.warnings.push(`The flat areas are too narrow for the ${clear.name}; the V-bit will clear them.`);
          if (!cb.moves.length) {
            const vb = mk();
            clearFlatMoves(plan.flat, plan.flatZ, 0, 0.02, vb, passDepth);
            res.ops.push(op(vb, tool, plan.flatZ, plan.flat));
          }
        } else {
          res.warnings.push('Some letters/shapes are wider than the bit can carve to a point, so their middles are flat at the max depth. The V-bit will clear them (slow, leaves fine ridges). Add a clearance tool (a flat end mill) for a better floor.');
          const vb = mk();
          clearFlatMoves(plan.flat, plan.flatZ, 0, 0.02, vb, passDepth);
          res.ops.push(op(vb, tool, plan.flatZ, plan.flat));
        }
      }
      const b = mk();
      vcarveMoves(plan, b, passDepth);
      res.ops.push(op(b, tool, -plan.maxDepthUsed, g.region));
      break;
    }
    case 'drill': {
      const pts: Vec2[] = [];
      for (const c of g.closed) pts.push(bboxCenter(bboxOfPoints(c.points)));
      if (!pts.length) {
        res.errors.push('Drilling needs closed shapes (usually circles); each one is drilled at its centre.');
        break;
      }
      const b = mk();
      // nearest-neighbour order
      const left = pts.slice();
      let cur: Vec2 = [0, 0];
      const peck = tp.peck && tp.peck > 0 ? tp.peck : tp.depth;
      while (left.length) {
        let bi = 0;
        left.forEach((p, i) => { if (Math.hypot(p[0] - cur[0], p[1] - cur[1]) < Math.hypot(left[bi][0] - cur[0], left[bi][1] - cur[1])) bi = i; });
        const p = left.splice(bi, 1)[0];
        b.travelTo(p[0], p[1]);
        const steps = passDepths(tp.depth, peck);
        let reached = 0;
        for (const z of steps) {
          // rapid back down to just above the last depth, then feed
          if (reached < 0) b.moves.push({ k: 0, x: p[0], y: p[1], z: reached + 0.01 }), (b.z = reached + 0.01);
          b.plungeTo(z);
          reached = z;
          if (z !== steps[steps.length - 1]) { b.moves.push({ k: 0, x: p[0], y: p[1], z: CLEARANCE }); b.z = CLEARANCE; }
        }
        b.retract();
        cur = p;
      }
      res.ops.push(op(b, tool, -tp.depth, g.region));
      // hole vs bit size
      for (const c of g.closed) {
        const bb = bboxOfPoints(c.points);
        const dia = Math.min(bb.maxX - bb.minX, bb.maxY - bb.minY);
        if (dia < tool.diameter - 1e-6) res.errors.push(`A hole is Ø${dia.toFixed(3)}" but the bit is Ø${tool.diameter}". The hole would come out too big.`);
        else if (dia > tool.diameter + 0.01) res.warnings.push(`Drilling makes a Ø${tool.diameter}" hole (bit size), not the Ø${dia.toFixed(3)}" circle drawn. Use a pocket or inside profile for an exact size.`);
      }
      break;
    }
  }
  return res;
}

export function generateAll(d: Design, fonts?: FontProvider, reliefInputs?: ReliefInputs): ToolpathResult[] {
  // the relief model is built once, and only if a 3D toolpath needs it
  let map: ReliefMap | null | undefined;
  const relief = () => {
    if (map === undefined) map = d.components.length ? computeRelief(d, { fonts, ...reliefInputs }).map : null;
    return map;
  };
  return d.toolpaths.filter((tp) => tp.enabled !== false).map((tp) => generateToolpath(d, tp, fonts, relief));
}
