/** Image library: pictures and SVGs you keep on disk (in <projects folder>/images) to trace or use again. */
import { ImageRef, newId } from '../core/design';
import { api, LibraryImage } from './api';
import { modal, svgImportDialog, traceDialog } from './dialogs';
import { button, h } from './dom';
import { addHeightmapFromImage } from './reliefPanel';
import { store } from './store';

const isSvg = (name: string) => /\.svg$/i.test(name);
const isImageFile = (f: File) => /\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(f.name) || f.type.startsWith('image/');
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that picture.'));
    img.src = url;
  });
}

/** Put a library picture on the drawing as a faint reference layer (never cut). */
export async function addReferencePicture(name: string): Promise<void> {
  const img = await loadImg(api.libraryUrl(name));
  const w0 = img.naturalWidth || 800, h0 = img.naturalHeight || 600;
  const k = Math.min(1, 1000 / Math.max(w0, h0));
  const cv = h('canvas', { width: Math.max(1, Math.round(w0 * k)), height: Math.max(1, Math.round(h0 * k)) }) as HTMLCanvasElement;
  cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height);
  const s = store.state.design.stock;
  const aspect = cv.height / cv.width;
  const width = Math.min(s.width * 0.8, (s.height * 0.8) / aspect);
  const im: ImageRef = { id: newId('img'), name, dataUrl: cv.toDataURL('image/png'), x: (s.width - width) / 2, y: (s.height - width * aspect) / 2, width, height: width * aspect, opacity: 0.5 };
  store.commit((d) => ({ ...d, images: [...d.images, im] }));
  store.select([im.id]);
  store.toast(`Added "${name}" as a reference picture (it guides your drawing and is never cut).`);
}

