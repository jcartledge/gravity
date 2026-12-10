import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { EnemyField } from './enemies';
import type { Particles } from './fx';
import { wire } from './meshes';
import { orient, tangentToward } from './sphere';

// Ground structures sit on a body's surface and rise into the altitude band, so they're
// terrain you fly around as much as targets.
//
//  turret  low, shootable if you dive to the floor of the band, or bomb it. Fires aimed bursts.
//  pylon   tall and indestructible. Obstacle; some reach above the band so you must go round.
//  key     warp key, shielded against shots. Bomb it to open the route it's coloured for.
//  depot   low dome. Destroy it for bombs.

export type StructKind = 'turret' | 'pylon' | 'key' | 'depot';

export interface Link {
  from: Body;
  to: Body;
  open: boolean;
  key: Structure | null;
  /** Flown at least once, in either direction. Untravelled open routes glow. */
  traveled?: boolean;
}

export interface Structure {
  id: number;
  kind: StructKind;
  u: THREE.Vector3;
  f: THREE.Vector3;
  radius: number; // footprint, as arc distance on the surface
  height: number;
  hp: number;
  alive: boolean;
  mesh: THREE.Group;
  mats: THREE.LineBasicMaterial[];
  base: THREE.Color;
  flash: number;
  cd: number;
  burst: number;
  head?: THREE.Object3D; // turret head (aims) / key crown (spins)
  link?: Link;
}

interface Spec {
  radius: number;
  height: number;
  hp: number;
  score: number;
  shielded: boolean; // player shots bounce off
  bombDamage: number;
}

export const SPECS: Record<StructKind, Spec> = {
  turret: { radius: 1.8, height: 2.3, hp: 3, score: 150, shielded: false, bombDamage: 3 },
  pylon: { radius: 1.4, height: 0, hp: Infinity, score: 0, shielded: true, bombDamage: 0 },
  key: { radius: 2.6, height: 7, hp: 2, score: 1000, shielded: true, bombDamage: 1 },
  depot: { radius: 2.0, height: 1.8, hp: 2, score: 100, shielded: false, bombDamage: 2 },
};

export const COLORS = {
  turret: 0xff5a3c,
  depot: 0xffe066,
};

export interface StructEvents {
  destroyed(s: Structure, at: THREE.Vector3): void;
}

const WHITE = new THREE.Color(0xffffff);
const v1 = new THREE.Vector3();
const q = new THREE.Quaternion();
const local = new THREE.Vector3();

let nextId = 1;

// ------------------------------------------------------------------ meshes

function mats(g: THREE.Group) {
  const out: THREE.LineBasicMaterial[] = [];
  g.traverse((o) => {
    if (o instanceof THREE.LineSegments) out.push(o.material as THREE.LineBasicMaterial);
  });
  return out;
}

function turretMesh() {
  const g = new THREE.Group();
  const base = new THREE.CylinderGeometry(1.1, 1.7, 1.2, 6).translate(0, 0.6, 0);
  g.add(wire(base, COLORS.turret, 0.1));
  const head = new THREE.Group();
  head.position.y = 1.5;
  head.add(wire(new THREE.OctahedronGeometry(0.75, 0), COLORS.turret, 0.15));
  const barrel = wire(new THREE.BoxGeometry(0.3, 0.3, 1.8).translate(0, 0, -0.9), COLORS.turret, 0.15);
  head.add(barrel);
  g.add(head);
  return { g, head };
}

function pylonMesh(h: number, color: THREE.Color) {
  return wire(new THREE.CylinderGeometry(0.45, 1.4, h, 4, 1).translate(0, h / 2, 0), color, 0.06);
}

function keyMesh(color: THREE.Color) {
  const g = new THREE.Group();
  g.add(wire(new THREE.CylinderGeometry(1.6, 2.6, 1.2, 8).translate(0, 0.6, 0), color, 0.08));
  g.add(wire(new THREE.OctahedronGeometry(1.4, 0).scale(1, 2.2, 1).translate(0, 4.2, 0), color, 0.18));
  const crown = new THREE.Group();
  crown.position.y = 4.2;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 6; i++) {
    const t = (i / 6) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(t) * 2.8, 0, Math.sin(t) * 2.8));
  }
  const ringGeo = new THREE.BufferGeometry().setFromPoints(pts);
  ringGeo.setIndex([0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 0]);
  crown.add(new THREE.LineSegments(ringGeo, new THREE.LineBasicMaterial({ color })));
  crown.rotation.x = 0.35;
  g.add(crown);
  // Beacon beam so you can find it from over the horizon.
  const beam = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 7, 0), new THREE.Vector3(0, 90, 0)]),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 }),
  );
  g.add(beam);
  return { g, crown };
}

function depotMesh() {
  return wire(new THREE.SphereGeometry(1.9, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2), COLORS.depot, 0.12);
}

// ------------------------------------------------------------------ placement

