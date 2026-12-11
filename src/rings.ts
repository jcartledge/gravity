import * as THREE from 'three';
import { rng } from './structures';

/**
 * Planetary rings, in the game's neon-wireframe style: bands of concentric hoops with gaps
 * between them, a faint additive sheet under each band, and a scatter of dust. Purely visual —
 * they sit well outside the altitude band, so they're scenery over your head and something to
 * fly through on a warp.
 */

export interface RingBand {
  /** Inner and outer radius, as multiples of the body's radius. */
  inner: number;
  outer: number;
  /** Hoop count across the band. */
  hoops: number;
  /** Brightness, 0..1. */
  strength: number;
}

export interface RingDef {
  bands: RingBand[];
  /** Tilt of the ring plane from the world's horizontal, radians, and which way it leans. */
  tilt: number;
  heading: number;
  color?: number;
  dust?: number;
  seed?: number;
}

const additive = <T extends THREE.Material>(m: T) => {
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  return m;
};

export function buildRings(radius: number, bodyColor: THREE.Color, def: RingDef) {
  const group = new THREE.Group();
  const color = def.color !== undefined ? new THREE.Color(def.color) : bodyColor.clone();
  const rand = rng(`rings:${def.seed ?? 7}`);
  const SEG = 256;

  for (const band of def.bands) {
    const r0 = band.inner * radius;
    const r1 = band.outer * radius;

    // Hoops: unevenly spaced and unevenly bright, so the band reads as many fine ringlets.
    const pts: number[] = [];
    const cols: number[] = [];
    for (let h = 0; h < band.hoops; h++) {
      const k = (h + 0.2 + rand() * 0.6) / band.hoops;
      const r = THREE.MathUtils.lerp(r0, r1, k);
      // brighter in the middle of the band, fading at its edges
      const edge = Math.sin(Math.PI * k);
      const b = band.strength * (0.25 + 0.75 * edge) * (0.45 + 0.55 * rand());
      const c = color.clone().multiplyScalar(b);
      for (let i = 0; i < SEG; i++) {
        const a0 = (i / SEG) * Math.PI * 2;
        const a1 = ((i + 1) / SEG) * Math.PI * 2;
        pts.push(Math.cos(a0) * r, 0, Math.sin(a0) * r, Math.cos(a1) * r, 0, Math.sin(a1) * r);
        cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    lg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    group.add(new THREE.LineSegments(lg, additive(new THREE.LineBasicMaterial({ vertexColors: true }))));

    // A faint sheet under the band.
    const sheet = new THREE.Mesh(
      new THREE.RingGeometry(r0, r1, 128, 1).rotateX(-Math.PI / 2),
      additive(new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(0.03 * band.strength), side: THREE.DoubleSide })),
    );
    group.add(sheet);
  }

  // Dust: points scattered through the bands with a little thickness.
  const dust = def.dust ?? 0;
  if (dust) {
    const pos = new Float32Array(dust * 3);
    const total = def.bands.reduce((s, b) => s + (b.outer - b.inner), 0);
    for (let i = 0; i < dust; i++) {
      // pick a band weighted by width
      let x = rand() * total;
      let band = def.bands[0];
      for (const b of def.bands) { x -= b.outer - b.inner; if (x <= 0) { band = b; break; } }
      const r = THREE.MathUtils.lerp(band.inner, band.outer, rand()) * radius;
      const a = rand() * Math.PI * 2;
      pos.set([Math.cos(a) * r, (rand() - 0.5) * radius * 0.02, Math.sin(a) * r], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    group.add(new THREE.Points(g, additive(new THREE.PointsMaterial({ color: color.clone().multiplyScalar(0.2), size: 0.5 }))));
  }

  // Outer group sets the plane; the inner one turns slowly within it (see spinRings).
  const plane = new THREE.Group();
  plane.add(group);
  plane.rotation.set(def.tilt, def.heading, 0, 'YXZ');
  plane.userData.spin = group;
  return plane;
}

/** Slow drift of a ring system about its own axis. */
export function spinRings(plane: THREE.Object3D, dt: number) {
  (plane.userData.spin as THREE.Object3D).rotation.y += dt * 0.02;
}
