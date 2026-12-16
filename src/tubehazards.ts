import * as THREE from 'three';
import type { Particles } from './fx';
import { disposeWire, sharedGeo, wire } from './meshes';
import { newFrame } from './rail';
import { type Fork, type Slide, pointOn, radiusAt, wallDir, wallPoint } from './slide';

// Hazards on the slide's wall, where you ride. Turrets stand on the wall ahead and lead their shots at
// you (shoot them as you come in). Barriers are rings across the tube, a band rising off the wall with
// one gap in it, turning slowly: slip through the gap, or climb high enough to hop over the band.

/** Turret shots: speed (units/s, on top of nothing: you run into them), life, hit radius. */
const SHOT_SPEED = 55;
const SHOT_LIFE = 4;
const SHOT_HIT = 1.4;
/** Turrets wake within this stretch ahead of you, and stop once you're this close (they can't track that fast). */
const WAKE = 320;
const SLEEP = 28;
const TURRET_HP = 3;
const TURRET_HIT = 2.6;

const TURRET_COLOR = 0xff3a5a;
const SHOT_COLOR = 0xff40b0;
const BARRIER_COLOR = 0xff2a6a;
const GAP_COLOR = 0xfff0c0;
/** Barriers show from this far ahead (through bends), full strength by NEAR. */
const SHOW_FAR = 650;
const SHOW_NEAR = 380;

interface Turret { d: number; side: number; fork: Fork | null; pos: THREE.Vector3; mesh: THREE.Group; hp: number; cd: number; alive: boolean; flash: number }
interface Shot { pos: THREE.Vector3; vel: THREE.Vector3; life: number; mesh: THREE.Group }
interface Barrier { d: number; side: number; fork: Fork | null; gap: number; gapHalf: number; height: number; spin: number; mesh: THREE.Group; base: THREE.Quaternion; passed: boolean }

const q = new THREE.Quaternion();
const Z = new THREE.Vector3(0, 0, 1);
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const TAU = Math.PI * 2;

/** Shortest signed angle from b to a. */
function angDiff(a: number, b: number) {
  return THREE.MathUtils.euclideanModulo(a - b + Math.PI, TAU) - Math.PI;
}

/** The fork whose branch `side` covers distance d, if any. */
function forkAt(sl: Slide, d: number) {
  return sl.forks.find((f) => d > f.d0 && d < f.d1) ?? null;
}

export class TubeHazards {
  private turrets: Turret[] = [];
  private shots: Shot[] = [];
  private barriers: Barrier[] = [];
  private time = 0;

  constructor(private scene: THREE.Scene, private particles: Particles, private sl: Slide) {}

