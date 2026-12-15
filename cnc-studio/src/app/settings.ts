/** Settings: your bits, machines, folders, preferences, Claude connection, fonts. */
import { Tool, cloneDefaultTools } from '../core/tools';
import { machineOf } from '../core/machine';
import { formatLength } from '../core/units';
import { api, Prefs } from './api';
import { modal } from './dialogs';
import { button, h, lengthInput, row, select } from './dom';
import { fonts } from './fontsClient';
import { machinesDialog, loadMachines } from './machinesDialog';
import { getPrefs, setPrefs } from './prefs';
import { store } from './store';
import { exportLibrary, getLibrary, importLibraryFile, newToolDialog, saveLibrary, toolForm } from './toolsManager';

export type SettingsTab = 'bits' | 'machines' | 'folders' | 'prefs' | 'claude' | 'fonts';

const TABS: [SettingsTab, string][] = [['bits', 'Bits (tools)'], ['machines', 'Machines'], ['folders', 'Folders & files'], ['prefs', 'Preferences'], ['claude', 'Claude'], ['fonts', 'Fonts']];

export function applyPrefs(canvasOptions: { snap: boolean; snapStep: number }, p: Prefs): void {
  store.state.autosave = p.autosave;
  canvasOptions.snap = p.snap;
  canvasOptions.snapStep = p.snapStep;
}

export async function settingsDialog(start: SettingsTab = 'bits', hooks: { applyPrefs?: (p: Prefs) => void } = {}): Promise<void> {
  const nav = h('div', { class: 'settings-nav' });
  const content = h('div', { class: 'settings-content' }, 'Loading…');
  let tab: SettingsTab = start;
  const dlg = modal('Settings', h('div', { class: 'settings' }, nav, content), [button('Close', () => dlg.close(), { class: 'primary' })], { wide: true });
  dlg.el.classList.add('settings-modal');

  const show = async (t: SettingsTab) => {
    tab = t;
    nav.innerHTML = '';
    for (const [id, label] of TABS) nav.append(h('button', { class: 'snav' + (id === tab ? ' active' : ''), onclick: () => void show(id) }, label));
    content.innerHTML = '';
    try {
      content.append(await ({ bits: bitsTab, machines: machinesTab, folders: foldersTab, prefs: prefsTab, claude: claudeTab, fonts: fontsTab }[t])(() => show(t), hooks));
    } catch (e) {
      content.append(h('div', { class: 'err' }, 'Could not load this page: ' + (e as Error).message));
    }
  };
  await show(start);
}

// ---------------- Bits ----------------

