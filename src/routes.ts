import * as THREE from 'three';
import type { Body } from './body';
import type { Link } from './structures';

// Open routes, drawn as threads across space between the worlds they join: look up from a surface and
// you can see where you can go; pause, and the system view shows the whole web. A one-way route is in the
// colour of the world it leaves; when both ways are open, the thread runs from one world's colour to the
// other's. A new thread draws itself out from the world it leaves.

/** Points along each thread (enough for the draw-out to look smooth). */
const POINTS = 64;
/** The gap between a thread's end and the surface, as a share of the world's radius. */
const LIFT = 0.2;
/** Brightness in play (faint, so it doesn't haze the sky), and in the system view. */
const DIM = 0.32;
const BRIGHT = 1.6;
/** Seconds to draw out a new thread. */
const GROW = 2.5;

interface Thread {
  /** The two worlds, in the order the points run. */
  a: Body;
  b: Body;
  ab: Link | null;
  ba: Link | null;
  line: THREE.Line;
  colors: THREE.BufferAttribute;
  /** Draw-out, 0..1. */
  grow: number;
  /** Which ways were open when the colours were last set. */
  shown: string;
}

const ca = new THREE.Color();
const cb = new THREE.Color();
const cx = new THREE.Color();

export class Routes {
  private threads: Thread[] = [];
  private material = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });

  constructor(private scene: THREE.Scene) {
    this.material.color.setScalar(DIM);
  }

  /** A thread for every pair of linked worlds (hidden till a way opens). */
  build(bodies: Body[]) {
    this.clear();
    for (const a of bodies) {
      for (const ab of a.links) {
        const b = ab.to;
        // Worlds nested inside one another are joined by holes, not threads.
        if (a.center.distanceTo(b.center) < a.radius + b.radius) continue;
        if (this.threads.some((t) => t.a === b && t.b === a)) continue;
        const ba = b.links.find((l) => l.to === a) ?? null;
        const pos = new Float32Array(POINTS * 3);
        const dir = new THREE.Vector3().subVectors(b.center, a.center).normalize();
        const p0 = a.center.clone().addScaledVector(dir, a.radius * (1 + LIFT));
        const p1 = b.center.clone().addScaledVector(dir, -b.radius * (1 + LIFT));
        const p = new THREE.Vector3();
        for (let i = 0; i < POINTS; i++) p.lerpVectors(p0, p1, i / (POINTS - 1)).toArray(pos, i * 3);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        const colors = new THREE.BufferAttribute(new Float32Array(POINTS * 3), 3);
        geo.setAttribute('color', colors);
        geo.setDrawRange(0, 0);
        const line = new THREE.Line(geo, this.material);
        line.frustumCulled = false;
        this.scene.add(line);
        this.threads.push({ a, b, ab, ba, line, colors, grow: 0, shown: '' });
      }
    }
    // Routes open from the start are just there.
    this.update(0);
    for (const t of this.threads) if (t.shown) { t.grow = 1; t.line.geometry.setDrawRange(0, POINTS); }
  }

  clear() {
    for (const t of this.threads) {
      this.scene.remove(t.line);
      t.line.geometry.dispose();
    }
    this.threads = [];
  }

  /** 0 in play .. 1 in the system view: brighter from up there. */
  view(k: number) {
    this.material.color.setScalar(THREE.MathUtils.lerp(DIM, BRIGHT, k));
  }

  update(dt: number) {
    for (const t of this.threads) {
      const ab = !!t.ab?.open, ba = !!t.ba?.open;
      if (!ab && !ba) continue;
      const shown = `${ab}${ba}`;
      if (shown !== t.shown) {
        t.shown = shown;
        // A first opening from b's side draws out from b: run the points the other way.
        if (!ab && t.grow === 0) this.flip(t);
        this.paint(t);
      }
      if (t.grow < 1) {
        t.grow = Math.min(1, t.grow + dt / GROW);
        const k = 1 - (1 - t.grow) ** 3;
        t.line.geometry.setDrawRange(0, Math.max(2, Math.ceil(k * POINTS)));
      }
    }
  }

  private flip(t: Thread) {
    [t.a, t.b] = [t.b, t.a];
    [t.ab, t.ba] = [t.ba, t.ab];
    const pos = t.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const copy = arr.slice();
    for (let i = 0; i < POINTS; i++) for (let j = 0; j < 3; j++) arr[i * 3 + j] = copy[(POINTS - 1 - i) * 3 + j];
    pos.needsUpdate = true;
  }

  /** One way: the leaving world's colour all along. Both ways: a blend from end to end. */
  private paint(t: Thread) {
    const ab = !!t.ab?.open, ba = !!t.ba?.open;
    ca.copy(ab ? t.a.color : t.b.color);
    cb.copy(ab && ba ? t.b.color : ca);
    for (let i = 0; i < POINTS; i++) {
      const s = i / (POINTS - 1);
      // Hold each end's colour, blending through the middle.
      cx.copy(ca).lerp(cb, THREE.MathUtils.smoothstep(s, 0.25, 0.75));
      t.colors.setXYZ(i, cx.r, cx.g, cx.b);
    }
    t.colors.needsUpdate = true;
  }
}