/** Small seeded PRNG so each body is laid out the same way every run. */
export function rng(seedText: string) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) {
    h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randUnit(r: () => number, out = new THREE.Vector3()) {
  const y = r() * 2 - 1;
  const t = r() * Math.PI * 2;
  const s = Math.sqrt(1 - y * y);
  return out.set(s * Math.cos(t), y, s * Math.sin(t));
}

/** Rotate unit `u` by arc distance `d` (on a sphere of radius R) in a random direction. */
function offset(u: THREE.Vector3, d: number, R: number, r: () => number) {
  const dir = tangentToward(u, randUnit(r), new THREE.Vector3());
  const axis = new THREE.Vector3().crossVectors(u, dir).normalize();
  return u.clone().applyAxisAngle(axis, d / R);
}

export function windowAxis(from: Body, to: Body, out = new THREE.Vector3()) {
  return out.copy(to.center).sub(from.center).normalize();
}

export interface Features {
  pylonClusters: number;
  turrets: number;
  depots: number;
}

/**
 * Lay out a body's structures. Launch windows (which are also where you arrive from each
 * neighbour) are kept clear so you never launch into, or arrive on top of, a pylon.
 */
export function populate(body: Body, neighbours: Body[], features: Features, keepClear: THREE.Vector3[] = []) {
  const r = rng(body.name);
  const R = body.radius;
  const out: Structure[] = [];
  const clearCos = Math.cos(THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg + 6));
  const zones = [...neighbours.map((n) => windowAxis(body, n)), ...keepClear];

  const fits = (u: THREE.Vector3, radius: number, inZonesOk = false) => {
    if (!inZonesOk && zones.some((z) => u.dot(z) > clearCos)) return false;
    for (const s of out) {
      const arc = Math.acos(THREE.MathUtils.clamp(u.dot(s.u), -1, 1)) * R;
      if (arc < radius + s.radius + 3) return false;
    }
    return true;
  };
  const tryPlace = (gen: () => THREE.Vector3, radius: number, inZonesOk = false) => {
    for (let i = 0; i < 300; i++) {
      const u = gen();
      if (fits(u, radius, inZonesOk)) return u;
    }
    return null;
  };

  const make = (kind: StructKind, u: THREE.Vector3, height = SPECS[kind].height, color?: THREE.Color): Structure => {
    const spec = SPECS[kind];
    let mesh: THREE.Group;
    let head: THREE.Object3D | undefined;
    let base: THREE.Color;
    if (kind === 'turret') ({ g: mesh, head } = turretMesh()), (base = new THREE.Color(COLORS.turret));
    else if (kind === 'key') ({ g: mesh, crown: head } = keyMesh(color!)), (base = color!.clone());
    else if (kind === 'depot') (mesh = depotMesh()), (base = new THREE.Color(COLORS.depot));
    else (mesh = pylonMesh(height, color!)), (base = color!.clone());
    const f = tangentToward(u, randUnit(r), new THREE.Vector3());
    mesh.position.copy(u).multiplyScalar(R);
    orient(mesh, u, f);
    body.group.add(mesh);
    const s: Structure = {
      id: nextId++, kind, u: u.clone(), f, radius: spec.radius, height, hp: spec.hp, alive: true,
      mesh, mats: mats(mesh), base, flash: 0, cd: 1 + r() * 2, burst: 0, head,
    };
    out.push(s);
    return s;
  };

  // Warp keys, one per outgoing link, away from their own window and guarded by turrets.
  const keyCos = Math.cos(THREE.MathUtils.degToRad(75));
  for (const link of body.links) {
    const axis = windowAxis(body, link.to);
    // Candidates near the window are rejected by mapping them into it (zones never fit).
    const placed = tryPlace(() => {
      const c = randUnit(r);
      return c.dot(axis) < keyCos ? c : axis.clone();
    }, 16);
    if (!placed) continue;
    const key = make('key', placed, SPECS.key.height, link.to.color);
    key.link = link;
    link.key = key;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + r();
      const dir = tangentToward(placed, randUnit(r), new THREE.Vector3()).applyAxisAngle(placed, a);
      const axis2 = new THREE.Vector3().crossVectors(placed, dir).normalize();
      const tu = placed.clone().applyAxisAngle(axis2, 11 / R);
      make('turret', tu);
    }
  }

  // Pylon clusters: tall columns, some above the band ceiling.
  const pylonColor = body.color.clone().multiplyScalar(0.8);
  for (let c = 0; c < features.pylonClusters; c++) {
    const centre = tryPlace(() => randUnit(r), 14);
    if (!centre) continue;
    const n = 5 + Math.floor(r() * 5);
    for (let i = 0; i < n; i++) {
      const u = tryPlace(() => offset(centre, r() * 26, R, r), SPECS.pylon.radius);
      if (!u) continue;
      make('pylon', u, body.altMax * (0.55 + r() * 0.65), pylonColor);
    }
  }

  for (let i = 0; i < features.turrets; i++) {
    const u = tryPlace(() => randUnit(r), SPECS.turret.radius + 6);
    if (u) make('turret', u);
  }
  for (let i = 0; i < features.depots; i++) {
    // Depots may sit in launch windows: handy to restock right before a burn.
    const u = tryPlace(() => randUnit(r), SPECS.depot.radius + 4, true);
    if (u) make('depot', u);
  }

  body.structures = out;
}

