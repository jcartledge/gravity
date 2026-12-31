import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Particles } from './fx';
import { disposeWire, sharedGeo, wire } from './meshes';
import { reaching } from './reach';
import { damp, moveAlong, tangentToward } from './sphere';

// R-Type-ish additive powerups. Each pickup pushes one level of a mod onto a stack (capped);
// all mods combine. A hit costs every level of the weapon picked up last instead of costing hull.

export type Mod = 'spread' | 'seek' | 'blast' | 'pierce';
export type PickupKind = Mod | 'hull' | 'bomb';

export const MODS: Mod[] = ['spread', 'seek', 'blast', 'pierce'];

/**
 * The world each weapon is native to, laddering up through the system. New ones turn up only where their home
 * reaches through open routes, as waves do (reach.ts); a level you've lost can be won back anywhere. Crown,
 * the last world, has none of its own: whatever its open routes bring.
 */
const NATIVE: { mod: Mod; home: string }[] = [
  { mod: 'blast', home: 'Kettle' },
  { mod: 'spread', home: 'Mire' },
  { mod: 'seek', home: 'Vane' },
  { mod: 'pierce', home: 'Halo' },
];

/** How likely each weapon is here: 1 at home, less with each hop. Those that can't reach here aren't in it. */
export type Offer = Partial<Record<Mod, number>>;

/**
 * The weapons to be had on `body`. A hollow with a stock of prizes has every one, wherever the routes go: likeliest
 * those you've discovered (been to their home world), with the odd early find.
 */
export function weaponsOn(body: Body, bodies: Body[]): Offer {
  if (body.features.prizes) {
    return Object.fromEntries(NATIVE.map(({ mod, home }) => [mod, bodies.find((b) => b.name === home)?.visited ? 1 : CFG.power.undiscovered]));
  }
  return Object.fromEntries(reaching(NATIVE, body, bodies).map((r) => [r.thing.mod, r.weight]));
}

/**
 * Carriers: each weapon drops from one family of enemy, so what you hunt is what you get. Whether one
 * drops is rolled at spawn (chances in CFG.power.drop), and those that will carry the pickup
 * overhead. One whose weapon doesn't reach this world yet carries nothing (a hollow's differ: see spawnAt in
 * enemies.ts). Lancers and leeches never do.
 */
export const CARRIES: Partial<Record<string, Mod>> = {
  drone: 'blast',
  minelayer: 'spread', splitter: 'spread', splitter2: 'spread', splitter3: 'spread',
  spinner: 'seek',
  dasher: 'pierce',
};

export const PICKUP_INFO: Record<PickupKind, { color: number; letter: string; size: number }> = {
  spread: { color: 0x66ff88, letter: 'S', size: 1.3 },
  seek: { color: 0x5aa8ff, letter: 'H', size: 1.3 },
  blast: { color: 0xffa030, letter: 'B', size: 1.3 },
  pierce: { color: 0xffff66, letter: 'P', size: 1.3 },
  hull: { color: 0xffffff, letter: '+', size: 1.3 },
  bomb: { color: 0xffe066, letter: '◆', size: 1.5 },
};

// ------------------------------------------------------------------ glyphs
// Pickups are flat tokens cut from 2D glyphs, a shape language nothing hostile uses (enemies and their
// shots are all solids). The same outlines draw the HUD's mod icons, so the two always match.

type Poly = [number, number][];
/** One piece of a glyph: an outline, and optionally holes cut through it. */
interface Part { o: Poly; holes?: Poly[] }

function circle(r: number, n: number): Poly {
  return Array.from({ length: n }, (_, i) => [Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r] as [number, number]);
}

/**
 * Each kind's outlines, y up, about a unit in radius. Plain, bold forms that stay apart by silhouette
 * even while they turn (so no square-and-diamond pairs): triangle, ball, square, bar, cross, disc.
 */
