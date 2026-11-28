/** Right-hand "Toolpaths" tab: create/edit toolpaths, tools, safety checks, simulate, export. */
import type { Design, DrillToolpath, Finish3DToolpath, PocketToolpath, ProfileToolpath, Rough3DToolpath, Toolpath, VCarveToolpath } from '../core/design';
import { defaultCam, newId } from '../core/design';
import { Material, Tool, ToolType, cloneDefaultTools, makeTool, maxCutDepth, suggestFeeds } from '../core/tools';
import { machineOf } from '../core/machine';
import { formatDuration } from '../core/cam/estimate';
import { formatLength } from '../core/units';
import { api } from './api';
import { cam } from './cam';
import { modal } from './dialogs';
import { button, h, lengthInput, numberInput, row, select } from './dom';
import { store } from './store';

export const tpUi = { selected: null as string | null, toolOpen: null as string | null };

function patchTp(id: string, p: Partial<Toolpath>): void {
  store.commit((d) => ({ ...d, toolpaths: d.toolpaths.map((t) => (t.id === id ? ({ ...t, ...p } as Toolpath) : t)) }));
}
function patchTool(id: string, p: Partial<Tool>): void {
  store.commit((d) => ({ ...d, tools: d.tools.map((t) => (t.id === id ? { ...t, ...p } : t)) }));
}

function pickTool(d: Design, prefer: string[], type?: Tool['type']): string {
  for (const id of prefer) if (d.tools.some((t) => t.id === id)) return id;
  return (d.tools.find((t) => !type || t.type === type) ?? d.tools[0])?.id ?? '';
}

export function addToolpath(type: Toolpath['type']): void {
  const d = store.state.design;
  const sel = store.state.selection.filter((id) => d.vectors.some((v) => v.id === id));
  const is3d = type === 'rough3d' || type === 'finish3d';
  if (is3d && !d.components.length) {
    store.toast('Make a 3D model first (3D Relief tab).', 'warn');
    return;
  }
  if (!sel.length && !is3d) {
    store.toast('First select the shapes to machine (Design tab or click them on the drawing), then add a toolpath.', 'warn');
    return;
  }
  const n = d.toolpaths.filter((t) => t.type === type).length + 1;
  const base = { id: newId('tp'), vectorIds: sel, enabled: true };
  let tp: Toolpath;
  switch (type) {
    case 'profile':
      tp = { ...base, type, name: `Cut-out ${n}`, toolId: pickTool(d, ['em-250'], 'flat'), side: 'outside', depth: +(d.stock.thickness + 0.02).toFixed(4), tabs: { enabled: true, count: 4, width: 0.25, height: 0.125 }, ramp: { enabled: true, angle: 10 } } as ProfileToolpath;
      break;
    case 'pocket':
      tp = { ...base, type, name: `Pocket ${n}`, toolId: pickTool(d, ['em-250'], 'flat'), depth: Math.min(0.25, d.stock.thickness / 2) } as PocketToolpath;
      break;
    case 'vcarve':
      tp = { ...base, type, name: `V-carve ${n}`, toolId: pickTool(d, ['v-60', 'v-90'], 'vbit') } as VCarveToolpath;
      break;
    case 'drill':
      tp = { ...base, type, name: `Drill ${n}`, toolId: pickTool(d, ['em-125'], 'flat'), depth: 0.25, peck: 0.1 } as DrillToolpath;
      break;
    case 'rough3d':
      tp = { ...base, type, name: `3D rough ${n}`, toolId: pickTool(d, ['em-250'], 'flat'), allowance: 0.02 } as Rough3DToolpath;
      break;
    case 'finish3d':
      tp = { ...base, type, name: `3D finish ${n}`, toolId: pickTool(d, ['bn-125'], 'ball'), direction: 'x' } as Finish3DToolpath;
      break;
  }
  store.commit((dd) => ({ ...dd, toolpaths: [...dd.toolpaths, tp] }));
  tpUi.selected = tp.id;
  store.emit('selection');
}

