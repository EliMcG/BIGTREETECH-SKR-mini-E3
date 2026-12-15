/** "3D Relief" tab: turn closed shapes into sculpted 3D components, import height maps, smooth joints. */
import { newId } from '../core/design';
import type { CombineMode, HeightmapComponent, ReliefComponent, ShapeComponent, SmoothComponent } from '../core/relief';
import { defaultRelief } from '../core/relief';
import { formatLength } from '../core/units';
import { cam } from './cam';
import { button, h, lengthInput, numberInput, row, select } from './dom';
import { store } from './store';

export const reliefUi = { selected: null as string | null };

function patch(id: string, p: Partial<ReliefComponent>): void {
  store.commit((d) => ({ ...d, components: d.components.map((c) => (c.id === id ? ({ ...c, ...p } as ReliefComponent) : c)) }));
}

function selectedVectorIds(): string[] {
  const d = store.state.design;
  return store.state.selection.filter((id) => d.vectors.some((v) => v.id === id));
}

function add(c: ReliefComponent): void {
  store.commit((d) => ({ ...d, components: [...d.components, c] }));
  reliefUi.selected = c.id;
  store.setView('3d');
}

export function addShapeComponent(): void {
  const ids = selectedVectorIds();
  if (!ids.length) return store.toast('Select one or more closed shapes first.', 'warn');
  const d = store.state.design;
  const n = d.components.filter((c) => c.type === 'shape').length + 1;
  const comp: ShapeComponent = { id: newId('rc'), name: `3D shape ${n}`, type: 'shape', vectorIds: ids, profile: 'round', angle: 90, heightMode: 'scale', height: +Math.min(0.25, d.stock.thickness / 2).toFixed(3), mode: d.components.length ? 'merge' : 'add' };
  add(comp);
}

export function addSmoothComponent(): void {
  const ids = selectedVectorIds();
  const n = store.state.design.components.filter((c) => c.type === 'smooth').length + 1;
  const comp: SmoothComponent = { id: newId('rc'), name: ids.length ? `Smooth ${n}` : `Smooth all ${n}`, type: 'smooth', vectorIds: ids, radius: 0.1 };
  add(comp);
}

/** Add a grayscale picture as a height-map component (white = high). */
export async function addHeightmapFromImage(img: HTMLImageElement, name: string): Promise<void> {
  // keep files small: at most 1000 px on the long side, stored as PNG inside the design
  const k = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = h('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) }) as HTMLCanvasElement;
  cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height);
  const s = store.state.design.stock;
  const aspect = cv.height / cv.width;
  const width = Math.min(s.width * 0.8, (s.height * 0.8) / aspect);
  const comp: HeightmapComponent = {
    id: newId('rc'), name: name.replace(/\.[^.]+$/, ''), type: 'heightmap', dataUrl: cv.toDataURL('image/png'),
    x: (s.width - width) / 2, y: (s.height - width * aspect) / 2, width, height: width * aspect,
    maxHeight: +Math.min(0.25, s.thickness / 2).toFixed(3), mode: store.state.design.components.length ? 'merge' : 'add',
  };
  add(comp);
}

export function importHeightmap(): void {
  const inp = h('input', { type: 'file', accept: 'image/*' }) as HTMLInputElement;
  inp.onchange = async () => {
    const f = inp.files?.[0];
    if (!f) return;
    const img = new Image();
    img.src = URL.createObjectURL(f);
    await img.decode();
    await addHeightmapFromImage(img, f.name);
  };
  inp.click();
}

const MODES: [CombineMode, string][] = [['add', 'Add (stack on top)'], ['subtract', 'Subtract (carve in)'], ['merge', 'Merge (keep higher)']];

