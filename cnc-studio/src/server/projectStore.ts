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
}

export function readConfig(appRoot: string): AppConfig {
  try {
    return JSON.parse(fs.readFileSync(path.join(appRoot, CONFIG_FILE), 'utf8'));
  } catch {
    return {};
  }
}

export function writeConfig(appRoot: string, cfg: AppConfig): void {
  fs.writeFileSync(path.join(appRoot, CONFIG_FILE), JSON.stringify(cfg, null, 2));
}

/** Projects folder: $CNC_PROJECTS_DIR, else the config file's projectsDir, else <app>/projects. */
export function projectsDirFromEnv(appRoot: string): string {
  const fromCfg = readConfig(appRoot).projectsDir;
  return path.resolve(process.env.CNC_PROJECTS_DIR || fromCfg || path.join(appRoot, 'projects'));
}

/** File the MCP server writes to ask the open app to switch projects. */
export const CONTROL_FILE = '.studio-control.json';
