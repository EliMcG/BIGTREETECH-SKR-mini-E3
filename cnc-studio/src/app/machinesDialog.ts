/** Machine profiles: pick the machine for this project, add / edit / delete machines. */
import { newId } from '../core/design';
import { MachineProfile, SpindleControl, defaultMachines, machineOf } from '../core/machine';
import { api } from './api';
import { modal } from './dialogs';
import { button, h, lengthInput, numberInput, row, select } from './dom';
import { store } from './store';

let cache: MachineProfile[] | null = null;
export async function loadMachines(): Promise<MachineProfile[]> {
  try {
    cache = await api.getMachines();
  } catch {
    cache = cache ?? defaultMachines();
  }
  return cache;
}
export function machinesCached(): MachineProfile[] {
  return cache ?? defaultMachines();
}

export function useMachine(m: MachineProfile): void {
  store.commit((d) => ({ ...d, machine: { ...m } }));
  store.toast(`This project now uses the ${m.name}.`);
}

const SPINDLE: [SpindleControl, string][] = [
  ['manual', 'Set by hand (G-code pauses so you can switch it on)'],
  ['onoff', 'On/off only (M3/M5), speed set by hand'],
  ['pwm', 'Speed controlled by GRBL (S word)'],
];

export async function machinesDialog(): Promise<void> {
  let list = (await loadMachines()).map((m) => ({ ...m }));
  let sel = list.findIndex((m) => m.id === machineOf(store.state.design).id);
  if (sel < 0) sel = 0;
  const body = h('div', {});
  const render = () => {
    body.innerHTML = '';
    const m = list[sel];
    const listEl = h('div', { class: 'obj-list' });
    list.forEach((mm, i) =>
      listEl.append(h('div', { class: 'obj' + (i === sel ? ' sel' : ''), onclick: () => { sel = i; render(); } }, h('span', { class: 'obj-name' }, mm.name), mm.id === machineOf(store.state.design).id ? h('span', { class: 'dim' }, 'this project') : null)),
    );
    const nameIn = h('input', { type: 'text', value: m.name, onchange: (e: Event) => { m.name = (e.target as HTMLInputElement).value || m.name; render(); } });
    nameIn.addEventListener('keydown', (e) => e.stopPropagation());
    body.append(
      listEl,
      h('div', { class: 'btns' },
        button('+ New machine', () => { list.push({ ...list[sel], id: newId('mach'), name: 'New machine' }); sel = list.length - 1; render(); }),
        button('Delete', () => { if (list.length > 1 && confirm(`Delete ${m.name}?`)) { list.splice(sel, 1); sel = 0; render(); } }, { disabled: list.length <= 1 })),
      h('div', { class: 'section-title', style: { marginTop: '12px' } }, 'Settings'),
      row('Name', nameIn),
      row('X travel', lengthInput(m.workX, (v) => (m.workX = v), { min: 1 })),
      row('Y travel', lengthInput(m.workY, (v) => (m.workY = v), { min: 1 })),
      row('Z travel', lengthInput(m.workZ, (v) => (m.workZ = v), { min: 0.5 })),
      row('Spindle', select(m.spindle, SPINDLE, (v) => { m.spindle = v; render(); })),
      ...(m.spindle === 'pwm' ? [row('Max RPM ($30)', numberInput(m.spindleMaxRpm, (v) => (m.spindleMaxRpm = v), { min: 1000, max: 60000, integer: true }))] : []),
      row('Rapid XY (in/min)', numberInput(m.rapidXY, (v) => (m.rapidXY = v), { min: 10, max: 2000 })),
      row('Rapid Z (in/min)', numberInput(m.rapidZ, (v) => (m.rapidZ = v), { min: 5, max: 1000 })),
      h('div', { class: 'hint' }, 'Rapid speeds only affect the time estimate. GRBL max rates are $110/$111 (X/Y) and $112 (Z) in mm/min; divide by 25.4.'),
    );
  };
  render();
  const save = async (use: boolean) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await new Promise((r) => setTimeout(r, 0));
    try {
      await api.saveMachines(list);
      cache = list;
      if (use) useMachine(list[sel]);
      else {
        // keep this project's copy in sync if its machine was edited
        const cur = list.find((x) => x.id === machineOf(store.state.design).id);
        if (cur && JSON.stringify(cur) !== JSON.stringify(store.state.design.machine)) store.commit((d) => ({ ...d, machine: { ...cur } }));
      }
      dlg.close();
    } catch (e) {
      store.toast('Could not save machines: ' + (e as Error).message, 'error');
    }
  };
  const dlg = modal('Machines', body, [button('Cancel', () => dlg.close()), button('Save', () => void save(false)), button('Save & use for this project', () => void save(true), { class: 'primary' })]);
}
