/**
 * The design model = exactly what is stored in the *.cnc.json file.
 * See DESIGN_FORMAT.md for the human documentation of every field.
 *
 * Coordinate system: inches, origin (0,0) = LOWER-LEFT corner of the stock,
 * X right, Y up. Z: 0 = top of stock, negative = into the material.
 * (The machine zero you choose in stock.zeroXY / zeroZ only changes the
 * G-code offsets at export time; the design itself never moves.)
 */
import { MachineProfile, machineOf, validateMachine, PROVERXL_6050_PLUS } from './machine';
import { Tool, cloneDefaultTools, validateTool } from './tools';
import type { ReliefComponent, ReliefSettings } from './relief';
import { validateComponent } from './relief';

export const FORMAT_ID = 'cnc-studio-design';
export const FORMAT_VERSION = 1;

export type ZeroXY = 'lower-left' | 'lower-right' | 'upper-left' | 'upper-right' | 'center';
export type ZeroZ = 'top' | 'bottom';

export interface Stock {
  /** X size, inches */
  width: number;
  /** Y size, inches */
  height: number;
  /** Z size, inches */
  thickness: number;
  material: string;
  zeroXY: ZeroXY;
  zeroZ: ZeroZ;
}

interface VectorBase {
  id: string;
  name?: string;
  /** degrees, counter-clockwise, about the centre of the un-rotated shape's bounding box */
  rotation?: number;
  hidden?: boolean;
  locked?: boolean;
}

export interface RectVector extends VectorBase {
  type: 'rect';
  /** lower-left corner */
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius?: number;
}

