/** App entry: wires the store, canvas, panels, keyboard, file watching. */
import './styles.css';
import { Design, createDesign, parseDesign, serializeDesign } from '../core/design';
import { formatLength } from '../core/units';
import { api } from './api';
import { DesignCanvas } from './canvas';
import { downloadDesign, importImageFile, newProjectDialog, openPictureFile, openProjectDialog, pasteImageFromClipboard, saveAsDialog, svgImportDialog, traceDialog, uploadDesign } from './dialogs';
import { imageLibraryDialog } from './imageLibrary';
import { button, h } from './dom';
import { fonts } from './fontsClient';
import { geom } from './geomCache';
import { actions, buildRightPanel, buildToolOptions, buildToolbar, toolKeyMap } from './panels';
import { store } from './store';
import { View3D } from './view3d';
import { cam } from './cam';
import { buildToolpathPanel } from './toolpathPanel';
import { buildReliefPanel } from './reliefPanel';
import { loadMachines } from './machinesDialog';
import { getPrefs, loadPrefs } from './prefs';
import { applyPrefs, settingsDialog } from './settings';
import { drawToolpaths } from './toolpathOverlay';
import { cloneDefaultTools } from '../core/tools';

const $ = (id: string) => document.getElementById(id)!;
const LAST_KEY = 'cnc-studio:last-project';

const canvas = new DesignCanvas($('view2d'));
const view3d = new View3D($('view3d'));

store.saver = async (d: Design, name: string) => {
  await api.saveProject(name, serializeDesign(d));
  try {
    localStorage.setItem(LAST_KEY, name);
  } catch {
    /* private mode */
  }
};

// ---------- top bar ----------
function buildTopBar(): void {
  const el = $('topbar');
  const status = h('span', { class: 'save-status' });
  const fileLabel = h('span', { class: 'file-name' });
  const undoBtn = button('↶', () => store.undo(), { title: 'Undo (Ctrl+Z)', class: 'icon big' });
  const redoBtn = button('↷', () => store.redo(), { title: 'Redo (Ctrl+Y)', class: 'icon big' });
  const v2 = button('2D', () => store.setView('2d'), { class: 'seg' });
  const v3 = button('3D', () => store.setView('3d'), { class: 'seg' });
  const autosave = h('input', { type: 'checkbox', checked: store.state.autosave, onchange: (e: Event) => { store.state.autosave = (e.target as HTMLInputElement).checked; if (store.state.autosave) store.markDirty(); } });
  el.append(
    h('span', { class: 'brand' }, 'CNC Studio'),
    button('New', () => newProjectDialog(async (d, name) => {
      d.cam = { ...(d.cam ?? { safeZ: 0.2, rapidXY: 150, rapidZ: 60, spindleDelay: 3 }), safeZ: getPrefs().safeZ };
      try { const lib = await api.getToolLibrary(); d.tools = lib?.length ? lib : cloneDefaultTools(); } catch { /* keep defaults */ }
      try { const ms = await api.getMachines(); const cur = ms.find((x) => x.id === store.state.design.machine?.id) ?? ms[0]; if (cur) d.machine = { ...cur }; } catch { /* keep default */ }
      store.load(d, name); canvas.fit(); void store.save(name);
    })),
    button('Open', () => openProjectDialog(openProject)),
    button('Save', () => saveNow(), { title: 'Save (Ctrl+S)' }),
    button('Save as…', () => saveAsDialog((n) => void store.save(n))),
    h('span', { class: 'sep' }),
    undoBtn,
    redoBtn,
    h('span', { class: 'sep' }),
    button('Paste picture', () => void pasteImageFromClipboard(), { title: 'Trace a picture from the clipboard into vectors (or press Ctrl+V on the drawing)' }),
    button('Import picture', importImageFile, { title: 'Trace a picture, or import an SVG file as real shapes' }),
    button('🖼 Images', () => void imageLibraryDialog(), { title: 'Your image library: pictures and SVG files kept on this computer' }),
    h('span', { class: 'sep' }),
    h('span', { class: 'segs' }, v2, v3),
    h('span', { class: 'spacer' }),
    fileLabel,
    status,
    h('label', { class: 'autosave', title: 'Save automatically after every change' }, autosave, ' Autosave'),
    button('⚙ Settings', () => void settingsDialog('bits', { applyPrefs: (p) => { applyPrefs(canvas.options, p); store.emit('status'); } }), { title: 'Bits, machines, folders, preferences, Claude, fonts' }),
    button('⋯', () => moreMenu(), { title: 'More', class: 'icon big' }),
  );
  const update = () => {
    const s = store.state;
    fileLabel.textContent = s.fileName ? s.fileName.replace(/\.cnc\.json$/, '') : 'Not saved yet';
    status.textContent = { saved: '✓ saved', unsaved: '● unsaved', saving: 'saving…', error: '⚠ save failed' }[s.saveStatus];
    status.className = 'save-status ' + s.saveStatus;
    status.title = s.saveError ?? '';
    undoBtn.disabled = !store.canUndo();
    redoBtn.disabled = !store.canRedo();
    v2.classList.toggle('active', s.view === '2d');
    v3.classList.toggle('active', s.view === '3d');
  };
  store.subscribe(update);
  update();
}

