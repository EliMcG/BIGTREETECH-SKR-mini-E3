/** Tiny DOM helpers (no framework). */
import { formatLength, parseLength } from '../core/units';

type Attrs = Record<string, any>;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value' || k === 'checked' || (k in el && typeof v !== 'string')) (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/**
 * A length input (inches). Accepts 1 1/2, 3/4, 12mm ... Calls onChange with inches
 * when the user presses Enter or leaves the field. Invalid input turns red and is ignored.
 */
export function lengthInput(value: number, onChange: (v: number) => void, opts: { min?: number; max?: number; title?: string; decimals?: number } = {}): HTMLInputElement {
  const inp = h('input', { type: 'text', class: 'num', value: formatLength(value, opts.decimals ?? 4), title: opts.title ?? 'inches — you can type 1 1/2, 3/4, 6mm' }) as HTMLInputElement;
  const apply = () => {
    const v = parseLength(inp.value);
    const ok = Number.isFinite(v) && (opts.min === undefined || v >= opts.min) && (opts.max === undefined || v <= opts.max);
    inp.classList.toggle('bad', !ok);
    if (ok && Math.abs(v - value) > 1e-9) onChange(v);
    else if (ok) inp.value = formatLength(value, opts.decimals ?? 4);
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      apply();
      inp.blur();
    }
    e.stopPropagation();
  });
  inp.addEventListener('change', apply);
  return inp;
}

/** Plain number input (degrees, counts...). */
export function numberInput(value: number, onChange: (v: number) => void, opts: { min?: number; max?: number; step?: number; integer?: boolean; title?: string } = {}): HTMLInputElement {
  const inp = h('input', { type: 'text', class: 'num', value: String(Number(value.toFixed(4))), title: opts.title ?? '' }) as HTMLInputElement;
  const apply = () => {
    let v = Number(inp.value.trim());
    if (opts.integer) v = Math.round(v);
    const ok = inp.value.trim() !== '' && Number.isFinite(v) && (opts.min === undefined || v >= opts.min) && (opts.max === undefined || v <= opts.max);
    inp.classList.toggle('bad', !ok);
    if (ok && v !== value) onChange(v);
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      apply();
      inp.blur();
    }
    e.stopPropagation();
  });
  inp.addEventListener('change', apply);
  return inp;
}

export function select<T extends string>(value: T, options: (T | [T, string])[], onChange: (v: T) => void): HTMLSelectElement {
  const s = h('select', { onchange: () => onChange(s.value as T) }) as HTMLSelectElement;
  for (const o of options) {
    const [v, label] = Array.isArray(o) ? o : [o, o];
    s.append(h('option', { value: v, selected: v === value }, label));
  }
  s.addEventListener('keydown', (e) => e.stopPropagation());
  return s;
}

export function row(label: string, ...inputs: (Node | string)[]): HTMLElement {
  return h('label', { class: 'row' }, h('span', { class: 'lbl' }, label), h('span', { class: 'ctl' }, ...inputs));
}

export function button(label: string, onClick: () => void, opts: { title?: string; class?: string; disabled?: boolean } = {}): HTMLButtonElement {
  return h('button', { type: 'button', onclick: onClick, title: opts.title, class: opts.class, disabled: opts.disabled }, label) as HTMLButtonElement;
}
