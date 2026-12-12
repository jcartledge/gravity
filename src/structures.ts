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
//  socket  one of Crown's ring, one per route in the system. Dormant and sealed until its route
//          opens; then it lights in that route's colour and a few guard turrets rise round it,
//          holding its dome up. Guards rebuild while it stands. Bomb them all to finish.

export type StructKind = 'turret' | 'pylon' | 'key' | 'depot' | 'flak' | 'hatch' | 'cache' | 'socket';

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
  /** Socket: its route is open and its guards are up (it can be fought). Guard: seconds since it fell. */
  live?: boolean;
  down?: number;
  /** Socket: its dome, kept so it can go back up when a guard rebuilds. */
  dome?: THREE.Object3D;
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
  socket: { radius: 2.2, height: 4.6, hp: 1, score: 1500, shielded: true, bombDamage: 1 },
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
  /** Something struck a key's shield at `at` (on the dome), outward normal `n`. `k` 0..1: shot small, bomb 1. */
  shieldHit(key: Structure, at: THREE.Vector3, n: THREE.Vector3, k: number): void;
  /** A socket's fallen guard rose again (and its dome with it). */
  rebuilt(guard: Structure): void;
}

const SHIELD_R = SPECS.key.height * 0.95;
const SHIELD_Y = SPECS.key.height * 0.45;

/** A key is protected while any of its guards still stands. */
export function keyShielded(s: Structure) {
  return !!s.guards?.some((g) => g.alive);
}

/** Bombs splash off: a key under guard, or a socket with its dome still up. */
export function sealed(s: Structure) {
  return (s.kind === 'key' || s.kind === 'socket') && !!s.shield;
}