async function bitsTab(refresh: () => void): Promise<HTMLElement> {
  let lib: Tool[] = await getLibrary();
  let sel = lib[0]?.id;
  const status = h('span', { class: 'dim' });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const persist = () => {
    status.textContent = 'saving…';
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        await saveLibrary(lib);
        status.textContent = '✓ saved';
      } catch (e) {
        status.textContent = '';
        store.toast('Could not save the bit: ' + (e as Error).message, 'error');
      }
    }, 300);
  };
  const root = h('div', {});
  const render = () => {
    root.innerHTML = '';
    const list = h('div', { class: 'obj-list bit-list' });
    for (const t of lib) {
      const inProject = store.state.design.tools.some((x) => x.id === t.id);
      list.append(h('div', { class: 'obj' + (t.id === sel ? ' sel' : ''), onclick: () => { sel = t.id; render(); } }, h('span', { class: 'obj-name' }, t.name, h('span', { class: 'dim' }, ` · ${formatLength(t.diameter, 4)}"${inProject ? ' · in this project' : ''}`))));
    }
    const cur = lib.find((t) => t.id === sel);
    const right = h('div', { class: 'bit-edit' });
    if (cur) {
      right.append(
        toolForm(cur, (patch) => { Object.assign(cur, patch); persist(); }, render),
        h('div', { class: 'btns' },
          button('Add to this project', () => {
            store.commit((d) => ({ ...d, tools: d.tools.some((x) => x.id === cur.id) ? d.tools.map((x) => (x.id === cur.id ? { ...cur } : x)) : [...d.tools, { ...cur }] }));
            store.toast(`${cur.name} is now in this project (settings copied).`);
            render();
          }, { title: 'Projects keep their own copy of each bit. This copies the library version into the open project.' }),
          button('Duplicate', () => { const c = { ...cur, id: `tool-${Date.now().toString(36)}`, name: cur.name + ' copy' }; lib.push(c); sel = c.id; persist(); render(); }),
          button('Delete', () => { if (lib.length > 1 && confirm(`Remove ${cur.name} from your library? (Projects that already use it keep their copy.)`)) { lib = lib.filter((t) => t.id !== cur.id); sel = lib[0]?.id; persist(); render(); } }, { disabled: lib.length <= 1 }),
        ),
      );
    }
    root.append(
      h('div', { class: 'hint' }, 'Your bit library is shared by all projects: new projects start with it. Each project keeps its own copy of the bits it uses, so changing a bit here never changes an old project by surprise.'),
      h('div', { class: 'btns' },
        button('+ New bit', () => newToolDialog({ title: 'New bit', onCreate: (t) => { lib.push(t); sel = t.id; persist(); render(); } }), { class: 'primary' }),
        button('Export…', () => exportLibrary(lib), { title: 'Save your bits to a file (to copy to another computer)' }),
        button('Import…', () => importLibraryFile((merged) => { lib = merged; sel = lib[0]?.id; render(); })),
        button('Restore factory bits', () => { if (confirm('Add the five built-in bits back (and reset them to their original settings)?')) { for (const f of cloneDefaultTools()) { const i = lib.findIndex((t) => t.id === f.id); if (i >= 0) lib[i] = f; else lib.push(f); } persist(); render(); } }),
        status,
      ),
      h('div', { class: 'two-col' }, list, right),
    );
  };
  render();
  void refresh;
  return root;
}

// ---------------- Machines ----------------

async function machinesTab(): Promise<HTMLElement> {
  const ms = await loadMachines();
  const cur = machineOf(store.state.design);
  return h(
    'div',
    {},
    h('div', { class: 'hint' }, 'Machines tell CNC Studio how far each one can travel, how its spindle is controlled, and how fast it moves. Each project is set up for one machine (Design tab → Stock → Machine).'),
    h('div', { class: 'obj-list' }, ...ms.map((m) => h('div', { class: 'obj' + (m.id === cur.id ? ' sel' : '') }, h('span', { class: 'obj-name' }, m.name, h('span', { class: 'dim' }, ` · ${m.workX} × ${m.workY} × ${m.workZ} in · spindle ${m.spindle === 'manual' ? 'set by hand' : m.spindle === 'onoff' ? 'on/off' : 'speed controlled'}${m.id === cur.id ? ' · this project' : ''}`)))),
    ),
    h('div', { class: 'btns' }, button('Add / edit machines…', () => void machinesDialog(), { class: 'primary' })),
  );
}

// ---------------- Folders ----------------

