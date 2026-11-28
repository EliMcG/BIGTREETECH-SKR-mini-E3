/** Top bar, tool palette, right-hand panels and status bar. */
import type { BorderStyle, BorderVector, Design, Stock, TextAlign, Vector, ZeroXY } from '../core/design';
import { newId } from '../core/design';
import { machineOf } from '../core/machine';
import { machinesCached, machinesDialog, useMachine } from './machinesDialog';
import { convertToPath, resizeVector, translateVector } from '../core/shapes';
import { formatLength } from '../core/units';
import type { DesignCanvas } from './canvas';
import { imageBBox, moveItems } from './canvas';
import { button, h, lengthInput, numberInput, row, select } from './dom';
import { fonts } from './fontsClient';
import { geom } from './geomCache';
import { ToolName, store } from './store';

const TOOLS: { id: ToolName; label: string; icon: string; key: string; help: string }[] = [
  { id: 'select', label: 'Select', icon: '⬉', key: 'V', help: 'Click to select, drag to move, drag corners to resize. Shift+click adds to selection.' },
  { id: 'rect', label: 'Rectangle', icon: '▭', key: 'R', help: 'Drag from one corner to the other.' },
  { id: 'circle', label: 'Circle', icon: '◯', key: 'C', help: 'Drag from the centre outwards.' },
  { id: 'polygon', label: 'Polygon / Star', icon: '⬡', key: 'P', help: 'Drag from the centre. Set sides / star in the bar above.' },
  { id: 'line', label: 'Line', icon: '╱', key: 'L', help: 'Click points. Double-click or Enter to finish; click the first point to close.' },
  { id: 'pen', label: 'Curve (Bezier)', icon: '✒', key: 'B', help: 'Click = sharp corner, click-and-drag = smooth curve point. Enter to finish, click first point to close.' },
  { id: 'text', label: 'Text', icon: 'T', key: 'T', help: 'Click where the text should start (baseline).' },
  { id: 'pan', label: 'Pan', icon: '✋', key: 'H', help: 'Drag to move the view. (Also: middle mouse, or hold Space.) Scroll to zoom.' },
];

export function toolKeyMap(): Record<string, ToolName> {
  return Object.fromEntries(TOOLS.map((t) => [t.key.toLowerCase(), t.id]));
}

export function buildToolbar(el: HTMLElement): void {
  const render = () => {
    el.innerHTML = '';
    for (const t of TOOLS) {
      el.append(h('button', { class: 'tool' + (store.state.tool === t.id ? ' active' : ''), title: `${t.label} (${t.key})\n${t.help}`, onclick: () => { if (store.state.view !== '2d') store.setView('2d'); store.setTool(t.id); } }, h('span', { class: 'ti' }, t.icon), h('span', { class: 'tl' }, t.label.split(' ')[0])));
    }
  };
  store.subscribe((_s, k) => k === 'tool' && render());
  render();
}

export function buildToolOptions(el: HTMLElement, canvas: DesignCanvas): void {
  const render = () => {
    el.innerHTML = '';
    const o = canvas.options;
    const t = TOOLS.find((x) => x.id === store.state.tool)!;
    el.append(h('span', { class: 'tool-help' }, t.help));
    if (store.state.tool === 'polygon') {
      el.append(
        h('label', {}, 'Sides ', numberInput(o.polygonSides, (v) => { o.polygonSides = v; render(); }, { min: 3, max: 64, integer: true })),
        h('label', {}, h('input', { type: 'checkbox', checked: o.star, onchange: (e: Event) => { o.star = (e.target as HTMLInputElement).checked; render(); } }), ' Star'),
        ...(o.star ? [h('label', {}, 'Inner ', numberInput(o.starInner, (v) => (o.starInner = v), { min: 0.05, max: 0.95, title: 'inner radius as a fraction of outer (0.38 = classic star)' }))] : []),
      );
    }
    el.append(
      h('span', { class: 'spacer' }),
      h('label', { title: 'Snap points and moves to this grid. Hold Alt to temporarily ignore.' }, h('input', { type: 'checkbox', checked: o.snap, onchange: (e: Event) => (o.snap = (e.target as HTMLInputElement).checked) }), ' Snap '),
      select(String(o.snapStep), [['0.015625', '1/64"'], ['0.03125', '1/32"'], ['0.0625', '1/16"'], ['0.125', '1/8"'], ['0.25', '1/4"'], ['0.5', '1/2"'], ['1', '1"']], (v) => (o.snapStep = Number(v))),
    );
  };
  store.subscribe((_s, k) => k === 'tool' && render());
  render();
}

