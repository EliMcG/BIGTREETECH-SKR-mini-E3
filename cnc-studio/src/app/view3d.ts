/**
 * 3D preview (Three.js). Stage 1: the stock block with your vectors drawn on top.
 * Later stages add the relief surface and toolpath simulation here.
 * Uses Z-up like the machine: X right, Y away from you, Z up; Z=0 = stock top.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Design } from '../core/design';
import { geom } from './geomCache';

export class View3D {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  private controls: OrbitControls | null = null;
  private content = new THREE.Group();
  private lastKey = '';
  private needsFrame = true;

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

  update(d: Design): void {
    if (!this.init()) return;
    const key = JSON.stringify(d.stock) + JSON.stringify(d.vectors);
    if (key === this.lastKey) return;
    const firstTime = this.lastKey === '';
    const stockChanged = !this.lastKey.startsWith(JSON.stringify(d.stock));
    this.lastKey = key;
    this.content.clear();
    const s = d.stock;
    const box = new THREE.Mesh(new THREE.BoxGeometry(s.width, s.height, s.thickness), new THREE.MeshStandardMaterial({ color: 0xd9b382, roughness: 0.8 }));
    box.position.set(s.width / 2, s.height / 2, -s.thickness / 2);
    this.content.add(box);
    const mat = new THREE.LineBasicMaterial({ color: 0x1565c0 });
    for (const v of d.vectors) {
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
