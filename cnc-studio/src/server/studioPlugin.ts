/**
 * Vite plugin = the app's local back-end. Runs inside "npm start".
 *   GET  /api/info                 -> projects folder etc.
 *   GET  /api/projects             -> list of design files
 *   GET  /api/project?name=x       -> file text
 *   PUT  /api/project?name=x       -> save (body = file text)
 *   GET  /api/fonts                -> fonts found on this computer
 *   GET  /api/font?id=...          -> font file bytes
 *   POST /api/fonts/rescan
 *   GET/PUT /api/settings, POST /api/open-folder, /api/claude/*, PUT /api/fonts/upload
 * Live updates: when a design file changes on disk and it wasn't us, the
 * browser gets a "studio:file-changed" message and reloads it.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer } from 'vite';
import chokidar from 'chokidar';
import { FontRegistry } from './fontScan';
import { spawn, spawnSync } from 'node:child_process';
import { CONTROL_FILE, IMAGE_MAX_BYTES, PROJECT_EXT, ProjectStore, gcodeOutputDir, libraryDir, libraryFile, listLibrary, projectsDirFromEnv, readConfig, readPrefs, sanitizeImageName, saveToLibrary, uniqueImageName, validatePrefs, writeConfig, writePrefs, IMAGE_EXT } from './projectStore';
import { parseDesign } from '../core/design';
import { validateTool } from '../core/tools';
import { defaultMachines, validateMachine } from '../core/machine';


function readBody(req: IncomingMessage, limit = 200 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

export function studioPlugin(): Plugin {
  const appRoot = path.resolve(__dirname, '..', '..');
  let store: ProjectStore;
  const fonts = new FontRegistry(appRoot);
  // the open app window pings every few seconds; the launcher uses this to know a window is still open
  let lastPing = 0;
  return {
    name: 'cnc-studio-backend',
    configureServer(server: ViteDevServer) {
      store = new ProjectStore(projectsDirFromEnv(appRoot));
      fonts.extraDirs = [path.join(store.dir, 'fonts')];
      const examplesDir = path.join(appRoot, 'examples');
      // copy examples into an empty projects folder so there's something to open
      try {
        if (store.list().length === 0 && fs.existsSync(examplesDir)) {
          for (const f of fs.readdirSync(examplesDir)) if (f.endsWith(PROJECT_EXT)) store.write(f, fs.readFileSync(path.join(examplesDir, f), 'utf8'));
        }
      } catch (e) {
        console.warn('[cnc-studio] could not copy examples:', e);
      }

      const watcher = chokidar.watch(store.dir, { depth: 0, ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 } });
      const onChange = (file: string) => {
        const name = path.basename(file);
        if (name === CONTROL_FILE) {
          // the MCP server (Claude) asks the app to open a project
          try {
            const msg = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (msg?.action === 'open' && typeof msg.name === 'string') server.ws.send({ type: 'custom', event: 'studio:open', data: { name: msg.name } });
          } catch {
            /* half-written; the next change event will have it */
          }
          return;
        }
        if (!name.endsWith(PROJECT_EXT)) return;
        let text: string;
        try {
          text = fs.readFileSync(file, 'utf8');
        } catch {
          return;
        }
        if (store.isOwnWrite(name, text)) return;
        store.noteExternal(name, text);
        server.ws.send({ type: 'custom', event: 'studio:file-changed', data: { name, text } });
      };
      watcher.on('change', onChange);
      watcher.on('add', (f) => {
        onChange(f);
        server.ws.send({ type: 'custom', event: 'studio:projects-changed', data: {} });
      });
      watcher.on('unlink', () => server.ws.send({ type: 'custom', event: 'studio:projects-changed', data: {} }));
      server.httpServer?.on('close', () => watcher.close());

      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        const url = new URL(req.url, 'http://localhost');
        try {
          if (url.pathname === '/api/ping') {
            lastPing = Date.now();
            return sendJson(res, 200, { ok: true });
          }
          if (url.pathname === '/api/ping-status') return sendJson(res, 200, { ever: lastPing > 0, ageMs: lastPing ? Date.now() - lastPing : null });
          if (url.pathname === '/api/info') return sendJson(res, 200, { projectsDir: store.dir, platform: process.platform, appRoot });
          if (url.pathname === '/api/settings' && req.method === 'GET') {
            const cfg = readConfig(appRoot);
            return sendJson(res, 200, { projectsDir: store.dir, gcodeDir: cfg.gcodeDir ?? '', gcodeDirDefault: path.join(store.dir, '<project>-gcode'), fontsDir: path.join(store.dir, 'fonts'), imagesDir: libraryDir(store.dir), appRoot, platform: process.platform, prefs: readPrefs(store.dir) });
          }
          if (url.pathname === '/api/settings' && req.method === 'PUT') {
            const body = JSON.parse(await readBody(req));
            let restartNeeded = false;
            const cfg = readConfig(appRoot);
            const dirOk = (d: unknown) => typeof d === 'string' && path.isAbsolute(d.trim());
            if (body.projectsDir !== undefined) {
              if (!dirOk(body.projectsDir)) return sendJson(res, 400, { error: 'Please give a full folder path, e.g. C:\\Users\\you\\OneDrive\\CNC Studio' });
              fs.mkdirSync(body.projectsDir.trim(), { recursive: true });
              const pd: string = body.projectsDir.trim();
              cfg.projectsDir = pd;
              restartNeeded = path.resolve(pd) !== store.dir;
            }
            if (body.gcodeDir !== undefined) {
              const g = String(body.gcodeDir).trim();
              if (g === '') delete cfg.gcodeDir;
              else if (!dirOk(g)) return sendJson(res, 400, { error: 'Please give a full folder path for the G-code folder, or leave it empty.' });
              else {
                fs.mkdirSync(g, { recursive: true });
                cfg.gcodeDir = g;
              }
            }
            if (body.prefs !== undefined) {
              const errs = validatePrefs(body.prefs);
              if (errs.length) return sendJson(res, 400, { error: errs[0] });
              writePrefs(store.dir, body.prefs);
            }
            writeConfig(appRoot, cfg);
            return sendJson(res, 200, { ok: true, restartNeeded });
          }
          if (url.pathname === '/api/open-folder' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req));
            const project = String(body.project ?? 'job').replace(/\.cnc\.json$/, '').replace(/[^\w.-]+/g, '-');
            const dir = { projects: store.dir, gcode: gcodeOutputDir(appRoot, store.dir, project), fonts: path.join(store.dir, 'fonts'), images: libraryDir(store.dir), app: appRoot }[String(body.which) as 'projects'];
            if (!dir) return sendJson(res, 400, { error: 'unknown folder' });
            fs.mkdirSync(dir, { recursive: true });
            const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [dir]] : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
            try {
              spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
            } catch {
              /* no file manager available */
            }
            return sendJson(res, 200, { ok: true, path: dir });
          }
          if (url.pathname === '/api/library' && req.method === 'GET') return sendJson(res, 200, listLibrary(store.dir));
          if (url.pathname === '/api/library/file') {
            const name = url.searchParams.get('name') ?? '';
            if (req.method === 'GET') {
              const f = libraryFile(store.dir, name);
              if (!f) return sendJson(res, 404, { error: 'No such picture in the library.' });
              const ext = path.extname(f).toLowerCase().slice(1);
              res.setHeader('Content-Type', { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }[ext] ?? 'application/octet-stream');
              // an SVG opened directly must never be able to run scripts on this address
              res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader('Cache-Control', 'no-cache');
              return res.end(fs.readFileSync(f));
            }
            if (req.method === 'PUT') {
              const chunks: Buffer[] = [];
              let size = 0;
              for await (const c of req) { size += (c as Buffer).length; if (size > IMAGE_MAX_BYTES) return sendJson(res, 400, { error: 'That picture is too big (30 MB limit).' }); chunks.push(c as Buffer); }
              return sendJson(res, 200, { ok: true, name: saveToLibrary(store.dir, name, Buffer.concat(chunks), url.searchParams.get('overwrite') === '1') });
            }
            if (req.method === 'DELETE') {
              const f = libraryFile(store.dir, name);
              if (!f) return sendJson(res, 404, { error: 'No such picture in the library.' });
              fs.unlinkSync(f);
              return sendJson(res, 200, { ok: true });
            }
          }
          if (url.pathname === '/api/library/rename' && req.method === 'POST') {
            const body = JSON.parse(await readBody(req));
            const from = libraryFile(store.dir, String(body.from ?? ''));
            if (!from) return sendJson(res, 404, { error: 'No such picture in the library.' });
            let to = sanitizeImageName(String(body.to ?? ''));
            if (!IMAGE_EXT.test(to)) to += path.extname(from); // typing "logo" keeps ".png"
            if (!to || !IMAGE_EXT.test(to)) return sendJson(res, 400, { error: 'Please give a file name.' });
            const dir = libraryDir(store.dir);
            if (to.toLowerCase() !== path.basename(from).toLowerCase()) to = uniqueImageName(dir, to);
            fs.renameSync(from, path.join(dir, to));
            return sendJson(res, 200, { ok: true, name: to });
          }
          if (url.pathname === '/api/claude/status') {
            const r = spawnSync(process.execPath, [path.join(appRoot, 'scripts', 'setup-claude.mjs'), '--status'], { encoding: 'utf8' });
            return sendJson(res, 200, JSON.parse(r.stdout || '{"connected":false,"claudeFound":false,"rows":[]}'));
          }
          if (url.pathname === '/api/claude/connect' && req.method === 'POST') {
            const r = spawnSync(process.execPath, [path.join(appRoot, 'scripts', 'setup-claude.mjs'), '--json'], { encoding: 'utf8', env: { ...process.env, CNC_PROJECTS_DIR: process.env.CNC_PROJECTS_DIR ?? '' } });
            const out = JSON.parse(r.stdout || '{"error":"setup failed"}');
            return sendJson(res, out.error ? 400 : 200, out);
          }
          if (url.pathname === '/api/fonts/upload' && req.method === 'PUT') {
            const name = path.basename(url.searchParams.get('name') ?? '').replace(/[^\w. -]+/g, '_');
            if (!/\.(ttf|otf)$/i.test(name)) return sendJson(res, 400, { error: 'Only .ttf and .otf fonts can be added (not .ttc or .woff).' });
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const c of req) { size += (c as Buffer).length; if (size > 30 * 1024 * 1024) return sendJson(res, 400, { error: 'That font file is too big.' }); chunks.push(c as Buffer); }
            fs.mkdirSync(path.join(store.dir, 'fonts'), { recursive: true });
            fs.writeFileSync(path.join(store.dir, 'fonts', name), Buffer.concat(chunks));
            return sendJson(res, 200, { ok: true, fonts: fonts.rescan().length });
          }
          if (url.pathname === '/api/projects') return sendJson(res, 200, store.list());
          if (url.pathname === '/api/project') {
            const name = url.searchParams.get('name') ?? '';
            if (req.method === 'GET') {
              if (!store.exists(name)) return sendJson(res, 404, { error: `No project named ${name}` });
              res.setHeader('Content-Type', 'application/json');
              return res.end(store.read(name));
            }
            if (req.method === 'PUT') {
              const text = await readBody(req);
              parseDesign(text); // refuse to save something we couldn't load again
              const saved = store.write(name, text);
              return sendJson(res, 200, { ok: true, name: saved });
            }
          }
          if (url.pathname === '/api/gcode' && req.method === 'PUT') {
            // G-code goes to the chosen G-code folder, else projects/<project>-gcode/<file>.nc
            const project = (url.searchParams.get('project') ?? 'job').replace(/\.cnc\.json$/, '').replace(/[^\w.-]+/g, '-');
            const file = (url.searchParams.get('file') ?? '').replace(/[^\w.-]+/g, '-');
            if (!file.endsWith('.nc')) return sendJson(res, 400, { error: 'file must end in .nc' });
            const dir = gcodeOutputDir(appRoot, store.dir, project);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, file), await readBody(req));
            return sendJson(res, 200, { ok: true, path: path.join(dir, file) });
          }
          if (url.pathname === '/api/tool-library') {
            const f = path.join(store.dir, 'tool-library.json');
            if (req.method === 'GET') return sendJson(res, 200, fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
            if (req.method === 'PUT') {
              const body = await readBody(req);
              const tools = JSON.parse(body);
              if (!Array.isArray(tools)) return sendJson(res, 400, { error: 'expected a list of tools' });
              for (const t of tools) { const e = validateTool(t); if (e.length) return sendJson(res, 400, { error: `${t?.name ?? 'tool'}: ${e[0]}` }); }
              fs.writeFileSync(f, JSON.stringify(tools, null, 2));
              return sendJson(res, 200, { ok: true });
            }
          }
          if (url.pathname === '/api/machines') {
            const f = path.join(store.dir, 'machines.json');
            if (req.method === 'GET') return sendJson(res, 200, fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : defaultMachines());
            if (req.method === 'PUT') {
              const list = JSON.parse(await readBody(req));
              if (!Array.isArray(list) || !list.length) return sendJson(res, 400, { error: 'expected a non-empty list of machines' });
              for (const m of list) { const e = validateMachine(m); if (e.length) return sendJson(res, 400, { error: `${m?.name ?? 'machine'}: ${e[0]}` }); }
              fs.writeFileSync(f, JSON.stringify(list, null, 2));
              return sendJson(res, 200, { ok: true });
            }
          }
          if (url.pathname === '/api/fonts') return sendJson(res, 200, fonts.list().map(({ file, ...f }) => f));
          if (url.pathname === '/api/fonts/rescan' && req.method === 'POST') return sendJson(res, 200, fonts.rescan().map(({ file, ...f }) => f));
          if (url.pathname === '/api/font') {
            const info = fonts.get(url.searchParams.get('id') ?? '');
            if (!info?.file) return sendJson(res, 404, { error: 'font not found' });
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Cache-Control', 'max-age=86400');
            return res.end(fs.readFileSync(info.file));
          }
          return sendJson(res, 404, { error: 'unknown endpoint' });
        } catch (e) {
          return sendJson(res, 400, { error: (e as Error).message });
        }
      });
    },
  };
}