async function foldersTab(): Promise<HTMLElement> {
  const info = await api.getSettings();
  const projIn = h('input', { type: 'text', value: info.projectsDir }) as HTMLInputElement;
  const gIn = h('input', { type: 'text', value: info.gcodeDir, placeholder: info.gcodeDirDefault }) as HTMLInputElement;
  for (const i of [projIn, gIn]) i.addEventListener('keydown', (e) => e.stopPropagation());
  const note = h('div', { class: 'hint' });
  const save = async (body: { projectsDir?: string; gcodeDir?: string }) => {
    try {
      const r = await api.saveSettings(body);
      note.textContent = r.restartNeeded ? 'Saved. Close CNC Studio and start it again to use the new projects folder.' : 'Saved.';
    } catch (e) {
      store.toast((e as Error).message, 'error');
    }
  };
  const open = (which: 'projects' | 'gcode' | 'fonts' | 'app') => api.openFolder(which, (store.state.fileName ?? 'job')).catch((e) => store.toast((e as Error).message, 'error'));
  return h(
    'div',
    {},
    h('div', { class: 'section-title' }, 'Projects folder'),
    h('div', { class: 'hint' }, 'Your projects, bits, machines, preferences and fonts live here. To share them between two computers, use a synced folder (for example OneDrive) and set the same folder on both.'),
    projIn,
    h('div', { class: 'btns' }, button('Save', () => void save({ projectsDir: projIn.value }), { class: 'primary' }), button('Open folder', () => void open('projects'))),
    h('div', { class: 'section-title', style: { marginTop: '16px' } }, 'G-code folder'),
    h('div', { class: 'hint' }, 'Where exported G-code (.nc files) is saved. Leave empty to keep it next to the project, in a folder named after it.'),
    gIn,
    h('div', { class: 'btns' }, button('Save', () => void save({ gcodeDir: gIn.value }), { class: 'primary' }), button('Use default', () => { gIn.value = ''; void save({ gcodeDir: '' }); }), button('Open folder', () => void open('gcode'))),
    note,
    h('div', { class: 'section-title', style: { marginTop: '16px' } }, 'Image library'),
    h('div', { class: 'hint' }, 'Pictures and SVG files you keep for tracing live in the images folder inside your projects folder (open it from the 🖼 Images button).'),
    h('div', { class: 'btns' }, button('Open image library folder', () => void api.openFolder('images'))),
    h('div', { class: 'section-title', style: { marginTop: '16px' } }, 'Saving and sending files'),
    h('div', { class: 'hint' }, 'Projects save automatically (see Preferences). In the app: Save as… saves a copy under a new name; ⋯ → Download design file saves a copy anywhere you choose; after Export G-code, each file has a Download link too.'),
    h('div', { class: 'btns' }, button('Open the CNC Studio program folder', () => void open('app'))),
  );
}

// ---------------- Preferences ----------------

async function prefsTab(_r: () => void, hooks: { applyPrefs?: (p: Prefs) => void }): Promise<HTMLElement> {
  const p: Prefs = JSON.parse(JSON.stringify(getPrefs()));
  const matIn = h('input', { type: 'text', value: p.newProject.material, onchange: (e: Event) => (p.newProject.material = (e.target as HTMLInputElement).value) }) as HTMLInputElement;
  matIn.addEventListener('keydown', (e) => e.stopPropagation());
  const note = h('span', { class: 'dim' });
  return h(
    'div',
    {},
    h('div', { class: 'section-title' }, 'New projects start with'),
    row('Width (X)', lengthInput(p.newProject.width, (v) => (p.newProject.width = v), { min: 0.01 })),
    row('Height (Y)', lengthInput(p.newProject.height, (v) => (p.newProject.height = v), { min: 0.01 })),
    row('Thickness', lengthInput(p.newProject.thickness, (v) => (p.newProject.thickness = v), { min: 0.01 })),
    row('Material', matIn),
    row('Safe height', lengthInput(p.safeZ, (v) => (p.safeZ = v), { min: 0.05, max: 2, title: 'how high the bit lifts when travelling' })),
    h('div', { class: 'section-title', style: { marginTop: '14px' } }, 'Working'),
    row('Autosave', h('input', { type: 'checkbox', checked: p.autosave, onchange: (e: Event) => (p.autosave = (e.target as HTMLInputElement).checked) }), h('span', { class: 'dim' }, 'save after every change')),
    row('Snap to grid', h('input', { type: 'checkbox', checked: p.snap, onchange: (e: Event) => (p.snap = (e.target as HTMLInputElement).checked) })),
    row('Snap size', select(String(p.snapStep), [['0.015625', '1/64"'], ['0.03125', '1/32"'], ['0.0625', '1/16"'], ['0.125', '1/8"'], ['0.25', '1/4"'], ['0.5', '1/2"'], ['1', '1"']], (v) => (p.snapStep = Number(v)))),
    h('div', { class: 'btns' },
      button('Save preferences', async () => {
        (document.activeElement as HTMLElement | null)?.blur();
        await new Promise((r) => setTimeout(r, 0));
        try {
          await api.saveSettings({ prefs: p });
          setPrefs(p);
          hooks.applyPrefs?.(p);
          note.textContent = '✓ saved';
        } catch (e) {
          store.toast((e as Error).message, 'error');
        }
      }, { class: 'primary' }),
      note,
    ),
    h('div', { class: 'hint' }, 'Everything in CNC Studio is in inches. Lengths accept 1 1/2, 3/4, 19mm and so on.'),
  );
}

