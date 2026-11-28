/**
 * Machine profiles. A design carries a copy of the profile it was made for
 * (design.machine) so checks and G-code always match the machine you cut on.
 * The list of your machines is kept in projects/machines.json.
 * All lengths inches, speeds in/min.
 */
export type SpindleControl = 'manual' | 'onoff' | 'pwm';

export interface MachineProfile {
  id: string;
  name: string;
  /** travel limits */
  workX: number;
  workY: number;
  workZ: number;
  controller: 'grbl';
  /**
   * manual = speed set by hand (G-code pauses with M0 so you can switch it on),
   * onoff  = GRBL switches it on/off (M3/M5) but can't set the speed,
   * pwm    = GRBL sets the speed with S (0..spindleMaxRpm)
   */
  spindle: SpindleControl;
  spindleMaxRpm: number;
  spindleMinRpm: number;
  /** rapid speeds, used for the run-time estimate */
  rapidXY: number;
  rapidZ: number;
  notes?: string;
}

export const PROVERXL_6050_PLUS: MachineProfile = {
  id: 'proverxl-6050-plus',
  name: 'Genmitsu PROVerXL 6050 Plus',
  workX: 23.62,
  workY: 19.69,
  workZ: 4.53,
  controller: 'grbl',
  spindle: 'manual',
  spindleMaxRpm: 10000,
  spindleMinRpm: 0,
  rapidXY: 150,
  rapidZ: 60,
};

export function defaultMachines(): MachineProfile[] {
  return [{ ...PROVERXL_6050_PLUS }];
}

export function validateMachine(m: any): string[] {
  const e: string[] = [];
  if (typeof m?.id !== 'string' || !m.id) e.push('id is required');
  if (typeof m?.name !== 'string' || !m.name) e.push('name is required');
  for (const k of ['workX', 'workY', 'workZ', 'rapidXY', 'rapidZ', 'spindleMaxRpm']) if (!(typeof m?.[k] === 'number' && m[k] > 0)) e.push(`${k} must be a positive number`);
  if (!['manual', 'onoff', 'pwm'].includes(m?.spindle)) e.push('spindle must be manual, onoff or pwm');
  return e;
}

/** The machine a design is set up for (falls back to the PROVerXL). */
export function machineOf(d: { machine?: MachineProfile }): MachineProfile {
  return { ...PROVERXL_6050_PLUS, ...(d.machine ?? {}) };
}
