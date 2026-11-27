/**
 * The 2D design view: draws stock, grid, images, vectors, selection,
 * and handles mouse/touch input for every drawing tool.
 * Screen Y points down; design Y points up — toScreen/toWorld convert.
 */
import type { Design, ImageRef, PathVector, PolygonVector, Vector } from '../core/design';
import { newId } from '../core/design';
import { BBox, Vec2, bboxUnion, distToContour, pointInContours } from '../core/geom';
import { PathCmd, flattenPath, serializePathData } from '../core/pathdata';
import { resizeVector, translateVector } from '../core/shapes';
import { formatLength } from '../core/units';
import { machineOf } from '../core/machine';
import { geom } from './geomCache';
import { store } from './store';
import { fonts } from './fontsClient';
import { zeroPoint } from '../core/zero';

interface PenNode { p: Vec2; hin?: Vec2; hout?: Vec2 }

type Drag =
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'move'; start: Vec2; orig: Design; ids: string[]; moved: boolean }
  | { kind: 'resize'; anchor: Vec2; box: BBox; orig: Design; ids: string[]; uniform: boolean }
  | { kind: 'marquee'; a: Vec2; b: Vec2; add: boolean }
  | { kind: 'create'; a: Vec2; b: Vec2 }
  | { kind: 'penHandle'; node: PenNode };

export interface ToolOptions {
  polygonSides: number;
  star: boolean;
  starInner: number;
  snap: boolean;
  /** snap increment, inches */
  snapStep: number;
  lastFont: string;
  lastFontStyle: string;
  lastTextSize: number;
}

const HANDLE = 9; // px

export class DesignCanvas {
  readonly el: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  scale = 40; // px per inch
  ox = 40;
  oy = 400;
  private dpr = 1;
  private drag: Drag | null = null;
  private poly: Vec2[] | null = null; // polyline in progress
  private pen: PenNode[] | null = null; // bezier in progress
  private cursor: Vec2 = [0, 0];
  private raf = 0;
  private images = new Map<string, HTMLImageElement>();
  private spaceDown = false;
  options: ToolOptions = { polygonSides: 6, star: false, starInner: 0.5, snap: true, snapStep: 0.0625, lastFont: 'Roboto', lastFontStyle: 'Regular', lastTextSize: 1 };
  onCursor: (p: Vec2) => void = () => {};
  /** extra drawing on top (toolpath preview) */
  overlay: ((ctx: CanvasRenderingContext2D, toScreen: (p: Vec2) => Vec2) => void) | null = null;