// ---------------- right panel ----------------

/** Rebuild a panel but keep keyboard focus / caret in the same field. */
function rebuildKeepingFocus(el: HTMLElement, build: () => void): void {
  const a = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const key = a && el.contains(a) ? a.dataset.k : undefined;
  const sel = key && 'selectionStart' in a! ? [a!.selectionStart, a!.selectionEnd] : null;
  build();
  if (key) {
    const n = el.querySelector<HTMLInputElement>(`[data-k="${key}"]`);
    if (n) {
      n.focus();
      if (sel && n.setSelectionRange) n.setSelectionRange(sel[0] ?? 0, sel[1] ?? 0);
    }
  }
}

function keyed<T extends HTMLElement>(el: T, k: string): T {
  el.dataset.k = k;
  return el;
}

function section(title: string, ...children: (Node | null | false)[]): HTMLElement {
  return h('div', { class: 'section' }, h('div', { class: 'section-title' }, title), ...children);
}

function updateStock(patch: Partial<Stock>): void {
  store.commit((d) => ({ ...d, stock: { ...d.stock, ...patch } }));
}

function stockSection(d: Design, canvas: DesignCanvas): HTMLElement {
  const s = d.stock;
  const m = machineOf(d);
  const warn: string[] = [];
  if (s.width > m.workX) warn.push(`Width is more than the machine's X travel (${m.workX}").`);
  if (s.height > m.workY) warn.push(`Height is more than the machine's Y travel (${m.workY}").`);
  if (s.thickness > m.workZ) warn.push(`Thickness is more than the machine's Z travel (${m.workZ}").`);
  const machines = machinesCached();
  const machineOpts: [string, string][] = machines.map((x) => [x.id, x.name]);
  if (!machines.some((x) => x.id === m.id)) machineOpts.unshift([m.id, m.name + ' (from file)']);
  return section(
    'Stock (material)',
    row('Machine', select(m.id, machineOpts, (id) => { const mm = machines.find((x) => x.id === id); if (mm) useMachine(mm); }), button('⚙', () => void machinesDialog(), { title: 'Add or edit machines', class: 'icon' })),
    row('Width X', keyed(lengthInput(s.width, (v) => { updateStock({ width: v }); canvas.fit(); }, { min: 0.01 }), 'sw')),
    row('Height Y', keyed(lengthInput(s.height, (v) => { updateStock({ height: v }); canvas.fit(); }, { min: 0.01 }), 'sh')),
    row('Thickness', keyed(lengthInput(s.thickness, (v) => updateStock({ thickness: v }), { min: 0.01 }), 'st')),
    row('Material', keyed(h('input', { type: 'text', value: s.material, onchange: (e: Event) => updateStock({ material: (e.target as HTMLInputElement).value }) }), 'sm')),
    row('XY zero', select<ZeroXY>(s.zeroXY, [['lower-left', 'Lower-left corner'], ['lower-right', 'Lower-right corner'], ['upper-left', 'Upper-left corner'], ['upper-right', 'Upper-right corner'], ['center', 'Centre of stock']], (v) => updateStock({ zeroXY: v }))),
    row('Z zero', select(s.zeroZ, [['top', 'Top of stock'], ['bottom', 'Bottom (spoilboard)']], (v) => updateStock({ zeroZ: v as Stock['zeroZ'] }))),
    h('div', { class: 'hint' }, 'Red/green arrows on the drawing show where you will zero the machine.'),
    ...warn.map((w) => h('div', { class: 'warn' }, '⚠ ' + w)),
    h('div', { class: 'btns' }, button('+ Border', () => addBorder()), button('Zoom to stock', () => canvas.fit())),
  );
}

