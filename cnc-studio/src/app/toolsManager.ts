/** Your bit (tool) library: shared by every project. Used by Settings and by the Toolpaths tab. */
import { newId } from '../core/design';
import { Material, Tool, ToolType, cloneDefaultTools, makeTool, maxCutDepth, suggestFeeds, validateTool } from '../core/tools';
import { formatLength } from '../core/units';
import { api } from './api';
import { modal } from './dialogs';
import { button, h, lengthInput, numberInput, row, select } from './dom';
import { store } from './store';

export const MATERIALS: [Material, string][] = [['softwood', 'Softwood (pine)'], ['hardwood', 'Hardwood (oak, maple)'], ['mdf', 'MDF / plywood'], ['plastic', 'Plastic / acrylic'], ['foam', 'Foam (XPS / EPS)']];

export async function getLibrary(): Promise<Tool[]> {
  try {
    const lib = await api.getToolLibrary();
    return lib?.length ? lib : cloneDefaultTools();
  } catch {
    return cloneDefaultTools();
  }
}

export async function saveLibrary(list: Tool[]): Promise<void> {
  await api.saveToolLibrary(list);
}

/** Add or update bits in the library (matched by id). */
export async function saveToLibrary(tools: Tool[]): Promise<void> {
  const lib = await getLibrary();
  for (const t of tools) {
    const i = lib.findIndex((x) => x.id === t.id);
    if (i >= 0) lib[i] = { ...t };
    else lib.push({ ...t });
  }
  await saveLibrary(lib);
}

/** "New tool" form: type, size, flutes, flute length, material -> a bit with suggested feeds. */
export function newToolDialog(opts: { title?: string; askLibrary?: boolean; onCreate: (t: Tool, alsoLibrary: boolean) => void | Promise<void> }): void {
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
      ...(type === 'vbit' ? [row('Angle °', numberInput(angle, (v) => { angle = v; render(); }, { min: 10, max: 170 }))] : []),
      row('Flutes', numberInput(flutes, (v) => { flutes = v; render(); }, { min: 1, max: 8, integer: true })),
      row('Flute length', lengthInput(flute || preview.fluteLength, (v) => { flute = v; render(); }, { min: 0.01, title: 'length of the cutting part; measure the bit' })),
      row('Material', select(material, MATERIALS, (v) => { material = v; render(); })),
      h('div', { class: 'hint' }, `Will be: ${preview.name}. Feed ${preview.feed} in/min, plunge ${preview.plunge}, ${formatLength(preview.stepdown, 4)}" per pass, at about ${preview.rpm} RPM. You can change everything afterwards.`),
      ...(opts.askLibrary ? [row('Also save to my library', h('input', { type: 'checkbox', checked: toLib, onchange: (e: Event) => (toLib = (e.target as HTMLInputElement).checked) }))] : []),
    );
  };
  render();
  const dlg = modal(opts.title ?? 'New tool', body, [
    button('Cancel', () => dlg.close()),
    button('Add tool', async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      await new Promise((r) => setTimeout(r, 0));
      const t = makeTool(newId('tool'), type, dia, { flutes, angle, fluteLength: flute || undefined });
      Object.assign(t, suggestFeeds(t, material));
      await opts.onCreate(t, toLib);
      dlg.close();
    }, { class: 'primary' }),
  ]);
}

/** Full edit form for one bit. onChange gets each change; call rerender after type changes. */
export function toolForm(t: Tool, onChange: (patch: Partial<Tool>) => void, rerender: () => void): HTMLElement {
  let material: Material = 'softwood';
  const nameIn = h('input', { type: 'text', value: t.name, onchange: (e: Event) => onChange({ name: (e.target as HTMLInputElement).value || t.name }) });
  nameIn.addEventListener('keydown', (e) => e.stopPropagation());
  const err = validateTool(t);
  return h(
    'div',
    { class: 'tool-form' },
    row('Name', nameIn),
    row('Type', select(t.type, [['flat', 'Flat end mill'], ['ball', 'Ball nose'], ['vbit', 'V-bit']], (v) => { onChange({ type: v, angle: v === 'vbit' ? t.angle ?? 60 : t.angle }); rerender(); })),
    row(t.type === 'vbit' ? 'Widest diameter' : 'Diameter', lengthInput(t.diameter, (v) => onChange({ diameter: v }), { min: 0.005 })),
    ...(t.type === 'vbit' ? [row('Angle °', numberInput(t.angle ?? 60, (v) => onChange({ angle: v }), { min: 10, max: 170 })), row('Flat tip width', lengthInput(t.tipDiameter ?? 0, (v) => onChange({ tipDiameter: v }), { min: 0, title: '0 = sharp point' }))] : []),
    row('Flute length', lengthInput(t.fluteLength, (v) => onChange({ fluteLength: v }), { min: 0.01, title: 'Length of the cutting part. Measure your bit! It limits how deep this bit may cut.' })),
    row('Flutes', numberInput(t.flutes, (v) => onChange({ flutes: v }), { min: 1, max: 8, integer: true })),
    row('Spindle RPM', numberInput(t.rpm, (v) => onChange({ rpm: v }), { min: 0, max: 60000, integer: true })),
    row('Feed (in/min)', numberInput(t.feed, (v) => onChange({ feed: v }), { min: 1, max: 600 })),
    row('Plunge (in/min)', numberInput(t.plunge, (v) => onChange({ plunge: v }), { min: 1, max: 300 })),
    row('Depth per pass', lengthInput(t.stepdown, (v) => onChange({ stepdown: v }), { min: 0.005 })),
    row('Stepover %', numberInput(Math.round(t.stepover * 100), (v) => onChange({ stepover: v / 100 }), { min: 2, max: 90 })),
    row('Suggest for', select(material, MATERIALS, (v) => (material = v)), button('Suggest feeds', () => { onChange(suggestFeeds(t, material)); rerender(); }, { title: 'Conservative feed / plunge / depth per pass for this bit, rpm and material' })),
    h('div', { class: 'hint' }, `Chip load ≈ ${(t.feed / Math.max(1, t.rpm * t.flutes)).toFixed(4)}"/tooth. Deepest this bit can cut: ${formatLength(maxCutDepth(t), 3)}".`),
    ...err.map((m) => h('div', { class: 'warn' }, '⚠ ' + m)),
  );
}

export function exportLibrary(list: Tool[]): void {
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' })), download: 'cnc-studio-bits.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function importLibraryFile(onDone: (merged: Tool[]) => void): void {
  const inp = h('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
  inp.onchange = async () => {
    const f = inp.files?.[0];
    if (!f) return;
    try {
      const list = JSON.parse(await f.text());
      if (!Array.isArray(list)) throw new Error('That file is not a list of bits.');
      for (const t of list) { const e = validateTool(t); if (e.length) throw new Error(`${t?.name ?? 'a bit'}: ${e[0]}`); }
      const lib = await getLibrary();
      for (const t of list) { const i = lib.findIndex((x) => x.id === t.id); if (i >= 0) lib[i] = t; else lib.push(t); }
      await saveLibrary(lib);
      onDone(lib);
      store.toast(`Imported ${list.length} bit(s).`);
    } catch (e) {
      store.toast('Could not import: ' + (e as Error).message, 'error');
    }
  };
  inp.click();
}
