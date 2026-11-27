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

// ---------------- feeds & speeds suggestion ----------------

export type Material = 'softwood' | 'hardwood' | 'mdf' | 'plastic' | 'foam';

/**
 * Conservative chip load (inches per tooth) for a low-power (~300 W) router in
 * softwood, by cutting diameter. Values sit at the low end of common
 * manufacturer charts.
 */
function baseChipLoad(diameter: number): number {
  const table: [number, number][] = [[1 / 32, 0.0003], [1 / 16, 0.0007], [1 / 8, 0.0015], [3 / 16, 0.002], [1 / 4, 0.0025], [3 / 8, 0.003], [1 / 2, 0.0035]];
  if (diameter <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [d1, c1] = table[i];
    if (diameter <= d1) {
      const [d0, c0] = table[i - 1];
      return c0 + ((c1 - c0) * (diameter - d0)) / (d1 - d0);
    }
  }
  return table[table.length - 1][1];
}

const MATERIAL: Record<Material, { chip: number; depth: number }> = {
  softwood: { chip: 1, depth: 0.25 },
  hardwood: { chip: 0.75, depth: 0.2 },
  mdf: { chip: 1.1, depth: 0.25 },
  plastic: { chip: 0.8, depth: 0.15 },
  foam: { chip: 2.5, depth: 1 },
};

/**
 * Suggest feed / plunge / depth per pass / stepover for a bit. Feed = rpm × flutes × chip load,
 * kept between 10 and 120 in/min. Depth per pass is a fraction of the diameter
 * (low-power spindle). For V-bits the "diameter" used is a typical engraving width.
 */
export function suggestFeeds(t: Pick<Tool, 'type' | 'diameter' | 'flutes' | 'rpm' | 'angle'>, material: Material = 'softwood'): Pick<Tool, 'feed' | 'plunge' | 'stepdown' | 'stepover'> {
  const m = MATERIAL[material];
  const effDia = t.type === 'vbit' ? Math.min(t.diameter, 0.25) : t.diameter;
  const chip = baseChipLoad(effDia) * m.chip;
  const feed = Math.round(Math.max(10, Math.min(120, t.rpm * Math.max(1, t.flutes) * chip)));
  const plunge = Math.round(Math.max(5, feed / 3));
  const stepdown = t.type === 'vbit' ? Math.min(0.1 * (m.depth / 0.25), 0.25) : Math.max(0.01, +(t.diameter * m.depth).toFixed(4));
  const stepover = t.type === 'ball' ? 0.1 : t.type === 'vbit' ? 0.1 : 0.4;
  return { feed, plunge, stepdown: +stepdown.toFixed(4), stepover };
}

/** A new tool of a given type and size with suggested feeds. */
export function makeTool(id: string, type: ToolType, diameter: number, opts: { angle?: number; flutes?: number; fluteLength?: number; rpm?: number; name?: string } = {}): Tool {
  const flutes = opts.flutes ?? 2;
  const rpm = opts.rpm ?? 10000;
  const angle = type === 'vbit' ? opts.angle ?? 60 : undefined;
  const fluteLength = opts.fluteLength ?? (type === 'vbit' ? +(diameter / 2 / Math.tan(((angle ?? 60) * Math.PI) / 360)).toFixed(3) : +Math.max(0.25, diameter * 3).toFixed(3));
  const frac = (d: number) => { const n = Math.round(d * 64); for (const den of [2, 4, 8, 16, 32, 64]) if ((n * den) % 64 === 0) return `${(n * den) / 64}/${den}"`; return `${d}"`; };
  const name = opts.name ?? (type === 'vbit' ? `${angle}° V-bit ${frac(diameter)}` : `${frac(diameter)} ${type === 'ball' ? 'ball nose' : 'flat end mill'}`);
  return { id, name, type, diameter, angle, tipDiameter: type === 'vbit' ? 0 : undefined, fluteLength, flutes, rpm, ...suggestFeeds({ type, diameter, flutes, rpm, angle }) };
}