function moreMenu(): void {
  const menu = h(
    'div',
    { class: 'menu' },
    button('Download design file (.json)', () => { downloadDesign(store.state.design, store.state.fileName); close(); }),
    button('Load design file from disk…', () => { uploadDesign((d, name) => { store.load(d, name); canvas.fit(); void store.save(name); }); close(); }),
    button('Folders & files…', () => { close(); void settingsDialog('folders'); }),
    button('Re-scan fonts', async () => { close(); fonts.list = await api.rescanFonts(); fonts.version++; store.emit('fonts'); store.toast(`${fonts.list.length} fonts found.`); }),
    button('Keyboard shortcuts', () => { close(); store.toast('V select · R rect · C circle · P polygon · L line · B curve · T text · H pan · Del delete · Ctrl+D duplicate · arrows nudge 1/16" (Shift 1/4") · Ctrl+Z/Y undo/redo · Ctrl+S save · F zoom to stock · Esc cancel'); }),
  );
  const close = () => menu.remove();
  document.body.append(menu);
  setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target as Node)) close(); }, { once: true }), 0);
}

async function saveNow(): Promise<void> {
  if (!store.state.fileName) return saveAsDialog((n) => void store.save(n));
  await store.save();
  if (store.state.saveStatus === 'error') store.toast('Save failed: ' + store.state.saveError, 'error');
}

async function openProject(name: string): Promise<void> {
  try {
    const d = parseDesign(await api.readProject(name));
    await fonts.ensure(d.vectors.flatMap((v) => (v.type === 'text' ? [{ font: v.font, style: v.style }] : [])));
    store.select([]);
    store.load(d, name);
    canvas.fit();
    localStorage.setItem(LAST_KEY, name);
  } catch (e) {
    store.toast(`Could not open ${name}: ${(e as Error).message}`, 'error');
  }
}

// ---------- status bar ----------
function buildStatusBar(): void {
  const el = $('statusbar');
  const pos = h('span', { class: 'pos' });
  const msg = h('span', { class: 'msg' });
  el.append(pos, msg);
  canvas.onCursor = ([x, y]) => (pos.textContent = `X ${formatLength(x, 3)}"  Y ${formatLength(y, 3)}"`);
  let timer: ReturnType<typeof setTimeout> | null = null;
  store.subscribe((s, k) => {
    if (k !== 'status' || !s.message) return;
    msg.textContent = s.message.text;
    msg.className = 'msg ' + s.message.kind;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => (msg.textContent = ''), s.message.kind === 'info' ? 6000 : 12000);
  });
}

// ---------- keyboard + paste ----------
function isTyping(e: Event): boolean {
  const t = e.target as HTMLElement;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

function bindKeys(): void {
  const tools = toolKeyMap();
  window.addEventListener('keydown', (e) => {
    if (isTyping(e) || document.querySelector('.modal-back')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); return; }
    if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); store.redo(); return; }
    if (mod && k === 's') { e.preventDefault(); void saveNow(); return; }
    if (mod && k === 'd') { e.preventDefault(); actions.duplicate(); return; }
    if (mod && k === 'a') { e.preventDefault(); actions.selectAll(); return; }
    if (mod && k === 'c') { actions.copy(); return; }
    if (mod) return; // let Ctrl+V reach the paste handler
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); actions.deleteSelected(); return; }
    if (e.key === 'Escape') {
      if (canvas.drawing) canvas.cancelShape();
      else if (store.state.view === '3d') store.setView('2d');
      else { store.select([]); store.setTool('select'); }
      return;
    }
    if (e.key === 'Enter') { canvas.finishShape(); return; }
    const step = e.shiftKey ? 0.25 : 0.0625;
    const arrows: Record<string, [number, number]> = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, step], arrowdown: [0, -step] };
    if (arrows[k]) { e.preventDefault(); actions.nudge(...arrows[k]); return; }
    if (k === 'f') { canvas.fit(); return; }
    if (k === ']') { actions.order(true); return; }
    if (k === '[') { actions.order(false); return; }
    if (tools[k] && !canvas.drawing) {
      if (store.state.view !== '2d') store.setView('2d');
      store.setTool(tools[k]);
    }
  });
  window.addEventListener('paste', (e) => {
    if (isTyping(e) || document.querySelector('.modal-back')) return;
    const items = e.clipboardData?.items ?? [];
    for (const it of items) {
      if (it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) {
          e.preventDefault();
          void traceDialog(f);
          return;
        }
      }
    }
    // SVG text copied from Inkscape / Illustrator / a web page
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(plain)) {
      e.preventDefault();
      svgImportDialog(plain, { blob: new Blob([plain], { type: 'image/svg+xml' }) });
      return;
    }
    // an SVG/HTML <img> copied from a web page arrives as html with a src URL
    const html = e.clipboardData?.getData('text/html');
    const m = html?.match(/<img[^>]+src="(data:image\/[^"]+)"/i);
    if (m) {
      e.preventDefault();
      void traceDialog(m[1]);
      return;
    }
    if (actions.paste()) e.preventDefault();
  });
  // drag & drop an image file onto the window
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (document.querySelector('.modal-back')) return;
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (f.type.startsWith('image/') || /\.svg$/i.test(f.name)) void openPictureFile(f);
    else if (f.name.endsWith('.json')) f.text().then((t) => { try { const d = parseDesign(t); store.load(d, f.name.endsWith('.cnc.json') ? f.name : f.name.replace(/\.json$/, '.cnc.json')); canvas.fit(); void store.save(); } catch (err) { store.toast((err as Error).message, 'error'); } });
  });
}

