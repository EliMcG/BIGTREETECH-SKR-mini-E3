/** User preferences (stored in <projects folder>/settings.json so a shared folder shares them). */
import { Prefs, api } from './api';

export const DEFAULT_PREFS: Prefs = { newProject: { width: 12, height: 8, thickness: 0.75, material: 'Pine' }, safeZ: 0.2, autosave: true, snap: true, snapStep: 0.0625 };

let current: Prefs = { ...DEFAULT_PREFS, newProject: { ...DEFAULT_PREFS.newProject } };

export const getPrefs = (): Prefs => current;
export const setPrefs = (p: Prefs): void => {
  current = p;
};

export async function loadPrefs(): Promise<Prefs> {
  try {
    current = (await api.getSettings()).prefs;
  } catch {
    /* keep defaults */
  }
  return current;
}
