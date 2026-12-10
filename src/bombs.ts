import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Particles } from './fx';
import { wire } from './meshes';
import { orient, tangentToward } from './sphere';

// Bombs fall in world space under the current body's gravity, so the same drop lands short on
// a heavy world and drifts a long way on a light one. A marker on the ground shows where.

interface Bomb {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  mesh: THREE.Group;
}

interface Blast {
  mesh: THREE.Group;
  mat: THREE.LineBasicMaterial;
  age: number;
  radius: number;
}

const COLOR = new THREE.Color(0xffe066);
const acc = new THREE.Vector3();
const p = new THREE.Vector3();
const v = new THREE.Vector3();
const n = new THREE.Vector3();

export type InsideTest = (p: THREE.Vector3) => boolean;

export class Bombs {
  private list: Bomb[] = [];
  private blasts: Blast[] = [];
  readonly marker = new THREE.Group();
  private arc: THREE.Points;
  private arcPos: Float32Array;
  private static readonly ARC_POINTS = 24;

  constructor(private scene: THREE.Scene, private particles: Particles) {
    const ring: THREE.Vector3[] = [];
    for (let i = 0; i < 48; i++) {
      const t = (i / 48) * Math.PI * 2;
      ring.push(new THREE.Vector3(Math.cos(t), 0, Math.sin(t)));
    }
    const ringMat = new THREE.LineBasicMaterial({ color: COLOR, transparent: true, opacity: 0.55 });
    const ringLine = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring), ringMat);
    ringLine.scale.setScalar(CFG.bomb.radius);
    const cross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 1),
      ]),
      ringMat,
    );
    this.marker.add(ringLine, cross);
    this.arcPos = new Float32Array(Bombs.ARC_POINTS * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.arcPos, 3));
    this.arc = new THREE.Points(g, new THREE.PointsMaterial({ color: COLOR.clone().multiplyScalar(0.6), size: 0.18 }));
    this.arc.frustumCulled = false;
    scene.add(this.marker, this.arc);
  }

  static launchVelocity(fwd: THREE.Vector3, up: THREE.Vector3, speed: number, out: THREE.Vector3) {
    return out.copy(fwd).multiplyScalar(speed).addScaledVector(up, -CFG.bomb.dropSpeed);
  }

  drop(pos: THREE.Vector3, vel: THREE.Vector3) {
    const mesh = wire(new THREE.OctahedronGeometry(0.45, 0), COLOR, 0.3);
    mesh.position.copy(pos);
    this.scene.add(mesh);
    this.list.push({ pos: pos.clone(), vel: vel.clone(), mesh });
  }

  clear() {
    for (const b of this.list) this.scene.remove(b.mesh);
    this.list = [];
    this.showMarker(false);
  }

  showMarker(on: boolean) {
    this.marker.visible = on;
    this.arc.visible = on;
  }

  private gravity(body: Body, pos: THREE.Vector3, out: THREE.Vector3) {
    return out.copy(body.center).sub(pos).normalize().multiplyScalar(body.gravity * CFG.bomb.gravity);
  }

  /** Simulate a drop and place the impact marker. */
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
      v.addScaledVector(this.gravity(body, p, acc), dt);
      p.addScaledVector(v, dt);
      if (step % 4 === 0) samples.push(p.clone());
      if (p.distanceTo(body.center) <= body.radius || inside(p)) break;
    }
    this.impact.copy(p);
    // Ground point under the impact.
    n.copy(p).sub(body.center).normalize();
    this.marker.position.copy(n).multiplyScalar(body.radius + 0.25).add(body.center);
    orient(this.marker, n, tangentToward(n, vel, v));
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
      b.vel.addScaledVector(this.gravity(body, b.pos, acc), dt);
      b.pos.addScaledVector(b.vel, dt);
      b.mesh.position.copy(b.pos);
      b.mesh.rotation.x += dt * 9;
      b.mesh.rotation.y += dt * 6;
      if (Math.random() < 0.6) this.particles.emit(b.pos, v.set(0, 0, 0), COLOR.clone().multiplyScalar(0.4), 0.25, 0);
      if (b.pos.distanceTo(body.center) <= body.radius + 0.2 || inside(b.pos)) {
        this.scene.remove(b.mesh);
        this.list.splice(i, 1);
        this.blastFx(b.pos);
        explode(b.pos);
      }
    }
    for (let i = this.blasts.length - 1; i >= 0; i--) {
      const x = this.blasts[i];
      x.age += dt;
      const k = x.age / 0.45;
      x.mesh.scale.setScalar(0.5 + (x.radius - 0.5) * Math.sqrt(Math.min(1, k)));
      x.mat.opacity = Math.max(0, 1 - k);
      x.mesh.rotation.y += dt;
      if (k >= 1) {
        this.scene.remove(x.mesh);
        this.blasts.splice(i, 1);
      }
    }
  }

  private blastFx(at: THREE.Vector3) {
    const mat = new THREE.LineBasicMaterial({ color: COLOR, transparent: true });
    const mesh = new THREE.Group();
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 1)), mat));
    mesh.position.copy(at);
    this.scene.add(mesh);
    this.blasts.push({ mesh, mat, age: 0, radius: CFG.bomb.radius });
    this.particles.burst(at, COLOR, 90, 22, 0.9);
    this.particles.burst(at, new THREE.Color(0xffffff), 30, 10, 0.4);
  }
}
