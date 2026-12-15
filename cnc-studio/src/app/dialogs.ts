/** Modal dialogs: open project, new project, save as, image trace. */
import { Design, ImageRef, PathVector, createDesign, newId, parseDesign, serializeDesign } from '../core/design';
import { flattenPath, serializePathData } from '../core/pathdata';
import { TraceOptions, otsuThreshold, traceImage } from '../core/trace';
import { formatLength } from '../core/units';
import { api } from './api';
import { button, h, lengthInput, row } from './dom';
import { store } from './store';
import { getPrefs } from './prefs';
import { parseSvg, svgToVectors } from '../core/svg';
import { bboxHeight, bboxValid, bboxWidth } from '../core/geom';

export function modal(title: string, body: HTMLElement, actions: HTMLElement[] = [], opts: { wide?: boolean } = {}): { close: () => void; el: HTMLElement } {
  const back = h('div', { class: 'modal-back' });
  // Escape closes the dialog wherever the keyboard focus is
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && document.body.lastElementChild === back) {
      e.stopPropagation();
      close();
    }
  };
  const close = () => {
    back.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  document.addEventListener('keydown', onKey, true);
  const box = h('div', { class: 'modal' + (opts.wide ? ' wide' : '') }, h('div', { class: 'modal-title' }, title, button('✕', close, { class: 'icon close' })), h('div', { class: 'modal-body' }, body), h('div', { class: 'modal-actions' }, ...actions));
  back.append(box);
  back.addEventListener('pointerdown', (e) => {
    if (e.target === back) close();
  });
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    e.stopPropagation();
  });
  document.body.append(back);
  return { close, el: box };
}

export function slugName(s: string): string {
  return (
    s
      .trim()
      .replace(/\.cnc\.json$/i, '')
      .replace(/[<>:"|?*\\/]+/g, '')
      .replace(/\s+/g, '-')
      .replace(/^\.+/, '') || 'untitled'
  );
}

export async function openProjectDialog(onOpen: (name: string) => void): Promise<void> {
  const list = h('div', { class: 'file-list' }, 'Loading…');
  const m = modal('Open project', list);
  try {
    const info = await api.info();
    const files = await api.listProjects();
    list.innerHTML = '';
    list.append(h('div', { class: 'hint' }, `Folder: ${info.projectsDir}`));
    if (!files.length) list.append(h('div', { class: 'hint' }, 'No projects yet.'));
    for (const f of files) {
      list.append(
        h(
          'button',
          {
            class: 'file-item',
            onclick: () => {
              m.close();
              onOpen(f.name);
            },
          },
          h('span', {}, f.name.replace(/\.cnc\.json$/, '')),
          h('span', { class: 'dim' }, new Date(f.mtime).toLocaleString()),
        ),
      );
    }
  } catch (e) {
    list.textContent = 'Could not list projects: ' + (e as Error).message;
  }
}

export function newProjectDialog(onCreate: (d: Design, name: string) => void): void {
  let name = 'my-sign';
  const d = createDesign('My Sign');
  const np = getPrefs().newProject;
  d.stock = { ...d.stock, width: np.width, height: np.height, thickness: np.thickness, material: np.material };
  const nameIn = h('input', { type: 'text', value: name, oninput: () => (name = nameIn.value) }) as HTMLInputElement;
  nameIn.addEventListener('keydown', (e) => e.stopPropagation());
  const body = h(
    'div',
    {},
    row('File name', nameIn),
    row('Width (X)', lengthInput(d.stock.width, (v) => (d.stock.width = v), { min: 0.01 })),
    row('Height (Y)', lengthInput(d.stock.height, (v) => (d.stock.height = v), { min: 0.01 })),
    row('Thickness', lengthInput(d.stock.thickness, (v) => (d.stock.thickness = v), { min: 0.01 })),
    h('div', { class: 'hint' }, 'All sizes in inches. You can type 11 1/4, 3/4, 19mm… You can change these later.'),
  );
  const m = modal('New project', body, [
    button('Cancel', () => m.close()),
    button(
      'Create',
      async () => {
        // let pending input "change" events fire first
        (document.activeElement as HTMLElement | null)?.blur();
        await new Promise((r) => setTimeout(r, 0));
        const file = slugName(name) + '.cnc.json';
        try {
          const existing = await api.listProjects();
          if (existing.some((f) => f.name === file) && !confirm(`${file} already exists. Replace it?`)) return;
        } catch {
          /* offline: continue */
        }
        d.name = slugName(name).replace(/-/g, ' ');
        m.close();
        onCreate(d, file);
      },
      { class: 'primary' },
    ),
  ]);
  setTimeout(() => nameIn.select(), 0);
}

export function saveAsDialog(onSave: (name: string) => void): void {
  const nameIn = h('input', { type: 'text', value: (store.state.fileName ?? 'my-sign').replace(/\.cnc\.json$/, '') }) as HTMLInputElement;
  nameIn.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') go();
  });
  const go = () => {
    m.close();
    onSave(slugName(nameIn.value) + '.cnc.json');
  };
  const m = modal('Save as', h('div', {}, row('File name', nameIn), h('div', { class: 'hint' }, 'Saved as a .cnc.json file in your projects folder.')), [
    button('Cancel', () => m.close()),
    button('Save', go, { class: 'primary' }),
  ]);
  setTimeout(() => nameIn.select(), 0);
}