function addBorder(): void {
  const s = store.state.design.stock;
  const inset = Math.min(0.5, s.width / 8, s.height / 8);
  const v: BorderVector = { id: newId(), name: 'Border', type: 'border', x: inset, y: inset, width: s.width - 2 * inset, height: s.height - 2 * inset, style: 'rounded', corner: Math.min(0.75, s.height / 6) };
  store.commit((d) => ({ ...d, vectors: [...d.vectors, v] }));
  store.select([v.id]);
}

function patchVector(id: string, f: (v: Vector) => Vector): void {
  store.commit((d) => ({ ...d, vectors: d.vectors.map((v) => (v.id === id ? f(v) : v)) }));
}

function vectorSection(v: Vector, canvas: DesignCanvas): HTMLElement {
  const lb = geom.localBBox(v);
  const b = geom.bbox(v);
  const parts: (HTMLElement | null)[] = [];
  const typeName: Record<Vector['type'], string> = { rect: 'Rectangle', ellipse: 'Circle / ellipse', polygon: 'Polygon', polyline: 'Line', path: 'Curve / path', text: 'Text', border: 'Border' };
  parts.push(row('Name', keyed(h('input', { type: 'text', value: v.name ?? '', placeholder: typeName[v.type], onchange: (e: Event) => patchVector(v.id, (q) => ({ ...q, name: (e.target as HTMLInputElement).value || undefined })) }), 'name')));

  if (v.type === 'text') {
    const ta = keyed(h('textarea', { class: 'text-edit', rows: 2, value: v.text }) as HTMLTextAreaElement, 'text');
    let t: ReturnType<typeof setTimeout> | null = null;
    ta.addEventListener('input', () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => patchVector(v.id, (q) => ({ ...q, text: ta.value }) as Vector), 250);
    });
    ta.addEventListener('keydown', (e) => e.stopPropagation());
    const fams = fonts.families();
    const famSel = select(v.font, fams.includes(v.font) ? fams : [v.font, ...fams], (f) => {
      const styles = fonts.styles(f);
      const style = styles.includes(v.style ?? 'Regular') ? v.style : styles.includes('Regular') ? 'Regular' : styles[0];
      canvas.options.lastFont = f;
      canvas.options.lastFontStyle = style ?? 'Regular';
      patchVector(v.id, (q) => ({ ...q, font: f, style }) as Vector);
    });
    famSel.classList.add('font-select');
    const styles = fonts.styles(v.font);
    parts.push(
      row('Text', ta),
      row('Font', famSel),
      styles.length > 1 ? row('Style', select(v.style ?? 'Regular', styles, (st) => patchVector(v.id, (q) => ({ ...q, style: st }) as Vector))) : null,
      !fonts.has(v.font) ? h('div', { class: 'warn' }, `⚠ Font "${v.font}" isn't installed on this computer.`) : null,
      row('Letter height', keyed(lengthInput(v.size, (s) => { canvas.options.lastTextSize = s; patchVector(v.id, (q) => ({ ...q, size: s }) as Vector); }, { min: 0.01, title: 'Height of a CAPITAL letter, inches' }), 'size')),
      row('Align', select<TextAlign>(v.align ?? 'left', ['left', 'center', 'right'], (a) => patchVector(v.id, (q) => alignTextKeepPlace(q, a)))),
      row('Letter spacing', keyed(lengthInput(v.letterSpacing ?? 0, (s) => patchVector(v.id, (q) => ({ ...q, letterSpacing: s }) as Vector), { title: 'Extra space between letters, inches (can be negative)' }), 'ls')),
      v.text.includes('\n') ? row('Line spacing', keyed(numberInput(v.lineSpacing ?? 1.5, (s) => patchVector(v.id, (q) => ({ ...q, lineSpacing: s }) as Vector), { min: 0.5, max: 5, title: 'Distance between lines, × letter height' }), 'lsp')) : null,
    );
  }
  if (lb && b) {
    const cx = (lb.minX + lb.maxX) / 2, cy = (lb.minY + lb.maxY) / 2;
    const w = lb.maxX - lb.minX, hh = lb.maxY - lb.minY;
    const lockAspect = v.type === 'text';
    parts.push(
      row('Centre X', keyed(lengthInput(cx, (x) => patchVector(v.id, (q) => translateVector(q, x - cx, 0))), 'cx')),
      row('Centre Y', keyed(lengthInput(cy, (y) => patchVector(v.id, (q) => translateVector(q, 0, y - cy))), 'cy')),
      row('Width', keyed(lengthInput(w, (nw) => patchVector(v.id, (q) => resizeVector(q, nw, lockAspect ? (hh * nw) / w : hh, fonts)), { min: 0.001 }), 'w')),
      row('Height', keyed(lengthInput(hh, (nh) => patchVector(v.id, (q) => resizeVector(q, lockAspect ? (w * nh) / hh : w, nh, fonts)), { min: 0.001 }), 'h')),
      row('Rotation°', keyed(numberInput(v.rotation ?? 0, (r) => patchVector(v.id, (q) => ({ ...q, rotation: r || undefined })), { min: -360, max: 360 }), 'rot')),
    );
    if (v.rotation) parts.push(h('div', { class: 'hint' }, 'Width/Height are measured before rotation.'));
  }
  switch (v.type) {
    case 'rect':
      parts.push(row('Corner radius', keyed(lengthInput(v.cornerRadius ?? 0, (r) => patchVector(v.id, (q) => ({ ...q, cornerRadius: r || undefined }) as Vector), { min: 0 }), 'cr')));
      break;
    case 'polygon':
      parts.push(
        row('Sides / points', keyed(numberInput(v.sides, (n) => patchVector(v.id, (q) => ({ ...q, sides: n }) as Vector), { min: 3, max: 64, integer: true }), 'sides')),
        row('Star', h('input', { type: 'checkbox', checked: !!v.starInner, onchange: (e: Event) => patchVector(v.id, (q) => ({ ...q, starInner: (e.target as HTMLInputElement).checked ? 0.45 : undefined }) as Vector) })),
        v.starInner ? row('Star inner', keyed(numberInput(v.starInner, (n) => patchVector(v.id, (q) => ({ ...q, starInner: n }) as Vector), { min: 0.05, max: 0.95 }), 'si')) : null,
      );
      break;
    case 'polyline':
      parts.push(row('Closed', h('input', { type: 'checkbox', checked: v.closed, onchange: (e: Event) => patchVector(v.id, (q) => ({ ...q, closed: (e.target as HTMLInputElement).checked }) as Vector) })));
      break;
    case 'border':
      parts.push(
        row('Style', select<BorderStyle>(v.style, [['plain', 'Plain'], ['rounded', 'Rounded corners'], ['chamfered', 'Chamfered (cut) corners'], ['notched', 'Notched corners'], ['scalloped', 'Scalloped (cove) corners']], (st) => patchVector(v.id, (q) => ({ ...q, style: st }) as Vector))),
        row('Corner size', keyed(lengthInput(v.corner, (c) => patchVector(v.id, (q) => ({ ...q, corner: c }) as Vector), { min: 0 }), 'corner')),
        row('Double line gap', keyed(lengthInput(v.double ?? 0, (g) => patchVector(v.id, (q) => ({ ...q, double: g || undefined }) as Vector), { min: 0, title: '0 = single line' }), 'dbl')),
      );
      break;
  }
  const err = geom.error(v);
  if (err) parts.push(h('div', { class: 'warn' }, '⚠ ' + err));
  const open = geom.contours(v)?.some((c) => !c.closed);
  if (open) parts.push(h('div', { class: 'hint' }, 'Open shape — fine for engraving along a line; pockets and cut-outs need closed shapes.'));
  parts.push(
    h(
      'div',
      { class: 'btns' },
      button('Centre on stock', () => centerOnStock([v.id], true, true)),
      button('↔', () => centerOnStock([v.id], true, false), { title: 'Centre left-right' }),
      button('↕', () => centerOnStock([v.id], false, true), { title: 'Centre up-down' }),
      v.type !== 'path' ? button('To path', () => toPath(v), { title: 'Convert to an editable path (text becomes outlines)' }) : null,
    ),
  );
  return section(typeName[v.type], ...parts);
}

