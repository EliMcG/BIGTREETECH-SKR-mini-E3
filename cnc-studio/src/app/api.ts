/** Talks to the local back-end (src/server/studioPlugin.ts). */
import type { FontInfo } from '../core/fonts';

async function j<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      msg = (await r.json()).error ?? msg;
    } catch {
      /* not json */
    }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export interface Prefs {
  newProject: { width: number; height: number; thickness: number; material: string };
  safeZ: number;
  autosave: boolean;
  snap: boolean;
  snapStep: number;
}
export interface LibraryImage {
  name: string;
  size: number;
  mtime: number;
}
export interface SettingsInfo {
  projectsDir: string;
  gcodeDir: string;
  gcodeDirDefault: string;
  fontsDir: string;
  imagesDir: string;
  appRoot: string;
  platform: string;
  prefs: Prefs;
}

export const api = {
  info: () => fetch('/api/info').then((r) => j<{ projectsDir: string; platform: string }>(r)),
  listProjects: () => fetch('/api/projects').then((r) => j<{ name: string; mtime: number; size: number }[]>(r)),
  readProject: async (name: string) => {
    const r = await fetch(`/api/project?name=${encodeURIComponent(name)}`);
    if (!r.ok) await j(r);
    return r.text();
  },
  saveProject: (name: string, text: string) =>
    fetch(`/api/project?name=${encodeURIComponent(name)}`, { method: 'PUT', body: text, headers: { 'Content-Type': 'application/json' } }).then((r) =>
      j<{ ok: boolean; name: string }>(r),
    ),
  saveGcode: (project: string, file: string, text: string) =>
    fetch(`/api/gcode?project=${encodeURIComponent(project)}&file=${encodeURIComponent(file)}`, { method: 'PUT', body: text }).then((r) => j<{ ok: boolean; path: string }>(r)),
  getToolLibrary: () => fetch('/api/tool-library').then((r) => j<import('../core/tools').Tool[] | null>(r)),
  saveToolLibrary: (tools: import('../core/tools').Tool[]) =>
    fetch('/api/tool-library', { method: 'PUT', body: JSON.stringify(tools) }).then((r) => j<{ ok: boolean }>(r)),
  getMachines: () => fetch('/api/machines').then((r) => j<import('../core/machine').MachineProfile[]>(r)),
  saveMachines: (list: import('../core/machine').MachineProfile[]) =>
    fetch('/api/machines', { method: 'PUT', body: JSON.stringify(list) }).then((r) => j<{ ok: boolean }>(r)),
  getSettings: () => fetch('/api/settings').then((r) => j<SettingsInfo>(r)),
  saveSettings: (body: { projectsDir?: string; gcodeDir?: string; prefs?: Prefs }) =>
    fetch('/api/settings', { method: 'PUT', body: JSON.stringify(body) }).then((r) => j<{ ok: boolean; restartNeeded: boolean }>(r)),
  openFolder: (which: 'projects' | 'gcode' | 'fonts' | 'images' | 'app', project?: string) =>
    fetch('/api/open-folder', { method: 'POST', body: JSON.stringify({ which, project }) }).then((r) => j<{ ok: boolean; path: string }>(r)),
  claudeStatus: () => fetch('/api/claude/status').then((r) => j<{ connected: boolean; claudeFound: boolean }>(r)),
  claudeConnect: () => fetch('/api/claude/connect', { method: 'POST' }).then((r) => j<{ updated: string[] }>(r)),
  uploadFont: (name: string, bytes: ArrayBuffer) => fetch(`/api/fonts/upload?name=${encodeURIComponent(name)}`, { method: 'PUT', body: bytes }).then((r) => j<{ ok: boolean; fonts: number }>(r)),
  listLibrary: () => fetch('/api/library').then((r) => j<LibraryImage[]>(r)),
  libraryUrl: (name: string) => `/api/library/file?name=${encodeURIComponent(name)}`,
  saveToLibrary: (name: string, bytes: Blob | ArrayBuffer, overwrite = false) =>
    fetch(`/api/library/file?name=${encodeURIComponent(name)}${overwrite ? '&overwrite=1' : ''}`, { method: 'PUT', body: bytes }).then((r) => j<{ ok: boolean; name: string }>(r)),
  deleteFromLibrary: (name: string) => fetch(`/api/library/file?name=${encodeURIComponent(name)}`, { method: 'DELETE' }).then((r) => j<{ ok: boolean }>(r)),
  renameInLibrary: (from: string, to: string) => fetch('/api/library/rename', { method: 'POST', body: JSON.stringify({ from, to }) }).then((r) => j<{ ok: boolean; name: string }>(r)),
  listFonts: () => fetch('/api/fonts').then((r) => j<FontInfo[]>(r)),
  rescanFonts: () => fetch('/api/fonts/rescan', { method: 'POST' }).then((r) => j<FontInfo[]>(r)),
  fontBytes: (id: string) => fetch(`/api/font?id=${encodeURIComponent(id)}`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('font not found')))),
};
