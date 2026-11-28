/**
 * App state + undo/redo. The design object is treated as immutable:
 * every edit produces a new Design via commit(), which records undo history
 * and schedules an autosave.
 */
import { Design, createDesign } from '../core/design';

export type ToolName = 'select' | 'rect' | 'circle' | 'polygon' | 'line' | 'pen' | 'text' | 'pan';

export interface AppState {
  design: Design;
  /** file name in the projects folder, e.g. "my-sign.cnc.json"; null = never saved */
  fileName: string | null;
  selection: string[];
  tool: ToolName;
  saveStatus: 'saved' | 'unsaved' | 'saving' | 'error';
  saveError?: string;
  autosave: boolean;
  view: '2d' | '3d';
  /** right-hand panel tab */
  panel: 'design' | 'relief' | 'toolpaths';
  message?: { text: string; kind: 'info' | 'warn' | 'error'; at: number };
}

type Listener = (s: AppState, change: ChangeKind) => void;
export type ChangeKind = 'design' | 'selection' | 'tool' | 'status' | 'view' | 'file' | 'fonts' | 'panel' | 'cam';

const MAX_UNDO = 200;

class Store {
  state: AppState = {
    design: createDesign(),
    fileName: null,
    selection: [],
    tool: 'select',
    saveStatus: 'saved',
    autosave: true,
    view: '2d',
    panel: 'design',
  };
  private undoStack: Design[] = [];
  private redoStack: Design[] = [];
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  saver: ((d: Design, name: string) => Promise<void>) | null = null;

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(kind: ChangeKind): void {
    for (const l of this.listeners) {
      try {
        l(this.state, kind);
      } catch (e) {
        // a problem in one panel must never stop the others (or the 2D/3D switch) from updating
        console.error('listener failed for', kind, e);
      }
    }
  }

  /** Apply an edit. f returns the new design (don't mutate the old one). */
  commit(f: (d: Design) => Design): void {
    const before = this.state.design;
    const after = f(before);
    if (after === before) return;
    this.undoStack.push(before);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.state.design = after;
    // drop selection of deleted objects
    const ids = new Set([...after.vectors.map((v) => v.id), ...after.images.map((i) => i.id)]);
    this.state.selection = this.state.selection.filter((id) => ids.has(id));
    this.markDirty();
    this.emit('design');
  }

  /** Replace design without touching undo history (used while dragging; call commitFrom at the end). */
  preview(d: Design): void {
    this.state.design = d;
    this.emit('design');
  }
  /** Finish a drag: record `start` as the undo point for the current design. */
  commitFrom(start: Design): void {
    if (start === this.state.design) return;
    this.undoStack.push(start);
    this.redoStack = [];
    this.markDirty();
    this.emit('design');
  }

  undo(): void {
    const d = this.undoStack.pop();
    if (!d) return;
    this.redoStack.push(this.state.design);
    this.state.design = d;
    this.markDirty();
    this.emit('design');
  }
  redo(): void {
    const d = this.redoStack.pop();
    if (!d) return;
    this.undoStack.push(this.state.design);
    this.state.design = d;
    this.markDirty();
    this.emit('design');
  }
  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }

  /** Load a design (new file / opened file). Clears history unless keepHistory. */
  load(d: Design, fileName: string | null, keepHistory = false): void {
    if (keepHistory) {
      this.undoStack.push(this.state.design);
      this.redoStack = [];
    } else {
      this.undoStack = [];
      this.redoStack = [];
    }
    this.state.design = d;
    this.state.fileName = fileName;
    const ids = new Set([...d.vectors.map((v) => v.id), ...d.images.map((i) => i.id)]);
    this.state.selection = this.state.selection.filter((id) => ids.has(id));
    this.state.saveStatus = 'saved';
    this.emit('file');
    this.emit('design');
  }

  select(ids: string[]): void {
    this.state.selection = ids;
    this.emit('selection');
  }
  setTool(t: ToolName): void {
    this.state.tool = t;
    this.emit('tool');
  }
  setView(v: '2d' | '3d'): void {
    this.state.view = v;
    this.emit('view');
  }
  setPanel(p: AppState['panel']): void {
    this.state.panel = p;
    this.emit('panel');
  }
  toast(text: string, kind: 'info' | 'warn' | 'error' = 'info'): void {
    this.state.message = { text, kind, at: Date.now() };
    this.emit('status');
  }

  markDirty(): void {
    this.state.saveStatus = 'unsaved';
    this.emit('status');
    if (this.state.autosave && this.state.fileName) {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => void this.save(), 600);
    }
  }

  async save(name?: string): Promise<void> {
    const fileName = name ?? this.state.fileName;
    if (!fileName || !this.saver) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.state.saveStatus = 'saving';
    this.emit('status');
    const d = this.state.design;
    try {
      await this.saver(d, fileName);
      this.state.fileName = fileName;
      // only "saved" if nothing changed meanwhile
      this.state.saveStatus = this.state.design === d ? 'saved' : 'unsaved';
      this.state.saveError = undefined;
      this.emit('file');
    } catch (e) {
      this.state.saveStatus = 'error';
      this.state.saveError = (e as Error).message;
    }
    this.emit('status');
  }
}

export const store = new Store();