function section(title: string, ...children: (Node | null | false | undefined)[]): HTMLElement {
  return h('div', { class: 'section' }, h('div', { class: 'section-title' }, title), ...children);
}

function toolSelect(d: Design, value: string, onChange: (id: string) => void, filter?: (t: Tool) => boolean, allowNone = false): HTMLSelectElement {
  const opts: [string, string][] = d.tools.filter((t) => !filter || filter(t)).map((t) => [t.id, t.name]);
  if (allowNone) opts.unshift(['', '— none —']);
  if (value && !opts.some(([v]) => v === value)) opts.unshift([value, `(missing: ${value})`]);
  return select(value, opts, onChange);
}

function toolpathEditor(d: Design, tp: Toolpath): HTMLElement {
  const tool = d.tools.find((t) => t.id === tp.toolId);
  const parts: (HTMLElement | null)[] = [];
  const nameIn = h('input', { type: 'text', value: tp.name, onchange: (e: Event) => patchTp(tp.id, { name: (e.target as HTMLInputElement).value || tp.name }) });
  nameIn.addEventListener('keydown', (e) => e.stopPropagation());
  parts.push(row('Name', nameIn));
  parts.push(row('Tool', toolSelect(d, tp.toolId, (id) => patchTp(tp.id, { toolId: id }), tp.type === 'vcarve' ? (t) => t.type === 'vbit' : undefined)));
  const missing = tp.vectorIds.filter((id) => !d.vectors.some((v) => v.id === id)).length;
  parts.push(
    row(
      'Shapes',
      h('span', { class: 'dim' }, `${tp.vectorIds.length - missing} selected${missing ? `, ${missing} deleted` : ''}`),
      button('Show', () => store.select(tp.vectorIds.filter((id) => d.vectors.some((v) => v.id === id))), { title: 'Select these shapes on the drawing' }),
      button('Use selection', () => {
        const sel = store.state.selection.filter((id) => d.vectors.some((v) => v.id === id));
        if (!sel.length) return store.toast('Select some shapes on the drawing first.', 'warn');
        patchTp(tp.id, { vectorIds: sel });
      }, { title: 'Replace with the shapes selected on the drawing' }),
    ),
  );
  const depthMax = d.stock.thickness + 0.03;
  if (tp.type === 'profile') {
    parts.push(
      row('Cut', select(tp.side, [['outside', 'Outside the line (cut-out)'], ['inside', 'Inside the line (hole)'], ['on', 'On the line (engrave)']], (v) => patchTp(tp.id, { side: v } as any))),
      row('Depth', lengthInput(tp.depth, (v) => patchTp(tp.id, { depth: v }), { min: 0.001, title: `inches below the stock top. Through-cut: thickness + 0.01–0.02 (max allowed ${depthMax.toFixed(3)})` }), button('Through', () => patchTp(tp.id, { depth: +(d.stock.thickness + 0.02).toFixed(4) }), { title: 'Stock thickness + 0.02"' })),
      row('Depth per pass', lengthInput(tp.stepdown ?? tool?.stepdown ?? 0.0625, (v) => patchTp(tp.id, { stepdown: v }), { min: 0.005 })),
      row('Direction', select(tp.direction ?? 'conventional', [['conventional', 'Conventional (safer on hobby machines)'], ['climb', 'Climb (smoother wall)']], (v) => patchTp(tp.id, { direction: v } as any))),
      row('Ramp in', h('input', { type: 'checkbox', checked: !!tp.ramp?.enabled, onchange: (e: Event) => patchTp(tp.id, { ramp: { angle: tp.ramp?.angle ?? 10, enabled: (e.target as HTMLInputElement).checked } } as any) }), tp.ramp?.enabled ? numberInput(tp.ramp.angle, (v) => patchTp(tp.id, { ramp: { enabled: true, angle: v } } as any), { min: 1, max: 45, title: 'ramp angle, degrees' }) : '', tp.ramp?.enabled ? h('span', { class: 'dim' }, '°') : ''),
    );
    if (tp.side !== 'on') {
      const tabs = tp.tabs ?? { enabled: false, count: 4, width: 0.25, height: 0.125 };
      const setTabs = (p: Partial<typeof tabs>) => patchTp(tp.id, { tabs: { ...tabs, ...p } } as any);
      parts.push(row('Tabs', h('input', { type: 'checkbox', checked: tabs.enabled, onchange: (e: Event) => setTabs({ enabled: (e.target as HTMLInputElement).checked }) }), h('span', { class: 'dim' }, 'hold the part in place')));
      if (tabs.enabled)
        parts.push(
          row('Tabs per shape', numberInput(tabs.count, (v) => setTabs({ count: v }), { min: 1, max: 20, integer: true })),
          row('Tab length', lengthInput(tabs.width, (v) => setTabs({ width: v }), { min: 0.05 })),
          row('Tab thickness', lengthInput(tabs.height, (v) => setTabs({ height: v }), { min: 0.01 })),
        );
      parts.push(row('Allowance', lengthInput(tp.allowance ?? 0, (v) => patchTp(tp.id, { allowance: v || undefined }), { min: 0, title: 'leave this much extra on the wall' })));
    }
  }
  if (tp.type === 'pocket') {
    parts.push(
      row('Depth', lengthInput(tp.depth, (v) => patchTp(tp.id, { depth: v }), { min: 0.001 })),
      row('Depth per pass', lengthInput(tp.stepdown ?? tool?.stepdown ?? 0.0625, (v) => patchTp(tp.id, { stepdown: v }), { min: 0.005 })),
      row('Stepover %', numberInput(Math.round((tp.stepover ?? tool?.stepover ?? 0.4) * 100), (v) => patchTp(tp.id, { stepover: v / 100 }), { min: 5, max: 90 })),
      row('Direction', select(tp.direction ?? 'conventional', [['conventional', 'Conventional'], ['climb', 'Climb']], (v) => patchTp(tp.id, { direction: v } as any))),
      row('Ramp in', h('input', { type: 'checkbox', checked: !!tp.ramp?.enabled, onchange: (e: Event) => patchTp(tp.id, { ramp: { angle: 10, enabled: (e.target as HTMLInputElement).checked } } as any) })),
    );
  }
  if (tp.type === 'vcarve') {
    const limit = tool ? maxCutDepth(tool) : 0;
    parts.push(
      row('Max depth', lengthInput(tp.maxDepth ?? 0, (v) => patchTp(tp.id, { maxDepth: v || undefined }), { min: 0, title: `0 = as deep as needed (this bit can go ${formatLength(limit, 3)}")` }), h('span', { class: 'dim' }, '0 = auto')),
      row('Depth per pass', lengthInput(tp.passDepth ?? tool?.stepdown ?? 0.1, (v) => patchTp(tp.id, { passDepth: v }), { min: 0.01 })),
      row('Flat-area tool', toolSelect(d, tp.clearToolId ?? '', (id) => patchTp(tp.id, { clearToolId: id || undefined }), (t) => t.type === 'flat', true)),
      h('div', { class: 'hint' }, 'Wide letters that the V-bit can’t carve to a point get a flat bottom at the max depth. A flat end mill clears that floor faster and cleaner.'),
    );
  }
  if (tp.type === 'drill') {
    parts.push(
      row('Depth', lengthInput(tp.depth, (v) => patchTp(tp.id, { depth: v }), { min: 0.001 })),
      row('Peck depth', lengthInput(tp.peck ?? 0, (v) => patchTp(tp.id, { peck: v }), { min: 0, title: '0 = drill in one go' })),
      h('div', { class: 'hint' }, 'Drills at the centre of each selected shape. The hole is the size of the bit.'),
    );
  }
  if (tp.type === 'rough3d') {
    parts.push(
      row('Leave for finish', lengthInput(tp.allowance ?? 0.02, (v) => patchTp(tp.id, { allowance: v }), { min: 0, title: 'material left on the surface for the finishing pass' })),
      row('Depth per pass', lengthInput(tp.stepdown ?? tool?.stepdown ?? 0.0625, (v) => patchTp(tp.id, { stepdown: v }), { min: 0.005 })),
      row('Stepover %', numberInput(Math.round((tp.stepover ?? tool?.stepover ?? 0.4) * 100), (v) => patchTp(tp.id, { stepover: v / 100 }), { min: 5, max: 90 })),
      h('div', { class: 'hint' }, tp.vectorIds.length ? 'Limited to the selected boundary shape(s).' : 'Covers the whole 3D model. Select a shape and press "Use selection" to limit it.'),
    );
  }
  if (tp.type === 'finish3d') {
    const so = tp.stepover ?? tool?.stepover ?? 0.1;
    const r = (tool?.diameter ?? 0.125) / 2, s = so * (tool?.diameter ?? 0.125);
    const scallop = tool?.type === 'ball' ? r - Math.sqrt(Math.max(0, r * r - (s / 2) ** 2)) : 0;
    parts.push(
      row('Stepover %', numberInput(Math.round(so * 100), (v) => patchTp(tp.id, { stepover: v / 100 }), { min: 2, max: 50 }), h('span', { class: 'dim' }, `${formatLength(s, 4)}"`)),
      row('Direction', select(tp.direction ?? 'x', [['x', 'Along X (0°)'], ['y', 'Along Y (90°)'], ['both', 'Both (0° then 90°, smoothest)']], (v) => patchTp(tp.id, { direction: v } as any))),
      tool?.type === 'ball' ? h('div', { class: 'hint' }, `Ridges between passes on flat areas: about ${formatLength(scallop, 4)}" high.`) : null,
      h('div', { class: 'hint' }, tp.vectorIds.length ? 'Limited to the selected boundary shape(s).' : 'Covers the whole 3D model.'),
    );
  }
  if (tool) {
    parts.push(
      row('Feed (in/min)', numberInput(tp.feed ?? tool.feed, (v) => patchTp(tp.id, { feed: v === tool.feed ? undefined : v }), { min: 1, max: 400 })),
      row('Plunge (in/min)', numberInput(tp.plunge ?? tool.plunge, (v) => patchTp(tp.id, { plunge: v === tool.plunge ? undefined : v }), { min: 1, max: 200 })),
      row('Spindle RPM', numberInput(tp.rpm ?? tool.rpm, (v) => patchTp(tp.id, { rpm: v === tool.rpm ? undefined : v }), { min: 0, max: 30000, integer: true })),
    );
  }
  const res = cam.state.results.find((r) => r.toolpath.id === tp.id);
  if (res) for (const w of [...res.errors, ...res.warnings]) parts.push(h('div', { class: res.errors.includes(w) ? 'err' : 'warn' }, (res.errors.includes(w) ? '✖ ' : '⚠ ') + w));
  return h('div', { class: 'tp-edit' }, ...parts);
}

