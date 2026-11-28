/**
 * GRBL G-code writer and reader.
 * Output: inches (G20), absolute (G90), XY plane (G17), feed per minute (G94).
 * GRBL has no tool changer, so each tool gets its own file. Run them in order,
 * re-zeroing Z after each bit change.
 */
import type { Design } from '../design';
import { toMachine, zeroZ } from '../zero';
import type { Op } from './generate';
import type { Move } from './moves';
import { camFor, estimateSeconds, formatDuration } from './estimate';
import { machineOf } from '../machine';

export interface GcodeFile {
  /** suggested file name */
  name: string;
  toolId: string;
  toolName: string;
  text: string;
  ops: Op[];
  seconds: number;
}

function num(v: number): string {
  let s = v.toFixed(4);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

/** GRBL comments can't contain parentheses; keep them plain ASCII. */
function comment(s: string): string {
  return '(' + s.replace(/[()]/g, '').replace(/°/g, ' deg').replace(/"/g, ' in').replace(/[^\x20-\x7e]/g, '').trim() + ')';
}

function slug(s: string): string {
  return s.toLowerCase().replace(/°/g, 'deg').replace(/"/g, 'in').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tool';
}

/** Group ops by tool (keeping first-use order) and write one file per tool. */
export function writeGcode(d: Design, ops: Op[], baseName = 'job'): GcodeFile[] {
  const machine = machineOf(d);
  const cam = camFor(d);
  const groups: { toolId: string; ops: Op[] }[] = [];
  for (const op of ops) {
    if (!op.moves.length) continue;
    let g = groups.find((x) => x.toolId === op.tool.id);
    if (!g) groups.push((g = { toolId: op.tool.id, ops: [] }));
    g.ops.push(op);
  }
  return groups.map((g, gi) => {
    const tool = g.ops[0].tool;
    const lines: string[] = [];
    const s = d.stock;
    const secs = estimateSeconds(g.ops, cam);
    const safeM = num(cam.safeZ - zeroZ(s));
    lines.push(comment(`CNC Studio - ${d.name}`));
    lines.push(comment(`File ${gi + 1} of ${groups.length} - tool: ${tool.name} - dia ${tool.diameter} in`));
    lines.push(comment(`Toolpaths: ${[...new Set(g.ops.map((o) => o.toolpathName))].join(', ')}`));
    lines.push(comment(`Stock ${s.width} x ${s.height} x ${s.thickness} in - zero XY ${s.zeroXY}, Z ${s.zeroZ} of stock`));
    lines.push(comment(`Estimated run time ${formatDuration(secs)}`));
    lines.push('G20 G90 G17 G94');
    lines.push(`G0 Z${safeM}`);
    let st = { x: NaN, y: NaN, z: cam.safeZ - zeroZ(s), f: NaN, g: 0 };
    let rpm = NaN;
    for (const op of g.ops) {
      lines.push(comment(`--- ${op.toolpathName} ---`));
      if (op.rpm !== rpm) {
        if (machine.spindle === 'pwm') {
          lines.push(`S${Math.round(op.rpm)} M3`);
          if (Number.isNaN(rpm)) lines.push(`G4 P${cam.spindleDelay}`);
        } else if (machine.spindle === 'onoff') {
          if (Number.isNaN(rpm)) {
            lines.push(comment(`Set the spindle speed dial to about ${Math.round(op.rpm)} RPM`));
            lines.push('M3');
            lines.push(`G4 P${cam.spindleDelay}`);
          } else lines.push(comment(`Spindle about ${Math.round(op.rpm)} RPM from here`));
        } else {
          // manual spindle: pause so the operator can switch it on at the right speed
          lines.push(comment(`START THE SPINDLE BY HAND at about ${Math.round(op.rpm)} RPM, then press Resume / Cycle Start`));
          lines.push('M0');
        }
        rpm = op.rpm;
      }
      for (const m of op.moves) {
        const [x, y, z] = toMachine(s, m.x, m.y, m.z);
        const words: string[] = [];
        const gw = m.k === 0 ? 'G0' : 'G1';
        const xs = num(x), ys = num(y), zs = num(z);
        if (xs !== num(st.x)) words.push('X' + xs);
        if (ys !== num(st.y)) words.push('Y' + ys);
        if (zs !== num(st.z)) words.push('Z' + zs);
        if (!words.length) continue;
        let line = gw + ' ' + words.join(' ');
        if (m.k === 1 && m.f !== undefined && m.f !== st.f) {
          line += ' F' + num(m.f);
          st.f = m.f;
        }
        lines.push(line);
        st = { ...st, x: Number(xs), y: Number(ys), z: Number(zs), g: m.k };
      }
    }
    lines.push(`G0 Z${safeM}`);
    if (machine.spindle === 'manual') lines.push(comment('Done - switch the spindle off'));
    else lines.push('M5');
    lines.push('G0 X0 Y0');
    lines.push('M30');
    return {
      name: `${slug(baseName)}_${String(gi + 1).padStart(2, '0')}_${slug(tool.name)}.nc`,
      toolId: tool.id,
      toolName: tool.name,
      text: lines.join('\n') + '\n',
      ops: g.ops,
      seconds: secs,
    };
  });
}

// ---------------- reader ----------------

export interface ParsedMove {
  k: 0 | 1;
  x: number;
  y: number;
  z: number;
  f: number;
  line: number;
}

export interface ParsedGcode {
  moves: ParsedMove[];
  inches: boolean;
  absolute: boolean;
  spindleOnBeforeCut: boolean;
  maxS: number;
  problems: string[];
}

/** Read GRBL G-code back (the subset we write, plus common extras). Coordinates are machine coordinates. */
export function parseGcode(text: string, manualSpindle = false): ParsedGcode {
  const res: ParsedGcode = { moves: [], inches: false, absolute: false, spindleOnBeforeCut: true, maxS: 0, problems: [] };
  let x = NaN, y = NaN, z = NaN, f = 0, mode: 0 | 1 = 0, spindle = false, sawUnits = false;
  let paused = false;
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!line) return;
    const words = line.match(/[A-Z][-+]?\d*\.?\d+/g) ?? [];
    let nx = x, ny = y, nz = z, moved = false;
    for (const w of words) {
      const L = w[0], v = Number(w.slice(1));
      switch (L) {
        case 'G':
          if (v === 0 || v === 1) mode = v as 0 | 1;
          else if (v === 20) { res.inches = true; sawUnits = true; }
          else if (v === 21) { res.inches = false; sawUnits = true; res.problems.push(`line ${i + 1}: G21 (millimetres)`); }
          else if (v === 90) res.absolute = true;
          else if (v === 91) { res.absolute = false; res.problems.push(`line ${i + 1}: G91 relative mode`); }
          else if (![17, 94, 4, 54].includes(v)) res.problems.push(`line ${i + 1}: unexpected G${v}`);
          break;
        case 'X': nx = v; moved = true; break;
        case 'Y': ny = v; moved = true; break;
        case 'Z': nz = v; moved = true; break;
        case 'F': f = v; break;
        case 'S': res.maxS = Math.max(res.maxS, v); break;
        case 'M':
          if (v === 3 || v === 4) spindle = true;
          else if (v === 5) spindle = false;
          else if (v === 0) paused = true;
          else if (![30, 2].includes(v)) res.problems.push(`line ${i + 1}: unexpected M${v}`);
          break;
        case 'P': break;
        default: res.problems.push(`line ${i + 1}: unexpected word ${w}`);
      }
    }
    if (moved) {
      if (!sawUnits) res.problems.push(`line ${i + 1}: motion before G20/G21`);
      // with a hand-switched spindle, the M0 pause before cutting is where the operator turns it on
      if (mode === 1 && !(spindle || (manualSpindle && paused))) res.spindleOnBeforeCut = false;
      if (mode === 1 && !(f > 0)) res.problems.push(`line ${i + 1}: G1 with no feed rate`);
      x = nx; y = ny; z = nz;
      res.moves.push({ k: mode, x, y, z, f, line: i + 1 });
    }
  });
  return res;
}

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  comparedMoves: number;
}

