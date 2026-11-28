/**
 * Everything the MCP server can do, as plain functions on a "studio session".
 * Each change: load the project file -> modify -> validate -> save (atomic).
 * The running app sees the file change and reloads it live.
 * Kept free of MCP plumbing so it can be unit-tested directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BorderStyle, Design, Toolpath, Vector, ZeroXY, createDesign, newId, parseDesign, serializeDesign,
} from '../core/design';
import { MachineProfile, defaultMachines, machineOf } from '../core/machine';
import { Material, Tool, ToolType, cloneDefaultTools, makeTool, suggestFeeds } from '../core/tools';
import { vectorBBox, translateVector, resizeVector } from '../core/shapes';
import { BBox, bboxCenter } from '../core/geom';
import { serializePathData } from '../core/pathdata';
import { traceImage } from '../core/trace';
import type { ReliefComponent, HeightmapComponent, CombineMode, ReliefProfile } from '../core/relief';
import { computeRelief } from '../core/relief';
import { generateAll } from '../core/cam/generate';
import { runChecks } from '../core/cam/checks';
import { writeGcode, verifyGcode } from '../core/cam/gcode';
import { camFor, estimateSeconds, formatDuration } from '../core/cam/estimate';
import { FontRegistry } from '../server/fontScan';
import { NodeFontProvider } from '../server/nodeFonts';
import { CONTROL_FILE, ProjectStore, gcodeOutputDir, libraryDir, listLibrary, projectsDirFromEnv, saveToLibrary } from '../server/projectStore';
import { decodeImage, loadImageSource, looksLikeSvg, readSource } from '../server/images';
import { parseSvg, svgToVectors } from '../core/svg';
import type { RGBAImage } from '../core/trace';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const boxOut = (b: BBox | null) => (b ? { left: r4(b.minX), bottom: r4(b.minY), right: r4(b.maxX), top: r4(b.maxY), width: r4(b.maxX - b.minX), height: r4(b.maxY - b.minY) } : null);

export class StudioSession {
  readonly store: ProjectStore;
  readonly fontRegistry: FontRegistry;
  readonly fonts: NodeFontProvider;
  current: string | null = null;
  private history = new Map<string, string[]>();
  private decoded = new Map<string, RGBAImage>();

  constructor(projectsDir = projectsDirFromEnv(APP_ROOT)) {
    this.store = new ProjectStore(projectsDir);
    this.fontRegistry = new FontRegistry(APP_ROOT);
    this.fontRegistry.extraDirs = [path.join(this.store.dir, 'fonts')];
    this.fonts = new NodeFontProvider(this.fontRegistry);
  }

  // ---------------- projects ----------------

  listProjects() {
    return this.store.list().map((p) => ({ name: p.name.replace(/\.cnc\.json$/, ''), modified: new Date(p.mtime).toISOString() }));
  }

  private name(n?: string): string {
    const name = n ?? this.current ?? this.store.list()[0]?.name;
    if (!name) throw new Error('No project yet. Create one with create_project.');
    return name.endsWith('.cnc.json') ? name : name + '.cnc.json';
  }

  load(n?: string): Design {
    const name = this.name(n);
    if (!this.store.exists(name)) throw new Error(`No project named "${name.replace(/\.cnc\.json$/, '')}". Existing: ${this.listProjects().map((p) => p.name).join(', ') || 'none'}`);
    return parseDesign(this.store.read(name));
  }

  /** Validate and save; remembers the previous version for undo. */
  save(d: Design, n?: string): void {
    const name = this.name(n);
    const text = serializeDesign(d);
    parseDesign(text); // throws a readable error if the change made the design invalid
    if (this.store.exists(name)) {
      const h = this.history.get(name) ?? [];
      h.push(this.store.read(name));
      if (h.length > 50) h.shift();
      this.history.set(name, h);
    }
    this.store.write(name, text);
  }

  private edit<T>(f: (d: Design) => T): T {
    const d = this.load();
    const out = f(d);
    this.save(d);
    return out;
  }

  /** Ask the open app to show this project. */
  private tellAppToOpen(name: string): void {
    try {
      fs.writeFileSync(path.join(this.store.dir, CONTROL_FILE), JSON.stringify({ action: 'open', name, at: Date.now() }));
    } catch {
      /* app not running: fine */
    }
  }

  createProject(o: { name: string; width: number; height: number; thickness: number; material?: string; zeroXY?: ZeroXY; zeroZ?: 'top' | 'bottom'; machine?: string; overwrite?: boolean }) {
    const file = o.name.trim().replace(/\.cnc\.json$/i, '').replace(/[<>:"|?*\\/]+/g, '').replace(/\s+/g, '-') + '.cnc.json';
    if (this.store.exists(file) && !o.overwrite) throw new Error(`A project called "${file.replace(/\.cnc\.json$/, '')}" already exists. Use open_project, or pass overwrite: true.`);
    const d = createDesign(o.name);
    d.stock = { ...d.stock, width: o.width, height: o.height, thickness: o.thickness, material: o.material ?? d.stock.material, zeroXY: o.zeroXY ?? 'lower-left', zeroZ: o.zeroZ ?? 'top' };
    d.tools = this.toolLibrary();
    const machines = this.machines();
    d.machine = { ...(o.machine ? this.findMachine(o.machine) : machines[0]) };
    this.current = file;
    this.save(d, file);
    this.tellAppToOpen(file);
    return { project: file.replace(/\.cnc\.json$/, ''), stock: d.stock, machine: d.machine.name, file: path.join(this.store.dir, file) };
  }

  openProject(name: string) {
    const file = this.name(name);
    this.load(file);
    this.current = file;
    this.tellAppToOpen(file);
    return this.summary();
  }

  undo() {
    const name = this.name();
    const h = this.history.get(name);
    if (!h?.length) throw new Error('Nothing to undo (only changes made in this Claude session can be undone; the app has its own Ctrl+Z).');
    this.store.write(name, h.pop()!);
    return this.summary();
  }

  summary() {
    const d = this.load();
    const m = machineOf(d);
    return {
      project: this.name().replace(/\.cnc\.json$/, ''),
      units: 'inches; X right, Y up, (0,0) = lower-left corner of the stock; depths are positive numbers below the stock top',
      stock: d.stock,
      machine: { name: m.name, travel: [m.workX, m.workY, m.workZ], spindle: m.spindle },
      vectors: d.vectors.map((v) => ({ id: v.id, type: v.type, name: v.name, ...(v.type === 'text' ? { text: v.text, font: v.font, style: v.style, size: v.size } : {}), bbox: boxOut(vectorBBox(v, this.fonts)) })),
      components: d.components.map((c) => ({ id: c.id, type: c.type, name: c.name, ...(c.type === 'shape' ? { profile: c.profile, mode: c.mode, vectorIds: c.vectorIds } : {}) })),
      toolpaths: d.toolpaths.map((t) => ({ id: t.id, type: t.type, name: t.name, tool: d.tools.find((x) => x.id === t.toolId)?.name ?? t.toolId, vectorIds: t.vectorIds, enabled: t.enabled !== false })),
      tools: d.tools.map((t) => ({ id: t.id, name: t.name, type: t.type, diameter: t.diameter, flute_length: t.fluteLength })),
    };
  }

  setStock(o: Partial<Design['stock']>) {
    return this.edit((d) => {
      d.stock = { ...d.stock, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
      return { stock: d.stock };
    });
  }

  // ---------------- placement helper ----------------

  /** Move a vector so its bbox centre lands on (cx, cy); defaults to the stock centre. */
  private place<T extends Vector>(d: Design, v: T, cx?: number, cy?: number): T {
    const b = vectorBBox(v, this.fonts);
    if (!b) return v;
    const [bx, by] = bboxCenter(b);
    return translateVector(v, (cx ?? d.stock.width / 2) - bx, (cy ?? d.stock.height / 2) - by);
  }

  private added(d: Design, v: Vector) {
    d.vectors.push(v);
    const b = vectorBBox(v, this.fonts);
    const off = b && (b.minX < 0 || b.minY < 0 || b.maxX > d.stock.width || b.maxY > d.stock.height);
    return { id: v.id, bbox: boxOut(b), ...(off ? { warning: 'Part of this is outside the stock.' } : {}) };
  }

  // ---------------- vectors ----------------

  listFonts() {
    const fams = new Map<string, string[]>();
    for (const f of this.fontRegistry.list()) fams.set(f.family, [...(fams.get(f.family) ?? []), f.style]);
    return [...fams].map(([family, styles]) => ({ family, styles }));
  }

  addText(o: { text: string; font?: string; style?: string; size: number; center_x?: number; center_y?: number; align?: 'left' | 'center' | 'right'; letter_spacing?: number; line_spacing?: number; width?: number; rotation?: number; name?: string }) {
    const font = o.font ?? 'Roboto';
    if (!this.fonts.get(font, o.style)) {
      const fams = this.listFonts().map((f) => f.family);
      const close = fams.filter((f) => f.toLowerCase().includes(font.toLowerCase().split(' ')[0])).slice(0, 8);
      throw new Error(`Font "${font}" is not installed. ${close.length ? 'Similar: ' + close.join(', ') + '. ' : ''}Use list_fonts to see all fonts.`);
    }
    return this.edit((d) => {
      let v: Vector = { id: newId(), name: o.name, type: 'text', text: o.text, font, style: o.style, size: o.size, x: 0, y: 0, align: o.align ?? 'center', letterSpacing: o.letter_spacing, lineSpacing: o.line_spacing, rotation: o.rotation };
      if (o.width) {
        // fit to a width: scale the letter size
        const b = vectorBBox(v, this.fonts)!;
        const w = b.maxX - b.minX;
        if (w > 0) v = { ...v, size: v.size * (o.width / w), letterSpacing: v.letterSpacing ? v.letterSpacing * (o.width / w) : undefined } as Vector;
      }
      v = this.place(d, v, o.center_x, o.center_y);
      return { ...this.added(d, v), size: r4((v as any).size) };
    });
  }

  addShape(o: { shape: 'rectangle' | 'circle' | 'ellipse' | 'polygon' | 'star' | 'line' | 'path'; center_x?: number; center_y?: number; width?: number; height?: number; radius?: number; corner_radius?: number; sides?: number; inner_ratio?: number; points?: [number, number][]; closed?: boolean; d?: string; rotation?: number; name?: string }) {
    return this.edit((d) => {
      const cx = o.center_x ?? d.stock.width / 2, cy = o.center_y ?? d.stock.height / 2;
      const id = newId();
      let v: Vector;
      switch (o.shape) {
        case 'rectangle': {
          const w = o.width ?? 2, h = o.height ?? o.width ?? 1;
          v = { id, type: 'rect', x: cx - w / 2, y: cy - h / 2, width: w, height: h, cornerRadius: o.corner_radius };
          break;
        }
        case 'circle':
          v = { id, type: 'ellipse', cx, cy, rx: o.radius ?? (o.width ?? 1) / 2, ry: o.radius ?? (o.width ?? 1) / 2 };
          break;
        case 'ellipse':
          v = { id, type: 'ellipse', cx, cy, rx: (o.width ?? 2) / 2, ry: (o.height ?? 1) / 2 };
          break;
        case 'polygon':
          v = { id, type: 'polygon', cx, cy, r: o.radius ?? 1, sides: o.sides ?? 6 };
          break;
        case 'star':
          v = { id, type: 'polygon', cx, cy, r: o.radius ?? 1, sides: o.sides ?? 5, starInner: o.inner_ratio ?? 0.45 };
          break;
        case 'line':
          if (!o.points || o.points.length < 2) throw new Error('line needs points: [[x,y], [x,y], ...] (inches)');
          v = { id, type: 'polyline', points: o.points, closed: !!o.closed };
          break;
        case 'path':
          if (!o.d) throw new Error('path needs d: SVG path data in inches, Y up, e.g. "M 1 1 L 3 1 C 4 1 4 3 3 3 Z"');
          v = { id, type: 'path', d: o.d };
          break;
      }
      v.name = o.name;
      if (o.rotation) v.rotation = o.rotation;
      return this.added(d, v);
    });
  }

  addBorder(o: { inset?: number; style?: BorderStyle; corner?: number; double_gap?: number; name?: string }) {
    return this.edit((d) => {
      const inset = o.inset ?? Math.min(0.5, d.stock.width / 8, d.stock.height / 8);
      const v: Vector = { id: newId(), name: o.name ?? 'Border', type: 'border', x: inset, y: inset, width: d.stock.width - 2 * inset, height: d.stock.height - 2 * inset, style: o.style ?? 'rounded', corner: o.corner ?? Math.min(0.75, d.stock.height / 6), double: o.double_gap || undefined };
      return this.added(d, v);
    });
  }

  async traceImage(o: { source: string; width: number; center_x?: number; center_y?: number; threshold?: number; invert?: boolean; smooth?: boolean; detail?: number; keep_reference?: boolean }) {
    const { img, dataUrl } = await loadImageSource(o.source, libraryDir(this.store.dir));
    const { otsuThreshold } = await import('../core/trace');
    return this.edit((d) => {
      const height = (o.width * img.height) / img.width;
      const cx = o.center_x ?? d.stock.width / 2, cy = o.center_y ?? d.stock.height / 2;
      const shapes = traceImage(img, { threshold: o.threshold ?? otsuThreshold(img), invert: o.invert, smooth: o.smooth ?? true, tolerance: o.detail ?? 1, minArea: Math.max(8, Math.round((img.width * img.height) / 40000)) }, { x: cx - o.width / 2, y: cy - height / 2, width: o.width });
      if (!shapes.length) throw new Error('Nothing was traced. Try invert: true, or a different threshold (0-255).');
      const ids: string[] = [];
      shapes.forEach((s, i) => {
        const v: Vector = { id: newId(), name: `Trace ${i + 1}`, type: 'path', d: serializePathData(s.cmds) };
        d.vectors.push(v);
        ids.push(v.id);
      });
      if (o.keep_reference) d.images.push({ id: newId('img'), name: 'Traced picture', dataUrl, x: cx - o.width / 2, y: cy - height / 2, width: o.width, height, opacity: 0.4 });
      return { ids, shapes: shapes.length, width: r4(o.width), height: r4(height) };
    });
  }

  // ---------------- image library ----------------

  listImages() {
    return listLibrary(this.store.dir).map((f) => ({ name: f.name, kind: /\.svg$/i.test(f.name) ? 'svg (use import_svg)' : 'picture (use trace_image or add_heightmap)', size_kb: Math.round(f.size / 1024), modified: new Date(f.mtime).toISOString() }));
  }

  /** Copy a picture / SVG (path, URL or data URL) into the image library. */
  async saveImage(o: { source: string; name?: string }) {
    const buf = await readSource(o.source, libraryDir(this.store.dir));
    const isSvg = looksLikeSvg(buf);
    let name = o.name;
    if (!name) {
      const tail = /^https?:|^data:/.test(o.source) ? '' : o.source.split(/[\\/]/).pop() ?? '';
      name = tail || `picture-${Date.now().toString(36)}`;
    }
    if (!/\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(name)) name += isSvg ? '.svg' : buf[0] === 0xff ? '.jpg' : '.png';
    return { saved_as: saveToLibrary(this.store.dir, name, buf), folder: libraryDir(this.store.dir) };
  }

  /** Import an SVG as real, editable shapes at an exact size. */
  async importSvg(o: { source: string; width?: number; height?: number; center_x?: number; center_y?: number }) {
    const buf = await readSource(o.source, libraryDir(this.store.dir));
    const imp = parseSvg(buf.toString('utf8'));
    if (!imp.shapes.length) throw new Error(imp.warnings[0] ?? 'No shapes were found in that SVG.');
    return this.edit((d) => {
      const natW = imp.bbox.maxX - imp.bbox.minX, natH = imp.bbox.maxY - imp.bbox.minY;
      const fit = Math.min(d.stock.width * 0.8, (d.stock.height * 0.8 * natW) / natH);
      const width = o.width ?? (o.height ? undefined : imp.physical && natW <= d.stock.width && natH <= d.stock.height ? natW : fit);
      const r = svgToVectors(imp, { width, height: o.height, cx: o.center_x ?? d.stock.width / 2, cy: o.center_y ?? d.stock.height / 2 });
      d.vectors.push(...r.vectors);
      const off = r.vectors.some((v) => { const b = vectorBBox(v, this.fonts); return !!b && (b.minX < 0 || b.minY < 0 || b.maxX > d.stock.width || b.maxY > d.stock.height); });
      return { ids: r.vectors.map((v) => v.id), names: r.vectors.map((v) => v.name), shapes: r.vectors.length, width: r4(r.width), height: r4(r.height), warnings: [...imp.warnings, ...(off ? ['Part of the artwork is outside the stock.'] : [])] };
    });
  }

  moveObjects(o: { ids: string[]; dx?: number; dy?: number; center_x?: number; center_y?: number }) {
    return this.edit((d) => {
      const vs = d.vectors.filter((v) => o.ids.includes(v.id));
      if (!vs.length) throw new Error('No vectors with those ids.');
      let dx = o.dx ?? 0, dy = o.dy ?? 0;
      if (o.center_x !== undefined || o.center_y !== undefined) {
        const bs = vs.map((v) => vectorBBox(v, this.fonts)).filter(Boolean) as BBox[];
        const minX = Math.min(...bs.map((b) => b.minX)), maxX = Math.max(...bs.map((b) => b.maxX)), minY = Math.min(...bs.map((b) => b.minY)), maxY = Math.max(...bs.map((b) => b.maxY));
        if (o.center_x !== undefined) dx = o.center_x - (minX + maxX) / 2;
        if (o.center_y !== undefined) dy = o.center_y - (minY + maxY) / 2;
      }
      d.vectors = d.vectors.map((v) => (o.ids.includes(v.id) ? translateVector(v, dx, dy) : v));
      return d.vectors.filter((v) => o.ids.includes(v.id)).map((v) => ({ id: v.id, bbox: boxOut(vectorBBox(v, this.fonts)) }));
    });
  }

  resizeObject(o: { id: string; width?: number; height?: number }) {
    return this.edit((d) => {
      const i = d.vectors.findIndex((v) => v.id === o.id);
      if (i < 0) throw new Error(`No vector "${o.id}".`);
      const b = vectorBBox({ ...d.vectors[i], rotation: undefined } as Vector, this.fonts)!;
      const w = b.maxX - b.minX, h = b.maxY - b.minY;
      const nw = o.width ?? (o.height ? (w * o.height) / h : w), nh = o.height ?? (o.width ? (h * o.width) / w : h);
      d.vectors[i] = resizeVector(d.vectors[i], nw, nh, this.fonts);
      return { id: o.id, bbox: boxOut(vectorBBox(d.vectors[i], this.fonts)) };
    });
  }

  /** Change fields of any vector, toolpath, relief component or tool by id. */
  updateObject(o: { id: string; changes: Record<string, unknown> }) {
    return this.edit((d) => {
      for (const key of ['vectors', 'toolpaths', 'components', 'tools'] as const) {
        const arr = d[key] as { id: string }[];
        const i = arr.findIndex((x) => x.id === o.id);
        if (i >= 0) {
          if ('id' in o.changes) throw new Error('The id cannot be changed.');
          arr[i] = { ...arr[i], ...o.changes };
          return { updated: key.slice(0, -1), object: arr[i] };
        }
      }
      throw new Error(`Nothing with id "${o.id}".`);
    });
  }

  deleteObjects(o: { ids: string[] }) {
    return this.edit((d) => {
      const n0 = d.vectors.length + d.toolpaths.length + d.components.length + d.images.length;
      d.vectors = d.vectors.filter((v) => !o.ids.includes(v.id));
      d.toolpaths = d.toolpaths.filter((v) => !o.ids.includes(v.id)).map((t) => ({ ...t, vectorIds: t.vectorIds.filter((id) => !o.ids.includes(id)) }));
      d.components = d.components.filter((v) => !o.ids.includes(v.id));
      d.images = d.images.filter((v) => !o.ids.includes(v.id));
      return { deleted: n0 - (d.vectors.length + d.toolpaths.length + d.components.length + d.images.length) };
    });
  }

  // ---------------- relief ----------------

  addRelief(o: { vector_ids: string[]; profile?: ReliefProfile; angle?: number; height_mode?: 'natural' | 'limit' | 'scale'; height?: number; base?: number; mode?: CombineMode; soften?: number; name?: string }) {
    return this.edit((d) => {
      const missing = o.vector_ids.filter((id) => !d.vectors.some((v) => v.id === id));
      if (missing.length) throw new Error(`Unknown vector ids: ${missing.join(', ')}`);
      const c: ReliefComponent = { id: newId('rc'), name: o.name ?? `3D shape ${d.components.length + 1}`, type: 'shape', vectorIds: o.vector_ids, profile: o.profile ?? 'round', angle: o.angle ?? 90, heightMode: o.height_mode ?? 'scale', height: o.height ?? Math.min(0.25, d.stock.thickness / 2), base: o.base, mode: o.mode ?? (d.components.length ? 'merge' : 'add'), smooth: o.soften };
      d.components.push(c);
      return { id: c.id, ...this.reliefStats(d) };
    });
  }

  async addHeightmap(o: { source: string; width: number; center_x?: number; center_y?: number; max_height?: number; invert?: boolean; mode?: CombineMode; name?: string }) {
    const { img, dataUrl } = await loadImageSource(o.source, libraryDir(this.store.dir));
    this.decoded.set(dataUrl, img);
    return this.edit((d) => {
      const h = (o.width * img.height) / img.width;
      const c: HeightmapComponent = { id: newId('rc'), name: o.name ?? 'Height map', type: 'heightmap', dataUrl, x: (o.center_x ?? d.stock.width / 2) - o.width / 2, y: (o.center_y ?? d.stock.height / 2) - h / 2, width: o.width, height: h, maxHeight: o.max_height ?? 0.25, invert: o.invert, mode: o.mode ?? (d.components.length ? 'merge' : 'add') };
      d.components.push(c);
      return { id: c.id, ...this.reliefStats(d) };
    });
  }

  addSmoothing(o: { vector_ids?: string[]; radius?: number; name?: string }) {
    return this.edit((d) => {
      const c: ReliefComponent = { id: newId('rc'), name: o.name ?? 'Smooth', type: 'smooth', vectorIds: o.vector_ids ?? [], radius: o.radius ?? 0.1 };
      d.components.push(c);
      return { id: c.id, ...this.reliefStats(d) };
    });
  }

  private images = (c: HeightmapComponent) => {
    let img = this.decoded.get(c.dataUrl);
    if (!img) {
      img = decodeImage(Buffer.from(c.dataUrl.slice(c.dataUrl.indexOf(',') + 1), 'base64'));
      this.decoded.set(c.dataUrl, img);
    }
    return img;
  };

  reliefStats(d: Design) {
    if (!d.components.length) return { model_height: 0, warnings: [] as string[] };
    const r = computeRelief(d, { fonts: this.fonts, images: this.images }, 600_000);
    return { model_height: r4(r.map.max), warnings: r.warnings };
  }

  // ---------------- tools & machines ----------------

  toolLibrary(): Tool[] {
    const f = path.join(this.store.dir, 'tool-library.json');
    try {
      const lib = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Array.isArray(lib) && lib.length) return lib;
    } catch {
      /* none yet */
    }
    return cloneDefaultTools();
  }

  machines(): MachineProfile[] {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(this.store.dir, 'machines.json'), 'utf8'));
      if (Array.isArray(list) && list.length) return list;
    } catch {
      /* none yet */
    }
    return defaultMachines();
  }

  private findMachine(q: string): MachineProfile {
    const ms = this.machines();
    const m = ms.find((x) => x.id === q) ?? ms.find((x) => x.name.toLowerCase().includes(q.toLowerCase()));
    if (!m) throw new Error(`No machine matching "${q}". Machines: ${ms.map((x) => x.name).join(', ')}`);
    return m;
  }

  setMachine(o: { machine: string }) {
    const m = this.findMachine(o.machine);
    return this.edit((d) => {
      d.machine = { ...m };
      return { machine: m.name };
    });
  }

  listTools() {
    const d = this.load();
    const lib = this.toolLibrary();
    return {
      project_tools: d.tools.map((t) => ({ id: t.id, name: t.name, type: t.type, diameter: t.diameter, angle: t.angle, flute_length: t.fluteLength, feed: t.feed, rpm: t.rpm })),
      library_only: lib.filter((t) => !d.tools.some((x) => x.id === t.id)).map((t) => ({ id: t.id, name: t.name })),
    };
  }

  addTool(o: { type: ToolType; diameter: number; angle?: number; flutes?: number; flute_length?: number; material?: Material; name?: string; save_to_library?: boolean }) {
    const t = makeTool(newId('tool'), o.type, o.diameter, { angle: o.angle, flutes: o.flutes, fluteLength: o.flute_length, name: o.name });
    Object.assign(t, suggestFeeds(t, o.material ?? 'softwood'));
    this.edit((d) => d.tools.push(t));
    if (o.save_to_library !== false) {
      const lib = this.toolLibrary();
      lib.push({ ...t });
      fs.writeFileSync(path.join(this.store.dir, 'tool-library.json'), JSON.stringify(lib, null, 2));
    }
    return t;
  }

  /** Find a tool by id or by a description like '1/4" flat', '60 v-bit', 'ball'. */
  private resolveTool(d: Design, q: string | undefined, prefer: ToolType): Tool {
    const tools = d.tools;
    if (!q) {
      const t = tools.find((x) => x.type === prefer);
      if (!t) throw new Error(`No ${prefer} tool in this project. Add one with add_tool.`);
      return t;
    }
    const byId = tools.find((t) => t.id === q);
    if (byId) return byId;
    const s = q.toLowerCase().replace(/inch|in\b/g, '"').replace(/deg(rees?)?|°/g, '°');
    const words = s.split(/[\s,]+/).filter(Boolean);
    const scored = tools.map((t) => {
      const name = t.name.toLowerCase().replace(/°/g, '°');
      let score = 0;
      for (const w of words) if (name.includes(w.replace(/"$/, '"'))) score += 2;
      if (/v[-\s]?bit|vee/.test(s) && t.type === 'vbit') score += 3;
      if (/ball/.test(s) && t.type === 'ball') score += 3;
      if (/(flat|end ?mill|endmill|straight)/.test(s) && t.type === 'flat') score += 3;
      const num = s.match(/(\d+\/\d+|\d*\.\d+|\d+)\s*"?/);
      if (num) {
        const v = num[1].includes('/') ? Number(num[1].split('/')[0]) / Number(num[1].split('/')[1]) : Number(num[1]);
        if (t.type === 'vbit' && t.angle === v) score += 4;
        if (Math.abs(t.diameter - v) < 1e-6) score += 4;
      }
      return { t, score };
    });
    scored.sort((a, b) => b.score - a.score);
    if (!scored.length || scored[0].score === 0) throw new Error(`No tool matches "${q}". Tools: ${tools.map((t) => `${t.id} (${t.name})`).join(', ')}`);
    return scored[0].t;
  }

  // ---------------- toolpaths ----------------

  addToolpath(o: {
    type: Toolpath['type']; vector_ids?: string[]; tool?: string; name?: string; depth?: number; side?: 'outside' | 'inside' | 'on';
    tabs?: boolean; tab_count?: number; ramp?: boolean; stepdown?: number; stepover?: number; max_depth?: number; clear_tool?: string;
    allowance?: number; direction?: 'x' | 'y' | 'both'; peck?: number; feed?: number;
  }) {
    return this.edit((d) => {
      const is3d = o.type === 'rough3d' || o.type === 'finish3d';
      const ids = o.vector_ids ?? [];
      const missing = ids.filter((id) => !d.vectors.some((v) => v.id === id));
      if (missing.length) throw new Error(`Unknown vector ids: ${missing.join(', ')}`);
      if (!ids.length && !is3d) throw new Error('vector_ids is required (the shapes to cut).');
      const prefer: ToolType = o.type === 'vcarve' ? 'vbit' : o.type === 'finish3d' ? 'ball' : 'flat';
      const tool = this.resolveTool(d, o.tool, prefer);
      const n = d.toolpaths.length + 1;
      const base = { id: newId('tp'), vectorIds: ids, toolId: tool.id, enabled: true, feed: o.feed };
      let tp: Toolpath;
      switch (o.type) {
        case 'profile':
          tp = { ...base, type: 'profile', name: o.name ?? `Profile ${n}`, side: o.side ?? 'outside', depth: o.depth ?? +(d.stock.thickness + 0.02).toFixed(4), stepdown: o.stepdown, tabs: (o.side ?? 'outside') !== 'on' && o.tabs !== false && (o.depth ?? d.stock.thickness + 0.02) >= d.stock.thickness ? { enabled: true, count: o.tab_count ?? 4, width: 0.25, height: 0.125 } : undefined, ramp: o.ramp === false ? undefined : { enabled: true, angle: 10 } };
          break;
        case 'pocket':
          tp = { ...base, type: 'pocket', name: o.name ?? `Pocket ${n}`, depth: o.depth ?? 0.25, stepdown: o.stepdown, stepover: o.stepover };
          break;
        case 'vcarve':
          tp = { ...base, type: 'vcarve', name: o.name ?? `V-carve ${n}`, maxDepth: o.max_depth, clearToolId: o.clear_tool ? this.resolveTool(d, o.clear_tool, 'flat').id : undefined };
          break;
        case 'drill':
          tp = { ...base, type: 'drill', name: o.name ?? `Drill ${n}`, depth: o.depth ?? 0.25, peck: o.peck ?? 0.1 };
          break;
        case 'rough3d':
          tp = { ...base, type: 'rough3d', name: o.name ?? `3D rough ${n}`, allowance: o.allowance ?? 0.02, stepdown: o.stepdown, stepover: o.stepover };
          break;
        case 'finish3d':
          tp = { ...base, type: 'finish3d', name: o.name ?? `3D finish ${n}`, stepover: o.stepover, direction: o.direction ?? 'x' };
          break;
      }
      d.toolpaths.push(tp);
      return { id: tp.id, name: tp.name, tool: tool.name };
    });
  }

  /** Generate all toolpaths and run the safety checks. */
  check(n?: string) {
    const d = this.load(n);
    const results = generateAll(d, this.fonts, { images: this.images });
    const checks = runChecks(d, results);
    const seconds = estimateSeconds(results.flatMap((r) => r.ops), camFor(d));
    return { d, results, checks, seconds };
  }

  runChecks() {
    const { checks, seconds, results } = this.check();
    const errors = checks.filter((c) => c.severity === 'error');
    return {
      ok_to_export: errors.length === 0 && results.length > 0,
      errors: errors.map((c) => (c.toolpath ? `${c.toolpath}: ` : '') + c.message),
      warnings: checks.filter((c) => c.severity === 'warning').map((c) => (c.toolpath ? `${c.toolpath}: ` : '') + c.message),
      estimated_time: formatDuration(seconds),
      toolpaths: results.map((r) => ({ name: r.toolpath.name, moves: r.ops.reduce((s, o) => s + o.moves.length, 0), tools: [...new Set(r.ops.map((o) => o.tool.name))] })),
    };
  }

  exportGcode() {
    const { d, results, checks, seconds } = this.check();
    const errors = checks.filter((c) => c.severity === 'error');
    if (errors.length) return { exported: false, blocked_by: errors.map((c) => (c.toolpath ? `${c.toolpath}: ` : '') + c.message) };
    const base = this.name().replace(/\.cnc\.json$/, '');
    const files = writeGcode(d, results.flatMap((r) => r.ops), base);
    const dir = gcodeOutputDir(APP_ROOT, this.store.dir, base);
    const out = [];
    for (const f of files) {
      const v = verifyGcode(d, f);
      if (!v.ok) return { exported: false, blocked_by: [`G-code verification failed for ${f.name}: ${v.problems.slice(0, 3).join('; ')}`] };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, f.name), f.text);
      out.push({ file: path.join(dir, f.name), tool: f.toolName, time: formatDuration(f.seconds), verified_moves: v.comparedMoves });
    }
    const m = machineOf(d);
    return {
      exported: true,
      files: out,
      total_time: formatDuration(seconds),
      warnings: checks.map((c) => (c.toolpath ? `${c.toolpath}: ` : '') + c.message),
      how_to_run: [
        `Zero X/Y at the ${d.stock.zeroXY.replace('-', ' ')} of the stock and Z at the ${d.stock.zeroZ} of the stock.`,
        files.length > 1 ? 'Run the files in order; after each bit change re-zero Z only.' : 'Run the file.',
        m.spindle === 'manual' ? 'Each file pauses at the start: set the spindle speed it shows, switch the spindle on, then press Resume.' : '',
      ].filter(Boolean),
    };
  }
}