async function getLibrary(): Promise<Tool[]> {
  try {
    return (await api.getToolLibrary()) ?? cloneDefaultTools();
  } catch {
    return cloneDefaultTools();
  }
}

async function saveToLibrary(tools: Tool[]): Promise<void> {
  const lib = await getLibrary();
  for (const t of tools) {
    const i = lib.findIndex((x) => x.id === t.id);
    if (i >= 0) lib[i] = { ...t };
    else lib.push({ ...t });
  }
  await api.saveToolLibrary(lib);
}

const MATERIALS: [Material, string][] = [['softwood', 'Softwood (pine)'], ['hardwood', 'Hardwood (oak, maple)'], ['mdf', 'MDF / plywood'], ['plastic', 'Plastic / acrylic'], ['foam', 'Foam (XPS / EPS)']];

function newToolDialog(): void {
  let type: ToolType = 'flat';
  let dia = 0.125, flutes = 2, angle = 60, flute = 0, material: Material = 'softwood', toLib = true;
  const body = h('div', {});
  const render = () => {
    body.innerHTML = '';
    const preview = makeTool('preview', type, dia, { flutes, angle, fluteLength: flute || undefined });
    Object.assign(preview, suggestFeeds(preview, material));
    body.append(
      row('Type', select(type, [['flat', 'Flat end mill'], ['ball', 'Ball nose'], ['vbit', 'V-bit']], (v) => { type = v; render(); })),
      row(type === 'vbit' ? 'Widest diameter' : 'Diameter', lengthInput(dia, (v) => { dia = v; render(); }, { min: 0.005, title: 'e.g. 1/8, 3/16, 6mm' })),
      type === 'vbit' ? row('Angle °', numberInput(angle, (v) => { angle = v; render(); }, { min: 10, max: 170 })) : h('span'),
      row('Flutes', numberInput(flutes, (v) => { flutes = v; render(); }, { min: 1, max: 8, integer: true })),
      row('Flute length', lengthInput(flute || preview.fluteLength, (v) => { flute = v; render(); }, { min: 0.01, title: 'length of the cutting part; measure the bit' })),
      row('Material', select(material, MATERIALS, (v) => { material = v; render(); })),
      h('div', { class: 'hint' }, `Will be: ${preview.name}. Feed ${preview.feed} in/min, plunge ${preview.plunge}, ${formatLength(preview.stepdown, 4)}" per pass, at about ${preview.rpm} RPM.`),
      row('Also save to my library', h('input', { type: 'checkbox', checked: toLib, onchange: (e: Event) => (toLib = (e.target as HTMLInputElement).checked) })),
    );
  };
  render();
  const dlg = modal('New tool', body, [
    button('Cancel', () => dlg.close()),
    button('Add tool', async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      await new Promise((r) => setTimeout(r, 0));
      const t = makeTool(newId('tool'), type, dia, { flutes, angle, fluteLength: flute || undefined });
      Object.assign(t, suggestFeeds(t, material));
      store.commit((d) => ({ ...d, tools: [...d.tools, t] }));
      tpUi.toolOpen = t.id;
      if (toLib) {
        try { await saveToLibrary([t]); } catch (e) { store.toast('Not saved to library: ' + (e as Error).message, 'warn'); }
      }
      dlg.close();
    }, { class: 'primary' }),
  ]);
}

