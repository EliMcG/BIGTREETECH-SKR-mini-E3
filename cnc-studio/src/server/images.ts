/** PNG/JPEG decode + PNG encode for Node (MCP server, tests). */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import type { RGBAImage } from '../core/trace';

export function decodeImage(buf: Buffer): RGBAImage {
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    const p = PNG.sync.read(buf);
    return { width: p.width, height: p.height, data: new Uint8ClampedArray(p.data.buffer, p.data.byteOffset, p.data.length) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    return { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.length) };
  }
  throw new Error('Only PNG and JPEG pictures are supported.');
}

/** True if these bytes are an SVG document. */
export function looksLikeSvg(buf: Buffer): boolean {
  return /<svg[\s>]/i.test(buf.subarray(0, 4096).toString('utf8'));
}

/**
 * Read a picture / SVG from: a library file name (e.g. "logo.png"), a file path, an http(s) URL, or a data: URL.
 * A bare name is looked up in the image library first.
 */
export async function readSource(src: string, libraryDir?: string): Promise<Buffer> {
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',');
    const meta = src.slice(0, comma), data = src.slice(comma + 1);
    return /;base64/i.test(meta) ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data), 'utf8');
  }
  if (/^https?:\/\//.test(src)) {
    const r = await fetch(src);
    if (!r.ok) throw new Error(`Could not download the picture (${r.status}).`);
    return Buffer.from(await r.arrayBuffer());
  }
  if (libraryDir && !/[\\/]/.test(src)) {
    const inLib = path.join(libraryDir, src);
    if (fs.existsSync(inLib)) return fs.readFileSync(inLib);
  }
  const p = src.replace(/^~(?=\/|$)/, process.env.HOME ?? '~');
  if (!fs.existsSync(p)) throw new Error(`No file at ${p}${libraryDir && !/[\\/]/.test(src) ? ' (and nothing called that in the image library)' : ''}.`);
  return fs.readFileSync(p);
}

/** Load a raster picture (PNG/JPEG) from any source above. Also returns a downscaled PNG data URL. */
export async function loadImageSource(src: string, libraryDir?: string): Promise<{ img: RGBAImage; dataUrl: string }> {
  const buf = await readSource(src, libraryDir);
  if (looksLikeSvg(buf)) throw new Error('That is an SVG file. Use import_svg to bring it in as real shapes.');
  let img = decodeImage(buf);
  // keep design files small: at most 1000 px on the long side
  const k = Math.min(1, 1000 / Math.max(img.width, img.height));
  if (k < 1) img = resize(img, Math.round(img.width * k), Math.round(img.height * k));
  return { img, dataUrl: 'data:image/png;base64,' + encodePng(img.width, img.height, img.data, 4).toString('base64') };
}

/** Box-filter downscale. */
export function resize(img: RGBAImage, w: number, h: number): RGBAImage {
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = img.width / w, sy = img.height / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const acc = [0, 0, 0, 0];
    let n = 0;
    for (let yy = Math.floor(y * sy); yy < Math.min(img.height, Math.ceil((y + 1) * sy)); yy++)
      for (let xx = Math.floor(x * sx); xx < Math.min(img.width, Math.ceil((x + 1) * sx)); xx++) {
        const k = (yy * img.width + xx) * 4;
        for (let c = 0; c < 4; c++) acc[c] += img.data[k + c];
        n++;
      }
    for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = acc[c] / Math.max(1, n);
  }
  return { width: w, height: h, data: out };
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(b: Buffer): number {
  let c = -1;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** Encode RGB (channels=3) or RGBA (channels=4) pixels as PNG. */
export function encodePng(w: number, h: number, px: Uint8Array | Uint8ClampedArray, channels: 3 | 4 = 3): Buffer {
  const chunk = (t: string, d: Buffer) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(td));
    return Buffer.concat([l, td, c]);
  };
  const stride = w * channels;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(px.buffer, px.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