/** Download the design JSON (backup / move to another computer). */
export function downloadDesign(d: Design, fileName: string | null): void {
  const blob = new Blob([serializeDesign(d)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: fileName ?? 'design.cnc.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function uploadDesign(onLoad: (d: Design, name: string) => void): void {
  const inp = h('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
  inp.onchange = async () => {
    const f = inp.files?.[0];
    if (!f) return;
    try {
      onLoad(parseDesign(await f.text()), slugName(f.name) + '.cnc.json');
    } catch (e) {
      store.toast((e as Error).message, 'error');
    }
  };
  inp.click();
}

// ---------------- image trace ----------------

const MAX_TRACE_PX = 1400;

function loadImage(src: Blob | string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image'));
    img.src = typeof src === 'string' ? src : URL.createObjectURL(src);
  });
}

/** Open the trace dialog for a pasted / imported image. */
export async function traceDialog(src: Blob | string, topts: { fromLibrary?: boolean } = {}): Promise<void> {
  let img: HTMLImageElement;
  try {
    img = await loadImage(src);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('Could not read that picture (an SVG without a size?). Use Import as vectors for SVG files.');
  } catch (e) {
    store.toast((e as Error).message, 'error');
    return;
  }
  // downscale big images (tracing time grows with pixel count)
  const k = Math.min(1, MAX_TRACE_PX / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.max(1, Math.round(img.naturalWidth * k));
  const H = Math.max(1, Math.round(img.naturalHeight * k));
  const work = h('canvas', { width: W, height: H }) as HTMLCanvasElement;
  const wctx = work.getContext('2d', { willReadFrequently: true })!;
  wctx.fillStyle = '#fff';
  wctx.fillRect(0, 0, W, H);
  wctx.drawImage(img, 0, 0, W, H);
  const pixels = wctx.getImageData(0, 0, W, H);
  const dataUrl = work.toDataURL('image/png');

  const stock = store.state.design.stock;
  const aspect = H / W;
  let width = Math.min(stock.width * 0.8, (stock.height * 0.8) / aspect);
  const opts: Required<Pick<TraceOptions, 'threshold' | 'invert' | 'tolerance' | 'smooth' | 'minArea'>> = {
    threshold: otsuThreshold(pixels),
    invert: false,
    tolerance: 1.0,
    smooth: true,
    minArea: Math.max(8, Math.round((W * H) / 40000)),
  };
  let keepImage = false;
  const canSave = !topts.fromLibrary && typeof src !== 'string';
  let saveToLib = canSave;

  const preview = h('canvas', { class: 'trace-preview' }) as HTMLCanvasElement;
  const info = h('div', { class: 'hint' });
  const sizeInfo = h('span', { class: 'dim' });
  let timer: ReturnType<typeof setTimeout> | null = null;
  let shapes = traceImage(pixels, opts, { x: 0, y: 0, width: W });

  const draw = () => {
    const box = preview.parentElement!.getBoundingClientRect();
    const scale = Math.min((box.width - 4) / W, 360 / H);
    preview.width = Math.round(W * scale);
    preview.height = Math.round(H * scale);
    const c = preview.getContext('2d')!;
    c.globalAlpha = 0.35;
    c.drawImage(work, 0, 0, preview.width, preview.height);
    c.globalAlpha = 1;
    c.fillStyle = 'rgba(30,136,229,0.35)';
    c.strokeStyle = '#d32f2f';
    c.lineWidth = 1.2;
    for (const s of shapes) {
      c.beginPath();
      for (const ct of flattenPath(s.cmds, 0.3)) {
        ct.points.forEach(([x, y], i) => {
          const X = x * scale, Y = (H - y) * scale; // shapes are Y-up in pixel units
          if (i === 0) c.moveTo(X, Y);
          else c.lineTo(X, Y);
        });
        c.closePath();
      }
      c.fill('evenodd');
      c.stroke();
    }
    info.textContent = `${shapes.length} shape${shapes.length === 1 ? '' : 's'} found.`;
    sizeInfo.textContent = `→ ${formatLength(width, 3)}" × ${formatLength(width * aspect, 3)}"`;
  };
  const retrace = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      shapes = traceImage(pixels, opts, { x: 0, y: 0, width: W });
      draw();
    }, 60);
  };
  const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, title = '') => {
    const out = h('span', { class: 'dim' }, String(get()));
    const s = h('input', {
      type: 'range', min, max, step, value: get(), title,
      oninput: () => {
        set(Number(s.value));
        out.textContent = s.value;
        retrace();
      },
    }) as HTMLInputElement;
    return row(label, s, out);
  };
  const check = (label: string, get: () => boolean, set: (v: boolean) => void, title = '') =>
    row(label, h('input', { type: 'checkbox', checked: get(), title, onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); retrace(); } }));

  const body = h(
    'div',
    { class: 'trace' },
    h('div', { class: 'trace-view' }, preview),
    info,
    slider('Threshold', 1, 255, 1, () => opts.threshold, (v) => (opts.threshold = v), 'Pixels darker than this become shapes'),
    check('Invert (trace light parts)', () => opts.invert, (v) => (opts.invert = v)),
    slider('Detail tolerance (px)', 0.6, 4, 0.1, () => opts.tolerance, (v) => (opts.tolerance = v), 'Higher = fewer points, smoother; lower = follows the pixels more closely'),
    check('Smooth curves', () => opts.smooth, (v) => (opts.smooth = v)),
    slider('Ignore specks smaller than (px²)', 0, 2000, 1, () => opts.minArea, (v) => (opts.minArea = v)),
    row('Width on stock', lengthInput(width, (v) => { width = v; draw(); }, { min: 0.01 }), sizeInfo),
    check('Keep the picture as a reference layer', () => keepImage, (v) => (keepImage = v)),
    ...(canSave ? [row('Save a copy in my image library', h('input', { type: 'checkbox', checked: saveToLib, onchange: (e: Event) => (saveToLib = (e.target as HTMLInputElement).checked) }))] : []),
  );
  const m = modal('Trace image to vectors', body, [
    button('Cancel', () => m.close()),
    button(
      'Add vectors',
      () => {
        (document.activeElement as HTMLElement | null)?.blur();
        const height = width * aspect;
        const x = (stock.width - width) / 2;
        const y = (stock.height - height) / 2;
        const placed = traceImage(pixels, opts, { x, y, width });
        if (!placed.length) {
          store.toast('Nothing to trace — try moving the threshold slider or Invert.', 'warn');
          return;
        }
        const vecs: PathVector[] = placed.map((s, i) => ({ id: newId(), name: `Trace ${i + 1}`, type: 'path', d: serializePathData(s.cmds) }));
        const im: ImageRef | null = keepImage ? { id: newId('img'), name: 'Traced picture', dataUrl, x, y, width, height, opacity: 0.4 } : null;
        store.commit((d) => ({ ...d, vectors: [...d.vectors, ...vecs], images: im ? [...d.images, im] : d.images }));
        store.select(vecs.map((v) => v.id));
        store.toast(`Added ${vecs.length} traced shape${vecs.length === 1 ? '' : 's'} (${formatLength(width, 3)}" wide).`);
        if (saveToLib && typeof src !== 'string') void saveCopyToLibrary(src);
        m.close();
      },
      { class: 'primary' },
    ),
  ], { wide: true });
  requestAnimationFrame(draw);
  void m;
}