  constructor(private container: HTMLElement) {
    this.el = document.createElement('canvas');
    this.el.className = 'design-canvas';
    this.el.tabIndex = 0;
    container.append(this.el);
    this.ctx = this.el.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(container);
    this.el.addEventListener('pointerdown', (e) => this.onDown(e));
    this.el.addEventListener('pointermove', (e) => this.onMove(e));
    this.el.addEventListener('pointerup', (e) => this.onUp(e));
    this.el.addEventListener('pointercancel', (e) => this.onUp(e));
    this.el.addEventListener('dblclick', () => this.finishShape());
    this.el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping()) this.spaceDown = true;
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
    });
    this.resize();
  }

  // ---------- view ----------
  private resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    const r = this.container.getBoundingClientRect();
    this.el.width = Math.max(1, Math.round(r.width * this.dpr));
    this.el.height = Math.max(1, Math.round(r.height * this.dpr));
    this.el.style.width = r.width + 'px';
    this.el.style.height = r.height + 'px';
    if (this.pendingFit) this.fit();
    this.requestRender();
  }
  get w() {
    return this.el.width / this.dpr;
  }
  get h() {
    return this.el.height / this.dpr;
  }
  toScreen(p: Vec2): Vec2 {
    return [this.ox + p[0] * this.scale, this.oy - p[1] * this.scale];
  }
  toWorld(sx: number, sy: number): Vec2 {
    return [(sx - this.ox) / this.scale, (this.oy - sy) / this.scale];
  }
  /** Zoom so the whole stock is visible. */
  private pendingFit = false;
  fit(): void {
    // while the 2D view is hidden it has no size; fit again once it's visible
    if (this.w < 20 || this.h < 20) {
      this.pendingFit = true;
      return;
    }
    this.pendingFit = false;
    const s = store.state.design.stock;
    const pad = 50;
    this.scale = Math.max(2, Math.min((this.w - 2 * pad) / s.width, (this.h - 2 * pad) / s.height));
    this.ox = (this.w - s.width * this.scale) / 2;
    this.oy = (this.h + s.height * this.scale) / 2;
    this.requestRender();
  }
  requestRender(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  private snapPt(p: Vec2, e?: { altKey: boolean }): Vec2 {
    if (!this.options.snap || e?.altKey) return p;
    const s = this.options.snapStep;
    return [Math.round(p[0] / s) * s, Math.round(p[1] / s) * s];
  }
  private snapLen(v: number, e?: { altKey: boolean }): number {
    if (!this.options.snap || e?.altKey) return v;
    const s = this.options.snapStep;
    return Math.round(v / s) * s;
  }

  // ---------- rendering ----------
  private render(): void {
    const ctx = this.ctx;
    const { design, selection } = store.state;
    const s = design.stock;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const css = getComputedStyle(document.documentElement);
    const col = (n: string) => css.getPropertyValue(n).trim();
    ctx.fillStyle = col('--canvas-bg');
    ctx.fillRect(0, 0, this.w, this.h);

    // machine travel (dashed) — assuming the stock's lower-left sits at the machine's lower-left
    const m = machineOf(design);
    const [mx0, my0] = this.toScreen([0, 0]);
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = col('--machine');
    ctx.lineWidth = 1;
    ctx.strokeRect(mx0, my0 - m.workY * this.scale, m.workX * this.scale, m.workY * this.scale);
    ctx.setLineDash([]);

    // stock
    const [sx0, sy0] = this.toScreen([0, s.height]);
    ctx.fillStyle = col('--stock');
    ctx.fillRect(sx0, sy0, s.width * this.scale, s.height * this.scale);

    // grid: choose spacing so lines are >= 8px apart
    const steps = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 6, 12];
    const minor = steps.find((st) => st * this.scale >= 10) ?? 12;
    const major = minor < 1 ? 1 : minor * 4;
    const [wx0, wy1] = this.toWorld(0, 0);
    const [wx1, wy0] = this.toWorld(this.w, this.h);
    ctx.lineWidth = 1;
    for (const [step, color] of [[minor, col('--grid-minor')], [major, col('--grid-major')]] as [number, string][]) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (let x = Math.ceil(wx0 / step) * step; x <= wx1; x += step) {
        const X = Math.round(this.toScreen([x, 0])[0]) + 0.5;
        ctx.moveTo(X, 0);
        ctx.lineTo(X, this.h);
      }
      for (let y = Math.ceil(wy0 / step) * step; y <= wy1; y += step) {
        const Y = Math.round(this.toScreen([0, y])[1]) + 0.5;
        ctx.moveTo(0, Y);
        ctx.lineTo(this.w, Y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = col('--stock-edge');
    ctx.lineWidth = 2;
    ctx.strokeRect(sx0, sy0, s.width * this.scale, s.height * this.scale);

    // ruler labels along stock edges every major line
    ctx.fillStyle = col('--text-dim');
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let x = 0; x <= s.width + 1e-9; x += major) {
      const [X, Y] = this.toScreen([x, 0]);
      ctx.fillText(formatLength(x, 2) + '"', X, Y + 14);
    }
    ctx.textAlign = 'right';
    for (let y = 0; y <= s.height + 1e-9; y += major) {
      const [X, Y] = this.toScreen([0, y]);
      ctx.fillText(formatLength(y, 2) + '"', X - 5, Y + 4);
    }

    // images
    for (const im of design.images) {
      if (im.hidden) continue;
      const img = this.imageFor(im);
      if (!img.complete || !img.naturalWidth) continue;
      const [ix, iy] = this.toScreen([im.x, im.y + im.height]);
      ctx.globalAlpha = im.opacity ?? 0.5;
      ctx.drawImage(img, ix, iy, im.width * this.scale, im.height * this.scale);
      ctx.globalAlpha = 1;
    }

    // vectors
    const sel = new Set(selection);
    for (const v of design.vectors) {
      if (v.hidden) continue;
      const cs = geom.contours(v);
      if (!cs) {
        // font not loaded yet / missing: draw a placeholder at the anchor
        if (v.type === 'text') {
          const [X, Y] = this.toScreen([v.x, v.y]);
          ctx.fillStyle = col('--warn');
          ctx.textAlign = 'left';
          ctx.font = '12px system-ui';
          ctx.fillText(fonts.isLoading(v.font, v.style) ? `loading ${v.font}…` : `⚠ font "${v.font}" not found`, X, Y);
        }
        continue;
      }
      ctx.beginPath();
      for (const c of cs) {
        c.points.forEach((p, i) => {
          const [X, Y] = this.toScreen(p);
          if (i === 0) ctx.moveTo(X, Y);
          else ctx.lineTo(X, Y);
        });
        if (c.closed) ctx.closePath();
      }
      const closed = cs.length > 0 && cs.every((c) => c.closed);
      if (closed) {
        ctx.fillStyle = sel.has(v.id) ? col('--fill-sel') : col('--fill');
        ctx.fill('evenodd');
      }
      ctx.strokeStyle = sel.has(v.id) ? col('--accent') : closed ? col('--vector') : col('--vector-open');
      ctx.lineWidth = sel.has(v.id) ? 2 : 1.5;
      ctx.stroke();
    }

    // machine zero marker
    const z = zeroPoint(s);
    const [zx, zy] = this.toScreen(z);
    ctx.strokeStyle = '#e53935';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(zx, zy);
    ctx.lineTo(zx + 24, zy);
    ctx.stroke();
    ctx.strokeStyle = '#43a047';
    ctx.beginPath();
    ctx.moveTo(zx, zy);
    ctx.lineTo(zx, zy - 24);
    ctx.stroke();
    ctx.fillStyle = col('--text');
    ctx.beginPath();
    ctx.arc(zx, zy, 4, 0, Math.PI * 2);
    ctx.fill();

    // selection box + handles
    const sb = this.selectionBBox();
    if (sb) {
      const [a0, a1] = this.toScreen([sb.minX, sb.maxY]);
      const [b0, b1] = this.toScreen([sb.maxX, sb.minY]);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = col('--accent');
      ctx.lineWidth = 1;
      ctx.strokeRect(a0 - 0.5, a1 - 0.5, b0 - a0 + 1, b1 - a1 + 1);
      ctx.setLineDash([]);
      if (store.state.tool === 'select' && !this.selectionLocked()) {
        for (const [hx, hy] of this.handlePositions(sb)) {
          ctx.fillStyle = col('--panel');
          ctx.strokeStyle = col('--accent');
          ctx.fillRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
          ctx.strokeRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
        }
      }
      // dimensions
      ctx.fillStyle = col('--accent');
      ctx.font = '11px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(`${formatLength(sb.maxX - sb.minX, 3)}"`, (a0 + b0) / 2, a1 - 6);
      ctx.save();
      ctx.translate(b0 + 12, (a1 + b1) / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${formatLength(sb.maxY - sb.minY, 3)}"`, 0, 0);
      ctx.restore();
    }

    if (this.overlay) this.overlay(ctx, (p) => this.toScreen(p));
    this.renderToolOverlay(col);
  }

  private renderToolOverlay(col: (n: string) => string): void {
    const ctx = this.ctx;
    ctx.strokeStyle = col('--accent');
    ctx.lineWidth = 1.5;
    const d = this.drag;
    if (d?.kind === 'marquee') {
      const [a0, a1] = this.toScreen(d.a);
      const [b0, b1] = this.toScreen(d.b);
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(a0, a1, b0 - a0, b1 - a1);
      ctx.setLineDash([]);
    }
    if (d?.kind === 'create') {
      const cmds = this.createPreview(d.a, d.b);
      if (cmds) this.strokeCmds(cmds);
      const t = store.state.tool;
      ctx.fillStyle = col('--accent');
      ctx.font = '12px system-ui';
      ctx.textAlign = 'left';
      const [X, Y] = this.toScreen(d.b);
      const label =
        t === 'rect'
          ? `${formatLength(Math.abs(d.b[0] - d.a[0]), 3)}" × ${formatLength(Math.abs(d.b[1] - d.a[1]), 3)}"`
          : `r ${formatLength(Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]), 3)}"`;
      ctx.fillText(label, X + 10, Y - 10);
    }
    if (this.poly) {
      const pts = [...this.poly, this.cursor];
      ctx.beginPath();
      pts.forEach((p, i) => {
        const [X, Y] = this.toScreen(p);
        if (i === 0) ctx.moveTo(X, Y);
        else ctx.lineTo(X, Y);
      });
      ctx.stroke();
      this.drawNodeDots(this.poly);
    }
    if (this.pen) {
      const nodes = [...this.pen];
      if (!(this.drag?.kind === 'penHandle')) nodes.push({ p: this.cursor });
      this.strokeCmds(penToCmds(nodes, false));
      ctx.strokeStyle = col('--text-dim');
      ctx.lineWidth = 1;
      for (const n of this.pen) {
        for (const hnd of [n.hin, n.hout]) {
          if (!hnd) continue;
          const [a, b] = this.toScreen(n.p);
          const [c, dd] = this.toScreen(hnd);
          ctx.beginPath();
          ctx.moveTo(a, b);
          ctx.lineTo(c, dd);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(c, dd, 3, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      this.drawNodeDots(this.pen.map((n) => n.p));
    }
  }

  private drawNodeDots(pts: Vec2[]): void {
    const ctx = this.ctx;
    pts.forEach((p, i) => {
      const [X, Y] = this.toScreen(p);
      ctx.fillStyle = i === 0 ? '#e53935' : '#fff';
      ctx.strokeStyle = '#333';
      ctx.fillRect(X - 3.5, Y - 3.5, 7, 7);
      ctx.strokeRect(X - 3.5, Y - 3.5, 7, 7);
    });
  }

  private strokeCmds(cmds: PathCmd[]): void {
    const ctx = this.ctx;
    ctx.beginPath();
    for (const c of flattenPath(cmds, 0.5 / this.scale)) {
      c.points.forEach((p, i) => {
        const [X, Y] = this.toScreen(p);
        if (i === 0) ctx.moveTo(X, Y);
        else ctx.lineTo(X, Y);
      });
      if (c.closed) ctx.closePath();
    }
    ctx.stroke();
  }

  private imageFor(im: ImageRef): HTMLImageElement {
    let img = this.images.get(im.id);
    if (!img || img.src !== im.dataUrl) {
      img = new Image();
      img.onload = () => this.requestRender();
      img.src = im.dataUrl;
      this.images.set(im.id, img);
    }
    return img;
  }

  // ---------- selection helpers ----------
  selectionBBox(): BBox | null {
    const { design, selection } = store.state;
    let b: BBox | null = null;
    for (const id of selection) {
      const v = design.vectors.find((q) => q.id === id);
      const ib = v ? geom.bbox(v) : imageBBox(design.images.find((q) => q.id === id));
      if (ib) b = b ? bboxUnion(b, ib) : ib;
    }
    return b;
  }
  private selectionLocked(): boolean {
    const { design, selection } = store.state;
    return selection.some((id) => design.vectors.find((v) => v.id === id)?.locked);
  }
  private handlePositions(b: BBox): Vec2[] {
    return [this.toScreen([b.minX, b.minY]), this.toScreen([b.maxX, b.minY]), this.toScreen([b.maxX, b.maxY]), this.toScreen([b.minX, b.maxY])];
  }

  /** Top-most object under a screen point. */
  hitTest(sx: number, sy: number): string | null {
    const p = this.toWorld(sx, sy);
    const tol = 6 / this.scale;
    const { design } = store.state;
    for (let i = design.vectors.length - 1; i >= 0; i--) {
      const v = design.vectors[i];
      if (v.hidden) continue;
      const cs = geom.contours(v);
      const bb = geom.bbox(v);
      if (!cs || !bb) continue;
      if (p[0] < bb.minX - tol || p[0] > bb.maxX + tol || p[1] < bb.minY - tol || p[1] > bb.maxY + tol) continue;
      if (cs.some((c) => distToContour(p, c) <= tol)) return v.id;
      if (cs.every((c) => c.closed) && pointInContours(p, cs)) return v.id;
    }
    for (let i = design.images.length - 1; i >= 0; i--) {
      const im = design.images[i];
      if (im.hidden) continue;
      if (p[0] >= im.x && p[0] <= im.x + im.width && p[1] >= im.y && p[1] <= im.y + im.height) return im.id;
    }
    return null;
  }

  // ---------- input ----------
  private local(e: PointerEvent | WheelEvent | MouseEvent): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const [sx, sy] = this.local(e);
    if (e.ctrlKey || !e.shiftKey) {
      const before = this.toWorld(sx, sy);
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      this.scale = Math.max(1, Math.min(4000, this.scale * f));
      const after = this.toScreen(before);
      this.ox += sx - after[0];
      this.oy += sy - after[1];
    } else {
      this.ox -= e.deltaY;
    }
    this.requestRender();
  }

  private onDown(e: PointerEvent): void {
    this.el.focus();
    this.el.setPointerCapture(e.pointerId);
    const [sx, sy] = this.local(e);
    const wp = this.toWorld(sx, sy);
    const tool = store.state.tool;
    if (e.button === 1 || e.button === 2 || tool === 'pan' || this.spaceDown) {
      this.drag = { kind: 'pan', sx, sy, ox: this.ox, oy: this.oy };
      return;
    }
    if (tool === 'select') {
      // handle?
      const sb = this.selectionBBox();
      if (sb && !this.selectionLocked()) {
        const hs = this.handlePositions(sb);
        const hi = hs.findIndex(([hx, hy]) => Math.abs(hx - sx) <= HANDLE && Math.abs(hy - sy) <= HANDLE);
        if (hi >= 0) {
          const corners: Vec2[] = [[sb.minX, sb.minY], [sb.maxX, sb.minY], [sb.maxX, sb.maxY], [sb.minX, sb.maxY]];
          const { design, selection } = store.state;
          const uniform = selection.some((id) => {
            const v = design.vectors.find((q) => q.id === id);
            return v && (v.type === 'text' || (v.rotation ?? 0) % 180 !== 0);
          });
          this.drag = { kind: 'resize', anchor: corners[(hi + 2) % 4], box: sb, orig: design, ids: [...selection], uniform };
          return;
        }
      }
      const hit = this.hitTest(sx, sy);
      if (hit) {
        let sel = store.state.selection;
        if (e.shiftKey) sel = sel.includes(hit) ? sel.filter((i) => i !== hit) : [...sel, hit];
        else if (!sel.includes(hit)) sel = [hit];
        store.select(sel);
        if (sel.includes(hit)) this.drag = { kind: 'move', start: wp, orig: store.state.design, ids: sel, moved: false };
      } else {
        if (!e.shiftKey) store.select([]);
        this.drag = { kind: 'marquee', a: wp, b: wp, add: e.shiftKey };
      }
      this.requestRender();
      return;
    }
    const p = this.snapPt(wp, e);
    if (tool === 'rect' || tool === 'circle' || tool === 'polygon') {
      this.drag = { kind: 'create', a: p, b: p };
      return;
    }
    if (tool === 'line') {
      if (!this.poly) this.poly = [p];
      else if (this.poly.length >= 3 && this.nearScreen(p, this.poly[0])) this.finishPolyline(true);
      else this.poly.push(p);
      this.requestRender();
      return;
    }
    if (tool === 'pen') {
      if (this.pen && this.pen.length >= 2 && this.nearScreen(p, this.pen[0].p)) {
        this.finishPen(true);
        return;
      }
      const node: PenNode = { p };
      if (!this.pen) this.pen = [node];
      else this.pen.push(node);
      this.drag = { kind: 'penHandle', node };
      this.requestRender();
      return;
    }
    if (tool === 'text') {
      this.addText(p);
      return;
    }
  }

  private nearScreen(a: Vec2, b: Vec2): boolean {
    return Math.hypot(a[0] - b[0], a[1] - b[1]) * this.scale < 10;
  }

  private onMove(e: PointerEvent): void {
    const [sx, sy] = this.local(e);
    const wp = this.toWorld(sx, sy);
    this.cursor = store.state.tool === 'select' ? wp : this.snapPt(wp, e);
    this.onCursor(wp);
    const d = this.drag;
    if (!d) {
      if (this.poly || this.pen) this.requestRender();
      this.updateCursorStyle(sx, sy);
      return;
    }
    switch (d.kind) {
      case 'pan':
        this.ox = d.ox + (sx - d.sx);
        this.oy = d.oy + (sy - d.sy);
        break;
      case 'move': {
        const dx = this.snapLen(wp[0] - d.start[0], e);
        const dy = this.snapLen(wp[1] - d.start[1], e);
        if (!d.moved && Math.hypot(wp[0] - d.start[0], wp[1] - d.start[1]) * this.scale < 3) break;
        d.moved = true;
        store.preview(moveItems(d.orig, d.ids, dx, dy));
        break;
      }
      case 'resize': {
        const { anchor, box } = d;
        const w0 = box.maxX - box.minX || 1e-9;
        const h0 = box.maxY - box.minY || 1e-9;
        let sxF = Math.max(0.01, Math.abs(wp[0] - anchor[0]) / w0);
        let syF = Math.max(0.01, Math.abs(wp[1] - anchor[1]) / h0);
        if (d.uniform || e.shiftKey) sxF = syF = Math.max(sxF, syF);
        store.preview(scaleItems(d.orig, d.ids, anchor, sxF, syF));
        break;
      }
      case 'marquee':
        d.b = wp;
        break;
      case 'create':
        d.b = this.snapPt(wp, e);
        break;
      case 'penHandle': {
        const n = d.node;
        const p = this.snapPt(wp, e);
        if (Math.hypot(p[0] - n.p[0], p[1] - n.p[1]) * this.scale > 3) {
          n.hout = p;
          n.hin = [2 * n.p[0] - p[0], 2 * n.p[1] - p[1]];
        }
        break;
      }
    }
    this.requestRender();
  }

  private onUp(_e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'move' && d.moved) store.commitFrom(d.orig);
    if (d.kind === 'resize') store.commitFrom(d.orig);
    if (d.kind === 'marquee') {
      const box: BBox = { minX: Math.min(d.a[0], d.b[0]), maxX: Math.max(d.a[0], d.b[0]), minY: Math.min(d.a[1], d.b[1]), maxY: Math.max(d.a[1], d.b[1]) };
      if ((box.maxX - box.minX) * this.scale > 3) {
        const { design } = store.state;
        const inside = (b: BBox | null) => !!b && b.minX >= box.minX && b.maxX <= box.maxX && b.minY >= box.minY && b.maxY <= box.maxY;
        const ids = [
          ...design.vectors.filter((v) => !v.hidden && inside(geom.bbox(v))).map((v) => v.id),
          ...design.images.filter((im) => !im.hidden && inside(imageBBox(im))).map((im) => im.id),
        ];
        store.select(d.add ? [...new Set([...store.state.selection, ...ids])] : ids);
      }
    }
    if (d.kind === 'create') this.finishCreate(d.a, d.b);
    this.requestRender();
  }

  private updateCursorStyle(sx: number, sy: number): void {
    const tool = store.state.tool;
    let c = 'default';
    if (tool === 'pan' || this.spaceDown) c = 'grab';
    else if (tool !== 'select') c = 'crosshair';
    else {
      const sb = this.selectionBBox();
      if (sb && this.handlePositions(sb).some(([hx, hy]) => Math.abs(hx - sx) <= HANDLE && Math.abs(hy - sy) <= HANDLE)) c = 'nwse-resize';
      else if (this.hitTest(sx, sy)) c = 'move';
    }
    this.el.style.cursor = c;
  }

  // ---------- creating shapes ----------
  private createPreview(a: Vec2, b: Vec2): PathCmd[] | null {
    const v = this.shapeFromDrag(a, b);
    if (!v) return null;
    return geomPreview(v);
  }

  private shapeFromDrag(a: Vec2, b: Vec2): Vector | null {
    const tool = store.state.tool;
    if (tool === 'rect') {
      const w = Math.abs(b[0] - a[0]);
      const hh = Math.abs(b[1] - a[1]);
      if (w <= 0 || hh <= 0) return null;
      return { id: newId(), type: 'rect', x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: w, height: hh };
    }
    const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (r <= 0) return null;
    if (tool === 'circle') return { id: newId(), type: 'ellipse', cx: a[0], cy: a[1], rx: r, ry: r };
    if (tool === 'polygon') {
      const v: PolygonVector = { id: newId(), type: 'polygon', cx: a[0], cy: a[1], r, sides: this.options.polygonSides };
      if (this.options.star) v.starInner = this.options.starInner;
      return v;
    }
    return null;
  }

  private finishCreate(a: Vec2, b: Vec2): void {
    const v = this.shapeFromDrag(a, b);
    if (!v || Math.hypot(b[0] - a[0], b[1] - a[1]) * this.scale < 3) return;
    this.addVector(v);
  }

  addVector(v: Vector): void {
    store.commit((d) => ({ ...d, vectors: [...d.vectors, v] }));
    store.select([v.id]);
    store.setTool('select');
  }

  private addText(p: Vec2): void {
    const fam = fonts.has(this.options.lastFont) ? this.options.lastFont : fonts.families()[0] ?? 'Roboto';
    this.addVector({ id: newId(), type: 'text', text: 'TEXT', font: fam, style: this.options.lastFontStyle, size: this.options.lastTextSize, x: p[0], y: p[1], align: 'left' });
    // focus the text box in the properties panel
    setTimeout(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('textarea.text-edit');
      ta?.focus();
      ta?.select();
    }, 50);
  }

  /** Enter / double-click: finish polyline or pen path. */
  finishShape(): void {
    if (this.poly) this.finishPolyline(false);
    else if (this.pen) this.finishPen(false);
  }
  cancelShape(): void {
    this.poly = null;
    this.pen = null;
    this.drag = null;
    this.requestRender();
  }
  get drawing(): boolean {
    return !!(this.poly || this.pen);
  }

  private finishPolyline(closed: boolean): void {
    const pts = this.poly;
    this.poly = null;
    if (!pts) return;
    // dblclick adds a duplicate final point: remove consecutive duplicates
    const clean = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-9);
    if (clean.length < 2) return this.requestRender();
    this.addVector({ id: newId(), type: 'polyline', points: clean.map((p) => [p[0], p[1]]), closed: closed && clean.length >= 3 });
  }

  private finishPen(closed: boolean): void {
    const nodes = this.pen;
    this.pen = null;
    if (!nodes) return;
    const clean = nodes.filter((n, i) => i === 0 || Math.hypot(n.p[0] - nodes[i - 1].p[0], n.p[1] - nodes[i - 1].p[1]) > 1e-9 || n.hout);
    if (clean.length < 2) return this.requestRender();
    const v: PathVector = { id: newId(), type: 'path', d: serializePathData(penToCmds(clean, closed && clean.length >= 2)) };
    this.addVector(v);
  }
}

