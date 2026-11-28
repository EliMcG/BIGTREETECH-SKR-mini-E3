/**
 * Reads/writes *.cnc.json design files in the projects folder (Node only).
 * Writes are atomic (temp file + rename) so a crash never leaves half a file,
 * and every write is remembered so the file watcher can tell our own saves
 * apart from changes made by someone else (you in a text editor, or Claude via MCP).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PROJECT_EXT = '.cnc.json';

export function hashText(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}

export class ProjectStore {
  /** hash of the last content WE wrote, per file name */
  private lastWritten = new Map<string, string>();
  constructor(public readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  /** Validate a project name and return its absolute path. Only plain file names inside the projects folder are allowed. */
  resolve(name: string): string {
    let n = name.trim();
    if (!n.endsWith(PROJECT_EXT)) n += PROJECT_EXT;
    if (n !== path.basename(n) || n.startsWith('.') || /[<>:"|?*\\/]/.test(n)) throw new Error(`Bad project name "${name}"`);
    return path.join(this.dir, n);
  }

  list(): { name: string; mtime: number; size: number }[] {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith(PROJECT_EXT))
      .map((f) => {
        const st = fs.statSync(path.join(this.dir, f));
        return { name: f, mtime: st.mtimeMs, size: st.size };
      })
      .sort((a, b) => b.mtime - a.mtime);
  }

  read(name: string): string {
    return fs.readFileSync(this.resolve(name), 'utf8');
  }

  exists(name: string): boolean {
    return fs.existsSync(this.resolve(name));
  }

  write(name: string, text: string): string {
    const file = this.resolve(name);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    this.lastWritten.set(path.basename(file), hashText(text));
    return path.basename(file);
  }

  /** True if this content is exactly what we last wrote (i.e. the change event is our own echo). */
  isOwnWrite(name: string, text: string): boolean {
    return this.lastWritten.get(path.basename(this.resolve(name))) === hashText(text);
  }

  noteExternal(name: string, text: string): void {
    this.lastWritten.set(path.basename(this.resolve(name)), hashText(text));
  }
}

/** App settings file written by the installer / the app's settings menu. */
export const CONFIG_FILE = 'cnc-studio.config.json';

export interface AppConfig {
  /** where projects, tool library, machines and G-code are kept */
  projectsDir?: string;
  /** where exported G-code goes (default: <projects>/<project>-gcode) */
  gcodeDir?: string;
}

/** Preferences kept INSIDE the projects folder, so a shared (OneDrive) folder shares them too. */
export interface Prefs {
  newProject: { width: number; height: number; thickness: number; material: string };
  safeZ: number;
  autosave: boolean;
  snap: boolean;
  /** snap grid, inches */
  snapStep: number;
}

export const DEFAULT_PREFS: Prefs = { newProject: { width: 12, height: 8, thickness: 0.75, material: 'Pine' }, safeZ: 0.2, autosave: true, snap: true, snapStep: 0.0625 };

export function readPrefs(projectsDir: string): Prefs {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(projectsDir, 'settings.json'), 'utf8'));
    return { ...DEFAULT_PREFS, ...p, newProject: { ...DEFAULT_PREFS.newProject, ...(p.newProject ?? {}) } };
  } catch {
    return { ...DEFAULT_PREFS, newProject: { ...DEFAULT_PREFS.newProject } };
  }
}

export function validatePrefs(p: any): string[] {
  const e: string[] = [];
  const pos = (v: unknown, n: string) => !(typeof v === 'number' && Number.isFinite(v) && v > 0) && e.push(`${n} must be a positive number`);
  pos(p?.newProject?.width, 'width');
  pos(p?.newProject?.height, 'height');
  pos(p?.newProject?.thickness, 'thickness');
  pos(p?.safeZ, 'safe height');
  pos(p?.snapStep, 'snap step');
  if (typeof p?.autosave !== 'boolean' || typeof p?.snap !== 'boolean') e.push('autosave and snap must be on or off');
  return e;
}