/** Changing alignment shouldn't make the text jump: move the anchor so the ink stays put. */
function alignTextKeepPlace(q: Vector, a: TextAlign): Vector {
  if (q.type !== 'text') return q;
  const b = geom.localBBox(q);
  if (!b) return { ...q, align: a };
  const x = a === 'left' ? b.minX : a === 'center' ? (b.minX + b.maxX) / 2 : b.maxX;
  return { ...q, align: a, x };
}

function toPath(v: Vector): void {
  const p = convertToPath(v, fonts);
  if (!p) return store.toast('Font not loaded yet — try again in a second.', 'warn');
  patchVector(v.id, () => p);
}

export function centerOnStock(ids: string[], horiz: boolean, vert: boolean): void {
  const d = store.state.design;
  let bb: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  for (const id of ids) {
    const v = d.vectors.find((q) => q.id === id);
    const b = v ? geom.bbox(v) : imageBBox(d.images.find((q) => q.id === id));
    if (b) bb = bb ? { minX: Math.min(bb.minX, b.minX), minY: Math.min(bb.minY, b.minY), maxX: Math.max(bb.maxX, b.maxX), maxY: Math.max(bb.maxY, b.maxY) } : b;
  }
  if (!bb) return;
  const dx = horiz ? d.stock.width / 2 - (bb.minX + bb.maxX) / 2 : 0;
  const dy = vert ? d.stock.height / 2 - (bb.minY + bb.maxY) / 2 : 0;
  store.commit((dd) => moveItems(dd, ids, dx, dy));
}

