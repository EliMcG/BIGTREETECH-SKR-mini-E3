/**
 * Machine moves in DESIGN coordinates (inches; Z 0 = stock top, negative = into material).
 * G-code export converts them to machine coordinates using the chosen zero.
 */
import type { Vec2 } from '../geom';

export interface Move {
  /** 0 = rapid (G0), 1 = feed (G1) */
  k: 0 | 1;
  x: number;
  y: number;
  z: number;
  /** feed rate for G1, in/min */
  f?: number;
}

/** Height above the stock top to which we rapid before slowing down to plunge. */
export const CLEARANCE = 0.04;

/** Builds a move list while tracking the current position. */
export class MoveBuilder {
  moves: Move[] = [];
  x = NaN;
  y = NaN;
  z = NaN;
  constructor(public safeZ: number, public feed: number, public plungeFeed: number) {}

  private push(m: Move): void {
    if (m.x === this.x && m.y === this.y && m.z === this.z) return;
    this.moves.push(m);
    this.x = m.x;
    this.y = m.y;
    this.z = m.z;
  }
  get atSafe(): boolean {
    return this.z >= this.safeZ - 1e-9;
  }
  retract(): void {
    if (Number.isNaN(this.z)) return;
    if (this.z < this.safeZ) this.push({ k: 0, x: this.x, y: this.y, z: this.safeZ });
  }
  /** Go to (x, y) at safe height. */
  travelTo(x: number, y: number): void {
    // the G-code header always lifts to safe Z first, so the first travel starts there
    if (Number.isNaN(this.z)) this.z = this.safeZ;
    this.retract();
    this.push({ k: 0, x, y, z: this.safeZ });
  }
  /** Lower the tool at the current XY to z: rapid down to just above the stock, then feed. */
  plungeTo(z: number): void {
    if (this.z > CLEARANCE && z < CLEARANCE) this.push({ k: 0, x: this.x, y: this.y, z: CLEARANCE });
    if (z < this.z) this.push({ k: 1, x: this.x, y: this.y, z, f: this.plungeFeed });
    else if (z > this.z) this.push({ k: 1, x: this.x, y: this.y, z, f: this.feed });
  }
  /** Feed move. Pure downward moves use the plunge feed. */
  cutTo(x: number, y: number, z: number): void {
    const horiz = Math.hypot(x - this.x, y - this.y);
    const dz = z - this.z;
    const f = dz < 0 && horiz < 1e-9 ? this.plungeFeed : this.feed;
    this.push({ k: 1, x, y, z, f });
  }
  /** Start cutting a path at point p, depth z: travel there (unless already there) and plunge. */
  enter(p: Vec2, z: number): void {
    const here = Math.hypot(p[0] - this.x, p[1] - this.y) < 1e-9;
    if (!here) this.travelTo(p[0], p[1]);
    this.plungeTo(z);
  }
}

/** Equal pass depths down to `depth` with each step <= stepdown. Returns negative Z values (e.g. [-0.1, -0.2]). */
export function passDepths(depth: number, stepdown: number, start = 0): number[] {
  const total = depth - start;
  if (total <= 1e-9) return [];
  const n = Math.max(1, Math.ceil(total / stepdown - 1e-9));
  const out: number[] = [];
  for (let i = 1; i <= n; i++) out.push(-(start + (total * i) / n));
  return out;
}