/** Read an image from the system clipboard (button click — needs browser permission). */
export async function pasteImageFromClipboard(): Promise<boolean> {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith('image/'));
      if (type) {
        await traceDialog(await it.getType(type));
        return true;
      }
    }
    store.toast('No image on the clipboard. Copy a picture first (or use Import image).', 'warn');
  } catch {
    store.toast('The browser blocked clipboard access. Click the canvas and press Ctrl+V instead.', 'warn');
  }
  return false;
}

/** A picture or SVG chosen by the user (or pasted / dropped). SVG becomes real vectors, others are traced. */
export async function openPictureFile(f: File | Blob, name?: string): Promise<void> {
  const fileName = name ?? (f instanceof File ? f.name : '');
  if (/\.svg$/i.test(fileName) || f.type === 'image/svg+xml') return svgImportDialog(await f.text(), { blob: f, fileName });
  return traceDialog(f);
}

export function importImageFile(): void {
  const inp = h('input', { type: 'file', accept: 'image/*,.svg' }) as HTMLInputElement;
  inp.onchange = () => {
    const f = inp.files?.[0];
    if (f) void openPictureFile(f);
  };
  inp.click();
}

/** Keep a copy of a picture the user just used, in the image library. */
export async function saveCopyToLibrary(blob: Blob, fileName?: string): Promise<void> {
  try {
    const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/svg+xml' ? 'svg' : blob.type === 'image/webp' ? 'webp' : 'png';
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    const name = fileName || (blob instanceof File ? blob.name : `pasted-${stamp}.${ext}`);
    const r = await api.saveToLibrary(name, blob);
    store.toast(`Saved a copy in your image library as "${r.name}".`);
  } catch (e) {
    store.toast('Could not save to the image library: ' + (e as Error).message, 'warn');
  }
}