export async function imageLibraryDialog(): Promise<void> {
  let items: LibraryImage[] = [];
  let selected: string | null = null;
  let filter = '';
  const grid = h('div', { class: 'lib-grid' });
  const actions = h('div', { class: 'lib-actions' });
  const info = h('div', { class: 'hint' });
  const search = h('input', { type: 'text', placeholder: 'Search pictures…', oninput: () => { filter = search.value.trim().toLowerCase(); render(); } }) as HTMLInputElement;
  search.addEventListener('keydown', (e) => e.stopPropagation());
  const drop = h('div', { class: 'lib-drop' }, grid, h('div', { class: 'lib-drop-msg' }, 'Drop pictures here to add them'));
  const body = h('div', { class: 'lib' }, h('div', { class: 'lib-bar' }, search), drop, info, actions);
  const dlg = modal('Image library', body, [button('Close', () => dlg.close(), { class: 'primary' })], { wide: true });
  dlg.el.classList.add('lib-modal');

  const reload = async (select?: string) => {
    try {
      items = await api.listLibrary();
    } catch (e) {
      info.textContent = 'Could not read the library: ' + (e as Error).message;
      items = [];
    }
    if (select) selected = select;
    if (selected && !items.some((i) => i.name === selected)) selected = null;
    render();
  };

  const upload = async (files: File[]) => {
    const good = files.filter(isImageFile);
    if (!good.length) return store.toast('Only .png, .jpg, .gif, .bmp, .webp and .svg pictures can be added.', 'warn');
    let last: string | undefined;
    try {
      for (const f of good) last = (await api.saveToLibrary(f.name, f)).name;
      store.toast(`Added ${good.length} picture${good.length === 1 ? '' : 's'} to your library.`);
    } catch (e) {
      store.toast('Could not add: ' + (e as Error).message, 'error');
    }
    await reload(last);
  };

  const pasteFromClipboard = async () => {
    try {
      for (const it of await navigator.clipboard.read()) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) {
          const blob = await it.getType(type);
          const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/svg+xml' ? 'svg' : type === 'image/webp' ? 'webp' : 'png';
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
          const r = await api.saveToLibrary(`pasted-${stamp}.${ext}`, blob);
          store.toast(`Saved the clipboard picture as "${r.name}".`);
          return void (await reload(r.name));
        }
      }
      store.toast('There is no picture on the clipboard. Copy one first.', 'warn');
    } catch {
      store.toast('The browser blocked clipboard access. Use Add pictures… instead.', 'warn');
    }
  };

  const addBtn = button('+ Add pictures…', () => {
    const inp = h('input', { type: 'file', accept: 'image/*,.svg', multiple: true }) as HTMLInputElement;
    inp.onchange = () => void upload([...(inp.files ?? [])]);
    inp.click();
  }, { class: 'primary' });
  const bar = body.querySelector('.lib-bar')!;
  bar.prepend(addBtn, button('Paste from clipboard', () => void pasteFromClipboard()), button('Open folder', () => void api.openFolder('images').catch((e) => store.toast((e as Error).message, 'error'))));

  // drag and drop files straight into the library
  drop.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove('over'); void upload([...(e.dataTransfer?.files ?? [])]); });

  const useIt = async (kind: 'trace' | 'svg' | 'reference' | 'heightmap', name: string) => {
    try {
      if (kind === 'svg') {
        const text = await (await fetch(api.libraryUrl(name))).text();
        dlg.close();
        svgImportDialog(text, { fileName: name, fromLibrary: true });
      } else if (kind === 'trace') {
        dlg.close();
        await traceDialog(api.libraryUrl(name), { fromLibrary: true });
      } else if (kind === 'reference') {
        await addReferencePicture(name);
        dlg.close();
      } else {
        await addHeightmapFromImage(await loadImg(api.libraryUrl(name)), name);
        dlg.close();
      }
    } catch (e) {
      store.toast((e as Error).message, 'error');
    }
  };

  const renderActions = () => {
    actions.innerHTML = '';
    const it = items.find((i) => i.name === selected);
    if (!it) return void actions.append(h('div', { class: 'hint' }, items.length ? 'Click a picture to see what you can do with it.' : ''));
    const svg = isSvg(it.name);
    actions.append(
      h('div', { class: 'lib-sel' }, h('b', {}, it.name), h('span', { class: 'dim' }, ` · ${fmtSize(it.size)} · ${svg ? 'SVG vector file' : 'picture'}`)),
      h('div', { class: 'btns' },
        ...(svg
          ? [button('Import as vectors…', () => void useIt('svg', it.name), { class: 'primary', title: 'Real curves: keeps every shape sharp and editable' }), button('Trace as a picture…', () => void useIt('trace', it.name), { title: 'Treat it as a flat picture and trace its outline' })]
          : [button('Trace to vectors…', () => void useIt('trace', it.name), { class: 'primary', title: 'Turn the picture into shapes you can cut' })]),
        button('Add as reference picture', () => void useIt('reference', it.name), { title: 'Show it faintly under your drawing as a guide' }),
        ...(svg ? [] : [button('Use as height map', () => void useIt('heightmap', it.name), { title: '3D relief: white = high, black = low' })]),
        button('Rename', async () => {
          const to = prompt('New name for this picture:', it.name);
          if (!to || to === it.name) return;
          try { const r = await api.renameInLibrary(it.name, to); await reload(r.name); } catch (e) { store.toast((e as Error).message, 'error'); }
        }),
        button('Delete', async () => {
          if (!confirm(`Delete "${it.name}" from your image library? This removes the file from your computer.`)) return;
          try { await api.deleteFromLibrary(it.name); selected = null; await reload(); } catch (e) { store.toast((e as Error).message, 'error'); }
        }),
      ),
    );
  };

  const render = () => {
    grid.innerHTML = '';
    const shown = items.filter((i) => !filter || i.name.toLowerCase().includes(filter));
    for (const it of shown) {
      grid.append(
        h(
          'div',
          { class: 'lib-card' + (it.name === selected ? ' sel' : ''), title: it.name, onclick: () => { selected = it.name; render(); }, ondblclick: () => void useIt(isSvg(it.name) ? 'svg' : 'trace', it.name) },
          h('div', { class: 'lib-thumb' }, h('img', { src: api.libraryUrl(it.name) + `&v=${Math.round(it.mtime)}`, loading: 'lazy', decoding: 'async', alt: it.name })),
          h('div', { class: 'lib-name' }, it.name),
          h('div', { class: 'lib-meta' }, `${fmtSize(it.size)}${isSvg(it.name) ? ' · SVG' : ''}`),
        ),
      );
    }
    if (!items.length) grid.append(h('div', { class: 'hint lib-empty' }, 'Your library is empty. Click "+ Add pictures…", drag files here, or paste from the clipboard. Pictures are stored in your projects folder (images), so they stay on your computer and sync with it.'));
    else if (!shown.length) grid.append(h('div', { class: 'hint lib-empty' }, 'No pictures match your search.'));
    info.textContent = items.length ? `${items.length} picture${items.length === 1 ? '' : 's'}. Double-click one to use it.` : '';
    renderActions();
  };

  await reload();
}