// ------------------------------------------------------------------ runtime

export class StructureSystem {
  constructor(private particles: Particles, private events: StructEvents) {}

  /** Animate, aim and fire turrets on the current body. */
  update(dt: number, body: Body, field: EnemyField, player: { u: THREE.Vector3; alt: number }) {
    const t = performance.now() * 0.001;
    for (const s of body.structures) {
      if (!s.alive) continue;
      s.flash -= dt;
      const col = s.flash > 0 ? WHITE : s.base;
      for (const m of s.mats) m.color.copy(col);

      if (s.kind === 'key') {
        s.head!.rotation.y = t * 1.2;
        continue;
      }
      if (s.kind !== 'turret') continue;

      const arc = Math.acos(THREE.MathUtils.clamp(s.u.dot(player.u), -1, 1)) * body.radius;
      if (arc > CFG.enemies.fireRange * 0.75) continue;
      // Aim the head in the structure's local frame.
      const aim = tangentToward(s.u, player.u, v1);
      local.copy(aim).applyQuaternion(q.copy(s.mesh.quaternion).invert());
      s.head!.rotation.y = Math.atan2(-local.x, -local.z);

      if (!field.canFire) continue;
      s.cd -= dt;
      if (s.cd > 0) continue;
      if (s.burst <= 0) s.burst = 3;
      field.fireFrom(-s.id, s.u, aim, 1.5, { speed: 24 });
      s.burst -= 1;
      s.cd = s.burst > 0 ? 0.14 : 2.4 + Math.random() * 1.2;
    }
  }

  /** Is world point `p` inside a structure's volume (plus margin)? */
  inside(body: Body, p: THREE.Vector3, margin = 0): Structure | null {
    v1.copy(p).sub(body.center);
    const r = v1.length();
    const alt = r - body.radius;
    v1.divideScalar(r);
    for (const s of body.structures) {
      if (!s.alive || alt > s.height + margin) continue;
      const lim = (s.radius + margin) / body.radius;
      if (v1.dot(s.u) > Math.cos(lim)) return s;
    }
    return null;
  }

  /** Player shot. Returns true if the shot was stopped by a structure. */
  bulletHit(body: Body, p: THREE.Vector3, damage = 1) {
    const s = this.inside(body, p, 0.3);
    if (!s) return false;
    if (SPECS[s.kind].shielded) {
      this.particles.burst(p, WHITE, 3, 5, 0.25);
      return true;
    }
    this.damage(body, s, damage, p);
    return true;
  }

  /** Shot splash: chips unshielded structures (bombs are still the only way through shields). */
  splash(body: Body, p: THREE.Vector3, radius: number) {
    v1.copy(p).sub(body.center);
    const alt = v1.length() - body.radius;
    v1.normalize();
    for (const s of body.structures) {
      if (!s.alive || SPECS[s.kind].shielded || alt > s.height + radius) continue;
      const arc = Math.acos(THREE.MathUtils.clamp(v1.dot(s.u), -1, 1)) * body.radius;
      if (arc < radius + s.radius) this.damage(body, s, 1, p);
    }
  }

  /** Bomb blast at world point p. Damages structures whose footprint is within `radius` (horizontal). */
  blast(body: Body, p: THREE.Vector3, radius: number) {
    v1.copy(p).sub(body.center);
    const alt = v1.length() - body.radius;
    v1.normalize();
    for (const s of body.structures) {
      if (!s.alive || !SPECS[s.kind].bombDamage) continue;
      if (alt > s.height + radius) continue;
      const arc = Math.acos(THREE.MathUtils.clamp(v1.dot(s.u), -1, 1)) * body.radius;
      if (arc < radius + s.radius) this.damage(body, s, SPECS[s.kind].bombDamage, p);
    }
  }

  private damage(body: Body, s: Structure, n: number, at: THREE.Vector3) {
    s.hp -= n;
    s.flash = 0.08;
    if (s.hp > 0) {
      this.particles.burst(at, s.base, 6, 6, 0.3);
      return;
    }
    s.alive = false;
    body.group.remove(s.mesh);
    const centre = body.worldPos(s.u, s.height * 0.5, new THREE.Vector3());
    this.particles.burst(centre, s.base, s.kind === 'key' ? 160 : 50, s.kind === 'key' ? 24 : 14, s.kind === 'key' ? 1.4 : 0.9);
    this.events.destroyed(s, centre);
  }
}
