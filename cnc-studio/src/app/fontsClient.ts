/** Browser FontProvider: font list comes from the server, files load on first use. */
import opentype, { type Font } from 'opentype.js';
import { FontInfo, FontProvider, matchFont } from '../core/fonts';
import { api } from './api';

export class BrowserFontProvider implements FontProvider {
  list: FontInfo[] = [];
  private loaded = new Map<string, Font>();
  private loading = new Set<string>();
  private failed = new Set<string>();
  version = 0;
  onChange: () => void = () => {};

  async init(): Promise<void> {
    try {
      this.list = await api.listFonts();
    } catch (e) {
      console.error('font list failed', e);
      this.list = [];
    }
    this.version++;
    this.onChange();
  }

  families(): string[] {
    return [...new Set(this.list.map((f) => f.family))];
  }
  styles(family: string): string[] {
    return this.list.filter((f) => f.family.toLowerCase() === family.toLowerCase()).map((f) => f.style);
  }
  has(family: string): boolean {
    return this.list.some((f) => f.family.toLowerCase() === family.toLowerCase());
  }
  /** Is the font for this family/style still downloading? */
  isLoading(family: string, style?: string): boolean {
    const info = matchFont(this.list, family, style);
    return !!info && this.loading.has(info.id);
  }

  get(family: string, style?: string): Font | undefined {
    const info = matchFont(this.list, family, style);
    if (!info) return undefined;
    const f = this.loaded.get(info.id);
    if (f) return f;
    if (!this.loading.has(info.id) && !this.failed.has(info.id)) {
      this.loading.add(info.id);
      api
        .fontBytes(info.id)
        .then((buf) => {
          this.loaded.set(info.id, opentype.parse(buf));
        })
        .catch((e) => {
          console.error('font load failed', info, e);
          this.failed.add(info.id);
        })
        .finally(() => {
          this.loading.delete(info.id);
          this.version++;
          this.onChange();
        });
    }
    return undefined;
  }

  /** Wait until the given fonts are loaded (or failed). */
  async ensure(pairs: { font: string; style?: string }[]): Promise<void> {
    for (const p of pairs) this.get(p.font, p.style);
    while (pairs.some((p) => this.isLoading(p.font, p.style))) await new Promise((r) => setTimeout(r, 30));
  }
}

export const fonts = new BrowserFontProvider();
