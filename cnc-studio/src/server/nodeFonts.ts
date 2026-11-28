/** FontProvider for Node (MCP server, scripts): loads font files from the FontRegistry on demand. */
import fs from 'node:fs';
import opentype, { type Font } from 'opentype.js';
import { FontProvider, matchFont } from '../core/fonts';
import { FontRegistry } from './fontScan';

export class NodeFontProvider implements FontProvider {
  private loaded = new Map<string, Font>();
  constructor(private registry: FontRegistry) {}
  get(family: string, style?: string): Font | undefined {
    const info = matchFont(this.registry.list(), family, style);
    if (!info?.file) return undefined;
    let f = this.loaded.get(info.id);
    if (!f) {
      const buf = fs.readFileSync(info.file);
      f = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      this.loaded.set(info.id, f);
    }
    return f;
  }
}
