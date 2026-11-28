/**
 * Connect CNC Studio to the Claude desktop app.
 * Run once from the cnc-studio folder:   npm run setup-claude
 * It adds a "cnc-studio" entry to Claude's claude_desktop_config.json
 * (a backup of the old file is kept), then you restart Claude.
 * Flags: --status (print JSON, change nothing)   --json (install, print JSON)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const launcher = path.join(root, 'mcp.mjs');
const asJson = process.argv.includes('--json');
const statusOnly = process.argv.includes('--status');

function configPaths() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const out = [path.join(appdata, 'Claude', 'claude_desktop_config.json')];
    // the Microsoft Store version keeps its settings inside its package folder
    const pk = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Packages');
    try {
      for (const d of fs.readdirSync(pk)) if (/claude/i.test(d)) out.push(path.join(pk, d, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json'));
    } catch { /* no Store apps */ }
    return out;
  }
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
  return [path.join(home, '.config', 'Claude', 'claude_desktop_config.json')];
}

const entry = { command: process.execPath, args: [launcher] };
if (process.env.CNC_PROJECTS_DIR) entry.env = { CNC_PROJECTS_DIR: path.resolve(process.env.CNC_PROJECTS_DIR) };
const targets = configPaths().filter((p, i) => i === 0 || fs.existsSync(path.dirname(p)));

function readCfg(file) {
  if (!fs.existsSync(file)) return { cfg: {}, text: null };
  const text = fs.readFileSync(file, 'utf8');
  return { cfg: text.trim() ? JSON.parse(text) : {}, text };
}

if (statusOnly) {
  const rows = targets.map((file) => {
    try {
      const { cfg } = readCfg(file);
      const e = cfg.mcpServers?.['cnc-studio'];
      return { file, claudeFolderExists: fs.existsSync(path.dirname(file)), connected: !!e, pointsHere: !!e && e.args?.[0] === launcher };
    } catch {
      return { file, claudeFolderExists: true, connected: false, error: 'config file is not valid JSON' };
    }
  });
  console.log(JSON.stringify({ rows, connected: rows.some((r) => r.connected && r.pointsHere), claudeFound: rows.some((r) => r.claudeFolderExists) }));
  process.exit(0);
}

const updated = [];
for (const file of targets) {
  let cfg, text;
  try {
    ({ cfg, text } = readCfg(file));
  } catch {
    const msg = `${file} is not valid JSON, so I did not change it. Fix or delete it, then run this again.`;
    if (asJson) console.log(JSON.stringify({ error: msg }));
    else console.error('\n' + msg);
    process.exit(1);
  }
  if (text !== null) fs.writeFileSync(file + '.backup', text);
  else fs.mkdirSync(path.dirname(file), { recursive: true });
  cfg.mcpServers = { ...(cfg.mcpServers || {}), 'cnc-studio': entry };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  updated.push(file);
  if (!asJson) console.log(`Updated ${file}`);
}
if (asJson) {
  console.log(JSON.stringify({ updated, command: entry.command, args: entry.args }));
} else {
  console.log(`
CNC Studio is set up for the Claude desktop app:
  command: ${entry.command}
  args:    ${launcher}

Next:
  1. Quit Claude completely (on Windows: right-click the Claude icon by the clock -> Quit) and open it again.
  2. In a new chat, click the tools / "+" menu and check that "cnc-studio" is listed.
  3. Start CNC Studio (the CNC Studio icon) so you can watch the changes live, then ask Claude to make a sign.
`);
}