function editor(c: ReliefComponent): HTMLElement {
  const parts: (HTMLElement | null)[] = [];
  const nameIn = h('input', { type: 'text', value: c.name, onchange: (e: Event) => patch(c.id, { name: (e.target as HTMLInputElement).value || c.name }) });
  nameIn.addEventListener('keydown', (e) => e.stopPropagation());
  parts.push(row('Name', nameIn));
  if (c.type === 'shape') {
    parts.push(
      row('Profile', select(c.profile, [['round', 'Round (dome)'], ['angled', 'Angled (slope)'], ['flat', 'Flat (plateau)']], (v) => patch(c.id, { profile: v } as any))),
      c.profile !== 'flat' ? row(c.profile === 'round' ? 'Start angle °' : 'Slope °', numberInput(c.angle, (v) => patch(c.id, { angle: v } as any), { min: 1, max: c.profile === 'round' ? 90 : 89, title: c.profile === 'round' ? '90 = full dome; lower = flatter, softer edge' : 'steepness of the sides' })) : null,
      c.profile !== 'flat'
        ? row('Height', select(c.heightMode, [['natural', 'Natural (from width)'], ['limit', 'Limit to…'], ['scale', 'Scale to…']], (v) => patch(c.id, { heightMode: v, height: c.height ?? 0.25 } as any)), c.heightMode !== 'natural' ? lengthInput(c.height ?? 0.25, (v) => patch(c.id, { height: v } as any), { min: 0.001 }) : '')
        : row('Height', lengthInput(c.height ?? 0.25, (v) => patch(c.id, { height: v } as any), { min: 0.001 })),
      row('Base height', lengthInput(c.base ?? 0, (v) => patch(c.id, { base: v || undefined } as any), { min: 0, title: 'raises the whole shape on a flat plinth' })),
      row('Combine', select(c.mode, MODES, (v) => patch(c.id, { mode: v } as any))),
      row('Soften', lengthInput(c.smooth ?? 0, (v) => patch(c.id, { smooth: v || undefined } as any), { min: 0, title: 'blur radius, inches (0 = crisp)' })),
      h('div', { class: 'hint' }, `${c.vectorIds.length} shape(s).`, ' ', button('Use selection', () => { const ids = selectedVectorIds(); if (ids.length) patch(c.id, { vectorIds: ids } as any); else store.toast('Select shapes first.', 'warn'); })),
    );
  } else if (c.type === 'heightmap') {
    const aspect = c.height / c.width;
    parts.push(
      row('Left X', lengthInput(c.x, (v) => patch(c.id, { x: v } as any))),
      row('Bottom Y', lengthInput(c.y, (v) => patch(c.id, { y: v } as any))),
      row('Width', lengthInput(c.width, (v) => patch(c.id, { width: v, height: v * aspect } as any), { min: 0.01 })),
      row('White height', lengthInput(c.maxHeight, (v) => patch(c.id, { maxHeight: v } as any), { min: 0.001, title: 'height of pure white; black = 0' })),
      row('Invert', h('input', { type: 'checkbox', checked: !!c.invert, onchange: (e: Event) => patch(c.id, { invert: (e.target as HTMLInputElement).checked } as any) }), h('span', { class: 'dim' }, 'dark = high')),
      row('Combine', select(c.mode, MODES, (v) => patch(c.id, { mode: v } as any))),
      row('Soften', lengthInput(c.smooth ?? 0, (v) => patch(c.id, { smooth: v || undefined } as any), { min: 0 })),
    );
  } else {
    parts.push(
      row('Blur radius', lengthInput(c.radius, (v) => patch(c.id, { radius: v } as any), { min: 0.005 })),
      h('div', { class: 'hint' }, c.vectorIds.length ? `Smooths inside ${c.vectorIds.length} shape(s), fading out at their edges.` : 'Smooths the whole model.', ' ', button('Use selection', () => patch(c.id, { vectorIds: selectedVectorIds() } as any))),
    );
  }
  return h('div', { class: 'tp-edit' }, ...parts);
}

