import * as THREE from 'three';
import { MOBILE } from './config';

// A stroke font for announcements drawn as wireframe in the scene: each glyph is line segments on a
// 4 × 6 grid (x right, y up), in the spirit of the old vector arcade machines.
type Seg = [number, number, number, number];
const box: Seg[] = [[0, 0, 0, 6], [0, 6, 4, 6], [4, 6, 4, 0], [4, 0, 0, 0]];
const path = (...p: number[]): Seg[] => {
  const out: Seg[] = [];
  for (let i = 0; i + 3 < p.length; i += 2) out.push([p[i], p[i + 1], p[i + 2], p[i + 3]]);
  return out;
};
const S = path(4, 6, 0, 6, 0, 3, 4, 3, 4, 0, 0, 0);
const GLYPHS: Record<string, Seg[]> = {
  A: [...path(0, 0, 0, 4, 2, 6, 4, 4, 4, 0), [0, 3, 4, 3]],
  B: [...path(0, 0, 0, 6, 3, 6, 4, 5, 4, 4, 3, 3, 4, 2, 4, 1, 3, 0, 0, 0), [0, 3, 3, 3]],
  C: path(4, 6, 0, 6, 0, 0, 4, 0),
  D: path(0, 0, 0, 6, 2, 6, 4, 4, 4, 2, 2, 0, 0, 0),
  E: [...path(4, 6, 0, 6, 0, 0, 4, 0), [0, 3, 3, 3]],
  F: [...path(4, 6, 0, 6, 0, 0), [0, 3, 3, 3]],
  G: path(4, 6, 0, 6, 0, 0, 4, 0, 4, 2, 2, 2),
  H: [[0, 0, 0, 6], [4, 0, 4, 6], [0, 3, 4, 3]],
  I: [[0, 6, 4, 6], [2, 6, 2, 0], [0, 0, 4, 0]],
  J: path(4, 6, 4, 0, 2, 0, 0, 2),
  K: [[0, 0, 0, 6], ...path(4, 6, 0, 3, 4, 0)],
  L: path(0, 6, 0, 0, 4, 0),
  M: path(0, 0, 0, 6, 2, 4, 4, 6, 4, 0),
  N: path(0, 0, 0, 6, 4, 0, 4, 6),
  O: box,
  P: path(0, 0, 0, 6, 4, 6, 4, 3, 0, 3),
  Q: [...box, [2, 2, 4, 0]],
  R: [...path(0, 0, 0, 6, 4, 6, 4, 3, 0, 3), [1, 3, 4, 0]],
  S,
  T: [[0, 6, 4, 6], [2, 6, 2, 0]],
  U: path(0, 6, 0, 0, 4, 0, 4, 6),
  V: path(0, 6, 2, 0, 4, 6),
  W: path(0, 6, 0, 0, 2, 2, 4, 0, 4, 6),
  X: [[0, 0, 4, 6], [0, 6, 4, 0]],
  Y: [[0, 6, 2, 3], [4, 6, 2, 3], [2, 3, 2, 0]],
  Z: path(0, 6, 4, 6, 0, 0, 4, 0),
  0: [...box, [0, 0, 4, 6]],
  1: [[2, 0, 2, 6], [2, 6, 1, 5]],
  2: path(0, 6, 4, 6, 4, 3, 0, 3, 0, 0, 4, 0),
  3: [...path(0, 6, 4, 6, 4, 0, 0, 0), [1, 3, 4, 3]],
  4: [...path(0, 6, 0, 3, 4, 3), [4, 6, 4, 0]],
  5: S,
  6: path(4, 6, 0, 6, 0, 0, 4, 0, 4, 3, 0, 3),
  7: path(0, 6, 4, 6, 1, 0),
  8: [...box, [0, 3, 4, 3]],
  9: path(4, 3, 0, 3, 0, 6, 4, 6, 4, 0, 0, 0),
  '+': [[2, 1, 2, 5], [0, 3, 4, 3]],
  '-': [[0, 3, 4, 3]],
  '/': [[0, 0, 4, 6]],
  '.': [[2, 0, 2, 0.6]],
  '·': [[1.4, 3, 2, 3.6], [2, 3.6, 2.6, 3], [2.6, 3, 2, 2.4], [2, 2.4, 1.4, 3]],
  ':': [[2, 1, 2, 1.6], [2, 4.4, 2, 5]],
  ' ': [],
};

/** Advance per character, in grid units (glyph 4 wide plus a gap). */
const ADVANCE = 6;

/** Line geometry for `text`, centred on the origin, `size` world units tall. */
export function textGeometry(text: string, size: number) {
  const k = size / 6;
  const chars = [...text.toUpperCase()];
  const width = (chars.length * ADVANCE - 2) * k;
  const pts: number[] = [];
  chars.forEach((ch, i) => {
    const x0 = i * ADVANCE * k - width / 2;
    for (const [ax, ay, bx, by] of GLYPHS[ch] ?? []) pts.push(x0 + ax * k, ay * k - size / 2, 0, x0 + bx * k, by * k - size / 2, 0);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return { geometry: g, width };
}

/** A wireframe text object: lines in `color`, drawn over the scene (no depth test). */
export function textMesh(text: string, size: number, color: THREE.ColorRepresentation) {
  const { geometry, width } = textGeometry(text, size);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false });
  const mesh = new THREE.LineSegments(geometry, mat);
  mesh.renderOrder = 10;
  mesh.frustumCulled = false;
  return { mesh, width };
}