async function addFromLibraryDialog(): Promise<void> {
  const d = store.state.design;
  const lib = (await getLibrary()).filter((t) => !d.tools.some((x) => x.id === t.id));
  const list = h('div', { class: 'file-list' });
  if (!lib.length) list.append(h('div', { class: 'hint' }, 'Every tool in your library is already in this project. Use "+ New tool" to add a bit.'));
  const dlg = modal('Add from my tool library', list);
  for (const t of lib) list.append(h('button', { class: 'file-item', onclick: () => { store.commit((dd) => ({ ...dd, tools: [...dd.tools, { ...t }] })); dlg.close(); } }, h('span', {}, t.name), h('span', { class: 'dim' }, `Ø${t.diameter}" · ${t.feed} in/min`)));
}

function toolEditor(d: Design, t: Tool): HTMLElement {
  let material: Material = 'softwood';
  const manual = machineOf(d).spindle !== 'pwm';
  const used = d.toolpaths.some((tp) => tp.toolId === t.id || (tp.type === 'vcarve' && tp.clearToolId === t.id));
  const nameIn = h('input', { type: 'text', value: t.name, onchange: (e: Event) => patchTool(t.id, { name: (e.target as HTMLInputElement).value || t.name }) });
  nameIn.addEventListener('keydown', (e) => e.stopPropagation());
  return h(
    'div',
    { class: 'tp-edit' },
    row('Name', nameIn),
    row('Type', select(t.type, [['flat', 'Flat end mill'], ['ball', 'Ball nose'], ['vbit', 'V-bit']], (v) => patchTool(t.id, { type: v as Tool['type'], angle: v === 'vbit' ? t.angle ?? 60 : t.angle }))),
    row('Diameter', lengthInput(t.diameter, (v) => patchTool(t.id, { diameter: v }), { min: 0.01 })),
    t.type === 'vbit' ? row('Angle °', numberInput(t.angle ?? 60, (v) => patchTool(t.id, { angle: v }), { min: 10, max: 170 })) : null,
    row('Flute length', lengthInput(t.fluteLength, (v) => patchTool(t.id, { fluteLength: v }), { min: 0.01, title: 'Length of the cutting part. Measure your bit!' })),
    row(manual ? 'RPM (set by hand)' : 'Spindle RPM', numberInput(t.rpm, (v) => patchTool(t.id, { rpm: v }), { min: 0, max: 30000, integer: true })),
    row('Flutes', numberInput(t.flutes, (v) => patchTool(t.id, { flutes: v }), { min: 1, max: 8, integer: true })),
    row('Feed (in/min)', numberInput(t.feed, (v) => patchTool(t.id, { feed: v }), { min: 1, max: 400 })),
    row('Plunge (in/min)', numberInput(t.plunge, (v) => patchTool(t.id, { plunge: v }), { min: 1, max: 200 })),
    row('Depth per pass', lengthInput(t.stepdown, (v) => patchTool(t.id, { stepdown: v }), { min: 0.005 })),
    row('Stepover %', numberInput(Math.round(t.stepover * 100), (v) => patchTool(t.id, { stepover: v / 100 }), { min: 5, max: 90 })),
    h('div', { class: 'hint' }, `Chip load ≈ ${(t.feed / Math.max(1, t.rpm * t.flutes)).toFixed(4)}"/tooth. Deepest cut: ${formatLength(maxCutDepth(t), 3)}".`),
    row('Suggest for', select(material, MATERIALS, (v) => (material = v)), button('Suggest feeds', () => patchTool(t.id, suggestFeeds(t, material)), { title: 'Conservative feed / plunge / depth per pass for this bit, rpm and material' })),
    h(
      'div',
      { class: 'btns' },
      button('Save to my library', async () => { try { await saveToLibrary([t]); store.toast(`${t.name} saved to your tool library.`); } catch (e) { store.toast((e as Error).message, 'error'); } }),
      button('Duplicate', () => {
        const c = { ...t, id: newId('tool'), name: t.name + ' copy' };
        store.commit((dd) => ({ ...dd, tools: [...dd.tools, c] }));
        tpUi.toolOpen = c.id;
      }),
      button('Delete', () => store.commit((dd) => ({ ...dd, tools: dd.tools.filter((x) => x.id !== t.id) })), { disabled: used, title: used ? 'A toolpath uses this tool' : '' }),
    ),
  );
}

