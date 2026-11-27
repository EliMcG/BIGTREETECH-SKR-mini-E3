/** Draws computed toolpaths on the 2D canvas: cuts coloured by depth, travel moves dashed. */
import type { Vec2 } from '../core/geom';
import { cam } from './cam';
import { store } from './store';
import { tpUi } from './toolpathPanel';

function depthColor(t: number): string {
  // shallow = light blue, deep = dark purple
  const a = [80, 170, 255], b = [90, 20, 140];
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * Math.max(0, Math.min(1, t))));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

export function drawToolpaths(ctx: CanvasRenderingContext2D, toScreen: (p: Vec2) => Vec2): void {
  if (store.state.panel !== 'toolpaths') return;
  const results = cam.state.results;
  const maxDepth = Math.max(0.01, ...results.flatMap((r) => r.ops.flatMap((o) => o.moves.map((m) => -m.z))));
  for (const r of results) {
    const focus = !tpUi.selected || tpUi.selected === r.toolpath.id;
    ctx.globalAlpha = focus ? 1 : 0.25;
    for (const op of r.ops) {
      let prev: { x: number; y: number; z: number } | null = null;
      for (const m of op.moves) {
        if (prev && !Number.isNaN(prev.x)) {
          const [ax, ay] = toScreen([prev.x, prev.y]);
          const [bx, by] = toScreen([m.x, m.y]);
          if (ax !== bx || ay !== by) {
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            if (m.k === 0) {
              ctx.setLineDash([3, 4]);
              ctx.strokeStyle = 'rgba(229,57,53,0.55)';
              ctx.lineWidth = 1;
            } else {
              ctx.setLineDash([]);
              ctx.strokeStyle = depthColor(-Math.min(m.z, prev.z) / maxDepth);
              ctx.lineWidth = 1.4;
            }
            ctx.stroke();
          }
        }
        prev = m;
      }
    }
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}
