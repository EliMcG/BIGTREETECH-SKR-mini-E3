/**
 * Vite plugin = the app's local back-end. Runs inside "npm start".
 *   GET  /api/info                 -> projects folder etc.
 *   GET  /api/projects             -> list of design files
 *   GET  /api/project?name=x       -> file text
 *   PUT  /api/project?name=x       -> save (body = file text)
 *   GET  /api/fonts                -> fonts found on this computer
 *   GET  /api/font?id=...          -> font file bytes
 *   POST /api/fonts/rescan
 * Live updates: when a design file changes on disk and it wasn't us, the
 * browser gets a "studio:file-changed" message and reloads it.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer } from 'vite';
import chokidar from 'chokidar';
import { FontRegistry } from './fontScan';
import { CONTROL_FILE, PROJECT_EXT, ProjectStore, projectsDirFromEnv, readConfig, writeConfig } from './projectStore';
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
  return {
    name: 'cnc-studio-backend',
    configureServer(server: ViteDevServer) {
      store = new ProjectStore(projectsDirFromEnv(appRoot));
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
          if (url.pathname === '/api/info') return sendJson(res, 200, { projectsDir: store.dir, platform: process.platform, appRoot });
          if (url.pathname === '/api/settings' && req.method === 'PUT') {
            const body = JSON.parse(await readBody(req));
            const dir = typeof body.projectsDir === 'string' ? body.projectsDir.trim() : '';
            if (!dir || !path.isAbsolute(dir)) return sendJson(res, 400, { error: 'Please give a full folder path, e.g. C:\\Users\\you\\OneDrive\\CNC Studio' });
            fs.mkdirSync(dir, { recursive: true });
            writeConfig(appRoot, { ...readConfig(appRoot), projectsDir: dir });
            return sendJson(res, 200, { ok: true, restartNeeded: path.resolve(dir) !== store.dir });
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
            // G-code goes next to the project: projects/<project>-gcode/<file>.nc
            const project = (url.searchParams.get('project') ?? 'job').replace(/\.cnc\.json$/, '').replace(/[^\w.-]+/g, '-');
            const file = (url.searchParams.get('file') ?? '').replace(/[^\w.-]+/g, '-');
            if (!file.endsWith('.nc')) return sendJson(res, 400, { error: 'file must end in .nc' });
            const dir = path.join(store.dir, `${project}-gcode`);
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
