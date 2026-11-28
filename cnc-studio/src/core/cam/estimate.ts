/** Run-time estimate from the move list. */
import type { CamSettings, Design } from '../design';
import { defaultCam } from '../design';
import { machineOf } from '../machine';
import type { Op } from './generate';

/** Extra time for acceleration / deceleration on a hobby machine. */
const ACCEL_FACTOR = 1.15;

export function moveSeconds(ops: Op[], cam: CamSettings): number {
  let t = 0;
  for (const op of ops) {
    let px = NaN, py = NaN, pz = cam.safeZ;
    for (const m of op.moves) {
      const dx = Number.isNaN(px) ? 0 : m.x - px;
      const dy = Number.isNaN(py) ? 0 : m.y - py;
      const dz = m.z - pz;
      if (m.k === 0) t += Math.max(Math.hypot(dx, dy) / cam.rapidXY, Math.abs(dz) / cam.rapidZ) * 60;
      else t += (Math.hypot(dx, dy, dz) / (m.f || 1)) * 60;
      px = m.x; py = m.y; pz = m.z;
    }
  }
  return t * ACCEL_FACTOR;
}

export function estimateSeconds(ops: Op[], cam: CamSettings): number {
  return moveSeconds(ops, cam) + (ops.length ? cam.spindleDelay : 0);
}

export function formatDuration(sec: number): string {
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return `${m} min ${r} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** CAM settings for a design, with rapid speeds taken from its machine profile. */
export function camFor(d: Design): CamSettings {
  const m = machineOf(d);
  return { ...defaultCam(), ...(d.cam ?? {}), rapidXY: m.rapidXY, rapidZ: m.rapidZ };
}
