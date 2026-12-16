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
//  key     warp key at the centre of its launch window, under a shield held up by a ring of guard
//          turrets. Destroy the guards to drop the shield, then bomb the key to open the route.
//  depot   low dome. Destroy it for bombs.
//  flak    squat emplacement round key forts. Lobs orbs that burst into rings near you.
//  hatch   sealed lid over a hole through the shell, tucked beside a pylon cluster. Shots bounce
//          off; bomb it open, then fly low over the hole to drop through into the hollow inside.
//  cache   crystal in a hollow. Shoot it open for a weapon of any kind.
//  beacon  one of the ring round Crown's master key, one per route in the system. Can't be hurt;
//          it lights in its route's colour when that route opens.
//  master  Crown's master key, on the pole. Sealed under a dome until every beacon is lit; then a
//          ring of guards holds the dome up. Kill them, bomb the key; the dome and a smaller ring come
//          back after each bomb, until the third opens the final gate.
//  anchor  inside Kettle: a mast on the chamber wall, tethered to the core. Shoot or bomb it; the core's
//          shield holds while any stands.
//  vent    a weak point on the core itself, once it's grown. Take them all and the core goes.

export type StructKind = 'turret' | 'pylon' | 'key' | 'depot' | 'flak' | 'hatch' | 'cache' | 'beacon' | 'master' | 'anchor' | 'vent';

export interface Link {
  from: Body;
  to: Body;
  open: boolean;
  key: Structure | null;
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
  /** Key: the turrets holding its shield up, and the shield dome. */
  guards?: Structure[];
  shield?: THREE.Object3D;
  /** Shield hit response, 0..1: flares and swells the dome, decays fast. */
  shieldHit?: number;
  /** Guard turret: the key it protects, and its tether line (a child of the key's mesh). */
  guardOf?: Structure;
  tether?: THREE.Object3D;
  /** Beacon: lit (its route is open). */
  live?: boolean;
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
  flak: { radius: 2.0, height: 2.6, hp: 5, score: 250, shielded: false, bombDamage: 5 },
  hatch: { radius: 3.2, height: 0.9, hp: 1, score: 500, shielded: true, bombDamage: 1 },
  cache: { radius: 1.8, height: 3.6, hp: 5, score: 300, shielded: false, bombDamage: 5 },
  beacon: { radius: 1.4, height: 6, hp: Infinity, score: 0, shielded: true, bombDamage: 0 },
  master: { radius: 4.2, height: 12, hp: 3, score: 5000, shielded: true, bombDamage: 1 },
  anchor: { radius: 2.6, height: 6.5, hp: 14, score: 2000, shielded: false, bombDamage: 7 },
  vent: { radius: 3, height: 1.6, hp: 12, score: 2500, shielded: false, bombDamage: 6 },
};

export const COLORS = {
  turret: 0xff5a3c,
  depot: 0xffe066,
  flak: 0xff9a30,
  cache: 0xffffff,
};

/** Radius of the opening a hatch covers. */
export const HOLE_R = 3.4;

export interface StructEvents {
  destroyed(s: Structure, at: THREE.Vector3): void;
  /** A key's last guard fell: its shield is down and it can be bombed. */
  shieldDown(key: Structure): void;
  /** A hit that didn't destroy `s` (the master key counts its bombs). */
  damaged?(s: Structure): void;
  /** Something struck a key's shield at `at` (on the dome), outward normal `n`. `k` 0..1: shot small, bomb 1. */
  shieldHit(key: Structure, at: THREE.Vector3, n: THREE.Vector3, k: number): void;
}

const SHIELD_R = SPECS.key.height * 0.95;
const SHIELD_Y = SPECS.key.height * 0.45;

/** A key is protected while any of its guards still stands. */
export function keyShielded(s: Structure) {
  return !!s.guards?.some((g) => g.alive);
}

/** Bombs splash off: a key under guard, or the master key with its dome still up. */
export function sealed(s: Structure) {
  return (s.kind === 'key' || s.kind === 'master') && !!s.shield;
}

const MASTER_SCALE = 1.7;
const domeR = (s: Structure) => (s.kind === 'master' ? SHIELD_R * MASTER_SCALE : SHIELD_R);
const domeY = (s: Structure) => (s.kind === 'master' ? SHIELD_Y * MASTER_SCALE : SHIELD_Y);