export function buildReliefPanel(el: HTMLElement): () => void {
  const render = () => {
    const d = store.state.design;
    const st = cam.state;
    el.innerHTML = '';
    const nSel = selectedVectorIds().length;
    el.append(
      h(
        'div',
        { class: 'section' },
        h('div', { class: 'section-title' }, 'Add to the 3D model'),
        h('div', { class: 'hint' }, nSel ? `${nSel} shape(s) selected.` : 'Select closed shapes on the drawing to turn them into 3D.'),
        h(
          'div',
          { class: 'btns' },
          button('Make 3D shape', addShapeComponent, { disabled: !nSel, title: 'Each selected closed shape becomes a sculpted 3D form' }),
          button('Import height map', importHeightmap, { title: 'A grayscale picture: white = high, black = low' }),
          button(nSel ? 'Smooth selection' : 'Smooth all', addSmoothComponent, { title: 'Blend joints between components' }),
        ),
      ),
    );
    const list = h('div', { class: 'obj-list' });
    d.components.forEach((c, i) => {
      const icon = c.type === 'shape' ? (c.mode === 'subtract' ? '⊖' : c.mode === 'merge' ? '⊔' : '⊕') : c.type === 'heightmap' ? '🖼' : '≈';
      list.append(
        h(
          'div',
          { class: 'obj' + (reliefUi.selected === c.id ? ' sel' : '') + (c.hidden ? ' hidden' : ''), onclick: () => { reliefUi.selected = reliefUi.selected === c.id ? null : c.id; render(); } },
          h('span', { class: 'obj-name' }, `${icon} ${c.name}`, h('span', { class: 'dim' }, c.type === 'smooth' ? ' · smooth' : ` · ${c.mode}`)),
          h('button', { class: 'icon', title: c.hidden ? 'Show' : 'Hide', onclick: (e: MouseEvent) => { e.stopPropagation(); patch(c.id, { hidden: !c.hidden || undefined }); } }, c.hidden ? '◌' : '👁'),
          h('button', { class: 'icon', title: 'Move up (applied earlier)', disabled: i === 0, onclick: (e: MouseEvent) => { e.stopPropagation(); store.commit((dd) => { const a = dd.components.slice(); [a[i - 1], a[i]] = [a[i], a[i - 1]]; return { ...dd, components: a }; }); } }, '▲'),
          h('button', { class: 'icon', title: 'Delete', onclick: (e: MouseEvent) => { e.stopPropagation(); store.commit((dd) => ({ ...dd, components: dd.components.filter((x) => x.id !== c.id) })); } }, '🗑'),
        ),
      );
      if (reliefUi.selected === c.id) list.append(editor(c));
    });
    if (!d.components.length) list.append(h('div', { class: 'hint' }, 'No 3D components yet.'));
    el.append(h('div', { class: 'section' }, h('div', { class: 'section-title' }, `Components (${d.components.length}), applied top to bottom`), list));

    const rs = { ...defaultRelief(), ...(d.relief ?? {}) };
    const info: (HTMLElement | null)[] = [];
    if (st.reliefBusy) info.push(h('div', { class: 'hint' }, 'Building 3D model…'));
    else if (st.relief) info.push(h('div', { class: 'big-num' }, `Model height: ${formatLength(st.relief.max, 3)}"`), h('div', { class: 'hint' }, `Grid ${st.relief.nx} × ${st.relief.ny} (${formatLength(st.relief.cell, 4)}" cells).`));
    for (const w of st.reliefWarnings) info.push(h('div', { class: 'warn' }, '⚠ ' + w));
    el.append(
      h(
        'div',
        { class: 'section' },
        h('div', { class: 'section-title' }, 'Model'),
        ...info,
        row('Detail', select(String(rs.resolution), [['0.005', 'Fine (0.005")'], ['0.01', 'Normal (0.01")'], ['0.02', 'Coarse (0.02")'], ['0.04', 'Draft (0.04")']], (v) => store.commit((dd) => ({ ...dd, relief: { ...rs, resolution: Number(v) } })))),
        row('Depth in stock', select(rs.depth === undefined ? 'auto' : 'custom', [['auto', 'Highest point at stock top'], ['custom', 'Custom…']], (v) => store.commit((dd) => ({ ...dd, relief: { ...rs, depth: v === 'auto' ? undefined : +(st.relief?.max ?? 0.25).toFixed(3) } }))), rs.depth !== undefined ? lengthInput(rs.depth, (v) => store.commit((dd) => ({ ...dd, relief: { ...rs, depth: v } })), { min: 0.001, title: 'depth of the model base below the stock top' }) : ''),
        h('div', { class: 'btns' }, button('View in 3D', () => store.setView('3d'))),
      ),
    );
  };
  return render;
}