/**
 * Check a written file against the moves it came from: parse it, and confirm
 * every move lands where the toolpath says (within rounding), in G20/G90, with
 * the spindle on whenever the tool is cutting.
 */
export function verifyGcode(d: Design, file: GcodeFile): VerifyResult {
  const p = parseGcode(file.text, machineOf(d).spindle === 'manual');
  const problems = [...p.problems];
  if (!p.inches) problems.push('file is not in inches (G20)');
  if (!p.absolute) problems.push('file is not in absolute mode (G90)');
  if (!p.spindleOnBeforeCut) problems.push('a cutting move happens with the spindle off');
  const expected: Move[] = file.ops.flatMap((o) => o.moves);
  // compare positions in order (the writer drops moves that don't change position)
  let j = 0;
  let last = '';
  const tol = 0.00006;
  let compared = 0;
  for (const m of expected) {
    const [x, y, z] = toMachine(d.stock, m.x, m.y, m.z);
    // the writer skips moves whose rounded coordinates don't change; do the same
    const key = `${num(x)} ${num(y)} ${num(z)}`;
    if (key === last) continue;
    // skip the parsed header move (initial Z lift)
    while (j < p.moves.length && Number.isNaN(p.moves[j].x)) j++;
    const q = p.moves[j++];
    if (!q) {
      problems.push(`G-code ends early: missing move to X${num(x)} Y${num(y)} Z${num(z)}`);
      break;
    }
    if (Math.abs(q.x - x) > tol || Math.abs(q.y - y) > tol || Math.abs(q.z - z) > tol) {
      problems.push(`line ${q.line}: expected X${num(x)} Y${num(y)} Z${num(z)} but file says X${num(q.x)} Y${num(q.y)} Z${num(q.z)}`);
      if (problems.length > 10) break;
    }
    if (q.k !== m.k) problems.push(`line ${q.line}: expected ${m.k ? 'G1' : 'G0'}`);
    if (m.k === 1 && m.f !== undefined && Math.abs(q.f - m.f) > 1e-3) problems.push(`line ${q.line}: feed F${q.f} should be F${m.f}`);
    last = key;
    compared++;
  }
  return { ok: problems.length === 0, problems, comparedMoves: compared };
}