function alignSelected(ids: string[], mode: 'left' | 'hcenter' | 'right' | 'bottom' | 'vcenter' | 'top'): void {
  const d = store.state.design;
  const boxes = ids.map((id) => {
    const v = d.vectors.find((q) => q.id === id);
    return { id, b: v ? geom.bbox(v) : imageBBox(d.images.find((q) => q.id === id)) };
  }).filter((x) => x.b) as { id: string; b: NonNullable<ReturnType<typeof geom.bbox>> }[];
  if (boxes.length < 2) return;
  const all = { minX: Math.min(...boxes.map((x) => x.b.minX)), maxX: Math.max(...boxes.map((x) => x.b.maxX)), minY: Math.min(...boxes.map((x) => x.b.minY)), maxY: Math.max(...boxes.map((x) => x.b.maxY)) };
  let nd = d;
  for (const { id, b } of boxes) {
    let dx = 0, dy = 0;
    if (mode === 'left') dx = all.minX - b.minX;
    if (mode === 'right') dx = all.maxX - b.maxX;
    if (mode === 'hcenter') dx = (all.minX + all.maxX) / 2 - (b.minX + b.maxX) / 2;
    if (mode === 'bottom') dy = all.minY - b.minY;
    if (mode === 'top') dy = all.maxY - b.maxY;
    if (mode === 'vcenter') dy = (all.minY + all.maxY) / 2 - (b.minY + b.maxY) / 2;
    nd = moveItems(nd, [id], dx, dy);
  }
  store.commit(() => nd);
}