export function writePrefs(projectsDir: string, prefs: Prefs): void {
  fs.writeFileSync(path.join(projectsDir, 'settings.json'), JSON.stringify(prefs, null, 2));
}

/** Folder for exported G-code of a project. */
export function gcodeOutputDir(appRoot: string, projectsDir: string, project: string): string {
  const custom = readConfig(appRoot).gcodeDir;
  return custom ? path.resolve(custom) : path.join(projectsDir, `${project}-gcode`);
}

/** The config file lives in the program folder (CNC_CONFIG_DIR overrides that, used by the automated tests). */
const configPath = (appRoot: string) => path.join(process.env.CNC_CONFIG_DIR || appRoot, CONFIG_FILE);

export function readConfig(appRoot: string): AppConfig {
  try {
    return JSON.parse(fs.readFileSync(configPath(appRoot), 'utf8'));
  } catch {
    return {};
  }
}

export function writeConfig(appRoot: string, cfg: AppConfig): void {
  fs.mkdirSync(path.dirname(configPath(appRoot)), { recursive: true });
  fs.writeFileSync(configPath(appRoot), JSON.stringify(cfg, null, 2));
}

/** Projects folder: $CNC_PROJECTS_DIR, else the config file's projectsDir, else <app>/projects. */
export function projectsDirFromEnv(appRoot: string): string {
  const fromCfg = readConfig(appRoot).projectsDir;
  return path.resolve(process.env.CNC_PROJECTS_DIR || fromCfg || path.join(appRoot, 'projects'));
}

/** File the MCP server writes to ask the open app to switch projects. */
export const CONTROL_FILE = '.studio-control.json';

// ---------------- image library ----------------

/** Picture formats the library accepts. */
export const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|webp|svg)$/i;
export const IMAGE_MAX_BYTES = 30 * 1024 * 1024;

/** The image library lives inside the projects folder, so a shared (OneDrive) folder shares it too. */
export function libraryDir(projectsDir: string): string {
  return path.join(projectsDir, 'images');
}

/** A safe plain file name for the library (no folders, no odd characters). */
export function sanitizeImageName(name: string): string {
  const base = path.basename(String(name).replace(/\\/g, '/')).replace(/[^\w.() \-]+/g, '_').replace(/^\.+/, '').trim();
  return base;
}

/** "logo.png" -> "logo (2).png" if it already exists. */
export function uniqueImageName(dir: string, name: string): string {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!fs.existsSync(path.join(dir, n))) return n;
  }
  return `${stem}-${Date.now()}${ext}`;
}

export function listLibrary(projectsDir: string): { name: string; size: number; mtime: number }[] {
  const dir = libraryDir(projectsDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith('.') && IMAGE_EXT.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, size: st.size, mtime: st.mtimeMs };
    })
    .filter((f) => f.size > 0)
    .sort((a, b) => b.mtime - a.mtime);
}

/** Save bytes into the library; returns the final (possibly renamed) file name. */
export function saveToLibrary(projectsDir: string, name: string, bytes: Buffer, overwrite = false): string {
  const clean = sanitizeImageName(name);
  if (!IMAGE_EXT.test(clean)) throw new Error('Pictures must be .png, .jpg, .jpeg, .gif, .bmp, .webp or .svg files.');
  if (bytes.length === 0) throw new Error('That file is empty.');
  if (bytes.length > IMAGE_MAX_BYTES) throw new Error('That picture is too big (30 MB limit).');
  const dir = libraryDir(projectsDir);
  fs.mkdirSync(dir, { recursive: true });
  const final = overwrite ? clean : uniqueImageName(dir, clean);
  fs.writeFileSync(path.join(dir, final), bytes);
  return final;
}

/** Full path of a library file, only if the name is a plain name of an existing picture. */
export function libraryFile(projectsDir: string, name: string): string | null {
  if (!name || name !== path.basename(name) || name.startsWith('.') || !IMAGE_EXT.test(name)) return null;
  const f = path.join(libraryDir(projectsDir), name);
  return fs.existsSync(f) ? f : null;
}
