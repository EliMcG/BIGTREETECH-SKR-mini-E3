/**
 * Units. EVERYTHING inside the app and the design file is in INCHES.
 * These helpers let the user type lengths in friendly forms.
 */

export const MM_PER_IN = 25.4;

/**
 * Parse a user-typed length into inches. Accepts:
 *   "1.5"  "1.5in"  '1.5"'  "1 1/2"  "3/4"  "-1/8"  "12mm"  "1.2cm"  "2ft"  "2'"
 * Returns NaN when the text can't be understood.
 */
export function parseLength(input: string | number): number {
  if (typeof input === 'number') return input;
  let s = input.trim().toLowerCase();
  if (!s) return NaN;
  let factor = 1;
  const unitMatch = s.match(/(mm|cm|in|inch|inches|ft|feet|"|')$/);
  if (unitMatch) {
    const u = unitMatch[1];
    factor = u === 'mm' ? 1 / MM_PER_IN : u === 'cm' ? 10 / MM_PER_IN : u === 'ft' || u === 'feet' || u === "'" ? 12 : 1;
    s = s.slice(0, s.length - u.length).trim();
  }
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }
  let value: number;
  // whole + fraction: "1 1/2" or "1-1/2"
  let m = s.match(/^(\d+(?:\.\d+)?)[\s-]+(\d+)\s*\/\s*(\d+)$/);
  if (m) {
    const den = Number(m[3]);
    if (den === 0) return NaN;
    value = Number(m[1]) + Number(m[2]) / den;
  } else if ((m = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/))) {
    const den = Number(m[2]);
    if (den === 0) return NaN;
    value = Number(m[1]) / den;
  } else if (/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(s)) {
    value = Number(s);
  } else {
    return NaN;
  }
  return sign * value * factor;
}

/** Format inches for display (trailing zeros trimmed). */
export function formatLength(inches: number, decimals = 4): string {
  if (!Number.isFinite(inches)) return '';
  const r = Number(inches.toFixed(decimals));
  return (Object.is(r, -0) ? 0 : r).toString();
}

export function inToMm(v: number): number {
  return v * MM_PER_IN;
}
export function mmToIn(v: number): number {
  return v / MM_PER_IN;
}

/** Round to a sane precision for storage (1e-5 in = 0.25 micron). */
export function roundIn(v: number): number {
  return Math.round(v * 1e5) / 1e5;
}