const WHITE = new THREE.Color(0xffffff);
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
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

function flakMesh() {
  const g = new THREE.Group();
  g.add(wire(new THREE.BoxGeometry(3, 1.2, 3).translate(0, 0.6, 0), COLORS.flak, 0.1));
  const head = new THREE.Group();
  head.position.y = 1.4;
  // twin stubby barrels angled up: it lobs rather than aims flat
  for (const x of [-0.5, 0.5]) {
    head.add(wire(new THREE.CylinderGeometry(0.28, 0.38, 1.8, 5).translate(0, 0.9, 0).rotateX(-0.6).translate(x, 0, 0), COLORS.flak, 0.15));
  }
  g.add(head);
  return { g, head };
}

/** Octagonal lid with a lattice of bars, sitting nearly flush with the ground. */
function hatchMesh(color: THREE.Color) {
  const g = new THREE.Group();
  g.add(wire(new THREE.CylinderGeometry(HOLE_R * 0.95, HOLE_R, 0.5, 8).translate(0, 0.25, 0), color, 0.12));
  const bars: THREE.Vector3[] = [];
  for (const k of [-0.5, 0, 0.5]) {
    const w = HOLE_R * Math.sqrt(1 - k * k) * 0.9;
    bars.push(new THREE.Vector3(-w, 0.55, k * HOLE_R), new THREE.Vector3(w, 0.55, k * HOLE_R));
    bars.push(new THREE.Vector3(k * HOLE_R, 0.55, -w), new THREE.Vector3(k * HOLE_R, 0.55, w));
  }
  g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(bars), new THREE.LineBasicMaterial({ color })));
  return g;
}

/** A crystal on a low plinth; the crystal turns. */
function cacheMesh(color: THREE.Color) {
  const g = new THREE.Group();
  g.add(wire(new THREE.CylinderGeometry(1.3, 1.8, 0.6, 6).translate(0, 0.3, 0), color, 0.08));
  const head = new THREE.Group();
  head.position.y = 2.2;
  head.add(wire(new THREE.OctahedronGeometry(1.1, 0).scale(1, 1.5, 1), COLORS.cache, 0.25));
  g.add(head);
  return { g, head };
}

/**
 * Socket: a low collar in the colour of the world the route leaves from, and a tall crystal in the
 * colour of where it goes, under a small dome. The collar is a LineLoop so the flash/lighting pass
 * (which recolours LineSegments) leaves it alone.
 */
function beaconMesh(color: THREE.Color) {
  const g = new THREE.Group();
  g.add(wire(new THREE.CylinderGeometry(0.9, 1.4, 0.6, 6).translate(0, 0.3, 0), color, 0.08));
  g.add(wire(new THREE.CylinderGeometry(0.25, 0.4, 5, 4).translate(0, 3, 0), color, 0.12));
  const head = new THREE.Group();
  head.position.y = 6;
  head.add(wire(new THREE.OctahedronGeometry(0.9, 0).scale(1, 1.6, 1), color, 0.25));
  g.add(head);
  return { g, head };
}

