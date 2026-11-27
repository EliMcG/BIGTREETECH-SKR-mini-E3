/** Talks to the CAM worker and keeps the latest toolpath results for the UI. */
import type { Design } from '../core/design';
import type { ToolpathResult } from '../core/cam/generate';
import type { CheckItem } from '../core/cam/checks';
import type { HeightMap } from '../core/cam/sim';
import type { VerifyResult } from '../core/cam/gcode';
import type { ReliefMap } from '../core/relief';

export interface ExportedFile { name: string; text: string; toolName: string; seconds: number; verify: VerifyResult }

const worker = new Worker(new URL('./camWorker.ts', import.meta.url), { type: 'module' });
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; progress?: (f: number) => void }>();
worker.onmessage = (e) => {
  const m = e.data;
  const p = pending.get(m.id);
  if (!p) return;
  if (m.progress !== undefined) return p.progress?.(m.progress);
  pending.delete(m.id);
  if (m.ok) p.resolve(m);
  else p.reject(new Error(m.error));
};
function call<T>(msg: object, progress?: (f: number) => void): Promise<T> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    worker.postMessage({ id, ...msg });
  });
}

export interface CamState {
  results: ToolpathResult[];
  checks: CheckItem[];
  seconds: number;
  busy: boolean;
  error?: string;
  /** design object the results belong to */
  forDesign: Design | null;
  heightmap: HeightMap | null;
  simBusy: number | null;
  relief: ReliefMap | null;
  reliefWarnings: string[];
  reliefBusy: boolean;
}

export const cam = {
  state: { results: [], checks: [], seconds: 0, busy: false, forDesign: null, heightmap: null, simBusy: null, relief: null, reliefWarnings: [], reliefBusy: false } as CamState,
  listeners: new Set<() => void>(),
  emit() {
    for (const l of this.listeners) l();
  },
  timer: 0 as any,
  latest: 0,
  /** Recompute toolpaths (debounced). */
  schedule(d: Design) {
    clearTimeout(this.timer);
    if (!d.toolpaths.length) {
      this.state = { ...this.state, results: [], checks: [], seconds: 0, busy: false, forDesign: d, error: undefined };
      this.emit();
      return;
    }
    this.state.busy = true;
    this.emit();
    this.timer = setTimeout(async () => {
      const ticket = ++this.latest;
      try {
        const r = await call<{ results: ToolpathResult[]; checks: CheckItem[]; seconds: number }>({ kind: 'plan', design: d });
        if (ticket !== this.latest) return;
        this.state = { ...this.state, results: r.results, checks: r.checks, seconds: r.seconds, busy: false, forDesign: d, error: undefined };
      } catch (e) {
        if (ticket !== this.latest) return;
        this.state = { ...this.state, busy: false, error: (e as Error).message };
      }
      this.emit();
    }, 250);
  },
  reliefTimer: 0 as any,
  reliefTicket: 0,
  reliefKey: '',
  /** Recompute the relief model when components (or the shapes they use) change. */
  scheduleRelief(d: Design) {
    const key = JSON.stringify([d.components, d.relief, d.stock, d.components.length ? d.vectors : []]);
    if (key === this.reliefKey) return;
    this.reliefKey = key;
    clearTimeout(this.reliefTimer);
    if (!d.components.length) {
      this.state.relief = null;
      this.state.reliefWarnings = [];
      this.state.reliefBusy = false;
      this.emit();
      return;
    }
    this.state.reliefBusy = true;
    this.emit();
    this.reliefTimer = setTimeout(async () => {
      const ticket = ++this.reliefTicket;
      try {
        const r = await call<{ map: ReliefMap; warnings: string[] }>({ kind: 'relief', design: d });
        if (ticket !== this.reliefTicket) return;
        this.state.relief = r.map;
        this.state.reliefWarnings = r.warnings;
      } catch (e) {
        if (ticket !== this.reliefTicket) return;
        this.state.reliefWarnings = ['Relief failed: ' + (e as Error).message];
      }
      this.state.reliefBusy = false;
      this.emit();
    }, 200);
  },
  async exportFiles(d: Design, baseName: string) {
    return call<{ checks: CheckItem[]; seconds: number; files: ExportedFile[] }>({ kind: 'export', design: d, baseName });
  },
  async simulate(d: Design) {
    this.state.simBusy = 0;
    this.emit();
    try {
      const r = await call<{ heightmap: HeightMap }>({ kind: 'simulate', design: d }, (f) => {
        this.state.simBusy = f;
        this.emit();
      });
      this.state.heightmap = r.heightmap;
    } finally {
      this.state.simBusy = null;
      this.emit();
    }
  },
};