const SOCKET_SHIELD_R = 4.4;
const SOCKET_SHIELD_Y = 1.8;
const domeR = (s: Structure) => (s.kind === 'socket' ? SOCKET_SHIELD_R : SHIELD_R);
const domeY = (s: Structure) => (s.kind === 'socket' ? SOCKET_SHIELD_Y : SHIELD_Y);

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
function socketMesh(fromColor: THREE.Color, toColor: THREE.Color) {
  const g = new THREE.Group();
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 6; i++) pts.push(new THREE.Vector3(Math.cos((i / 6) * Math.PI * 2) * 2.4, 0.15, Math.sin((i / 6) * Math.PI * 2) * 2.4));
  g.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: fromColor })));
  g.add(wire(new THREE.CylinderGeometry(1.3, 1.9, 0.8, 6).translate(0, 0.4, 0), toColor, 0.08));
  const head = new THREE.Group();
  head.position.y = 2.8;
  head.add(wire(new THREE.OctahedronGeometry(1.1, 0).scale(1, 1.8, 1), toColor, 0.2));
  g.add(head);
  const shield = new THREE.Mesh(
    new THREE.IcosahedronGeometry(SOCKET_SHIELD_R, 1),
    new THREE.MeshBasicMaterial({ color: toColor, wireframe: true, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  shield.position.y = SOCKET_SHIELD_Y;
  g.add(shield);
  return { g, head, shield };
}

/** Put one of Crown's ring sockets at `u` for `link` (a route anywhere in the system). */
export function addSocket(body: Body, u: THREE.Vector3, link: Link): Structure {
  const spec = SPECS.socket;
  const { g, head, shield } = socketMesh(link.from.color, link.to.color);
  const f = tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
  g.position.copy(u).multiplyScalar(body.orbit(0));
  orient(g, body.upAt(u, new THREE.Vector3()), f);
  body.group.add(g);
  const s: Structure = {
    id: nextId++, kind: 'socket', u: u.clone(), f, radius: spec.radius, height: spec.height, hp: spec.hp, alive: true,
    mesh: g, mats: mats(g), base: link.to.color.clone(), flash: 0, cd: 0, burst: 0, head, link, shield, dome: shield, guards: [],
  };
  body.structures.push(s);
  return s;
}

/** Seconds a socket's fallen guard stays down before it rebuilds. */
export const GUARD_REBUILD = 22;
/** How far a socket's guards stand from it. */
export const SOCKET_GUARD_R = 8;

/** A socket's route has opened: wake it, and raise its guard turrets round it (tethered, like a key's). */
export function wakeSocket(body: Body, s: Structure, count = 3) {
  if (s.live) return;
  s.live = true;
  const e1 = tangentToward(s.u, s.f, new THREE.Vector3());
  for (let i = 0; i < count; i++) {
    const dir = e1.clone().applyAxisAngle(s.u, (i / count) * Math.PI * 2 + Math.PI / count);
    const u = s.u.clone().applyAxisAngle(new THREE.Vector3().crossVectors(s.u, dir).normalize(), SOCKET_GUARD_R / body.radius);
    const { g: mesh, head } = turretMesh();
    const f = tangentToward(u, s.u, new THREE.Vector3());
    mesh.position.copy(u).multiplyScalar(body.orbit(0));
    orient(mesh, body.upAt(u, new THREE.Vector3()), f);
    body.group.add(mesh);
    const spec = SPECS.turret;
    const g: Structure = {
      id: nextId++, kind: 'turret', u, f, radius: spec.radius, height: spec.height, hp: spec.hp, alive: true,
      mesh, mats: mats(mesh), base: new THREE.Color(COLORS.turret), flash: 0, cd: 1.5 + i * 0.5, burst: 0, head, guardOf: s, down: 0,
    };
    const to = u.clone().multiplyScalar(body.orbit(1.6)).sub(s.mesh.position).applyQuaternion(s.mesh.quaternion.clone().invert());
    const tether = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 3.2, 0), to]),
      new THREE.LineBasicMaterial({ color: s.link!.to.color, transparent: true, opacity: 0.5 }),
    );
    s.mesh.add(tether);
    g.tether = tether;
    s.guards!.push(g);
    body.structures.push(g);
  }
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
  /** Crystal caches (hollows). */
  caches?: number;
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
    const f = tangentToward(u, randUnit(r), new THREE.Vector3());
    mesh.position.copy(u).multiplyScalar(body.orbit(0));
    orient(mesh, body.upAt(u, new THREE.Vector3()), f);
    body.group.add(mesh);
    const s: Structure = {
      id: nextId++, kind, u: u.clone(), f, radius: spec.radius, height, hp: spec.hp, alive: true,
      mesh, mats: mats(mesh), base, flash: 0, cd: 1 + r() * 2, burst: 0, head,
    };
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
    const outer = 2 + body.tier;
    const ph = r() * Math.PI * 2;
    for (let i = 0; i < outer; i++) make('turret', ring(32, ph + (i / outer) * Math.PI * 2));
    const flak = 1 + body.tier;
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

      if (s.kind === 'socket') {
        for (const g of s.guards!) {
          if (g.alive) continue;
          g.down = (g.down ?? 0) + dt;
          if (g.down < GUARD_REBUILD) continue;
          g.alive = true;
          g.down = 0;
          g.hp = SPECS.turret.hp;
          g.flash = 0.3;
          body.group.add(g.mesh);
          if (g.tether) s.mesh.add(g.tether);
          if (!s.shield && s.dome) {
            s.shield = s.dome;
            s.mesh.add(s.dome);
            s.shieldHit = 1;
          }
          this.events.rebuilt(g);
        }
        // Dormant until its route opens; lit, it turns. Bare, it throbs.
        const lit = !!s.live;
        const armed = !s.shield;
        s.base.copy(s.link!.to.color).multiplyScalar(lit ? (armed ? 0.75 + 0.25 * Math.sin(t * 6 + s.id) : 1) : 0.2);
        s.head!.rotation.y = lit ? t * (armed ? 3 : 1.2) + s.id : 0;
        if (s.shield) {
          const mat = (s.shield as THREE.Mesh).material as THREE.MeshBasicMaterial;
          mat.opacity = lit ? 0.3 : 0.1;
        }
      }
      if (s.kind === 'key' || s.kind === 'socket') {
        if (s.kind === 'key') s.head!.rotation.y = t * 1.2;
        if (s.shield) {
          // Idle shimmer, plus a flare and swell when it takes a hit: whiter, brighter, a touch bigger.
          const h = (s.shieldHit = Math.max(0, (s.shieldHit ?? 0) - dt * 4));
          const mat = (s.shield as THREE.Mesh).material as THREE.MeshBasicMaterial;
          s.shield.rotation.y = -t * 0.4;
          if (s.kind === 'key') mat.opacity = 0.25 + 0.12 * Math.sin(t * 3);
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
      if (s.burst <= 0) s.burst = 3;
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
      if ((k.kind !== 'key' && k.kind !== 'socket') || !k.alive || !k.shield) continue;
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