interface Shout { mesh: THREE.LineSegments; width: number; age: number; slot: number; size: number; life: number; halo: Halo[] }

interface Halo { mesh: THREE.LineSegments; k: number }

/**
 * Phones draw a light glow (see main.ts), too faint to lift the announcements off the scene. So they carry
 * their own: rings of faint copies of their strokes, a few pixels out, added together, which the glow
 * then softens. Each ring is (offset, as a fraction of the letter height; brightness against the letters).
 */
const HALO: [number, number][] = MOBILE ? [[0.08, 0.3], [0.18, 0.1]] : [];
const HALO_COPIES = 8;

function haloRing(geometry: THREE.BufferGeometry, r: number, color: THREE.Color, k: number): Halo {
  const src = geometry.getAttribute('position').array as Float32Array;
  const out = new Float32Array(src.length * HALO_COPIES);
  for (let c = 0; c < HALO_COPIES; c++) {
    const a = (c / HALO_COPIES) * Math.PI * 2;
    const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
    for (let i = 0; i < src.length; i += 3) {
      const o = c * src.length + i;
      out[o] = src[i] + dx;
      out[o + 1] = src[i + 1] + dy;
      out[o + 2] = 0;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
  const mesh = new THREE.LineSegments(g, mat);
  mesh.renderOrder = 9;
  mesh.frustumCulled = false;
  return { mesh, k };
}

/**
 * Announcements about you ("SPREAD PLUS ONE", "HULL DAMAGE"): wireframe letters held in front of the
 * camera, high up over the sky. They fade in, hold, and fade out; a newer one takes the line under the
 * ones still showing.
 */
export class Announcer {
  private list: Shout[] = [];
  private static readonly DEPTH = 14;
  /** Height up the screen (fraction of the half-height above centre). */
  private static readonly UP = 0.47;
  private static readonly SIZE = 0.75;
  private static readonly LIFE = 1.7;

  constructor(private scene: THREE.Scene) {}

  /** `size`: letter height relative to the usual (a headline 1.5, a line under it 0.7); `life` in seconds. */
  show(text: string, color: THREE.Color, size = 1, life = Announcer.LIFE) {
    // The last word on a crowded screen: four lines at once is plenty.
    while (this.list.length >= 4) this.drop(0);
    const c = color.clone().multiplyScalar(2.2);
    const h = Announcer.SIZE * size;
    const { mesh, width } = textMesh(text, h, c);
    (mesh.material as THREE.LineBasicMaterial).opacity = 0;
    const halo = HALO.map(([r, k]) => haloRing(mesh.geometry, r * h, c, k));
    for (const o of halo) mesh.add(o.mesh);
    this.scene.add(mesh);
    // Older lines step up; the new one takes the bottom line.
    for (const s of this.list) s.slot++;
    this.list.push({ mesh, width, age: 0, slot: 0, size: h, life, halo });
  }

  /** Pin to the camera. `dt` is game time (they hold while paused); `visible` hides them (the pause map). */
  update(dt: number, camera: THREE.PerspectiveCamera, visible: boolean) {
    const D = Announcer.DEPTH;
    const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * D;
    const halfW = halfH * camera.aspect;
    camera.updateMatrixWorld();
    // Lines stack up from the newest, each as tall as its letters need.
    let y = halfH * Announcer.UP;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i];
      s.age += dt;
      if (s.age >= s.life) { this.drop(i); continue; }
      const k = s.age / s.life;
      // In quickly; out over the last 30%, but never longer than 0.8 s (a long hold stays solid to the end).
      const outFrom = Math.max(0.7, 1 - 0.8 / s.life);
      const fade = k < 0.07 ? k / 0.07 : 1 - THREE.MathUtils.smoothstep(k, outFrom, 1);
      (s.mesh.material as THREE.LineBasicMaterial).opacity = fade;
      for (const o of s.halo) (o.mesh.material as THREE.LineBasicMaterial).opacity = fade * o.k;
      s.mesh.visible = visible;
      // Narrow screens: shrink to fit.
      const fit = Math.min(1, (halfW * 1.8) / s.width);
      s.mesh.scale.setScalar(fit);
      const line = s.size * 2 * fit;
      y += line / 2;
      s.mesh.position.set(0, y + k * 0.3, -D).applyMatrix4(camera.matrixWorld);
      y += line / 2;
      s.mesh.quaternion.copy(camera.quaternion);
    }
  }

  clear() {
    while (this.list.length) this.drop(0);
  }

  private drop(i: number) {
    const s = this.list.splice(i, 1)[0];
    this.scene.remove(s.mesh);
    for (const m of [s.mesh, ...s.halo.map((o) => o.mesh)]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  }
}