// ---------------- Claude ----------------

async function claudeTab(refresh: () => void): Promise<HTMLElement> {
  const st = await api.claudeStatus();
  const msg = h('div', { class: 'hint' });
  return h(
    'div',
    {},
    h('div', { class: 'section-title' }, 'Claude desktop app'),
    h('div', { class: st.connected ? 'ok' : 'warn' }, st.connected ? '✓ CNC Studio is connected to the Claude desktop app.' : st.claudeFound ? 'Not connected yet.' : 'The Claude desktop app was not found on this computer. Install it from claude.ai/download, then connect.'),
    h('div', { class: 'hint' }, 'When connected, you can describe a sign or relief to Claude and it appears here with toolpaths ready. It uses your Claude plan (no API key).'),
    h('div', { class: 'btns' },
      button(st.connected ? 'Reconnect' : 'Connect to Claude', async () => {
        try {
          const r = await api.claudeConnect();
          msg.textContent = `Done (${r.updated.length} config file updated). Now quit Claude completely (right-click its icon by the clock → Quit) and open it again.`;
          setTimeout(refresh, 4000);
        } catch (e) {
          msg.textContent = 'Could not connect: ' + (e as Error).message;
        }
      }, { class: 'primary' }),
    ),
    msg,
    h('div', { class: 'hint' }, 'Step-by-step help is in CLAUDE_SETUP.md in the CNC Studio folder.'),
  );
}

// ---------------- Fonts ----------------

async function fontsTab(refresh: () => void): Promise<HTMLElement> {
  const info = await api.getSettings();
  const fams = fonts.families();
  const msg = h('div', { class: 'hint' });
  const add = () => {
    const inp = h('input', { type: 'file', accept: '.ttf,.otf', multiple: true }) as HTMLInputElement;
    inp.onchange = async () => {
      const files = [...(inp.files ?? [])];
      try {
        for (const f of files) await api.uploadFont(f.name, await f.arrayBuffer());
        fonts.list = await api.rescanFonts();
        fonts.version++;
        store.emit('fonts');
        store.toast(`Added ${files.length} font file(s).`);
        refresh();
      } catch (e) {
        msg.textContent = (e as Error).message;
      }
    };
    inp.click();
  };
  return h(
    'div',
    {},
    h('div', { class: 'section-title' }, 'Fonts'),
    h('div', { class: 'hint' }, `${fams.length} font families are available: the five built in (Roboto, Roboto Slab, Oswald, Lobster, Bebas Neue) plus every font installed on this computer, plus the fonts you add here.`),
    h('div', { class: 'btns' },
      button('Add font file…', add, { class: 'primary', title: '.ttf or .otf files' }),
      button('Open my fonts folder', () => void api.openFolder('fonts')),
      button('Re-scan fonts', async () => { fonts.list = await api.rescanFonts(); fonts.version++; store.emit('fonts'); store.toast(`${fonts.list.length} fonts found.`); refresh(); }),
    ),
    msg,
    h('div', { class: 'hint' }, `Fonts you add are kept in ${info.fontsDir}, so they survive program updates. (.ttc collections and web fonts are not supported.)`),
  );
}