async function doExport(): Promise<void> {
  const d = store.state.design;
  const base = (store.state.fileName ?? d.name).replace(/\.cnc\.json$/, '');
  store.toast('Writing G-code…');
  let r: Awaited<ReturnType<typeof cam.exportFiles>>;
  try {
    r = await cam.exportFiles(d, base);
  } catch (e) {
    return store.toast('Export failed: ' + (e as Error).message, 'error');
  }
  const errors = r.checks.filter((c) => c.severity === 'error');
  if (errors.length) return store.toast(`Export blocked: ${errors.length} safety problem(s). See the Checks list.`, 'error');
  const bad = r.files.filter((f) => !f.verify.ok);
  if (bad.length) {
    modal('G-code verification FAILED', h('div', {}, h('p', {}, 'The written G-code did not match the toolpaths, so it was not saved. Please report this:'), h('pre', { class: 'pre' }, bad.flatMap((f) => [f.name, ...f.verify.problems]).join('\n'))));
    return;
  }
  const saved: { name: string; path: string }[] = [];
  for (const f of r.files) {
    try {
      saved.push({ name: f.name, path: (await api.saveGcode(base, f.name, f.text)).path });
    } catch (e) {
      store.toast(`Could not save ${f.name}: ${(e as Error).message}`, 'error');
    }
  }
  store.toast(`G-code saved: ${saved.length} file(s), verified.`);
  const list = h('ol', { class: 'files' });
  r.files.forEach((f) => {
    const url = URL.createObjectURL(new Blob([f.text], { type: 'text/plain' }));
    list.append(
      h('li', {}, h('b', {}, f.name), h('div', { class: 'dim' }, `Bit: ${f.toolName} · about ${formatDuration(f.seconds)} · verified ✓ (${f.verify.comparedMoves} moves re-read and matched)`), h('a', { href: url, download: f.name }, 'Download')),
    );
  });
  const folder = saved[0]?.path.replace(/[\\/][^\\/]+$/, '') ?? '';
  modal(
    'G-code ready',
    h(
      'div',
      {},
      h('p', {}, `Saved ${saved.length} file(s) to:`),
      h('code', { class: 'path' }, folder),
      list,
      h('p', { class: 'hint' }, `Total about ${formatDuration(r.seconds)}. Zero: X/Y at the ${d.stock.zeroXY.replace('-', ' ')} of the stock, Z at the ${d.stock.zeroZ} of the stock.`),
      r.files.length > 1 ? h('p', { class: 'warn' }, 'Run the files in order. Between files: change the bit, then RE-ZERO Z (X/Y stay the same).') : null,
      r.checks.length ? h('p', { class: 'hint' }, `${r.checks.length} warning(s); see the Checks list.`) : null,
    ),
  );
}

