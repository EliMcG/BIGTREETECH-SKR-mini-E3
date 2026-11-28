/**
 * Machine zero. The design is always drawn with (0,0) at the stock's lower-left
 * and Z=0 at the stock top. The zero you choose (where you touch off the bit)
 * only shifts the G-code coordinates at export.
 */
import type { Stock } from './design';

/** Design coordinates of the XY zero point. */
export function zeroPoint(s: Stock): [number, number] {
  switch (s.zeroXY) {
    case 'lower-left':
      return [0, 0];
    case 'lower-right':
      return [s.width, 0];
    case 'upper-left':
      return [0, s.height];
    case 'upper-right':
      return [s.width, s.height];
    case 'center':
      return [s.width / 2, s.height / 2];
  }
}

/** Design Z (0 = stock top, negative into material) of the machine Z zero. */
export function zeroZ(s: Stock): number {
  return s.zeroZ === 'top' ? 0 : -s.thickness;
}

/** Convert a design point to machine (G-code) coordinates. */
export function toMachine(s: Stock, x: number, y: number, z: number): [number, number, number] {
  const [zx, zy] = zeroPoint(s);
  return [x - zx, y - zy, z - zeroZ(s)];
}
