import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Particles } from './fx';
import { disposeWire, sharedGeo, wire } from './meshes';
import { damp, moveAlong, tangentToward } from './sphere';

// R-Type-ish additive powerups. Each pickup pushes one level of a mod onto a stack (capped);
// all mods combine. A hit pops the most recent level instead of costing hull.

export type Mod = 'spread' | 'seek' | 'blast' | 'pierce';
export type PickupKind = Mod | 'hull' | 'bomb';

export const MODS: Mod[] = ['spread', 'seek', 'blast', 'pierce'];

/**
 * Carriers: each weapon drops from one family of enemy (tinted toward its colour), so what you hunt is
 * what you get. Lancers and leeches carry nothing.
 */
export const CARRIES: Partial<Record<string, Mod>> = {
  drone: 'spread',
  minelayer: 'blast', splitter: 'blast', splitter2: 'blast', splitter3: 'blast',
  spinner: 'seek',
  dasher: 'pierce',
};
/** How far a carrier's colour is pulled toward its weapon's. */
export const CARRIER_TINT = 0.8;

export const PICKUP_INFO: Record<PickupKind, { color: number; letter: string; size: number }> = {
  spread: { color: 0x66ff88, letter: 'S', size: 1 },
  seek: { color: 0x5aa8ff, letter: 'H', size: 1 },
  blast: { color: 0xffa030, letter: 'B', size: 1 },
  pierce: { color: 0xffff66, letter: 'P', size: 1 },
  hull: { color: 0xffffff, letter: '+', size: 1 },
  bomb: { color: 0xffe066, letter: '◆', size: 1.3 },
};

// ------------------------------------------------------------------ glyphs
// Pickups are flat tokens cut from 2D glyphs, a shape language nothing hostile uses (enemies and their
// shots are all solids). The same outlines draw the HUD's mod icons, so the two always match.

type Poly = [number, number][];
const d2r = Math.PI / 180;
/** An annulus segment from a0 to a1 (radians), inner radius r0, outer r1. */
function arc(r0: number, r1: number, a0: number, a1: number, n: number): Poly {
  const p: Poly = [];
  for (let i = 0; i <= n; i++) { const t = a0 + ((a1 - a0) * i) / n; p.push([Math.cos(t) * r1, Math.sin(t) * r1]); }
  for (let i = n; i >= 0; i--) { const t = a0 + ((a1 - a0) * i) / n; p.push([Math.cos(t) * r0, Math.sin(t) * r0]); }
  return p;
}
function star(n: number, ro: number, ri: number): Poly {
  return Array.from({ length: n * 2 }, (_, i) => {
    const r = i % 2 ? ri : ro, t = Math.PI / 2 + (i * Math.PI) / n;
    return [Math.cos(t) * r, Math.sin(t) * r] as [number, number];
  });
}
function circle(r: number, n: number, cx: number, cy: number): Poly {
  return Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2) * r, cy + Math.sin((i / n) * Math.PI * 2) * r] as [number, number]);
}

/** Each kind's outlines, y up, about a unit in radius. */
const GLYPHS: Record<PickupKind, Poly[]> = {
  // Three prongs fanned out: three streams.
  spread: [[[-0.26, -0.95], [0.26, -0.95], [0.34, -0.3], [0.9, 0.7], [0.12, 0.02], [0, 1.1], [-0.12, 0.02], [-0.9, 0.7], [-0.34, -0.3]]],
  // A reticle: lock-on.
  seek: [0, 1, 2, 3].map((i) => arc(0.62, 0.95, (i * 90 + 18) * d2r, (i * 90 + 72) * d2r, 4)).concat([[[0, 0.32], [0.32, 0], [0, -0.32], [-0.32, 0]]]),
  // A starburst.
  blast: [star(8, 1, 0.45)],
  // An arrow: straight through.
  pierce: [[[0, 1.1], [0.5, 0.4], [0.16, 0.4], [0.16, -0.7], [0.42, -1.05], [-0.42, -1.05], [-0.16, -0.7], [-0.16, 0.4], [-0.5, 0.4]]],
  hull: [[[-0.3, 0.9], [0.3, 0.9], [0.3, 0.3], [0.9, 0.3], [0.9, -0.3], [0.3, -0.3], [0.3, -0.9], [-0.3, -0.9], [-0.3, -0.3], [-0.9, -0.3], [-0.9, 0.3], [-0.3, 0.3]]],
  // A round bomb with a fuse.
  bomb: [circle(0.75, 14, 0, -0.2), [[0.12, 0.6], [0.32, 0.62], [0.52, 1], [0.36, 1.06]]],
};

