/** Caches flattened geometry per vector so drawing and hit-testing stay fast. */
import type { Vector } from '../core/design';
import { BBox, Contour, bboxOfContours, bboxValid } from '../core/geom';
import { localBBox, vectorContours } from '../core/shapes';
import { fonts } from './fontsClient';

interface Entry { key: string; contours: Contour[] | null; bbox: BBox | null; local: BBox | null; error?: string }
const cache = new Map<string, Entry>();

function entry(v: Vector): Entry {
  const key = JSON.stringify(v) + '#' + fonts.version;
  const e = cache.get(v.id);
  if (e && e.key === key) return e;
  let contours: Contour[] | null = null;
  let error: string | undefined;
  try {
    contours = vectorContours(v, fonts, 0.002);
  } catch (err) {
    error = (err as Error).message;
  }
  const b = contours ? bboxOfContours(contours) : null;
  let local: BBox | null = null;
  try {
    local = localBBox(v, fonts);
  } catch {
    /* ignore */
  }
  const ne: Entry = { key, contours, bbox: b && bboxValid(b) ? b : null, local, error };
  cache.set(v.id, ne);
  return ne;
}

export const geom = {
  contours: (v: Vector) => entry(v).contours,
  bbox: (v: Vector) => entry(v).bbox,
  localBBox: (v: Vector) => entry(v).local,
  error: (v: Vector) => entry(v).error,
  prune(ids: Set<string>) {
    for (const k of cache.keys()) if (!ids.has(k)) cache.delete(k);
  },
};
