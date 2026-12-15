import * as THREE from 'three';
import type { Body } from './body';
import { disposeWire, sharedGeo, wire } from './meshes';
import { tangentToward } from './sphere';
import type { Link } from './structures';

// Satellites: one for every locked route, orbiting the world it leaves from, in its destination's colour.
// Look up from anywhere and you can count what's left to open, world by world. When a route opens its
// satellite leaves orbit and flies to Crown, where it parks in a slow ring over the master key: the
// routes you've opened, gathered at the goal. (Markers only, for now: see IDEAS.md.)

/** Height of a world's satellite orbit above its surface, in units of its band ceiling. */
const ORBIT_ALT = 3.2;
/** Orbit speed along the path, units/s (so small worlds' satellites lap faster). */
const ORBIT_SPEED = 9;
/** Flight to Crown, units/s. */
const TRAVEL_SPEED = 140;
/** The parking ring over Crown's pole: its height above the surface and radius. */
const PARK_HEIGHT = 75;
const PARK_RADIUS = 34;
/** The ring's slow turn, rad/s. */
const PARK_SPIN = 0.08;
/** Edge brightness, as a share of the destination's colour. */
const BRIGHTNESS = 0.5;
/** Scale of the model (about 9 units across the panels at 1). */
const SIZE = 1.8;

interface Sat {
  link: Link;
  mesh: THREE.Group;
  state: 'orbit' | 'travel' | 'parked';
  /** Orbit: its plane's normal, a start direction in it, radius, and angle. */
  normal: THREE.Vector3;
  start: THREE.Vector3;
  r: number;
  angle: number;
  /** Travel: a curve from where it left orbit to its parking slot, and progress along it. */
  from: THREE.Vector3;
  via: THREE.Vector3;
  t: number;
  T: number;
  pos: THREE.Vector3;
}

const geo = () => {
  // A classic satellite: a drum body (its axis pointing away from the world), a dish underneath facing
  // the ground, and a boom out each side carrying three solar panels.
  const body = new THREE.CylinderGeometry(0.75, 0.75, 2, 8);
  const dish = new THREE.ConeGeometry(0.9, 0.5, 8, 1, true).rotateX(Math.PI).translate(0, -1.3, 0);
  const boom = new THREE.BoxGeometry(8.6, 0.1, 0.1);
  const panels = [-1, 1].flatMap((side) => [0, 1, 2].map((i) =>
    new THREE.BoxGeometry(1, 0.08, 1.4).translate(side * (1.5 + i * 1.12), 0, 0)));
  return mergeNonIndexed([body, dish, boom, ...panels]);
};

/** Join geometries (position only) into one, so the satellite is a single edge-traced shape. */
function mergeNonIndexed(gs: THREE.BufferGeometry[]) {
  const parts = gs.map((g) => (g.index ? g.toNonIndexed() : g).getAttribute('position').array as Float32Array);
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(all, 3));
  return out;
}

const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const q = new THREE.Quaternion();

export class Satellites {
  private list: Sat[] = [];
  private crown: Body | null = null;
  private time = 0;

  constructor(private scene: THREE.Scene) {}

  /** One satellite per locked route in a fresh world. */
  build(bodies: Body[]) {
    this.clear();
    this.crown = bodies.find((b) => b.ring) ?? null;
    for (const b of bodies) {
      b.links.forEach((link, i) => {
        if (link.open) return;
        // Dimmed, so the bloom doesn't haze them into glowing blobs.
        const c = link.to.color.clone().multiplyScalar(BRIGHTNESS);
        const mesh = wire(sharedGeo('satellite', geo), c, 0.2);
        mesh.scale.setScalar(SIZE);
        this.scene.add(mesh);
        // Each on its own tilted orbit, spread round the world so they don't bunch.
        const normal = new THREE.Vector3(Math.random() - 0.5, 1, Math.random() - 0.5).normalize()
          .applyAxisAngle(new THREE.Vector3(0, 1, 0), (i / b.links.length) * Math.PI * 2);
        const start = tangentToward(normal, new THREE.Vector3(1, 0, 0), new THREE.Vector3());
        this.list.push({
          link, mesh, state: 'orbit', normal, start,
          r: b.radius + b.altMax * ORBIT_ALT, angle: Math.random() * Math.PI * 2,
          from: new THREE.Vector3(), via: new THREE.Vector3(), t: 0, T: 1, pos: new THREE.Vector3(),
        });
      });
    }
  }

  /** Grow (1 = true size) so they still read from the system view, miles above. */
  magnify(k: number) {
    for (const s of this.list) s.mesh.scale.setScalar(SIZE * k);
  }

  clear() {
    for (const s of this.list) {
      this.scene.remove(s.mesh);
      disposeWire(s.mesh);
    }
    this.list = [];
  }

  update(dt: number) {
    this.time += dt;
    for (const s of this.list) {
      if (s.state === 'orbit') {
        const b = s.link.from;
        s.angle += (ORBIT_SPEED / s.r) * dt;
        v1.copy(s.start).applyAxisAngle(s.normal, s.angle);
        s.pos.copy(b.center).addScaledVector(v1, s.r);
        // Drum pointing away from the world, dish down at it, panels flat to the orbit.
        q.setFromUnitVectors(v2.set(0, 1, 0), v1);
        s.mesh.quaternion.copy(q);
        if (s.link.open) this.depart(s);
      } else if (s.state === 'travel') {
        s.t = Math.min(1, s.t + dt / s.T);
        const k = s.t * s.t * (3 - 2 * s.t); // ease in and out
        const slot = this.slot(s, v2);
        // Quadratic curve: out and away from the world it left, then in to its slot.
        s.pos.copy(s.from).multiplyScalar((1 - k) ** 2).addScaledVector(s.via, 2 * (1 - k) * k).addScaledVector(slot, k * k);
        s.mesh.rotation.y += dt * 2;
        if (s.t >= 1) s.state = 'parked';
      } else {
        this.slot(s, s.pos);
        s.mesh.rotation.y += dt * 0.5;
      }
      s.mesh.position.copy(s.pos);
    }
  }

  /** Leave orbit for Crown. */
  private depart(s: Sat) {
    if (!this.crown) return;
    s.state = 'travel';
    s.from.copy(s.pos);
    const slot = this.slot(s, v2);
    const d = s.from.distanceTo(slot);
    // Swing out along the way it was heading from its world, so it visibly breaks orbit first.
    s.via.copy(s.from).sub(s.link.from.center).normalize().multiplyScalar(d * 0.35).add(s.from).lerp(slot, 0.35);
    s.t = 0;
    s.T = Math.max(3, d / TRAVEL_SPEED);
  }

  /** A satellite's parking spot over Crown's pole: one slot per route, matching its beacon below. */
  private slot(s: Sat, out: THREE.Vector3) {
    const crown = this.crown!;
    const ring = crown.ring!;
    const i = Math.max(0, ring.beacons.findIndex((b) => b.link === s.link));
    const n = Math.max(1, ring.beacons.length);
    const e1 = tangentToward(ring.axis, v1.set(0, 1, 0), new THREE.Vector3());
    const e2 = new THREE.Vector3().crossVectors(ring.axis, e1);
    const a = (i / n) * Math.PI * 2 + this.time * PARK_SPIN;
    return out.copy(crown.center)
      .addScaledVector(ring.axis, crown.radius + PARK_HEIGHT)
      .addScaledVector(e1, Math.cos(a) * PARK_RADIUS)
      .addScaledVector(e2, Math.sin(a) * PARK_RADIUS);
  }
}