/** One of the beacons round Crown's master key at `u`, for `link` (a route anywhere in the system), tethered to the key. */
export function addBeacon(body: Body, u: THREE.Vector3, link: Link, master: Structure): Structure {
  const spec = SPECS.beacon;
  const { g, head } = beaconMesh(link.to.color);
  const f = tangentToward(u, master.u, new THREE.Vector3());
  g.position.copy(u).multiplyScalar(body.orbit(0));
  orient(g, body.upAt(u, new THREE.Vector3()), f);
  body.group.add(g);
  const tether = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([u.clone().multiplyScalar(body.orbit(6)), master.u.clone().multiplyScalar(body.orbit(7))]),
    new THREE.LineBasicMaterial({ color: link.to.color, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  body.group.add(tether);
  const s: Structure = {
    id: nextId++, kind: 'beacon', u: u.clone(), f, radius: spec.radius, height: spec.height, hp: spec.hp, alive: true,
    mesh: g, mats: mats(g), base: link.to.color.clone(), flash: 0, cd: 0, burst: 0, head, link, tether,
  };
  body.structures.push(s);
  return s;
}

/** Crown's master key at `u`: a big white key, sealed under a dome. */
export function addMaster(body: Body, u: THREE.Vector3): Structure {
  const spec = SPECS.master;
  const color = new THREE.Color(0xfff0c8);
  const { g, crown } = keyMesh(color);
  g.scale.setScalar(MASTER_SCALE);
  const shield = new THREE.Mesh(
    new THREE.IcosahedronGeometry(SHIELD_R, 2),
    new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  shield.position.y = SHIELD_Y;
  g.add(shield);
  const f = tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
  g.position.copy(u).multiplyScalar(body.orbit(0));
  orient(g, body.upAt(u, new THREE.Vector3()), f);
  body.group.add(g);
  const s: Structure = {
    id: nextId++, kind: 'master', u: u.clone(), f, radius: spec.radius, height: spec.height, hp: spec.hp, alive: true,
    mesh: g, mats: mats(g), base: color.clone(), flash: 0, cd: 0, burst: 0, head: crown, shield,
  };
  body.structures.push(s);
  return s;
}

/** A tripod mast with a ring and a spinning crystal at the top, where the tether to the core leaves. */
function anchorMesh(color: THREE.Color) {
  const g = new THREE.Group();
  g.add(wire(new THREE.CylinderGeometry(1.6, 2.6, 0.8, 6).translate(0, 0.4, 0), color, 0.08));
  g.add(wire(new THREE.ConeGeometry(1.5, 5.2, 3, 1, true).translate(0, 3.2, 0), color, 0.05));
  const head = new THREE.Group();
  head.position.y = 6.2;
  head.add(wire(new THREE.OctahedronGeometry(1.1, 0).scale(1, 1.7, 1), 0xffffff, 0.3));
  const ring = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 12 }, (_, i) => new THREE.Vector3(Math.cos((i / 12) * Math.PI * 2) * 2.2, 0, Math.sin((i / 12) * Math.PI * 2) * 2.2))),
    new THREE.LineBasicMaterial({ color }),
  );
  head.add(ring);
  g.add(head);
  return { g, head };
}

/** A crater on the core: a broken collar round a glowing throat. */
function ventMesh(color: THREE.Color) {
  const g = new THREE.Group();
  g.add(wire(new THREE.CylinderGeometry(2.2, 3, 1.4, 8, 1, true).translate(0, 0.7, 0), color, 0.1));
  const head = new THREE.Group();
  head.position.y = 0.6;
  head.add(wire(new THREE.OctahedronGeometry(1.2, 0).scale(1, 0.6, 1), 0xffffff, 0.35));
  g.add(head);
  return { g, head };
}

/**
 * An anchor at `u` on Kettle's chamber wall, its tether running up to the core at the centre (drawn in
 * the body's frame, so it's a straight line from the mast's head to the middle).
 */
