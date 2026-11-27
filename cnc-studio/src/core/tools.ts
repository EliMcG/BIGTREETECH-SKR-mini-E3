/**
 * Cutting tools and the default library for a 300 W spindle (GRBL, S 0-10000).
 * Feeds are deliberately conservative for wood / MDF / foam on a hobby router;
 * increase them once you've seen how your machine handles a cut.
 * All lengths inches, feeds inches/minute.
 */

export type ToolType = 'flat' | 'ball' | 'vbit';

export interface Tool {
  id: string;
  name: string;
  type: ToolType;
  /** cutting diameter (for a V-bit: the widest cutting diameter) */
  diameter: number;
  /** V-bit included angle, degrees (60 or 90) */
  angle?: number;
  /** V-bit flat tip diameter (0 = sharp point) */
  tipDiameter?: number;
  /** length of the cutting flutes = deepest it can cut */
  fluteLength: number;
  flutes: number;
  rpm: number;
  /** cutting feed, in/min */
  feed: number;
  /** plunge feed, in/min */
  plunge: number;
  /** max depth per pass */
  stepdown: number;
  /** pocket stepover as a fraction of diameter (0.4 = 40%) */
  stepover: number;
  notes?: string;
}

export const DEFAULT_TOOLS: Tool[] = [
  { id: 'em-250', name: '1/4" flat end mill', type: 'flat', diameter: 0.25, fluteLength: 1.0, flutes: 2, rpm: 10000, feed: 50, plunge: 15, stepdown: 0.0625, stepover: 0.4, notes: 'chip load 0.0025"/tooth. Check the flute length of YOUR bit' },
  { id: 'em-125', name: '1/8" flat end mill', type: 'flat', diameter: 0.125, fluteLength: 0.5, flutes: 2, rpm: 10000, feed: 35, plunge: 10, stepdown: 0.04, stepover: 0.4, notes: 'chip load 0.00175"/tooth' },
  { id: 'bn-125', name: '1/8" ball nose', type: 'ball', diameter: 0.125, fluteLength: 0.5, flutes: 2, rpm: 10000, feed: 40, plunge: 10, stepdown: 0.04, stepover: 0.1 },
  { id: 'v-60', name: '60° V-bit', type: 'vbit', diameter: 0.5, angle: 60, tipDiameter: 0, fluteLength: 0.433, flutes: 2, rpm: 10000, feed: 30, plunge: 10, stepdown: 0.1, stepover: 0.1 },
  { id: 'v-90', name: '90° V-bit', type: 'vbit', diameter: 0.5, angle: 90, tipDiameter: 0, fluteLength: 0.25, flutes: 2, rpm: 10000, feed: 30, plunge: 10, stepdown: 0.1, stepover: 0.1 },
];

export function cloneDefaultTools(): Tool[] {
  return DEFAULT_TOOLS.map((t) => ({ ...t }));
}

/** tan(half angle): horizontal growth of a V-bit's cut per unit of depth */
export function vTan(t: Tool): number {
  return Math.tan(((t.angle ?? 90) * Math.PI) / 360);
}

/** Deepest a tool can cut (flute length; for a V-bit also where the cone ends). */
export function maxCutDepth(t: Tool): number {
  if (t.type === 'vbit') {
    const coneDepth = (t.diameter - (t.tipDiameter ?? 0)) / 2 / vTan(t);
    return Math.min(t.fluteLength, coneDepth);
  }
  return t.fluteLength;
}

/** Radius of the cut at the stock surface when the tool tip is `depth` deep. */
export function cutRadiusAtDepth(t: Tool, depth: number): number {
  if (t.type === 'vbit') return Math.min(t.diameter / 2, (t.tipDiameter ?? 0) / 2 + depth * vTan(t));
  if (t.type === 'ball') {
    const r = t.diameter / 2;
    return depth >= r ? r : Math.sqrt(Math.max(0, r * r - (r - depth) * (r - depth)));
  }
  return t.diameter / 2;
}

export function validateTool(t: any): string[] {
  const e: string[] = [];
  const pos = (k: string) => !(typeof t?.[k] === 'number' && t[k] > 0) && e.push(`${k} must be a positive number`);
  if (typeof t?.id !== 'string' || !t.id) e.push('id is required');
  if (!['flat', 'ball', 'vbit'].includes(t?.type)) e.push('type must be flat, ball or vbit');
  ['diameter', 'fluteLength', 'rpm', 'feed', 'plunge', 'stepdown', 'stepover'].forEach(pos);
  if (t?.type === 'vbit' && !(t.angle > 0 && t.angle < 180)) e.push('V-bit angle must be between 0 and 180');
  if (t?.stepover > 1) e.push('stepover is a fraction of the diameter (0.4 = 40%)');
  return e;
}
