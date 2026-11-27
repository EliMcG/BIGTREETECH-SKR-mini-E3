/// <reference lib="webworker" />
/**
 * Background worker: toolpath generation, safety checks, G-code writing +
 * verification, and material-removal simulation. Keeps the UI responsive.
 */
import opentype, { type Font } from 'opentype.js';
import type { Design } from '../core/design';
import { FontInfo, FontProvider, matchFont } from '../core/fonts';
import { generateAll, ToolpathResult } from '../core/cam/generate';
import { runChecks } from '../core/cam/checks';
import { writeGcode, verifyGcode } from '../core/cam/gcode';
import { estimateSeconds } from '../core/cam/estimate';
import { createHeightMap, simulate } from '../core/cam/sim';
import { defaultCam } from '../core/design';

let fontList: FontInfo[] | null = null;
const loaded = new Map<string, Font>();
const fonts: FontProvider = {
  get(family, style) {
    const info = fontList ? matchFont(fontList, family, style) : undefined;
    return info ? loaded.get(info.id) : undefined;
  },
};

async function ensureFonts(d: Design): Promise<void> {
  if (!fontList) fontList = await (await fetch('/api/fonts')).json();
  for (const v of d.vectors) {
    if (v.type !== 'text') continue;
    const info = matchFont(fontList!, v.font, v.style);
    if (info && !loaded.has(info.id)) {
      const buf = await (await fetch(`/api/font?id=${encodeURIComponent(info.id)}`)).arrayBuffer();
      loaded.set(info.id, opentype.parse(buf));
    }
  }
}

function strip(results: ToolpathResult[]) {
  // regions aren't needed by the UI; drop them to keep messages small
  return results.map((r) => ({ ...r, ops: r.ops.map((o) => ({ ...o, region: [] })) }));
}

self.onmessage = async (e: MessageEvent) => {
  const { id, kind, design, baseName } = e.data as { id: number; kind: 'plan' | 'export' | 'simulate'; design: Design; baseName?: string };
  try {
    await ensureFonts(design);
    const results = generateAll(design, fonts);
    const checks = runChecks(design, results);
    const cam = { ...defaultCam(), ...(design.cam ?? {}) };
    const ops = results.flatMap((r) => r.ops);
    const seconds = estimateSeconds(ops, cam);
    if (kind === 'plan') {
      (self as any).postMessage({ id, ok: true, results: strip(results), checks, seconds });
    } else if (kind === 'export') {
      const files = writeGcode(design, ops, baseName ?? design.name);
      const verify = files.map((f) => verifyGcode(design, f));
      (self as any).postMessage({ id, ok: true, checks, seconds, files: files.map((f, i) => ({ name: f.name, text: f.text, toolName: f.toolName, seconds: f.seconds, verify: verify[i] })) });
    } else {
      const s = design.stock;
      const hm = createHeightMap(s.width, s.height, s.thickness, 900_000);
      ops.forEach((op, i) => simulate(hm, op.moves, op.tool, (f) => (self as any).postMessage({ id, progress: (i + f) / ops.length })));
      (self as any).postMessage({ id, ok: true, heightmap: hm }, [hm.z.buffer]);
    }
  } catch (err) {
    (self as any).postMessage({ id, ok: false, error: (err as Error).message ?? String(err) });
  }
};