function isTyping(): boolean {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
}

function geomPreview(v: Vector): PathCmd[] | null {
  // re-use the real geometry so the preview matches the result exactly
  const cs = geom.contours(v);
  if (!cs) return null;
  const out: PathCmd[] = [];
  for (const c of cs) {
    c.points.forEach((p, i) => out.push({ c: i === 0 ? 'M' : 'L', p }));
    if (c.closed) out.push({ c: 'Z' });
  }
  return out;
}

export function penToCmds(nodes: PenNode[], closed: boolean): PathCmd[] {
  if (!nodes.length) return [];
  const out: PathCmd[] = [{ c: 'M', p: nodes[0].p }];
  const seg = (a: PenNode, b: PenNode) => {
    if (!a.hout && !b.hin) out.push({ c: 'L', p: b.p });
    else out.push({ c: 'C', c1: a.hout ?? a.p, c2: b.hin ?? b.p, p: b.p });
  };
  for (let i = 1; i < nodes.length; i++) seg(nodes[i - 1], nodes[i]);
  if (closed) {
    seg(nodes[nodes.length - 1], nodes[0]);
    out.push({ c: 'Z' });
  }
  return out;
}

export function imageBBox(im: ImageRef | undefined): BBox | null {
  return im ? { minX: im.x, minY: im.y, maxX: im.x + im.width, maxY: im.y + im.height } : null;
}

