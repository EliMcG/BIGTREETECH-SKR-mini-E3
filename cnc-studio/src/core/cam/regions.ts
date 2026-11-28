/** Turn selected vectors into a clean machinable region. */
import type { Design, Vector } from '../design';
import type { FontProvider } from '../fonts';
import { Region, contoursToRings, normalize, union } from '../clip';
import { vectorContours } from '../shapes';
import type { Contour } from '../geom';

export interface VectorGeometry {
  region: Region;
  /** open contours (only usable for "on the line" cuts) */
  open: Contour[];
  /** closed contours exactly as drawn */
  closed: Contour[];
  missing: string[];
}

/**
 * Text uses the non-zero fill rule (that's how fonts are designed, and it welds
 * overlapping script letters together). Everything else uses even-odd, so a
 * double border becomes a band and traced artwork keeps its holes.
 */
export function vectorRegion(v: Vector, fonts?: FontProvider): Region | null {
  const cs = vectorContours(v, fonts, 0.0005);
  if (!cs) return null;
  return normalize(contoursToRings(cs), v.type === 'text' ? 'nonzero' : 'evenodd');
}

export function selectionGeometry(d: Design, ids: string[], fonts?: FontProvider): VectorGeometry {
  let region: Region = [];
  const open: Contour[] = [];
  const closed: Contour[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const v = d.vectors.find((q) => q.id === id);
    if (!v) {
      missing.push(id);
      continue;
    }
    const cs = vectorContours(v, fonts, 0.0005);
    if (!cs) {
      missing.push(id);
      continue;
    }
    for (const c of cs) (c.closed ? closed : open).push(c);
    const r = vectorRegion(v, fonts);
    if (r?.length) region = union(region, r);
  }
  return { region, open, closed, missing };
}