const GLYPHS: Record<PickupKind, Part[]> = {
  spread: [{ o: [[0, 1.05], [-0.91, -0.53], [0.91, -0.53]] }],
  // A ball in the world (see tokenGeo); flat, a disc.
  seek: [{ o: circle(0.95, 16) }],
  blast: [{ o: [[-0.75, 0.75], [-0.75, -0.75], [0.75, -0.75], [0.75, 0.75]] }],
  pierce: [{ o: [[0, 1.15], [-0.38, 0], [0, -1.15], [0.38, 0]] }],
  hull: [{ o: [[-0.3, 0.9], [-0.3, 0.3], [-0.9, 0.3], [-0.9, -0.3], [-0.3, -0.3], [-0.3, -0.9], [0.3, -0.9], [0.3, -0.3], [0.9, -0.3], [0.9, 0.3], [0.3, 0.3], [0.3, 0.9]] }],
  bomb: [{ o: circle(0.85, 16) }],
};

const TOKEN_DEPTH = 0.45;

/** The glyph as a token: extruded, lying flat in XZ, spun about Y. Seek's is a ball instead. */
function tokenGeo(kind: PickupKind): THREE.BufferGeometry {
  // Facets coarse enough (36°) that every seam clears the 30° edge threshold: it reads as a wire globe.
  if (kind === 'seek') return new THREE.SphereGeometry(0.95, 10, 5);
  const v = (poly: Poly) => poly.map(([x, y]) => new THREE.Vector2(x, y));
  const shapes = GLYPHS[kind].map((part) => {
    const sh = new THREE.Shape(v(part.o));
    for (const h of part.holes ?? []) sh.holes.push(new THREE.Path(v(h)));
    return sh;
  });
  const g = new THREE.ExtrudeGeometry(shapes, { depth: TOKEN_DEPTH, bevelEnabled: false, curveSegments: 1 });
  g.translate(0, 0, -TOKEN_DEPTH / 2).rotateX(-Math.PI / 2);
  return g;
}

/** The glyph as an SVG path, at `scale` units per glyph unit (SVG y down). */
export function glyphPath(kind: PickupKind, scale: number) {
  const sub = (poly: Poly) => 'M' + poly.map(([x, y]) => `${(x * scale).toFixed(2)} ${(-y * scale).toFixed(2)}`).join('L') + 'Z';
  const d = GLYPHS[kind].map((part) => [part.o, ...(part.holes ?? [])].map(sub).join('')).join('');
  return `<path fill-rule="evenodd" d="${d}"/>`;
}