export function buildToolpathPanel(el: HTMLElement, onSimulate: () => void): () => void {
  const render = () => {
    const d = store.state.design;
    const st = cam.state;
    el.innerHTML = '';
    // add buttons
    const nSel = store.state.selection.filter((id) => d.vectors.some((v) => v.id === id)).length;
    el.append(
      section(
        'Add toolpath',
        h('div', { class: 'hint' }, nSel ? `${nSel} shape(s) selected. Pick an operation:` : 'Select shapes on the drawing first, then pick an operation.'),
        h(
          'div',
          { class: 'btns' },
          button('Cut-out / Profile', () => addToolpath('profile'), { disabled: !nSel }),
          button('Pocket', () => addToolpath('pocket'), { disabled: !nSel }),
          button('V-carve', () => addToolpath('vcarve'), { disabled: !nSel }),
          button('Drill', () => addToolpath('drill'), { disabled: !nSel }),
        ),
        h('div', { class: 'hint' }, d.components.length ? '3D model (3D Relief tab):' : 'Make a 3D model in the 3D Relief tab to machine it here.'),
        h(
          'div',
          { class: 'btns' },
          button('3D rough', () => addToolpath('rough3d'), { disabled: !d.components.length, title: 'Remove most material with a flat end mill, in layers' }),
          button('3D finish', () => addToolpath('finish3d'), { disabled: !d.components.length, title: 'Smooth final surface with a ball nose' }),
        ),
      ),
    );
    // list
    const list = h('div', { class: 'obj-list' });
    d.toolpaths.forEach((tp, i) => {
      const tool = d.tools.find((t) => t.id === tp.toolId);
      const res = st.results.find((r) => r.toolpath.id === tp.id);
      const flag = res?.errors.length ? '✖' : res?.warnings.length ? '⚠' : '';
      list.append(
        h(
          'div',
          { class: 'obj' + (tpUi.selected === tp.id ? ' sel' : '') + (tp.enabled === false ? ' hidden' : ''), onclick: () => { tpUi.selected = tpUi.selected === tp.id ? null : tp.id; render(); } },
          h('input', { type: 'checkbox', checked: tp.enabled !== false, title: 'Include in G-code', onclick: (e: MouseEvent) => e.stopPropagation(), onchange: (e: Event) => patchTp(tp.id, { enabled: (e.target as HTMLInputElement).checked }) }),
          h('span', { class: 'obj-name' }, `${i + 1}. ${tp.name}`, h('span', { class: 'dim' }, ` · ${tool?.name ?? '?'}`)),
          flag ? h('span', { class: flag === '✖' ? 'err' : 'warn' }, flag) : null,
          h('button', { class: 'icon', title: 'Move up', disabled: i === 0, onclick: (e: MouseEvent) => { e.stopPropagation(); store.commit((dd) => { const a = dd.toolpaths.slice(); [a[i - 1], a[i]] = [a[i], a[i - 1]]; return { ...dd, toolpaths: a }; }); } }, '▲'),
          h('button', { class: 'icon', title: 'Delete', onclick: (e: MouseEvent) => { e.stopPropagation(); store.commit((dd) => ({ ...dd, toolpaths: dd.toolpaths.filter((x) => x.id !== tp.id) })); } }, '🗑'),
        ),
      );
      if (tpUi.selected === tp.id) list.append(toolpathEditor(d, tp));
    });
    if (!d.toolpaths.length) list.append(h('div', { class: 'hint' }, 'No toolpaths yet.'));
    el.append(section(`Toolpaths (${d.toolpaths.length}), cut in this order`, list));

    // checks + export
    const errors = st.checks.filter((c) => c.severity === 'error');
    const warns = st.checks.filter((c) => c.severity === 'warning');
    const checkList = h('div', { class: 'checks' });
    if (st.busy) checkList.append(h('div', { class: 'hint' }, 'Calculating toolpaths…'));
    if (st.error) checkList.append(h('div', { class: 'err' }, '✖ ' + st.error));
    for (const c of [...errors, ...warns]) checkList.append(h('div', { class: c.severity === 'error' ? 'err' : 'warn' }, (c.severity === 'error' ? '✖ ' : '⚠ ') + (c.toolpath ? `${c.toolpath}: ` : '') + c.message));
    if (!st.busy && d.toolpaths.length && !errors.length) checkList.append(h('div', { class: 'ok' }, `✓ All safety checks passed${warns.length ? ` (${warns.length} warning${warns.length > 1 ? 's' : ''})` : ''}.`));
    const stale = st.forDesign !== d;
    el.append(
      section(
        'Checks & export',
        d.toolpaths.length && !st.busy ? h('div', { class: 'big-num' }, `Estimated run time: ${formatDuration(st.seconds)}`) : null,
        checkList,
        h(
          'div',
          { class: 'btns' },
          button(st.simBusy !== null ? `Simulating ${Math.round(st.simBusy * 100)}%` : 'Simulate in 3D', onSimulate, { disabled: !d.toolpaths.length || st.simBusy !== null || st.busy }),
          button('Export G-code', () => void doExport(), { class: 'primary', disabled: !d.toolpaths.length || st.busy || stale || errors.length > 0, title: errors.length ? 'Fix the ✖ problems first' : '' }),
        ),
        errors.length ? h('div', { class: 'hint' }, 'Export is blocked until every ✖ problem is fixed.') : null,
      ),
    );

    // machining settings
    const c = { ...defaultCam(), ...(d.cam ?? {}) };
    el.append(
      section(
        'Machine settings',
        row('Safe height', lengthInput(c.safeZ, (v) => store.commit((dd) => ({ ...dd, cam: { ...c, safeZ: v } })), { min: 0.05, max: 2, title: 'travel height above the stock top' })),
        row('Spindle spin-up (s)', numberInput(c.spindleDelay, (v) => store.commit((dd) => ({ ...dd, cam: { ...c, spindleDelay: v } })), { min: 0, max: 30 })),
      ),
    );
    // tools
    const tl = h('div', { class: 'obj-list' });
    for (const t of d.tools) {
      tl.append(h('div', { class: 'obj' + (tpUi.toolOpen === t.id ? ' sel' : ''), onclick: () => { tpUi.toolOpen = tpUi.toolOpen === t.id ? null : t.id; render(); } }, h('span', { class: 'obj-name' }, t.name, h('span', { class: 'dim' }, ` · ${t.feed} in/min · S${t.rpm}`))));
      if (tpUi.toolOpen === t.id) tl.append(toolEditor(d, t));
    }
    el.append(
      section(
        'Tools',
        tl,
        h(
          'div',
          { class: 'btns' },
          button('+ New tool', () => newToolDialog()),
          button('Add from library', () => void addFromLibraryDialog()),
          button('Save all to library', async () => {
            try {
              await saveToLibrary(d.tools);
              store.toast('Saved. New projects start with your library.');
            } catch (e) {
              store.toast((e as Error).message, 'error');
            }
          }),
          button('Reset to factory tools', () => {
            if (!confirm('Replace this project’s tools with the built-in defaults? Toolpaths using other tools will need a new tool.')) return;
            store.commit((dd) => ({ ...dd, tools: cloneDefaultTools() }));
          }),
        ),
      ),
    );
  };
  return render;
}
