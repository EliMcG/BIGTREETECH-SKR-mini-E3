import fs from 'node:fs';
import path from 'node:path';
import opentype from 'opentype.js';
import { MapFontProvider } from '../src/core/fonts';

export function loadFontFile(file: string) {
  const buf = fs.readFileSync(file);
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

export function testFonts(): MapFontProvider {
  const fp = new MapFontProvider();
  const root = path.resolve(__dirname, '../node_modules/@fontsource');
  fp.add('Roboto', 'Regular', loadFontFile(`${root}/roboto/files/roboto-latin-400-normal.woff`));
  fp.add('Roboto', 'Bold', loadFontFile(`${root}/roboto/files/roboto-latin-700-normal.woff`));
  fp.add('Lobster', 'Regular', loadFontFile(`${root}/lobster/files/lobster-latin-400-normal.woff`));
  return fp;
}