// The loot frame: corner brackets round every pickup, always square to the camera. Nothing else wears one.
const FRAME_HALF = 1.5;
const FRAME_ARM = 0.5;
const frameGeo = (() => {
  const pts: THREE.Vector3[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const c = new THREE.Vector3(sx * FRAME_HALF, sy * FRAME_HALF, 0);
    pts.push(c, c.clone().setX(sx * (FRAME_HALF - FRAME_ARM)), c, c.clone().setY(sy * (FRAME_HALF - FRAME_ARM)));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
})();

/** A pickup's token on its own (the ship's option pods use this: they're yours, so no frame). */
export function pickupToken(kind: PickupKind, fill = 0.2) {
  return wire(sharedGeo(`pickup:${kind}`, () => tokenGeo(kind), 30), PICKUP_INFO[kind].color, fill);
}

export interface PickupMesh {
  /** Position and scale this; never rotate it (the frame faces the camera in world space). */
  root: THREE.Group;
  token: THREE.Group;
  frame: THREE.LineSegments;
}

/** A pickup as it floats in the world: its token inside the loot frame. */
export function pickupMesh(kind: PickupKind): PickupMesh {
  const root = new THREE.Group();
  const token = pickupToken(kind);
  const frame = new THREE.LineSegments(frameGeo, new THREE.LineBasicMaterial({ color: PICKUP_INFO[kind].color }));
  root.add(token, frame);
  return { root, token, frame };
}

const Y = new THREE.Vector3(0, 1, 0);
const qSpin = new THREE.Quaternion();

/**
 * Pickups move calmly, unlike anything hostile: the token turns flat about `axis` (no tumbling), and
 * the whole thing breathes. The frame stays square to the camera.
 */
export function posePickup(m: PickupMesh, age: number, axis: THREE.Vector3, camera: THREE.Camera, size: number) {
  poseToken(m.token, age, axis);
  m.frame.quaternion.copy(camera.quaternion);
  m.root.scale.setScalar(size * (1 + 0.08 * Math.sin(age * 4)));
}

const toCam = new THREE.Vector3();
/**
 * The axis a token on a surface turns about: local `up` tipped toward the camera, so a token near the
 * horizon still shows its face instead of its edge. Written into `up`.
 */
export function tokenAxis(up: THREE.Vector3, pos: THREE.Vector3, camera: THREE.Camera) {
  toCam.subVectors(camera.position, pos).normalize();
  return up.multiplyScalar(0.6).add(toCam).normalize();
}

/** A token turning flat about `axis`. */
export function poseToken(token: THREE.Object3D, age: number, axis: THREE.Vector3) {
  token.quaternion.setFromUnitVectors(Y, axis).multiply(qSpin.setFromAxisAngle(Y, age * 1.8));
}

export class Loadout {
  stack: Mod[] = [];

  level(m: Mod) {
    let n = 0;
    for (const s of this.stack) if (s === m) n++;
    return n;
  }

  /** How much you still want this weapon: 1 with none of it, 0 once it's full (or the whole build is). */
  need(m: Mod) {
    if (this.stack.length >= CFG.power.cap) return 0;
    return Math.max(0, 1 - this.level(m) / CFG.power.branchMax);
  }

  /**
   * A weapon to drop, of those on offer here (or of all of them), weighted toward the nearest to home and the
   * ones you have least of; null once every one is full.
   */
  pick(offer?: Offer): Mod | null {
    const w = (m: Mod) => this.need(m) * (offer ? offer[m] ?? 0 : 1);
    const total = MODS.reduce((s, m) => s + w(m), 0);
    if (total <= 0) return null;
    let r = Math.random() * total;
    for (const m of MODS) if ((r -= w(m)) <= 0 && w(m) > 0) return m;
    return MODS.find((m) => w(m) > 0) ?? null;
  }

  /** Add a level: none past a full weapon, or once the build is at the cap (it only changes when you're hit). */
  add(m: Mod) {
    if (this.need(m) <= 0) return false;
    this.rescued.delete(m); // built on: worth spilling again
    this.stack.push(m);
    return true;
  }

  /** Lose every level of the most recently gained weapon. */
  stripWeapon(): Mod | undefined {
    const m = this.stack[this.stack.length - 1];
    if (m) this.stack = this.stack.filter((s) => s !== m);
    return m;
  }

  clear() { this.stack = []; }

  /** Weapons down to a single level that was rescued after a hit: lose one of these and it's gone. */
  private rescued = new Set<Mod>();
  /** Weapon types this ship has lost, the latest last. */
  private lost: Mod[] = [];

  /** Seconds left with no new weapons on offer, after a rescue. Those already out there still count. */
  dry = 0;

  /** Add a level that spilled out and was caught. */
  rescue(m: Mod) {
    const had = this.level(m);
    if (!this.add(m)) return false;
    if (!had) this.rescued.add(m);
    this.dry = CFG.power.dryAfterRescue;
    return true;
  }

  /** A hit's taken weapon `m`: does a level of it spill out? */
  spills(m: Mod) {
    this.dry = 0; // hit again: no more waiting
    this.lost = [...this.lost.filter((x) => x !== m), m];
    return !this.rescued.delete(m);
  }

  /** The ship's gone: the weapon types it lost last, up to `n`, and a clean slate for the next one. */
  shipLost(n: number) {
    const out = this.lost.slice(-n);
    this.reset();
    return out;
  }

  reset() {
    this.clear();
    this.rescued.clear();
    this.lost = [];
    this.dry = 0;
  }
}

interface Pickup {
  kind: PickupKind;
  body: Body;
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  age: number;
  /** Seconds it lasts. */
  life: number;
  /** Knocked off you by a hit: it flies on at this speed (slowing), and can't be caught for the first moment. */
  spilt: number;
  /** Never expires (bomb supply). */
  keep: boolean;
  /** Bombs it holds (bomb pickups; default: whatever the supply drop was for). */
  amount?: number;
  pos: THREE.Vector3;
  mesh: THREE.Group;
  pm: PickupMesh;
}

const tmp = new THREE.Vector3();
const tmpUp = new THREE.Vector3();

export class Pickups {
  list: Pickup[] = [];

  constructor(private scene: THREE.Scene, private particles: Particles, private camera: THREE.Camera) {}

  spawn(body: Body, at: THREE.Vector3, kind: PickupKind, keep = false, amount?: number) {
    const u = tmp;
    const alt = THREE.MathUtils.clamp(body.locate(at, u), body.altMin + 0.5, body.altMax);
    const pm = pickupMesh(kind);
    const mesh = pm.root;
    this.scene.add(mesh);
    this.list.push({
      kind, body, u: u.clone(), f: tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3()),
      alt, age: 0, life: CFG.power.life, spilt: 0, keep, amount, pos: at.clone(), mesh, pm,
    });
  }

  /** A level of a weapon thrown out ahead of the ship at `u` heading `f`, `yaw` off to one side. */
  spill(body: Body, u: THREE.Vector3, f: THREE.Vector3, alt: number, kind: Mod, yaw: number) {
    const S = CFG.power.spill;
    this.spawn(body, body.worldPos(u, alt, new THREE.Vector3()), kind);
    const p = this.list[this.list.length - 1];
    p.f.copy(f).applyAxisAngle(body.upAt(u, tmpUp), yaw);
    p.spilt = S.speed;
    p.life = S.life;
  }

  clear() {
    for (const p of this.list) {
      this.scene.remove(p.mesh);
      disposeWire(p.mesh);
    }
    this.list = [];
  }

  /** Animate, attract toward the player, and return what was collected this frame. */
  update(dt: number, player: { pos: THREE.Vector3; u: THREE.Vector3; alt: number } | null) {
    const P = CFG.power;
    const got: { kind: PickupKind; amount?: number; spilt: boolean }[] = [];
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.age += dt;
      const b = p.body;
      if (p.spilt) {
        moveAlong(p.u, p.f, p.spilt * dt, b.orbit(p.alt));
        p.spilt = Math.max(0.01, p.spilt * Math.exp(-P.spill.drag * dt)); // (never 0: that's how it's told apart)
      }
      if (player && !(p.spilt && p.age < P.spill.grace)) {
        const d = p.pos.distanceTo(player.pos);
        if (d < P.collectRadius) {
          got.push({ kind: p.kind, amount: p.amount, spilt: p.spilt > 0 });
          this.particles.burst(p.pos, new THREE.Color(PICKUP_INFO[p.kind].color), 30, 10, 0.6);
          this.remove(i);
          continue;
        }
        if (d < P.magnetRadius) {
          // Glide along the surface toward the player and match their altitude.
          tangentToward(p.u, tmp.copy(player.u), p.f);
          if (p.spilt) p.spilt = 0.01;
          const pull = P.magnetSpeed * (1 - d / P.magnetRadius) + 4;
          moveAlong(p.u, p.f, pull * dt, b.orbit(p.alt));
          p.alt += (player.alt - p.alt) * damp(4, dt);
        }
      }
      b.worldPos(p.u, p.alt + Math.sin(p.age * 3) * 0.3, p.pos);
      p.mesh.position.copy(p.pos);
      posePickup(p.pm, p.age, tokenAxis(b.upAt(p.u, tmpUp), p.pos, this.camera), this.camera, PICKUP_INFO[p.kind].size);
      const left = p.keep ? Infinity : p.life - p.age;
      p.mesh.visible = left > 3 || Math.floor(p.age * 10) % 2 === 0;
      if (left <= 0) this.remove(i);
    }
    return got;
  }

  private remove(i: number) {
    this.scene.remove(this.list[i].mesh);
    disposeWire(this.list[i].mesh);
    this.list.splice(i, 1);
  }
}