export function moveItems(d: Design, ids: string[], dx: number, dy: number): Design {
  const set = new Set(ids);
  return {
    ...d,
    vectors: d.vectors.map((v) => (set.has(v.id) && !v.locked ? translateVector(v, dx, dy) : v)),
    images: d.images.map((im) => (set.has(im.id) ? { ...im, x: im.x + dx, y: im.y + dy } : im)),
  };
}

/** Scale selected items about an anchor point (design coords). */
export function scaleItems(d: Design, ids: string[], anchor: Vec2, sx: number, sy: number): Design {
  const set = new Set(ids);
  return {
    ...d,
    vectors: d.vectors.map((v) => {
      if (!set.has(v.id) || v.locked) return v;
      const lb = geom.localBBox(v);
      if (!lb) return v;
      const cx = (lb.minX + lb.maxX) / 2;
      const cy = (lb.minY + lb.maxY) / 2;
      let nv = resizeVector(v, (lb.maxX - lb.minX) * sx, (lb.maxY - lb.minY) * sy, fonts);
      const tx = anchor[0] + (cx - anchor[0]) * sx;
      const ty = anchor[1] + (cy - anchor[1]) * sy;
      nv = translateVector(nv, tx - cx, ty - cy);
      return nv;
    }),
    images: d.images.map((im) =>
      set.has(im.id) ? { ...im, x: anchor[0] + (im.x - anchor[0]) * sx, y: anchor[1] + (im.y - anchor[1]) * sy, width: im.width * sx, height: im.height * sy } : im,
    ),
  };
}
