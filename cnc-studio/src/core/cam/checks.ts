/**
 * Safety checks. Any "error" BLOCKS G-code export:
 *  - a cut is outside the stock or the job doesn't fit the machine's travel
 *  - a cut is deeper than the stock thickness + 0.03"
 *  - the bit is too short for the depth (flute length / V-bit cone)
 *  - the bit can't reach a feature at all (a shape too small for the bit)
 *  - a toolpath is broken (no tool, no shapes, wrong tool type, spindle speed out of range)
 * "warning" = worth knowing, doesn't block.
 */
import type { Design } from '../design';
import { defaultCam } from '../design';
import { MachineProfile, machineOf } from '../machine';
import { maxCutDepth } from '../tools';
import { toMachine } from '../zero';
import { Region, difference, offset, regionArea, toPolys } from '../clip';
import type { ToolpathResult } from './generate';

export interface CheckItem {
  severity: 'error' | 'warning';
  toolpath?: string;
  message: string;
}

export const DEPTH_MARGIN = 0.03;

/** Parts of `region` thicker than 2*minHalf (ignores hairline slivers in sharp corners). */
function significant(region: Region, minHalf = 0.01): Region {
  if (!region.length) return [];
  return offset(offset(region, -minHalf), minHalf);
}

export function runChecks(d: Design, results: ToolpathResult[], machine: MachineProfile = machineOf(d)): CheckItem[] {
  const items: CheckItem[] = [];
  const s = d.stock;
  const cam = { ...defaultCam(), ...(d.cam ?? {}) };
  const add = (severity: CheckItem['severity'], message: string, toolpath?: string) => items.push({ severity, message, toolpath });
  if (!results.length) add('error', 'There are no toolpaths to export.');
  let mxMin = Infinity, mxMax = -Infinity, myMin = Infinity, myMax = -Infinity, mzMin = Infinity, mzMax = -Infinity;
  for (const r of results) {
    const name = r.toolpath.name;
    for (const e of r.errors) add('error', e, name);
    for (const w of r.warnings) add('warning', w, name);
    if (!r.errors.length && !r.ops.some((o) => o.moves.length)) add('error', 'This toolpath produces no cutting moves.', name);
    for (const op of r.ops) {
      const t = op.tool;
      const rad = t.diameter / 2;
      if (machine.spindle === 'pwm' && op.rpm > machine.spindleMaxRpm) add('error', `Spindle speed S${op.rpm} is above the machine maximum (${machine.spindleMaxRpm}).`, name);
      if (machine.spindle === 'pwm' && op.rpm < 1000) add('warning', `Spindle speed S${op.rpm} is very low.`, name);
      let deepest = 0, outside = 0, partlyOff = 0;
      for (const m of op.moves) {
        const [mx, my, mz] = toMachine(s, m.x, m.y, m.z);
        mxMin = Math.min(mxMin, mx); mxMax = Math.max(mxMax, mx);
        myMin = Math.min(myMin, my); myMax = Math.max(myMax, my);
        mzMin = Math.min(mzMin, mz); mzMax = Math.max(mzMax, mz);
        if (m.z < 0) {
          deepest = Math.min(deepest, m.z);
          const ox = Math.max(0 - m.x, m.x - s.width, 0), oy = Math.max(0 - m.y, m.y - s.height, 0);
          if (ox > rad + 1e-4 || oy > rad + 1e-4) outside++;
          else if (ox > 1e-4 || oy > 1e-4) partlyOff++;
        }
      }
      const depth = -deepest;
      if (depth > s.thickness + DEPTH_MARGIN + 1e-9) add('error', `Cuts ${depth.toFixed(4)}" deep but the stock is only ${s.thickness}" thick (limit ${(s.thickness + DEPTH_MARGIN).toFixed(3)}").`, name);
      const reach = maxCutDepth(t);
      if (depth > reach + 1e-6) add('error', `The ${t.name} can only cut ${reach.toFixed(3)}" deep (${t.type === 'vbit' ? 'cone / flute length' : 'flute length'}), but this needs ${depth.toFixed(3)}". The tool is too short.`, name);
      if (outside) add('error', `${outside} cutting move(s) are completely outside the stock.`, name);
      else if (partlyOff) add('warning', 'The bit runs partly past the stock edge (fine for cutting the edge of the board).', name);
    }
    // reach checks (can the bit get into every feature?)
    const tp = r.toolpath;
    const op = r.ops[r.ops.length - 1];
    if (!op || r.errors.length) continue;
    const rad = op.tool.diameter / 2;
    const region = op.region;
    if ((tp.type === 'pocket' || (tp.type === 'profile' && tp.side === 'inside')) && region.length) {
      const allow = tp.allowance ?? 0;
      const polys = toPolys(region);
      const missed = polys.filter((p) => offset([p.outer, ...p.holes], -(rad + allow)).length === 0);
      if (missed.length) add('error', `${missed.length} shape(s) are too small for the ${op.tool.name} (Ø${op.tool.diameter}"). The bit can't fit inside them, so they won't be cut. Use a smaller bit or a V-carve.`, tp.name);
      const reached = offset(offset(region, -(rad + allow)), rad + allow);
      const left = significant(difference(region, reached));
      const a = regionArea(left);
      if (a > 0.0005 && !missed.length) add('warning', `Details narrower than the bit won't be fully cut (about ${a.toFixed(3)} sq in left in corners/narrow spots).`, tp.name);
    }
    if (tp.type === 'profile' && tp.side === 'outside' && region.length) {
      const closed = offset(offset(region, rad), -rad);
      const gaps = significant(difference(closed, region));
      const a = regionArea(gaps);
      if (a > 0.0005) add('warning', `Some gaps/notches are narrower than the bit (Ø${op.tool.diameter}") and won't be cut out (about ${a.toFixed(3)} sq in), e.g. between close letters.`, tp.name);
    }
  }
  // machine travel
  if (Number.isFinite(mxMin)) {
    const spanX = mxMax - mxMin, spanY = myMax - myMin, spanZ = mzMax - mzMin;
    if (spanX > machine.workX + 1e-6) add('error', `The job is ${spanX.toFixed(2)}" wide in X but the ${machine.name} travels only ${machine.workX}".`);
    if (spanY > machine.workY + 1e-6) add('error', `The job is ${spanY.toFixed(2)}" deep in Y but the machine travels only ${machine.workY}".`);
    if (spanZ > machine.workZ + 1e-6) add('error', `The job needs ${spanZ.toFixed(2)}" of Z travel but the machine has ${machine.workZ}".`);
    if (s.thickness + cam.safeZ > machine.workZ) add('warning', `Stock (${s.thickness}") + safe height (${cam.safeZ}") is more than the Z travel; check the bit can clear the stock.`);
  }
  if (s.width > machine.workX || s.height > machine.workY) add('warning', 'The stock is bigger than the machine travel; make sure the cut area is reachable.');
  return items;
}

export function hasErrors(items: CheckItem[]): boolean {
  return items.some((i) => i.severity === 'error');
}