const TOKEN_DEPTH = 0.32;

/** The glyph as a token: extruded, lying flat in XZ, spun about Y. */
function tokenGeo(kind: PickupKind) {
  const shapes = GLYPHS[kind].map((poly) => new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y))));
  const g = new THREE.ExtrudeGeometry(shapes, { depth: TOKEN_DEPTH, bevelEnabled: false, curveSegments: 1 });
  g.translate(0, 0, -TOKEN_DEPTH / 2).rotateX(-Math.PI / 2);
  return g;
}

/** The glyph as an SVG path, at `scale` units per glyph unit (SVG y down). */
export function glyphPath(kind: PickupKind, scale: number) {
  const d = GLYPHS[kind].map((poly) => 'M' + poly.map(([x, y]) => `${(x * scale).toFixed(2)} ${(-y * scale).toFixed(2)}`).join('L') + 'Z').join('');
  return `<path d="${d}"/>`;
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
  return wire(sharedGeo(`pickup:${kind}`, () => tokenGeo(kind)), PICKUP_INFO[kind].color, fill);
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

  /** Add a level. At the cap the oldest level drops off, so you can reshape a full build. */
  add(m: Mod) {
    this.stack.push(m);
    if (this.stack.length > CFG.power.cap) this.stack.shift();
  }

  /** Lose the most recently gained level. */
  strip(): Mod | undefined {
    return this.stack.pop();
  }

  clear() { this.stack = []; }
}

interface Pickup {
  kind: PickupKind;
  body: Body;
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  age: number;
  /** Never expires (bomb supply). */
  keep: boolean;
  pos: THREE.Vector3;
  mesh: THREE.Group;
  pm: PickupMesh;
}

const tmp = new THREE.Vector3();
const tmpUp = new THREE.Vector3();

export class Pickups {
  list: Pickup[] = [];

  constructor(private scene: THREE.Scene, private particles: Particles, private camera: THREE.Camera) {}

  spawn(body: Body, at: THREE.Vector3, kind: PickupKind, keep = false) {
    const u = tmp;
    const alt = THREE.MathUtils.clamp(body.locate(at, u), body.altMin + 0.5, body.altMax);
    const pm = pickupMesh(kind);
    const mesh = pm.root;
    this.scene.add(mesh);
    this.list.push({
      kind, body, u: u.clone(), f: tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3()),
      alt, age: 0, keep, pos: at.clone(), mesh, pm,
    });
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
    const got: PickupKind[] = [];
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.age += dt;
      const b = p.body;
      if (player) {
        const d = p.pos.distanceTo(player.pos);
        if (d < P.collectRadius) {
          got.push(p.kind);
          this.particles.burst(p.pos, new THREE.Color(PICKUP_INFO[p.kind].color), 30, 10, 0.6);
          this.remove(i);
          continue;
        }
        if (d < P.magnetRadius) {
          // Glide along the surface toward the player and match their altitude.
          tangentToward(p.u, tmp.copy(player.u), p.f);
          const pull = P.magnetSpeed * (1 - d / P.magnetRadius) + 4;
          moveAlong(p.u, p.f, pull * dt, b.orbit(p.alt));
          p.alt += (player.alt - p.alt) * damp(4, dt);
        }
      }
      b.worldPos(p.u, p.alt + Math.sin(p.age * 3) * 0.3, p.pos);
      p.mesh.position.copy(p.pos);
      posePickup(p.pm, p.age, b.upAt(p.u, tmpUp), this.camera, PICKUP_INFO[p.kind].size);
      const left = p.keep ? Infinity : P.life - p.age;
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
