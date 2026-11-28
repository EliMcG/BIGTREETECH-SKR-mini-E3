/**
 * 3D preview (Three.js). Stage 1: the stock block with your vectors drawn on top.
 * Later stages add the relief surface and toolpath simulation here.
 * Uses Z-up like the machine: X right, Y away from you, Z up; Z=0 = stock top.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Design } from '../core/design';
import type { HeightMap } from '../core/cam/sim';
import type { ReliefMap } from '../core/relief';
import { geom } from './geomCache';

export class View3D {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  private controls: OrbitControls | null = null;
  private content = new THREE.Group();
  private lastKey = '';
  private needsFrame = true;
  private hm: HeightMap | null = null;
  private relief: HeightMap | null = null;
  private reliefVersion = 0;

  constructor(private container: HTMLElement) {}

  private init(): boolean {
    if (this.renderer) return true;
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      this.container.textContent = 'WebGL is not available in this browser, so the 3D view is off.';
      return false;
    }
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.container.append(this.renderer.domElement);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => (this.needsFrame = true));
    this.scene.background = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg').trim() || '#20242a');
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.2));
    const dir = new THREE.DirectionalLight(0xffffff, 1.6);
    dir.position.set(-10, -20, 30);
    this.scene.add(dir);
    this.scene.add(this.content);
    new ResizeObserver(() => this.resize()).observe(this.container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.needsFrame && this.container.offsetParent !== null) {
        this.needsFrame = false;
        this.renderer!.render(this.scene, this.camera);
      }
    };
    loop();
    return true;
  }

  private resize(): void {
    if (!this.renderer) return;
    const r = this.container.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    this.renderer.setSize(r.width, r.height);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
    this.needsFrame = true;
  }

  /** Show (or clear) a simulated, machined surface instead of the plain stock top. */
  setHeightmap(hm: HeightMap | null): void {
    this.hm = hm;
    this.lastKey = this.lastKey + '#'; // force rebuild on next update
  }

  /** Show the 3D relief model (as it would sit in the stock) when there's no simulation. */
  setRelief(map: ReliefMap | null, depth?: number): void {
    if (!map) this.relief = null;
    else {
      const dep = depth ?? map.max;
      const z = new Float32Array(map.h.length);
      for (let i = 0; i < z.length; i++) z[i] = Math.min(0, map.h[i] - dep);
      this.relief = { nx: map.nx, ny: map.ny, cell: map.cell, x0: map.x0, y0: map.y0, z, thickness: Math.max(dep, 0.01) };
    }
    this.reliefVersion++;
  }

  private buildHeightmapMesh(hm: HeightMap, reduce: 'min' | 'avg' = 'min'): THREE.Object3D {
    // downsample for display (keep the deepest value in each block so fine cuts stay visible)
    const step = Math.max(1, Math.ceil(Math.sqrt((hm.nx * hm.ny) / 350_000)));
    const nx = Math.ceil(hm.nx / step), ny = Math.ceil(hm.ny / step);
    const pos = new Float32Array(nx * ny * 3);
    const col = new Float32Array(nx * ny * 3);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      let z = 0, sum = 0, cnt = 0;
      for (let b = 0; b < step; b++) for (let a = 0; a < step; a++) {
        const ii = Math.min(hm.nx - 1, i * step + a), jj = Math.min(hm.ny - 1, j * step + b);
        const v = hm.z[jj * hm.nx + ii];
        z = Math.min(z, v);
        sum += v;
        cnt++;
      }
      if (reduce === 'avg') z = sum / cnt;
      const k = (j * nx + i) * 3;
      pos[k] = hm.x0 + i * step * hm.cell;
      pos[k + 1] = hm.y0 + j * step * hm.cell;
      pos[k + 2] = z;
      const t = Math.min(1, -z / Math.max(0.01, hm.thickness));
      col[k] = 0.85 - 0.35 * t; col[k + 1] = 0.7 - 0.35 * t; col[k + 2] = 0.51 - 0.3 * t;
    }
    const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    let n = 0;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, e = c + 1;
      idx[n++] = a; idx[n++] = b; idx[n++] = e; idx[n++] = a; idx[n++] = e; idx[n++] = c;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
  }

  update(d: Design): void {
    if (!this.init()) return;
    const key = JSON.stringify(d.stock) + JSON.stringify(d.vectors) + (this.hm ? `hm${this.hm.nx}x${this.hm.ny}:${this.hm.z.length}` : '') + `r${this.reliefVersion}`;
    if (key === this.lastKey) return;
    const firstTime = this.lastKey === '';
    const stockChanged = !this.lastKey.startsWith(JSON.stringify(d.stock));
    this.lastKey = key;
    this.content.clear();
    const s = d.stock;
    const surf = this.hm ?? this.relief;
    if (surf) {
      // simulated (or modelled relief) surface + a thin base so through-cuts read as holes
      this.content.add(this.buildHeightmapMesh(surf, this.hm ? 'min' : 'avg'));
      const base = new THREE.Mesh(new THREE.BoxGeometry(s.width, s.height, 0.002), new THREE.MeshStandardMaterial({ color: 0x555555 }));
      base.position.set(s.width / 2, s.height / 2, -s.thickness - 0.002);
      this.content.add(base);
    } else {
      const box = new THREE.Mesh(new THREE.BoxGeometry(s.width, s.height, s.thickness), new THREE.MeshStandardMaterial({ color: 0xd9b382, roughness: 0.8 }));
      box.position.set(s.width / 2, s.height / 2, -s.thickness / 2);
      this.content.add(box);
    }
    const mat = new THREE.LineBasicMaterial({ color: 0x1565c0 });
    for (const v of surf ? [] : d.vectors) {
      if (v.hidden) continue;
      for (const c of geom.contours(v) ?? []) {
        const pts = c.points.map(([x, y]) => new THREE.Vector3(x, y, 0.002));
        if (c.closed && pts.length) pts.push(pts[0].clone());
        this.content.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
      }
    }
    const axes = new THREE.AxesHelper(Math.min(s.width, s.height) * 0.15);
    this.content.add(axes);
    if (firstTime || stockChanged) {
      const r = Math.max(s.width, s.height);
      this.camera.position.set(s.width / 2, -r * 0.9, r * 1.1);
      this.controls!.target.set(s.width / 2, s.height / 2, 0);
      this.controls!.update();
    }
    this.needsFrame = true;
  }
}