  /** A turret on the wall at distance d, angle th, on branch `side` of a fork there (0: the trunk). */
  turret(d: number, side: number, th: number) {
    const sl = this.sl;
    const fr = sl.rail.frameAt(d, newFrame());
    const pos = wallPoint(sl, d, side, th, 0);
    const mesh = wire(sharedGeo('tube-turret', () => {
      // A squat four-sided spire with a collar: a turret's shape, not a rock's.
      const spire = new THREE.ConeGeometry(1.6, 4, 4).translate(0, 2, 0);
      const collar = new THREE.CylinderGeometry(2.2, 2.4, 0.6, 8).translate(0, 0.3, 0);
      const merged = new THREE.BufferGeometry();
      const a = spire.toNonIndexed(), b = collar.toNonIndexed();
      const pos = new Float32Array(a.attributes.position.count * 3 + b.attributes.position.count * 3);
      pos.set(a.attributes.position.array as Float32Array, 0);
      pos.set(b.attributes.position.array as Float32Array, a.attributes.position.count * 3);
      merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      merged.computeVertexNormals();
      return merged;
    }, 30), TURRET_COLOR, 0.15);
    mesh.position.copy(pos);
    // Standing up off the wall, toward the middle of the tube.
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), wallDir(fr, th, tmp).negate());
    this.scene.add(mesh);
    this.turrets.push({ d, side, fork: side ? forkAt(sl, d) : null, pos: pos.clone().addScaledVector(tmp, 2), mesh, hp: TURRET_HP, cd: 0.15 + Math.random() * 0.5, alive: true, flash: 0 });
  }

  /**
   * A barrier ring across the tube at distance d: a band `height` up off the wall all the way round but
   * for a gap `gapDeg` wide, turning at `spin` rad/s.
   */
  barrier(d: number, side: number, height: number, gapDeg: number, spin: number) {
    const sl = this.sl;
    const fr = sl.rail.frameAt(d, newFrame());
    const R = radiusAt(sl, d);
    const gapHalf = THREE.MathUtils.degToRad(gapDeg) / 2;
    // Built in the tube's cross-section (x right, y up), gap centred on angle 0; turned about the tube's axis.
    const pts: number[] = [];
    const steps = 48;
    const a0 = gapHalf, a1 = TAU - gapHalf;
    const at = (a: number, r: number) => [Math.cos(a) * r, Math.sin(a) * r, 0];
    for (let i = 0; i < steps; i++) {
      const x0 = a0 + ((a1 - a0) * i) / steps, x1 = a0 + ((a1 - a0) * (i + 1)) / steps;
      pts.push(...at(x0, R - 0.2), ...at(x1, R - 0.2), ...at(x0, R - height), ...at(x1, R - height));
      if (i % 3 === 0) pts.push(...at(x0, R - 0.2), ...at(x0, R - height));
    }
    pts.push(...at(a1, R - 0.2), ...at(a1, R - height));
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mesh = new THREE.Group();
    // Drawn through the tube's dark wall, so one round a bend shows up in time to line up the gap.
    mesh.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: BARRIER_COLOR, transparent: true, depthTest: false })));
    // Bright posts either side of the gap: the way through.
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute([...at(a0, R - 0.2), ...at(a0, R - height), ...at(a1, R - 0.2), ...at(a1, R - height)], 3));
    mesh.add(new THREE.LineSegments(pg, new THREE.LineBasicMaterial({ color: GAP_COLOR, transparent: true, depthTest: false })));
    // A faint fill so it reads as a wall in the way, not just lines.
    const fill = new THREE.Mesh(
      new THREE.RingGeometry(R - height, R - 0.2, 48, 1, a0, a1 - a0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(BARRIER_COLOR).multiplyScalar(0.18), transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    mesh.add(fill);
    for (const c of mesh.children) c.renderOrder = 2;
    const right = new THREE.Vector3().crossVectors(fr.tan, fr.up).normalize();
    const base = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, fr.up, fr.tan.clone().negate()));
    mesh.position.copy(pointOn(sl, d, side));
    mesh.quaternion.copy(base);
    this.scene.add(mesh);
    this.barriers.push({ d, side, fork: side ? forkAt(sl, d) : null, gap: Math.random() * TAU, gapHalf, height, spin, mesh, base, passed: false });
  }

  /** On a branch you didn't take: inert (and soon faded with it). */
  private off(h: { side: number; fork: Fork | null }) {
    return !!h.side && !!h.fork?.side && h.fork.side !== h.side;
  }

  /**
   * Step everything. `dist`: how far along you are; `ship`: where; `th`/`h`: your angle round the tube
   * and height off the wall; `tan`: the way the tube runs; `speed`: your speed along it; `frac` 0..1:
   * how far through the slide (turrets fire faster toward the end). Returns true if you were hit.
   */
  update(dt: number, dist: number, ship: THREE.Vector3, th: number, h: number, tan: THREE.Vector3, speed: number, frac: number): boolean {
    this.time += dt;
    let hit = false;
    const interval = THREE.MathUtils.lerp(2.2, 1.0, frac);
    for (const t of this.turrets) {
      if (!t.alive) continue;
      t.flash = Math.max(0, t.flash - dt);
      const mat = (t.mesh.children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial;
      mat.color.set(t.flash > 0 ? 0xffffff : TURRET_COLOR);
      const ahead = t.d - dist;
      if (ahead < SLEEP || ahead > WAKE || this.off(t)) continue;
      t.cd -= dt;
      if (t.cd > 0) continue;
      t.cd = interval * (0.8 + Math.random() * 0.4);
      // Lead: where you'll be when the shot gets there, closing at its speed plus yours.
      const tt = t.pos.distanceTo(ship) / (SHOT_SPEED + speed);
      const aim = tmp.copy(ship).addScaledVector(tan, speed * tt);
      const vel = aim.sub(t.pos).normalize().multiplyScalar(SHOT_SPEED);
      const mesh = wire(sharedGeo('tube-shot', () => new THREE.IcosahedronGeometry(0.55, 0)), SHOT_COLOR, 0.7);
      mesh.position.copy(t.pos);
      this.scene.add(mesh);
      this.shots.push({ pos: t.pos.clone(), vel, life: SHOT_LIFE, mesh });
      this.particles.burst(t.pos, new THREE.Color(SHOT_COLOR), 6, 4, 0.2);
    }
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i];
      s.life -= dt;
      s.pos.addScaledVector(s.vel, dt);
      s.mesh.position.copy(s.pos);
      s.mesh.rotation.x += dt * 6;
      const behind = tmp2.subVectors(s.pos, ship).dot(tan) < -40;
      if (s.pos.distanceTo(ship) < SHOT_HIT) {
        hit = true;
        this.particles.burst(s.pos, new THREE.Color(SHOT_COLOR), 20, 8, 0.4);
      } else if (s.life > 0 && !behind) continue;
      this.removeShot(i);
    }
    for (const b of this.barriers) {
      b.gap += b.spin * dt;
      b.mesh.quaternion.copy(b.base).multiply(q.setFromAxisAngle(Z, b.gap));
      const show = this.off(b) ? 0 : 1 - THREE.MathUtils.smoothstep(b.d - dist, SHOW_NEAR, SHOW_FAR);
      b.mesh.visible = show > 0.01 && b.d - dist > -20;
      for (const c of b.mesh.children) ((c as THREE.Mesh).material as THREE.Material).opacity = c instanceof THREE.LineSegments ? show : show * 0.6;
      if (b.passed || dist < b.d) continue;
      b.passed = true;
      if (this.off(b)) continue;
      // Through the gap, or over the band: clear. Otherwise it catches you.
      if (Math.abs(angDiff(th, b.gap)) > b.gapHalf && h < b.height) {
        hit = true;
        this.particles.burst(ship, new THREE.Color(BARRIER_COLOR), 40, 12, 0.5);
      }
    }
    return hit;
  }

  /** The next live barrier ahead of `dist` (for the autopilot): how far, and where its gap will be when you get there. */
  nextBarrier(dist: number, speed: number) {
    let best: Barrier | null = null;
    for (const b of this.barriers) if (!b.passed && b.d > dist && !this.off(b) && (!best || b.d < best.d)) best = b;
    if (!best) return null;
    const ahead = best.d - dist;
    return { ahead, gap: best.gap + best.spin * (ahead / Math.max(1, speed)), gapHalf: best.gapHalf, height: best.height };
  }

  /** A shot of yours at p: hits a turret? Returns the points it's worth (0 for a miss). */
  hitTest(p: THREE.Vector3, damage = 1): number {
    for (const t of this.turrets) {
      if (!t.alive || t.pos.distanceTo(p) > TURRET_HIT) continue;
      t.hp -= damage;
      t.flash = 0.08;
      if (t.hp > 0) return -1;
      t.alive = false;
      this.scene.remove(t.mesh);
      this.particles.burst(t.pos, new THREE.Color(TURRET_COLOR), 50, 14, 0.8);
      return 150;
    }
    return 0;
  }

  /** Turrets caught in a blast of radius r at p. Returns the points. */
  splash(p: THREE.Vector3, r: number): number {
    let pts = 0;
    for (const t of this.turrets) if (t.alive && t.pos.distanceTo(p) < r + TURRET_HIT) pts += Math.max(0, this.hitTest(t.pos, 3));
    return pts;
  }

  /** Seek missiles home on live turrets ahead. */
  targets(): THREE.Vector3[] {
    return this.turrets.filter((t) => t.alive).map((t) => t.pos);
  }

  private removeShot(i: number) {
    const s = this.shots[i];
    this.scene.remove(s.mesh);
    disposeWire(s.mesh);
    this.shots.splice(i, 1);
  }

  dispose() {
    for (const t of this.turrets) if (t.alive) this.scene.remove(t.mesh);
    while (this.shots.length) this.removeShot(this.shots.length - 1);
    for (const b of this.barriers) {
      this.scene.remove(b.mesh);
      b.mesh.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); });
    }
    this.turrets = [];
    this.barriers = [];
  }
}