function imageSection(id: string): HTMLElement | null {
  const im = store.state.design.images.find((q) => q.id === id);
  if (!im) return null;
  const patch = (p: Partial<typeof im>) => store.commit((d) => ({ ...d, images: d.images.map((q) => (q.id === id ? { ...q, ...p } : q)) }));
  const aspect = im.height / im.width;
  return section(
    'Reference picture',
    row('Left X', keyed(lengthInput(im.x, (x) => patch({ x })), 'ix')),
    row('Bottom Y', keyed(lengthInput(im.y, (y) => patch({ y })), 'iy')),
    row('Width', keyed(lengthInput(im.width, (w) => patch({ width: w, height: w * aspect }), { min: 0.01 }), 'iw')),
    row('Opacity', h('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: im.opacity ?? 0.5, onchange: (e: Event) => patch({ opacity: Number((e.target as HTMLInputElement).value) }) })),
    h('div', { class: 'hint' }, 'Pictures are only a guide for drawing; they are never cut.'),
  );
}

function selectionSection(canvas: DesignCanvas): HTMLElement | null {
  const { design, selection } = store.state;
  if (!selection.length) return null;
  if (selection.length === 1) {
    const v = design.vectors.find((q) => q.id === selection[0]);
    return v ? vectorSection(v, canvas) : imageSection(selection[0]);
  }
  const b = canvas.selectionBBox();
  return section(
    `${selection.length} objects selected`,
    b ? h('div', { class: 'hint' }, `Overall ${formatLength(b.maxX - b.minX, 3)}" × ${formatLength(b.maxY - b.minY, 3)}"`) : null,
    h(
      'div',
      { class: 'btns' },
      button('⇤', () => alignSelected(selection, 'left'), { title: 'Align left edges' }),
      button('↔', () => alignSelected(selection, 'hcenter'), { title: 'Align centres (left-right)' }),
      button('⇥', () => alignSelected(selection, 'right'), { title: 'Align right edges' }),
      button('⤒', () => alignSelected(selection, 'top'), { title: 'Align tops' }),
      button('↕', () => alignSelected(selection, 'vcenter'), { title: 'Align middles (up-down)' }),
      button('⤓', () => alignSelected(selection, 'bottom'), { title: 'Align bottoms' }),
    ),
    h('div', { class: 'btns' }, button('Centre group on stock', () => centerOnStock(selection, true, true))),
  );
}

function objectsSection(): HTMLElement {
  const { design, selection } = store.state;
  const sel = new Set(selection);
  const list = h('div', { class: 'obj-list' });
  const label = (v: Vector) => v.name ?? (v.type === 'text' ? `“${v.text.slice(0, 24)}”` : v.type === 'ellipse' ? 'Circle' : v.type[0].toUpperCase() + v.type.slice(1));
  const toggle = (id: string, key: 'hidden' | 'locked') =>
    store.commit((d) => ({ ...d, vectors: d.vectors.map((v) => (v.id === id ? { ...v, [key]: !v[key] || undefined } : v)), images: d.images.map((im) => (im.id === id && key === 'hidden' ? { ...im, hidden: !im.hidden || undefined } : im)) }));
  const item = (id: string, text: string, hidden?: boolean, locked?: boolean, isImage = false) =>
    h(
      'div',
      { class: 'obj' + (sel.has(id) ? ' sel' : '') + (hidden ? ' hidden' : ''), onclick: (e: MouseEvent) => store.select(e.shiftKey ? (sel.has(id) ? selection.filter((x) => x !== id) : [...selection, id]) : [id]) },
      h('span', { class: 'obj-name' }, text),
      h('button', { class: 'icon', title: hidden ? 'Show' : 'Hide', onclick: (e: MouseEvent) => { e.stopPropagation(); toggle(id, 'hidden'); } }, hidden ? '◌' : '👁'),
      isImage ? null : h('button', { class: 'icon', title: locked ? 'Unlock' : 'Lock (prevents moving)', onclick: (e: MouseEvent) => { e.stopPropagation(); toggle(id, 'locked'); } }, locked ? '🔒' : '🔓'),
    );
  for (const v of [...design.vectors].reverse()) list.append(item(v.id, label(v), v.hidden, v.locked));
  for (const im of [...design.images].reverse()) list.append(item(im.id, '🖼 ' + (im.name ?? 'Picture'), im.hidden, undefined, true));
  if (!design.vectors.length && !design.images.length) list.append(h('div', { class: 'hint' }, 'Nothing drawn yet. Pick a tool on the left, or paste a picture (Ctrl+V).'));
  return section(`Objects (${design.vectors.length + design.images.length})`, list);
}

export function buildRightPanel(el: HTMLElement, canvas: DesignCanvas, renderToolpaths: (into: HTMLElement) => void, renderRelief: (into: HTMLElement) => void): void {
  const tabs = h('div', { class: 'tabs' });
  const body = h('div', { class: 'panel-body' });
  el.append(tabs, body);
  const render = () => {
    tabs.innerHTML = '';
    for (const [id, label] of [['design', 'Design'], ['relief', '3D Relief'], ['toolpaths', 'Toolpaths']] as const) {
      tabs.append(h('button', { class: 'tab' + (store.state.panel === id ? ' active' : ''), onclick: () => { store.setPanel(id); if (id === 'design' && store.state.view !== '2d') store.setView('2d'); } }, label));
    }
    rebuildKeepingFocus(body, () => {
      body.innerHTML = '';
      if (store.state.panel === 'toolpaths') return renderToolpaths(body);
      if (store.state.panel === 'relief') return renderRelief(body);
      const sel = selectionSection(canvas);
      if (sel) body.append(sel);
      body.append(stockSection(store.state.design, canvas), objectsSection());
    });
  };
  let pending = false;
  store.subscribe((_s, k) => {
    if (k === 'design' || k === 'selection' || k === 'fonts' || k === 'file' || k === 'panel' || k === 'cam') {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        render();
      });
    }
  });
  render();
}