/** Import an SVG file as real, editable shapes (curves stay curves) at an exact size. */
export function svgImportDialog(text: string, o: { blob?: Blob; fileName?: string; fromLibrary?: boolean } = {}): void {
  let imp: ReturnType<typeof parseSvg>;
  try {
    imp = parseSvg(text);
  } catch (e) {
    store.toast((e as Error).message, 'error');
    return;
  }
  const stock = store.state.design.stock;
  if (!imp.shapes.length || !bboxValid(imp.bbox)) {
    store.toast(imp.warnings[0] ?? 'No shapes were found in that SVG.', 'warn');
    return;
  }
  const natW = bboxWidth(imp.bbox), natH = bboxHeight(imp.bbox);
  const aspect = natH / natW;
  const fitW = Math.min(stock.width * 0.8, (stock.height * 0.8) / aspect);
  // a file that states its real size (inches / mm) is imported at that size when it fits on the stock
  let width = imp.physical && natW <= stock.width && natH <= stock.height ? natW : fitW;
  let saveToLib = !!o.blob && !o.fromLibrary;

  const preview = h('canvas', { class: 'trace-preview' }) as HTMLCanvasElement;
  const sizeInfo = h('span', { class: 'dim' });
  const draw = () => {
    const box = preview.parentElement?.getBoundingClientRect();
    const maxW = Math.max(200, (box?.width ?? 600) - 4), maxH = 320;
    const sc = Math.min(maxW / natW, maxH / natH);
    preview.width = Math.max(1, Math.round(natW * sc));
    preview.height = Math.max(1, Math.round(natH * sc));
    const c = preview.getContext('2d')!;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, preview.width, preview.height);
    c.strokeStyle = '#1a237e';
    c.fillStyle = 'rgba(30,136,229,0.25)';
    c.lineWidth = 1.2;
    for (const sh of imp.shapes) {
      c.beginPath();
      for (const ct of flattenPath(sh.cmds, 0.5 / sc)) {
        ct.points.forEach(([x, y], i) => {
          const X = (x - imp.bbox.minX) * sc, Y = (imp.bbox.maxY - y) * sc;
          if (i === 0) c.moveTo(X, Y);
          else c.lineTo(X, Y);
        });
        if (ct.closed) c.closePath();
      }
      c.fill('evenodd');
      c.stroke();
    }
    const fits = width <= stock.width && width * aspect <= stock.height;
    sizeInfo.textContent = `→ ${formatLength(width, 3)}" × ${formatLength(width * aspect, 3)}"${fits ? '' : '  (bigger than the stock!)'}`;
    sizeInfo.className = fits ? 'dim' : 'warn';
  };
  const widthIn = lengthInput(width, (v) => { width = v; draw(); }, { min: 0.01 });
  const body = h(
    'div',
    { class: 'trace' },
    h('div', { class: 'trace-view' }, preview),
    h('div', { class: 'hint' }, `${imp.shapes.length} shape${imp.shapes.length === 1 ? '' : 's'} found${imp.physical ? `. The file says it is ${formatLength(imp.physical.width, 3)}" × ${formatLength(imp.physical.height, 3)}".` : '.'} They are imported as real curves you can resize, move and machine.`),
    ...imp.warnings.map((w) => h('div', { class: 'warn' }, '⚠ ' + w)),
    row('Width on stock', widthIn, sizeInfo),
    h('div', { class: 'btns' },
      button('Original size', () => { width = natW; widthIn.value = formatLength(width, 4); draw(); }, { title: "The size written in the file (pixel-sized files count 96 pixels per inch)" }),
      button('Fit to stock', () => { width = fitW; widthIn.value = formatLength(width, 4); draw(); }),
    ),
    ...(o.blob && !o.fromLibrary ? [row('Save a copy in my image library', h('input', { type: 'checkbox', checked: saveToLib, onchange: (e: Event) => (saveToLib = (e.target as HTMLInputElement).checked) }))] : []),
  );
  const m = modal(`Import SVG${o.fileName ? ': ' + o.fileName : ''}`, body, [
    button('Cancel', () => m.close()),
    button('Import shapes', () => {
      (document.activeElement as HTMLElement | null)?.blur();
      const r = svgToVectors(imp, { width, cx: stock.width / 2, cy: stock.height / 2 });
      store.commit((d) => ({ ...d, vectors: [...d.vectors, ...r.vectors] }));
      store.select(r.vectors.map((v) => v.id));
      store.toast(`Imported ${r.vectors.length} shape${r.vectors.length === 1 ? '' : 's'} (${formatLength(r.width, 3)}" × ${formatLength(r.height, 3)}").`);
      if (saveToLib && o.blob) void saveCopyToLibrary(o.blob, o.fileName);
      m.close();
    }, { class: 'primary' }),
  ], { wide: true });
  requestAnimationFrame(draw);
}