export interface EllipseVector extends VectorBase {
  type: 'ellipse';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface PolygonVector extends VectorBase {
  type: 'polygon';
  cx: number;
  cy: number;
  /** circumradius (centre to a corner) */
  r: number;
  sides: number;
  /** if set (0..1) the shape is a star; inner radius = r * starInner */
  starInner?: number;
}

export interface PolylineVector extends VectorBase {
  type: 'polyline';
  points: [number, number][];
  closed: boolean;
}

export interface PathVector extends VectorBase {
  type: 'path';
  /** SVG-style path data in inches, Y up. Absolute M L C Q Z. */
  d: string;
}

export type TextAlign = 'left' | 'center' | 'right';

export interface TextVector extends VectorBase {
  type: 'text';
  text: string;
  /** font family name, e.g. "Roboto" */
  font: string;
  /** font style name, e.g. "Regular", "Bold" */
  style?: string;
  /** height of a CAPITAL letter in inches (a "3 inch letter" sign => 3) */
  size: number;
  /** anchor: baseline of first line; x is left / centre / right edge depending on align */
  x: number;
  y: number;
  align?: TextAlign;
  /** extra space between letters, inches */
  letterSpacing?: number;
  /** distance between baselines as a multiple of size (default 1.5) */
  lineSpacing?: number;
}

export type BorderStyle = 'plain' | 'rounded' | 'chamfered' | 'notched' | 'scalloped';

export interface BorderVector extends VectorBase {
  type: 'border';
  x: number;
  y: number;
  width: number;
  height: number;
  style: BorderStyle;
  /** corner feature size, inches */
  corner: number;
  /** optional second line inside the first, this far in (inches). 0/undefined = single line */
  double?: number;
}

export type Vector = RectVector | EllipseVector | PolygonVector | PolylineVector | PathVector | TextVector | BorderVector;
export type VectorType = Vector['type'];

export interface ImageRef {
  id: string;
  name?: string;
  /** data:image/png;base64,... */
  dataUrl: string;
  /** placement of lower-left corner and size, inches */
  x: number;
  y: number;
  width: number;
  height: number;
  opacity?: number;
  hidden?: boolean;
}

// ---------------- toolpaths ----------------

export type CutDirection = 'conventional' | 'climb';

interface ToolpathBase {
  id: string;
  name: string;
  /** id of a tool in design.tools */
  toolId: string;
  /** vectors this toolpath machines */
  vectorIds: string[];
  enabled?: boolean;
  /** override the tool's feed / plunge / rpm for this toolpath */
  feed?: number;
  plunge?: number;
  rpm?: number;
}

export interface Tabs {
  enabled: boolean;
  /** tabs per closed shape */
  count: number;
  /** length of material left, inches */
  width: number;
  /** height of material left above the cut bottom, inches */
  height: number;
}

export interface Ramp {
  enabled: boolean;
  /** ramp angle in degrees from horizontal */
  angle: number;
}

export interface ProfileToolpath extends ToolpathBase {
  type: 'profile';
  side: 'outside' | 'inside' | 'on';
  /** final depth below the stock top, inches (positive number) */
  depth: number;
  /** depth per pass (default: the tool's stepdown) */
  stepdown?: number;
  direction?: CutDirection;
  /** leave this much material on the wall (finish later), inches */
  allowance?: number;
  tabs?: Tabs;
  ramp?: Ramp;
}

export interface PocketToolpath extends ToolpathBase {
  type: 'pocket';
  depth: number;
  stepdown?: number;
  /** fraction of tool diameter (default: the tool's stepover) */
  stepover?: number;
  direction?: CutDirection;
  allowance?: number;
  ramp?: Ramp;
}

export interface VCarveToolpath extends ToolpathBase {
  type: 'vcarve';
  /** stop going deeper than this (flat bottom); default = as deep as the bit allows */
  maxDepth?: number;
  /** deepest cut per pass (default: the tool's stepdown) */
  passDepth?: number;
  /** flat end mill used to clear flat bottoms (when maxDepth limits the carve) */
  clearToolId?: string;
}

export interface DrillToolpath extends ToolpathBase {
  type: 'drill';
  depth: number;
  /** peck depth (0 = no pecking) */
  peck?: number;
}

/** 3D roughing of the relief model (flat end mill, Z levels). vectorIds = optional boundary (empty = whole model). */
export interface Rough3DToolpath extends ToolpathBase {
  type: 'rough3d';
  /** material left on the surface for the finishing pass, inches (default 0.02) */
  allowance?: number;
  stepdown?: number;
  /** fraction of tool diameter */
  stepover?: number;
}

/** 3D finishing of the relief model (ball nose raster). vectorIds = optional boundary (empty = whole model). */
export interface Finish3DToolpath extends ToolpathBase {
  type: 'finish3d';
  /** fraction of tool diameter (default: the tool's stepover) */
  stepover?: number;
  /** raster along X (0°), Y (90°) or both */
  direction?: 'x' | 'y' | 'both';
}

export type Toolpath = ProfileToolpath | PocketToolpath | VCarveToolpath | DrillToolpath | Rough3DToolpath | Finish3DToolpath;
export type ToolpathType = Toolpath['type'];

export interface CamSettings {
  /** travel height above the stock top, inches */
  safeZ: number;
  /** rapid speeds used for the run-time estimate, in/min */
  rapidXY: number;
  rapidZ: number;
  /** seconds to wait after starting the spindle */
  spindleDelay: number;
}

export function defaultCam(): CamSettings {
  return { safeZ: 0.2, rapidXY: 150, rapidZ: 60, spindleDelay: 3 };
}

export interface Design {
  format: typeof FORMAT_ID;
  version: number;
  name: string;
  units: 'in';
  stock: Stock;
  vectors: Vector[];
  images: ImageRef[];
  /** 3D relief components, applied in list order */
  components: ReliefComponent[];
  /** relief grid settings */
  relief?: ReliefSettings;
  /** cutting tools available to this design */
  tools: Tool[];
  /** machining operations, in cutting order */
  toolpaths: Toolpath[];
  /** machining settings (safe height etc.) */
  cam?: CamSettings;
  /** the machine this design will be cut on (copy of a profile from machines.json) */
  machine?: MachineProfile;
  /** free-form notes */
  notes?: string;
}

export function defaultStock(): Stock {
  return { width: 12, height: 8, thickness: 0.75, material: 'Wood', zeroXY: 'lower-left', zeroZ: 'top' };
}

export function createDesign(name = 'Untitled'): Design {
  return {
    format: FORMAT_ID,
    version: FORMAT_VERSION,
    name,
    units: 'in',
    stock: defaultStock(),
    vectors: [],
    images: [],
    components: [],
    tools: cloneDefaultTools(),
    toolpaths: [],
    cam: defaultCam(),
    machine: { ...PROVERXL_6050_PLUS },
  };
}

let idCounter = 0;
/** Short readable unique ids like "v-lq3k2a-7". */
export function newId(prefix = 'v'): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}${Math.floor(Math.random() * 36 ** 2).toString(36)}`;
}

// ---------------- validation ----------------

export interface ValidationIssue {
  path: string;
  message: string;
  severity: 'error' | 'warning';
}

const ZERO_XY: ZeroXY[] = ['lower-left', 'lower-right', 'upper-left', 'upper-right', 'center'];
const BORDER_STYLES: BorderStyle[] = ['plain', 'rounded', 'chamfered', 'notched', 'scalloped'];

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Check a parsed JSON object. Returns a list of issues; empty = OK.
 * Errors mean the file can't be used; warnings are things the user should know.
 */
export function validateDesign(obj: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message, severity: 'error' });
  const warn = (path: string, message: string) => issues.push({ path, message, severity: 'warning' });
  if (!obj || typeof obj !== 'object') {
    err('', 'Design must be a JSON object');
    return issues;
  }
  const d = obj as Record<string, unknown>;
  if (d.format !== FORMAT_ID) err('format', `format must be "${FORMAT_ID}"`);
  if (!isNum(d.version) || d.version > FORMAT_VERSION) err('version', `version must be a number <= ${FORMAT_VERSION}`);
  if (d.units !== 'in') err('units', 'units must be "in" (this app works in inches)');
  const s = d.stock as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') err('stock', 'stock is missing');
  else {
    for (const k of ['width', 'height', 'thickness']) {
      if (!isNum(s[k]) || (s[k] as number) <= 0) err(`stock.${k}`, `${k} must be a positive number (inches)`);
    }
    if (!ZERO_XY.includes(s.zeroXY as ZeroXY)) err('stock.zeroXY', `zeroXY must be one of ${ZERO_XY.join(', ')}`);
    if (s.zeroZ !== 'top' && s.zeroZ !== 'bottom') err('stock.zeroZ', 'zeroZ must be "top" or "bottom"');
    const m = machineOf(d as any);
    if (isNum(s.width) && s.width > m.workX) warn('stock.width', `stock width ${s.width}" is larger than the machine's X travel ${m.workX}"`);
    if (isNum(s.height) && s.height > m.workY) warn('stock.height', `stock height ${s.height}" is larger than the machine's Y travel ${m.workY}"`);
    if (isNum(s.thickness) && s.thickness > m.workZ) warn('stock.thickness', `stock thickness ${s.thickness}" is more than machine Z travel ${m.workZ}"`);
  }
  for (const key of ['vectors', 'images', 'components', 'tools', 'toolpaths']) {
    if (!Array.isArray(d[key])) err(key, `${key} must be an array`);
  }
  const ids = new Set<string>();
  if (Array.isArray(d.vectors)) {
    d.vectors.forEach((v: any, i: number) => {
      const p = `vectors[${i}]`;
      if (!v || typeof v !== 'object') { err(p, 'must be an object'); return; }
      if (typeof v.id !== 'string' || !v.id) err(`${p}.id`, 'id is required');
      else if (ids.has(v.id)) err(`${p}.id`, `duplicate id "${v.id}"`);
      else ids.add(v.id);
      if (v.rotation !== undefined && !isNum(v.rotation)) err(`${p}.rotation`, 'rotation must be a number (degrees)');
      const need = (...keys: string[]) => keys.forEach((k) => !isNum(v[k]) && err(`${p}.${k}`, `${k} must be a number`));
      const pos = (...keys: string[]) => keys.forEach((k) => isNum(v[k]) && v[k] <= 0 && err(`${p}.${k}`, `${k} must be > 0`));
      switch (v.type) {
        case 'rect':
          need('x', 'y', 'width', 'height');
          pos('width', 'height');
          if (v.cornerRadius !== undefined && (!isNum(v.cornerRadius) || v.cornerRadius < 0)) err(`${p}.cornerRadius`, 'cornerRadius must be >= 0');
          break;
        case 'ellipse':
          need('cx', 'cy', 'rx', 'ry');
          pos('rx', 'ry');
          break;
        case 'polygon':
          need('cx', 'cy', 'r', 'sides');
          pos('r');
          if (isNum(v.sides) && (v.sides < 3 || !Number.isInteger(v.sides))) err(`${p}.sides`, 'sides must be an integer >= 3');
          if (v.starInner !== undefined && (!isNum(v.starInner) || v.starInner <= 0 || v.starInner >= 1)) err(`${p}.starInner`, 'starInner must be between 0 and 1');
          break;
        case 'polyline':
          if (!Array.isArray(v.points) || v.points.length < 2 || !v.points.every((q: unknown) => Array.isArray(q) && q.length === 2 && isNum(q[0]) && isNum(q[1])))
            err(`${p}.points`, 'points must be an array of at least 2 [x, y] pairs');
          if (typeof v.closed !== 'boolean') err(`${p}.closed`, 'closed must be true or false');
          break;
        case 'path':
          if (typeof v.d !== 'string' || !v.d.trim()) err(`${p}.d`, 'd (path data) is required');
          break;
        case 'text':
          if (typeof v.text !== 'string') err(`${p}.text`, 'text is required');
          if (typeof v.font !== 'string' || !v.font) err(`${p}.font`, 'font is required');
          need('size', 'x', 'y');
          pos('size');
          if (v.align !== undefined && !['left', 'center', 'right'].includes(v.align)) err(`${p}.align`, 'align must be left, center or right');
          break;
        case 'border':
          need('x', 'y', 'width', 'height', 'corner');
          pos('width', 'height');
          if (!BORDER_STYLES.includes(v.style)) err(`${p}.style`, `style must be one of ${BORDER_STYLES.join(', ')}`);
          if (isNum(v.corner) && v.corner < 0) err(`${p}.corner`, 'corner must be >= 0');
          break;
        default:
          err(`${p}.type`, `unknown vector type "${v.type}"`);
      }
    });
  }
  if (Array.isArray(d.images)) {
    d.images.forEach((im: any, i: number) => {
      const p = `images[${i}]`;
      if (typeof im?.id !== 'string') err(`${p}.id`, 'id is required');
      else if (ids.has(im.id)) err(`${p}.id`, `duplicate id "${im.id}"`);
      else ids.add(im.id);
      if (typeof im?.dataUrl !== 'string' || !im.dataUrl.startsWith('data:image/')) err(`${p}.dataUrl`, 'dataUrl must be a data:image/... URL');
      for (const k of ['x', 'y', 'width', 'height']) if (!isNum(im?.[k])) err(`${p}.${k}`, `${k} must be a number`);
    });
  }
  if (d.machine !== undefined) for (const m of validateMachine(d.machine)) err('machine', m);
  if (Array.isArray(d.components)) {
    const cids = new Set<string>();
    d.components.forEach((c: any, i: number) => {
      for (const m of validateComponent(c)) err(`components[${i}]`, m);
      if (typeof c?.id === 'string') {
        if (cids.has(c.id) || ids.has(c.id)) err(`components[${i}].id`, `duplicate id "${c.id}"`);
        cids.add(c.id);
      }
      if (Array.isArray(c?.vectorIds)) for (const vid of c.vectorIds) if (!ids.has(vid)) warn(`components[${i}].vectorIds`, `vector "${vid}" no longer exists`);
    });
  }
  const toolIds = new Set<string>();
  if (Array.isArray(d.tools)) {
    d.tools.forEach((t: any, i: number) => {
      for (const m of validateTool(t)) err(`tools[${i}]`, m);
      if (typeof t?.id === 'string') {
        if (toolIds.has(t.id)) err(`tools[${i}].id`, `duplicate tool id "${t.id}"`);
        toolIds.add(t.id);
      }
    });
  }
  if (Array.isArray(d.toolpaths)) {
    const tpIds = new Set<string>();
    d.toolpaths.forEach((tp: any, i: number) => {
      const p = `toolpaths[${i}]`;
      if (!tp || typeof tp !== 'object') {
        err(p, 'must be an object');
        return;
      }
      if (typeof tp.id !== 'string' || !tp.id) err(`${p}.id`, 'id is required');
      else if (tpIds.has(tp.id)) err(`${p}.id`, `duplicate toolpath id "${tp.id}"`);
      else tpIds.add(tp.id);
      if (!['profile', 'pocket', 'vcarve', 'drill', 'rough3d', 'finish3d'].includes(tp.type)) err(`${p}.type`, 'type must be profile, pocket, vcarve, drill, rough3d or finish3d');
      if (!toolIds.has(tp.toolId)) err(`${p}.toolId`, `tool "${tp.toolId}" is not in this design's tool list`);
      if (tp.clearToolId !== undefined && !toolIds.has(tp.clearToolId)) err(`${p}.clearToolId`, `tool "${tp.clearToolId}" is not in the tool list`);
      if (!Array.isArray(tp.vectorIds)) err(`${p}.vectorIds`, 'vectorIds must be a list');
      else for (const vid of tp.vectorIds) if (!ids.has(vid)) warn(`${p}.vectorIds`, `vector "${vid}" no longer exists`);
      if (['profile', 'pocket', 'drill'].includes(tp.type) && !(isNum(tp.depth) && tp.depth > 0)) err(`${p}.depth`, 'depth must be a positive number (inches below the stock top)');
      if (tp.type === 'profile' && !['outside', 'inside', 'on'].includes(tp.side)) err(`${p}.side`, 'side must be outside, inside or on');
      if (tp.type === 'finish3d' && tp.direction !== undefined && !['x', 'y', 'both'].includes(tp.direction)) err(`${p}.direction`, 'direction must be x, y or both');
      for (const k of ['stepdown', 'stepover', 'maxDepth', 'passDepth', 'peck', 'feed', 'plunge', 'rpm', 'allowance']) {
        if (tp[k] !== undefined && !(isNum(tp[k]) && tp[k] >= 0)) err(`${p}.${k}`, `${k} must be a number >= 0`);
      }
    });
  }
  return issues;
}