// ---------------- vector clipboard / misc actions ----------------
let clip: Vector[] = [];

export const actions = {
  deleteSelected() {
    const ids = new Set(store.state.selection);
    if (!ids.size) return;
    store.commit((d) => ({ ...d, vectors: d.vectors.filter((v) => !ids.has(v.id) || v.locked), images: d.images.filter((im) => !ids.has(im.id)) }));
  },
  copy() {
    const ids = new Set(store.state.selection);
    clip = store.state.design.vectors.filter((v) => ids.has(v.id));
    return clip.length > 0;
  },
  paste(offset = 0.25) {
    if (!clip.length) return false;
    const copies = clip.map((v) => translateVector({ ...v, id: newId(), locked: undefined }, offset, -offset));
    store.commit((d) => ({ ...d, vectors: [...d.vectors, ...copies] }));
    store.select(copies.map((v) => v.id));
    clip = copies;
    return true;
  },
  duplicate() {
    if (actions.copy()) actions.paste();
  },
  selectAll() {
    store.select(store.state.design.vectors.filter((v) => !v.hidden).map((v) => v.id));
  },
  nudge(dx: number, dy: number) {
    if (!store.state.selection.length) return;
    store.commit((d) => moveItems(d, store.state.selection, dx, dy));
  },
  order(toFront: boolean) {
    const ids = new Set(store.state.selection);
    store.commit((d) => {
      const a = d.vectors.filter((v) => ids.has(v.id));
      const b = d.vectors.filter((v) => !ids.has(v.id));
      return { ...d, vectors: toFront ? [...b, ...a] : [...a, ...b] };
    });
  },
};
