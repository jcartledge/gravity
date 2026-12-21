import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Particles } from './fx';
import { wire } from './meshes';
import { orient, tangentToward } from './sphere';

// Bombs are thrown forward faster than the ship and fall in the surface frame: they travel along
// the curve of the planet at constant ground speed while altitude falls under the body's gravity.
// (Real orbital physics put fast throws into orbit.) Heavy worlds drop them short, light worlds
// lob them long. A marker on the ground shows where.

export interface Bomb {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  mesh: THREE.Group;
  /** Gone off (or cleared away): the bomb cam holds on where it ended. */
  done: boolean;
}

const COLOR = new THREE.Color(0xffe066);
/** Bomb sight: cool white, apart from the yellow bullets and bombs. */
const SIGHT = new THREE.Color(0xdcecff);
const axis = new THREE.Vector3();
const vt = new THREE.Vector3();
const p = new THREE.Vector3();
const v = new THREE.Vector3();
const n = new THREE.Vector3();

export type InsideTest = (p: THREE.Vector3) => boolean;

export class Bombs {
  private list: Bomb[] = [];
  /** A bomb is still in the air. */
  get active() { return this.list.length > 0; }
  readonly marker = new THREE.Group();
  private sight: THREE.LineSegments;
  /** The aiming arc's dots (public so the bomb cam can leave them out: it flies right along them). */
  readonly arc: THREE.Points;
  private arcPos: Float32Array;
  private static readonly ARC_POINTS = 24;