export function addAnchor(body: Body, u: THREE.Vector3, color: THREE.Color): Structure {
  const spec = SPECS.anchor;
  const { g, head } = anchorMesh(color);
  const f = tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
  g.position.copy(u).multiplyScalar(body.orbit(0));
  orient(g, body.upAt(u, new THREE.Vector3()), f);
  body.group.add(g);
  const tether = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([u.clone().multiplyScalar(body.orbit(spec.height)), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  body.group.add(tether);
  const s: Structure = {
    id: nextId++, kind: 'anchor', u: u.clone(), f, radius: spec.radius, height: spec.height, hp: spec.hp, alive: true,
    mesh: g, mats: mats(g), base: color.clone(), flash: 0, cd: 0, burst: 0, head, tether,
  };
  body.structures.push(s);
  return s;
}

export function addVent(body: Body, u: THREE.Vector3, color: THREE.Color): Structure {
  const spec = SPECS.vent;
  const { g, head } = ventMesh(color);
  const f = tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
  g.position.copy(u).multiplyScalar(body.orbit(0));
  orient(g, body.upAt(u, new THREE.Vector3()), f);
  body.group.add(g);
  const s: Structure = {
    id: nextId++, kind: 'vent', u: u.clone(), f, radius: spec.radius, height: spec.height, hp: spec.hp, alive: true,
    mesh: g, mats: mats(g), base: color.clone(), flash: 0, cd: 0, burst: 0, head,
  };
  body.structures.push(s);
  return s;
}

/**
 * A small fort round an anchor or vent: turrets close in, flak further out. It first clears whatever
 * `populate` had put too close first, so nothing stands on top of anything else.
 */
export function addFort(body: Body, at: THREE.Vector3, turrets: number, flak: number, seed: number) {
  const clear = 14;
  body.structures = body.structures.filter((s) => {
    if (s.kind === 'anchor' || s.kind === 'vent') return true;
    if (Math.acos(THREE.MathUtils.clamp(s.u.dot(at), -1, 1)) * body.radius > clear + 6) return true;
    body.group.remove(s.mesh);
    return false;
  });
  const e1 = tangentToward(at, new THREE.Vector3(Math.sin(seed), Math.cos(seed), 0.3), new THREE.Vector3());
  const ring = (arc: number, angle: number) => {
    const dir = e1.clone().applyAxisAngle(at, angle);
    return at.clone().applyAxisAngle(new THREE.Vector3().crossVectors(at, dir).normalize(), arc / body.radius);
  };
  const TAU = Math.PI * 2;
  const add = (kind: StructKind, u: THREE.Vector3, cd: number) =>
    body.structures.push(build(body, kind, u, tangentToward(u, at, new THREE.Vector3()), undefined, undefined, cd));
  for (let i = 0; i < turrets; i++) add('turret', ring(10, (i / turrets) * TAU), 1 + i * 0.5);
  for (let i = 0; i < flak; i++) add('flak', ring(17, ((i + 0.5) / flak) * TAU), 2 + i * 0.7);
}

function depotMesh() {
  return wire(new THREE.SphereGeometry(1.9, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2), COLORS.depot, 0.12);
}

/** Make a structure of `kind` standing at `u` on `body` (not yet listed on the body). */
function build(body: Body, kind: StructKind, u: THREE.Vector3, f: THREE.Vector3, height = SPECS[kind].height, color?: THREE.Color, cd = 1): Structure {
  const spec = SPECS[kind];
  let mesh: THREE.Group;
  let head: THREE.Object3D | undefined;
  let base: THREE.Color;
  if (kind === 'turret') ({ g: mesh, head } = turretMesh()), (base = new THREE.Color(COLORS.turret));
  else if (kind === 'key') ({ g: mesh, crown: head } = keyMesh(color!)), (base = color!.clone());
  else if (kind === 'depot') (mesh = depotMesh()), (base = new THREE.Color(COLORS.depot));
  else if (kind === 'flak') ({ g: mesh, head } = flakMesh()), (base = new THREE.Color(COLORS.flak));
  else if (kind === 'hatch') (mesh = hatchMesh(color!)), (base = color!.clone());
  else if (kind === 'cache') ({ g: mesh, head } = cacheMesh(color!)), (base = color!.clone());
  else (mesh = pylonMesh(height, color!)), (base = color!.clone());
  mesh.position.copy(u).multiplyScalar(body.orbit(0));
  orient(mesh, body.upAt(u, new THREE.Vector3()), f);
  body.group.add(mesh);
  return {
    id: nextId++, kind, u: u.clone(), f, radius: spec.radius, height, hp: spec.hp, alive: true,
    mesh, mats: mats(mesh), base, flash: 0, cd, burst: 0, head,
  };
}

/**
 * The master key's fort: a tight ring of turrets round the key, a broken palisade inside the beacon
 * ring to weave through on the run in, and flak out past the beacons lobbing over the approach.
 * They don't hold the dome up (the beacons, then the guard rings, do); they just make the run in hard.
 */
export function addMasterFort(body: Body, master: Structure, beaconArc: number) {
  const axis = master.u;
  const e1 = tangentToward(axis, new THREE.Vector3(1, 0, 0), new THREE.Vector3());
  const at = (arc: number, angle: number) => {
    const dir = e1.clone().applyAxisAngle(axis, angle);
    return axis.clone().applyAxisAngle(new THREE.Vector3().crossVectors(axis, dir).normalize(), arc / body.radius);
  };
  const add = (kind: StructKind, u: THREE.Vector3, height?: number, color?: THREE.Color, cd = 1) =>
    body.structures.push(build(body, kind, u, tangentToward(u, axis, new THREE.Vector3()), height, color, cd));
  const TAU = Math.PI * 2;
  for (let i = 0; i < 6; i++) add('turret', at(13, (i / 6) * TAU), undefined, undefined, 1 + i * 0.4);
  const wall = body.color.clone().multiplyScalar(0.7);
  const posts = 18;
  for (let i = 0; i < posts; i++) {
    if (i % 6 === 2 || i % 6 === 3) continue; // three gaps
    add('pylon', at(21, ((i + 0.5) / posts) * TAU), body.altMax * 0.45, wall);
  }
  for (let i = 0; i < 5; i++) add('flak', at(beaconArc + 12, ((i + 0.5) / 5) * TAU), undefined, undefined, 2 + i * 0.6);
  for (let i = 0; i < 5; i++) add('turret', at(beaconArc + 20, (i / 5) * TAU), undefined, undefined, 1.5 + i * 0.5);
}

/**
 * Crown armed: the master key's dome is held up by a fresh ring of guard turrets, tethered to it like
 * any key's, and drops when the last falls. Raised again (fewer each time) after every bomb that lands.
 * Returns the new guards.
 */
export function guardMaster(body: Body, master: Structure, count: number, arc = 17): Structure[] {
  if (!master.shield) {
    const shield = new THREE.Mesh(
      new THREE.IcosahedronGeometry(SHIELD_R, 2),
      new THREE.MeshBasicMaterial({ color: master.base, wireframe: true, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    shield.position.y = SHIELD_Y;
    master.mesh.add(shield);
    master.shield = shield;
  }
  for (const g of master.guards ?? []) if (g.tether) master.mesh.remove(g.tether);
  const axis = master.u;
  const e1 = tangentToward(axis, new THREE.Vector3(0, 0, 1), new THREE.Vector3());
  const phase = Math.random() * Math.PI * 2;
  const inv = master.mesh.quaternion.clone().invert();
  const scale = master.mesh.scale.x;
  master.guards = [];
  for (let i = 0; i < count; i++) {
    const dir = e1.clone().applyAxisAngle(axis, phase + (i / count) * Math.PI * 2);
    const u = axis.clone().applyAxisAngle(new THREE.Vector3().crossVectors(axis, dir).normalize(), arc / body.radius);
    const g = build(body, 'turret', u, tangentToward(u, randomTangent(u), new THREE.Vector3()), undefined, undefined, 1 + i * 0.3);
    g.guardOf = master;
    body.structures.push(g);
    master.guards.push(g);
    const to = u.clone().multiplyScalar(body.orbit(1.6)).sub(master.mesh.position).applyQuaternion(inv).divideScalar(scale);
    const tether = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 4.2, 0), to]),
      new THREE.LineBasicMaterial({ color: master.base, transparent: true, opacity: 0.5 }),
    );
    master.mesh.add(tether);
    g.tether = tether;
  }
  return master.guards;
}

function randomTangent(u: THREE.Vector3) {
  return tangentToward(u, new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5), new THREE.Vector3());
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
  /** Crystal caches (unused now: hollows have wardens). */
  caches?: number;
  /** Warden posts (hollows): flying crystals that each carry a powerup. */
  wardens?: number;
  /** Bomb drops (hollows), restocked each time you come in. */
  bombSpots?: number;
  /** A sealed hatch down into the hollow, beside the first pylon cluster. */
  hatch?: boolean;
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
    const s = build(body, kind, u, tangentToward(u, randUnit(r), new THREE.Vector3()), height, color, 1 + r() * 2);
    out.push(s);
    return s;
  };

  // Warp keys sit at the centre of their own launch window: the warp gate opens right where the
  // key stood. Each is shielded by a ring of guard turrets (more on deeper worlds), tethered to it.
  const guardCount = Math.min(6, 3 + body.tier);
  for (const link of body.links) {
    const axis = windowAxis(body, link.to);
    const key = make('key', axis, SPECS.key.height, link.to.color);
    key.link = link;
    link.key = key;
    key.guards = [];
    const shield = new THREE.Mesh(
      new THREE.IcosahedronGeometry(SHIELD_R, 1),
      new THREE.MeshBasicMaterial({ color: link.to.color, wireframe: true, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    shield.position.y = SHIELD_Y;
    key.mesh.add(shield);
    key.shield = shield;
    const e1 = tangentToward(axis, randUnit(r), new THREE.Vector3());
    const phase = r() * Math.PI * 2;
    for (let i = 0; i < guardCount; i++) {
      const dir = e1.clone().applyAxisAngle(axis, phase + (i / guardCount) * Math.PI * 2);
      const tu = axis.clone().applyAxisAngle(new THREE.Vector3().crossVectors(axis, dir).normalize(), 15 / R);
      const g = make('turret', tu);
      g.guardOf = key;
      key.guards.push(g);
      // Tether from the key's crown to the guard, in the key's local frame.
      // (body-local, then into the key mesh's frame; matrices aren't built yet at layout time)
      const to = tu.clone().multiplyScalar(body.orbit(1.6)).sub(key.mesh.position).applyQuaternion(key.mesh.quaternion.clone().invert());
      const tether = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 4.2, 0), to]),
        new THREE.LineBasicMaterial({ color: link.to.color, transparent: true, opacity: 0.5 }),
      );
      key.mesh.add(tether);
      g.tether = tether;
    }
  }

  // Outer defences round each key fort: a broken palisade of short pylons you can slalom through
  // or hop over, a second ring of turrets, and flak that lobs bursting orbs. More on deeper worlds.
  const wallColor = body.color.clone().multiplyScalar(0.7);
  for (const link of body.links) {
    const key = link.key;
    if (!key) continue;
    const axis = key.u;
    const e1 = tangentToward(axis, randUnit(r), new THREE.Vector3());
    const ring = (arc: number, angle: number) => {
      const dir = e1.clone().applyAxisAngle(axis, angle);
      return axis.clone().applyAxisAngle(new THREE.Vector3().crossVectors(axis, dir).normalize(), arc / R);
    };
    // Palisade at 24: 14 posts with three gaps.
    const posts = 14;
    const gaps = new Set<number>();
    while (gaps.size < 3) gaps.add(Math.floor(r() * posts));
    for (let i = 0; i < posts; i++) {
      if (gaps.has(i)) continue;
      make('pylon', ring(24, (i / posts) * Math.PI * 2), body.altMax * (0.35 + r() * 0.2), wallColor);
    }
    // Outer turrets at 32, flak at 28 between them.
    // A world with more than two keys shares out its outer defences between them, so a crossroads
    // world (Mire) isn't a step harder than the deeper worlds beyond it.
    const share = Math.min(1, 2 / body.links.length);
    const outer = Math.max(1, Math.round((2 + body.tier) * share));
    const ph = r() * Math.PI * 2;
    for (let i = 0; i < outer; i++) make('turret', ring(32, ph + (i / outer) * Math.PI * 2));
    const flak = Math.max(1, Math.round((1 + body.tier) * share));
    for (let i = 0; i < flak; i++) make('flak', ring(28, ph + ((i + 0.5) / flak) * Math.PI * 2));
  }

  // Pylon clusters: tall columns, some above the band ceiling.
  const pylonColor = body.color.clone().multiplyScalar(0.8);
  for (let c = 0; c < features.pylonClusters; c++) {
    const centre = tryPlace(() => randUnit(r), 14);
    if (!centre) continue;
    // The hatch hides in the lee of the first cluster: just outside it, so there's room to dive in.
    if (c === 0 && features.hatch) {
      const u = tryPlace(() => offset(centre, 34 + r() * 6, R, r), HOLE_R + 6);
      if (u) make('hatch', u, SPECS.hatch.height, body.color.clone().multiplyScalar(0.75));
    }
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

  for (let i = 0; i < (features.caches ?? 0); i++) {
    const u = tryPlace(() => randUnit(r), SPECS.cache.radius + 8);
    if (u) make('cache', u, SPECS.cache.height, body.color);
  }

  // Wardens hold posts spread over the hollow like the old caches; bomb drops sit in clear ground.
  const spaced = (list: THREE.Vector3[], n: number, gap: number) => {
    for (let tries = 0; list.length < n && tries < n * 20; tries++) {
      const u = tryPlace(() => randUnit(r), 8);
      if (u && !list.some((o) => o.angleTo(u) * R < gap)) list.push(u);
    }
    return list;
  };
  body.wardens = spaced([], features.wardens ?? 0, 30).map((u) => ({ u, mod: null, alive: true, id: 0 }));
  body.bombSpots = spaced([], features.bombSpots ?? 0, 40);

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

      if (s.kind === 'beacon') {
        // Dark until its route opens; lit, it turns and its tether to the master key glows.
        const lit = !!s.live;
        s.base.copy(s.link!.to.color).multiplyScalar(lit ? 0.85 + 0.15 * Math.sin(t * 3 + s.id) : 0.15);
        s.head!.rotation.y = lit ? t * 1.5 + s.id : 0;
        ((s.tether as THREE.Line).material as THREE.LineBasicMaterial).opacity = lit ? 0.55 : 0.06;
        continue;
      }
      if (s.kind === 'key' || s.kind === 'master') {
        s.head!.rotation.y = t * (s.kind === 'master' && !s.shield ? 3 : 1.2);
        if (s.shield) {
          // Idle shimmer, plus a flare and swell when it takes a hit: whiter, brighter, a touch bigger.
          const h = (s.shieldHit = Math.max(0, (s.shieldHit ?? 0) - dt * 4));
          const mat = (s.shield as THREE.Mesh).material as THREE.MeshBasicMaterial;
          s.shield.rotation.y = -t * 0.4;
          mat.opacity = 0.25 + 0.12 * Math.sin(t * 3);
          mat.opacity += 0.6 * h;
          mat.color.copy(s.base).lerp(WHITE, 0.7 * h);
          s.shield.scale.setScalar(1 + 0.05 * h);
        }
        continue;
      }
      if (s.kind === 'cache') {
        s.head!.rotation.y = t * 1.5 + s.id;
        continue;
      }
      if (s.kind === 'anchor' || s.kind === 'vent') {
        s.head!.rotation.y = t * (s.kind === 'anchor' ? 2 : 3) + s.id;
        if (s.kind === 'vent') s.head!.scale.setScalar(1 + 0.25 * Math.sin(t * 6 + s.id));
        continue;
      }
      if (s.kind === 'hatch') {
        // Something stirs underneath: a thin wisp of vapour leaks out through the bars.
        if (Math.random() < dt * 5) {
          body.worldPos(s.u, 0.6, v2);
          body.upAt(s.u, v3).multiplyScalar(2 + Math.random() * 2);
          this.particles.emit(v2, v3, s.base, 1.4, 0.5);
        }
        continue;
      }
      if (s.kind === 'flak') {
        const arc = Math.acos(THREE.MathUtils.clamp(s.u.dot(player.u), -1, 1)) * body.radius;
        if (arc > 75) continue;
        const aim = tangentToward(s.u, player.u, v1);
        local.copy(aim).applyQuaternion(q.copy(s.mesh.quaternion).invert());
        s.head!.rotation.y = Math.atan2(-local.x, -local.z);
        if (!field.canFire) continue;
        s.cd -= dt;
        if (s.cd > 0) continue;
        if (!field.mayFire(-s.id)) { s.cd = 0.3 + Math.random() * 0.4; continue; }
        s.cd = 3 + Math.random() * 1.5;
        // Lob an orb that slows and bursts roughly where you are now.
        const fuse = THREE.MathUtils.clamp(arc / 26, 0.6, 2.2);
        field.fireFrom(-s.id, s.u, aim, 2, { speed: arc / fuse + 6, accel: -6, fuse, prox: 5, burst: { n: 9, speed: 15 } });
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
      // A new burst needs a firing slot; without one, look again shortly.
      if (s.burst <= 0) {
        if (!field.mayFire(-s.id)) { s.cd = 0.3 + Math.random() * 0.4; continue; }
        s.burst = 3;
      }
      field.fireFrom(-s.id, s.u, aim, 1.5, { speed: 24 });
      s.burst -= 1;
      s.cd = s.burst > 0 ? 0.14 : 2.4 + Math.random() * 1.2;
    }
  }

  /** Is world point `p` inside a structure's volume (plus margin)? */
  inside(body: Body, p: THREE.Vector3, margin = 0): Structure | null {
    const alt = body.locate(p, v1);
    for (const s of body.structures) {
      if (!s.alive || alt > s.height + margin) continue;
      const lim = (s.radius + margin) / body.radius;
      if (v1.dot(s.u) > Math.cos(lim)) return s;
    }
    return null;
  }

  /** Player shot. Returns true if the shot was stopped by a structure. */
  bulletHit(body: Body, p: THREE.Vector3, damage = 1) {
    // Shield domes stop shots at their surface (they're far wider than the key's own footprint).
    for (const k of body.structures) {
      if ((k.kind !== 'key' && k.kind !== 'master') || !k.alive || !k.shield) continue;
      const c = body.worldPos(k.u, domeY(k), v2);
      const R = domeR(k);
      if (p.distanceToSquared(c) > R * R) continue;
      const n = v3.copy(p).sub(c).normalize();
      this.hitShield(k, c.addScaledVector(n, R), n, 0.45);
      return true;
    }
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
    const alt = body.locate(p, v1);
    for (const s of body.structures) {
      if (!s.alive || SPECS[s.kind].shielded || alt > s.height + radius) continue;
      const arc = Math.acos(THREE.MathUtils.clamp(v1.dot(s.u), -1, 1)) * body.radius;
      if (arc < radius + s.radius) this.damage(body, s, 1, p);
    }
  }

  /** Bomb blast at world point p. Damages structures whose footprint is within `radius` (horizontal). */
  blast(body: Body, p: THREE.Vector3, radius: number) {
    const alt = body.locate(p, v1);
    for (const s of body.structures) {
      if (!s.alive || !SPECS[s.kind].bombDamage) continue;
      if (alt > s.height + radius) continue;
      const arc = Math.acos(THREE.MathUtils.clamp(v1.dot(s.u), -1, 1)) * body.radius;
      if (arc >= radius + s.radius) continue;
      if (sealed(s)) {
        // Shield holds: the blast splashes off the dome.
        s.flash = 0.12;
        const c = body.worldPos(s.u, domeY(s), v2);
        const n = v3.copy(p).sub(c);
        if (n.lengthSq() < 1e-6) body.upAt(s.u, n);
        n.normalize();
        this.hitShield(s, c.addScaledVector(n, domeR(s)), n, 1);
        this.particles.burst(body.worldPos(s.u, s.height * 0.6, new THREE.Vector3()), s.base, 30, 12, 0.5);
        continue;
      }
      this.damage(body, s, SPECS[s.kind].bombDamage, p);
    }
  }

  /** Destroy outright (test jumps). */
  kill(body: Body, s: Structure) {
    if (s.alive) this.damage(body, s, s.hp, body.worldPos(s.u, s.height * 0.5, new THREE.Vector3()));
  }

  private hitShield(key: Structure, at: THREE.Vector3, n: THREE.Vector3, k: number) {
    key.shieldHit = Math.min(1, Math.max(key.shieldHit ?? 0, k));
    this.particles.burst(at, key.base, 4 + Math.round(10 * k), 6 + 6 * k, 0.3);
    this.events.shieldHit(key, at, n, k);
  }

  private damage(body: Body, s: Structure, n: number, at: THREE.Vector3) {
    s.hp -= n;
    s.flash = 0.08;
    if (s.hp > 0) {
      this.particles.burst(at, s.base, 6, 6, 0.3);
      this.events.damaged?.(s);
      return;
    }
    s.alive = false;
    body.group.remove(s.mesh);
    const key = s.guardOf;
    if (key && key.alive) {
      if (s.tether) key.mesh.remove(s.tether);
      if (!keyShielded(key) && key.shield) {
        key.mesh.remove(key.shield);
        key.shield = undefined;
        this.events.shieldDown(key);
      }
    }
    const centre = body.worldPos(s.u, s.height * 0.5, new THREE.Vector3());
    this.particles.burst(centre, s.base, s.kind === 'key' ? 160 : 50, s.kind === 'key' ? 24 : 14, s.kind === 'key' ? 1.4 : 0.9);
    this.events.destroyed(s, centre);
  }
}
