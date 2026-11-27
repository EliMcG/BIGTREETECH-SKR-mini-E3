/**
 * The user's machine: Genmitsu PROVerXL 6050 Plus, GRBL.
 * All values in inches.
 */
export interface MachineProfile {
  name: string;
  /** Travel limits (inches). */
  workX: number;
  workY: number;
  workZ: number;
  /** Spindle S-word range ($30 on GRBL). */
  spindleMaxRpm: number;
  spindleMinRpm: number;
  controller: 'grbl';
}

export const PROVERXL_6050_PLUS: MachineProfile = {
  name: 'Genmitsu PROVerXL 6050 Plus',
  workX: 23.62,
  workY: 19.69,
  workZ: 4.53,
  spindleMaxRpm: 10000,
  spindleMinRpm: 0,
  controller: 'grbl',
};