  constructor(private scene: THREE.Scene, private particles: Particles) {
    // Sight: cool white (bullets are pale yellow), drawn as four arcs with gaps and inward ticks that turn
    // slowly, so its shape reads apart from shots and pickups without being any brighter.
    const ringMat = new THREE.LineBasicMaterial({ color: SIGHT, transparent: true, opacity: 0.6 });
    const segs: THREE.Vector3[] = [];
    const R = CFG.bomb.radius;
    for (let q = 0; q < 4; q++) {
      const a0 = (q / 4) * Math.PI * 2 + 0.22, a1 = ((q + 1) / 4) * Math.PI * 2 - 0.22;
      const steps = 10;
      for (let i = 0; i < steps; i++) {
        const t0 = a0 + ((a1 - a0) * i) / steps, t1 = a0 + ((a1 - a0) * (i + 1)) / steps;
        segs.push(new THREE.Vector3(Math.cos(t0) * R, 0, Math.sin(t0) * R), new THREE.Vector3(Math.cos(t1) * R, 0, Math.sin(t1) * R));
      }
      // Tick pointing in from the middle of each arc.
      const tm = (a0 + a1) / 2;
      segs.push(new THREE.Vector3(Math.cos(tm) * R, 0, Math.sin(tm) * R), new THREE.Vector3(Math.cos(tm) * R * 0.72, 0, Math.sin(tm) * R * 0.72));
    }
    this.sight = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs), ringMat);
    // Small centre cross marks the exact point.
    const cross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-0.6, 0, 0), new THREE.Vector3(0.6, 0, 0), new THREE.Vector3(0, 0, -0.6), new THREE.Vector3(0, 0, 0.6),
      ]),
      ringMat,
    );
    this.marker.add(this.sight, cross);
    this.arcPos = new Float32Array(Bombs.ARC_POINTS * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.arcPos, 3));
    // Fade in from the nose: the dots nearest the ship are drawn biggest, so at full strength the first one
    // sits on the ship like a stray light. Additive, so a dimmed dot simply disappears.
    const N = Bombs.ARC_POINTS;
    const cols = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const k = THREE.MathUtils.smoothstep(i / (N - 1), 0.08, 0.45);
      const c = SIGHT.clone().multiplyScalar(0.5 * k);
      cols.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    this.arc = new THREE.Points(g, new THREE.PointsMaterial({ vertexColors: true, size: 0.16, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.arc.frustumCulled = false;
    scene.add(this.marker, this.arc);
  }

  static launchVelocity(fwd: THREE.Vector3, up: THREE.Vector3, speed: number, out: THREE.Vector3) {
    return out.copy(fwd).multiplyScalar(speed + CFG.bomb.throwForward).addScaledVector(up, CFG.bomb.throwUp);
  }

  drop(pos: THREE.Vector3, vel: THREE.Vector3): Bomb {
    const mesh = wire(new THREE.OctahedronGeometry(0.45, 0), COLOR, 0.3);
    mesh.position.copy(pos);
    this.scene.add(mesh);
    const b: Bomb = { pos: pos.clone(), vel: vel.clone(), mesh, done: false };
    this.list.push(b);
    return b;
  }

  clear() {
    for (const b of this.list) { this.scene.remove(b.mesh); b.done = true; }
    this.list = [];
    this.showMarker(false);
  }

  showMarker(on: boolean) {
    this.marker.visible = on;
    this.arc.visible = on;
  }

  /** Advance one bomb: great-circle travel for the tangential part, gravity on the radial part. */
  private static step(body: Body, pos: THREE.Vector3, vel: THREE.Vector3, dt: number) {
    n.copy(pos).sub(body.center);
    const r = n.length();
    n.divideScalar(r);
    let vr = vel.dot(n);
    vt.copy(vel).addScaledVector(n, -vr);
    const s = vt.length();
    if (s > 1e-6) {
      axis.crossVectors(n, vt).divideScalar(s);
      const ang = (s * dt) / r;
      n.applyAxisAngle(axis, ang);
      vt.applyAxisAngle(axis, ang);
    }
    // Gravity pulls toward the floor: inward on a world, outward inside a hollow.
    vr -= (body.inverted ? -1 : 1) * body.gravity * CFG.bomb.gravity * dt;
    pos.copy(n).multiplyScalar(r + vr * dt).add(body.center);
    vel.copy(vt).addScaledVector(n, vr);
  }

  /** Where the last predict() says a bomb dropped now would land. */
  readonly impact = new THREE.Vector3();

  predict(body: Body, pos: THREE.Vector3, vel: THREE.Vector3, inside: InsideTest) {
    p.copy(pos);
    v.copy(vel);
    const dt = 1 / 60;
    const maxSteps = 60 * 6;
    let step = 0;
    const samples: THREE.Vector3[] = [];
    for (; step < maxSteps; step++) {
      Bombs.step(body, p, v, dt);
      if (step % 4 === 0) samples.push(p.clone());
      if (body.locate(p) <= 0 || inside(p)) break;
    }
    this.impact.copy(p);
    // Ground point under the impact.
    body.locate(p, n);
    body.worldPos(n, 0.25, this.marker.position);
    orient(this.marker, body.upAt(n, axis), tangentToward(n, vel, v));
    this.sight.rotation.y = performance.now() * 0.0006;
    const N = Bombs.ARC_POINTS;
    for (let i = 0; i < N; i++) {
      const s = samples[Math.min(samples.length - 1, Math.floor((i / N) * samples.length))] ?? p;
      this.arcPos.set([s.x, s.y, s.z], i * 3);
    }
    this.arc.geometry.attributes.position.needsUpdate = true;
  }

  update(dt: number, body: Body | null, inside: InsideTest, explode: (at: THREE.Vector3) => void) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i];
      if (!body) continue;
      Bombs.step(body, b.pos, b.vel, dt);
      b.mesh.position.copy(b.pos);
      b.mesh.rotation.x += dt * 9;
      b.mesh.rotation.y += dt * 6;
      if (Math.random() < 0.6) this.particles.emit(b.pos, v.set(0, 0, 0), COLOR.clone().multiplyScalar(0.4), 0.25, 0);
      if (body.locate(b.pos) <= 0.2 || inside(b.pos)) {
        this.scene.remove(b.mesh);
        this.list.splice(i, 1);
        b.done = true;
        explode(b.pos);
      }
    }
  }
}
