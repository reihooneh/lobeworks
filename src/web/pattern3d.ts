// The 3D radiation pattern: a surface whose distance from the centre is the
// gain in each direction (30 dB range), coloured from cold to hot, with the
// antenna's wires in the middle glowing by current. Physics uses z-up; three.js
// uses y-up, so (x, y, z) → (x, z, −y).
import {
  AmbientLight, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, EdgesGeometry, Group, LineBasicMaterial,
  LineSegments, Mesh, MeshLambertMaterial, PerspectiveCamera, Scene, WebGLRenderer, CylinderGeometry, MeshBasicMaterial,
  Vector3, Quaternion, RingGeometry,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Pattern3D } from '../tools/types.js';

const RANGE_DB = 30;
const STOPS = ['#2459ff', '#00a6b8', '#0f9d58', '#e0a100', '#ff4f2e'].map((c) => new Color(c));

function heat(t: number, out: Color) {
  const x = Math.min(0.9999, Math.max(0, t)) * (STOPS.length - 1);
  const i = Math.floor(x);
  out.copy(STOPS[i]!).lerp(STOPS[i + 1]!, x - i);
}

export interface PatternView {
  update(p: Pattern3D): void;
  dispose(): void;
  png(): string | null;
}

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createPatternView(host: HTMLElement, opts: { autoRotate?: boolean } = {}): PatternView | null {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  } catch {
    host.classList.add('no-webgl');
    host.textContent = 'This browser cannot show 3D graphics, so the pattern appears only in the charts below.';
    return null;
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.domElement.setAttribute('aria-label', 'Interactive 3D radiation pattern; drag to turn it');
  renderer.domElement.setAttribute('role', 'img');
  host.append(renderer.domElement);
  const scene = new Scene();
  const camera = new PerspectiveCamera(38, 1, 0.01, 100);
  camera.position.set(2.2, 1.6, 2.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 1.4;
  controls.maxDistance = 7;
  controls.autoRotate = (opts.autoRotate ?? true) && !reduceMotion();
  controls.autoRotateSpeed = 1.2;
  scene.add(new AmbientLight(0xffffff, 1.6));
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 5, 2);
  scene.add(sun);
  const root = new Group();
  scene.add(root);

  const resize = () => {
    const w = host.clientWidth;
    const hgt = host.clientHeight;
    if (w < 10 || hgt < 10) return;
    renderer.setSize(w, hgt, false);
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  let raf = 0;
  let visible = true;
  const io = new IntersectionObserver((es) => (visible = es.some((e) => e.isIntersecting)));
  io.observe(host);
  const loop = () => {
    raf = requestAnimationFrame(loop);
    if (!visible) return;
    controls.update();
    renderer.render(scene, camera);
  };
  loop();

  function clearRoot() {
    for (const ch of [...root.children]) {
      root.remove(ch);
      ch.traverse((o) => {
        const m = o as Mesh;
        m.geometry?.dispose();
        const mat = m.material as { dispose?: () => void } | undefined;
        mat?.dispose?.();
      });
    }
  }

  function update(p: Pattern3D) {
    clearRoot();
    const nt = p.thetaDeg.length;
    const np = p.phiDeg.length;
    let peak = -Infinity;
    for (const row of p.gainDbi) for (const g of row) if (g > peak) peak = g;
    const pos = new Float32Array(nt * np * 3);
    const col = new Float32Array(nt * np * 3);
    const c = new Color();
    for (let i = 0; i < nt; i++) {
      const th = (p.thetaDeg[i]! * Math.PI) / 180;
      for (let j = 0; j < np; j++) {
        const ph = (p.phiDeg[j]! * Math.PI) / 180;
        const g = p.gainDbi[i]![j]!;
        const r = Math.max(0, (g - peak + RANGE_DB) / RANGE_DB);
        const x = r * Math.sin(th) * Math.cos(ph);
        const y = r * Math.sin(th) * Math.sin(ph);
        const z = r * Math.cos(th);
        const k = (i * np + j) * 3;
        pos[k] = x;
        pos[k + 1] = z;
        pos[k + 2] = -y;
        heat(r, c);
        col[k] = c.r;
        col[k + 1] = c.g;
        col[k + 2] = c.b;
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < nt - 1; i++)
      for (let j = 0; j < np - 1; j++) {
        const a = i * np + j;
        const b = a + np;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(pos, 3));
    geo.setAttribute('color', new BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new Mesh(geo, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide, transparent: true, opacity: 0.86 }));
    root.add(mesh);
    const edges = new LineSegments(new EdgesGeometry(geo, 25), new LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.35 }));
    root.add(edges);
    // Antenna wires, scaled to fit inside the lobe.
    let ext = 1e-9;
    for (const w of p.wires) for (const v of [...w.a, ...w.b]) ext = Math.max(ext, Math.abs(v));
    const sc = 0.55 / ext;
    for (const w of p.wires) {
      const a = new Vector3(w.a[0] * sc, w.a[2] * sc, -w.a[1] * sc);
      const b = new Vector3(w.b[0] * sc, w.b[2] * sc, -w.b[1] * sc);
      const len = a.distanceTo(b);
      if (len < 1e-6) continue;
      const cyl = new Mesh(new CylinderGeometry(0.014, 0.014, len, 8), new MeshBasicMaterial({ color: new Color('#111111').lerp(new Color('#ff4f2e'), Math.min(1, w.current)) }));
      cyl.position.copy(a.clone().add(b).multiplyScalar(0.5));
      cyl.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), b.clone().sub(a).normalize()));
      root.add(cyl);
    }
    if (p.ground) {
      const ring = new Mesh(new RingGeometry(0.05, 1.25, 48), new MeshBasicMaterial({ color: 0xc8bea6, side: DoubleSide, transparent: true, opacity: 0.45 }));
      ring.rotation.x = -Math.PI / 2;
      root.add(ring);
    }
  }

  return {
    update,
    png: () => {
      try {
        renderer.render(scene, camera);
        return renderer.domElement.toDataURL('image/png');
      } catch {
        return null;
      }
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      controls.dispose();
      clearRoot();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