/**
 * Parse JSON text into a Design, filling in defaults for optional top-level
 * fields. Throws an Error with a readable message if invalid.
 */
export function parseDesign(text: string): Design {
  let obj: any;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    throw new Error(`Design file is not valid JSON: ${(e as Error).message}`);
  }
  if (obj && typeof obj === 'object') {
    obj.format ??= FORMAT_ID;
    obj.version ??= FORMAT_VERSION;
    obj.units ??= 'in';
    obj.name ??= 'Untitled';
    obj.vectors ??= [];
    obj.images ??= [];
    obj.components ??= [];
    if (!Array.isArray(obj.tools) || obj.tools.length === 0) obj.tools = cloneDefaultTools();
    obj.toolpaths ??= [];
    obj.cam = { ...defaultCam(), ...(obj.cam ?? {}) };
    if (obj.stock && typeof obj.stock === 'object') {
      obj.stock.zeroXY ??= 'lower-left';
      obj.stock.zeroZ ??= 'top';
      obj.stock.material ??= 'Wood';
    }
  }
  const errors = validateDesign(obj).filter((i) => i.severity === 'error');
  if (errors.length) throw new Error('Invalid design file:\n' + errors.map((e) => `  ${e.path}: ${e.message}`).join('\n'));
  return obj as Design;
}

/** Pretty JSON for saving: 2-space indent, but short number arrays kept on one line. */
export function serializeDesign(d: Design): string {
  const json = JSON.stringify(d, null, 2);
  // collapse [\n  1.2,\n  3.4\n] pairs onto one line for readability
  return json.replace(/\[\s*(-?[\d.e+-]+),\s*(-?[\d.e+-]+)\s*\]/g, '[$1, $2]') + '\n';
}