// ---------- live reload when the file changes on disk ----------
function bindFileWatch(): void {
  if (!import.meta.hot) return;
  // Claude (MCP server) asked the app to show a project
  import.meta.hot.on('studio:open', async ({ name }: { name: string }) => {
    if (name === store.state.fileName) return;
    await openProject(name);
    store.toast(`Opened ${name.replace(/\.cnc\.json$/, '')} (from Claude).`);
  });
  import.meta.hot.on('studio:file-changed', async ({ name, text }: { name: string; text: string }) => {
    if (name !== store.state.fileName) return;
    try {
      const d = parseDesign(text);
      await fonts.ensure(d.vectors.flatMap((v) => (v.type === 'text' ? [{ font: v.font, style: v.style }] : [])));
      const stockChanged = JSON.stringify(d.stock) !== JSON.stringify(store.state.design.stock);
      store.load(d, name, true); // keepHistory: Ctrl+Z undoes the outside change
      if (stockChanged) canvas.fit();
      store.toast(`Reloaded ${name} (changed outside the app). Ctrl+Z to undo.`);
    } catch (e) {
      store.toast(`${name} changed on disk but has an error, so it was NOT loaded: ${(e as Error).message}`, 'error');
    }
  });
}

async function runSimulation(): Promise<void> {
  store.setView('3d');
  try {
    await cam.simulate(store.state.design);
    view3d.setHeightmap(cam.state.heightmap);
    view3d.update(store.state.design);
    store.toast('Simulation done: this is what the board will look like after all enabled toolpaths.');
  } catch (e) {
    store.toast('Simulation failed: ' + (e as Error).message, 'error');
  }
}

// ---------- start ----------
async function start(): Promise<void> {
  applyPrefs(canvas.options, await loadPrefs());
  buildTopBar();
  buildToolbar($('toolbar'));
  buildToolOptions($('tooloptions'), canvas);
  let tpRender: (() => void) | null = null;
  buildRightPanel($('panel'), canvas, (into) => {
    tpRender = buildToolpathPanel(into, () => void runSimulation());
    tpRender();
  }, (into) => buildReliefPanel(into)());
  canvas.overlay = drawToolpaths;
  let lastRelief: unknown = null;
  cam.listeners.add(() => {
    store.emit('cam');
    canvas.requestRender();
    if (cam.state.relief !== lastRelief) {
      lastRelief = cam.state.relief;
      view3d.setRelief(cam.state.relief, store.state.design.relief?.depth);
      if (store.state.view === '3d') view3d.update(store.state.design);
    }
  });
  buildStatusBar();
  bindKeys();
  bindFileWatch();
  $('back2d').addEventListener('click', () => store.setView('2d'));

  store.subscribe((s, k) => {
    if (k === 'design' || k === 'file') {
      geom.prune(new Set(s.design.vectors.map((v) => v.id)));
      cam.schedule(s.design);
      cam.scheduleRelief(s.design);
      // the simulation no longer matches the design
      if (cam.state.heightmap) {
        cam.state.heightmap = null;
        view3d.setHeightmap(null);
      }
    }
    if (k === 'view') {
      $('view2d').hidden = s.view !== '2d';
      $('view3d').hidden = s.view !== '3d';
      $('back2d').hidden = s.view !== '3d';
      $('hint3d').hidden = s.view !== '3d';
      if (s.view === '3d') view3d.update(s.design);
    }
    if (s.view === '3d' && (k === 'design' || k === 'fonts')) view3d.update(s.design);
    canvas.requestRender();
  });
  fonts.onChange = () => store.emit('fonts');
  const fontsReady = fonts.init();
  void loadMachines().then(() => store.emit('file'));

  // reopen the last project, else the newest one, else start fresh
  let opened = false;
  try {
    const files = await api.listProjects();
    const last = localStorage.getItem(LAST_KEY);
    const pick = files.find((f) => f.name === last) ?? files[0];
    if (pick) {
      await fontsReady;
      await openProject(pick.name);
      opened = true;
    }
  } catch (e) {
    store.toast('Could not reach the local server: ' + (e as Error).message, 'error');
  }
  if (!opened) {
    store.load(createDesign('Untitled'), null);
    canvas.fit();
  }
  // tell the launcher this window is still open
  const beat = () => fetch('/api/ping').catch(() => {});
  beat();
  setInterval(beat, 5000);
  (window as any).cncStudio = { store, canvas, fonts, get camState() { return cam.state; } }; // handy for debugging & automated UI tests
}

void start();
