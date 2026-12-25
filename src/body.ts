import * as THREE from 'three';
import { CFG } from './config';
import { wire } from './meshes';
import type { Roster } from './enemies';
import { buildRings, type RingDef } from './rings';
import type { Features, Link, Structure } from './structures';

export interface BodyDef {
  name: string;
  center: THREE.Vector3;
  radius: number;
  gravity: number;
  color: number;
  detail: number;
  roster: Roster;
  features: Features;
  /** How deep into the system this is (0 = start). Scales powerup drops. */
  tier: number;
  rings?: RingDef;
  /**
   * The inside of another body: you fly on the inner face of its shell. "Up" points at the centre,
   * gravity pulls outward, and the far side of the shell hangs overhead.
   */
  inverted?: boolean;
}

/**
 * Crown's ring: the master key on a pole on its far side, ringed by a beacon for every route in the
 * system. Each beacon lights as its route opens; with all lit (`armed`) the key's dome drops. Bomb the
 * key (`cleared`) and the final gate opens on the pole.
 */
export interface SocketRing {
  axis: THREE.Vector3;
  /** Angular radius of the beacon ring round the axis. */
  angle: number;
  beacons: Structure[];
  master: Structure;
  /** The ring drawn on the ground through the beacons. */
  line: THREE.LineLoop;
  armed: boolean;
  cleared: boolean;
}

/**
 * The last fight, inside Kettle. Phase 1 on the chamber wall (`chamber`, inverted): break the anchors
 * tethering the shielded core at the centre. Then the core swells to fill the chamber, you turn over onto it,
 * and phase 2 is on the core itself (`core`): the Lattice (lattice.ts), raised once you land.
 */
export interface CoreFight {
  chamber: Body;
  core: Body;
  anchors: Structure[];
  /** The core's size during phase 1, as a fraction of its full radius. */
  small: number;
  /** Shield round the small core, and its glow (both in the chamber's frame, at the centre). */
  shield: THREE.Object3D;
  glow: THREE.Sprite;
}

/**
 * A way through a body's shell. Fly low over an open one and you drop through to `to` (the
 * hollow inside, or back out). A hatch keeps it sealed until it's bombed.
 */
export interface Hole {
  u: THREE.Vector3;
  to: Body;
  open: boolean;
  hatch?: Structure;
  mesh?: THREE.Group;
}

/** A spheroid with its own gravity well and altitude band. */
export class Body {
  readonly name: string;
  readonly center: THREE.Vector3;
  readonly radius: number;
  readonly gravity: number;
  readonly color: THREE.Color;
  readonly group = new THREE.Group();
  readonly roster: Roster;
  readonly features: Features;
  readonly tier: number;
  readonly rings: THREE.Object3D | null = null;
  readonly inverted: boolean;
  /** An inverted body's outer world, and a world's hollow interior. */
  shell: Body | null = null;
  interior: Body | null = null;
  holes: Hole[] = [];
  ring: SocketRing | null = null;
  /** A hollow's stock of powerups, carried by its enemies: each carrier killed uses one up for good. */
  prizes = 0;
  /** A hollow's bomb drops: all laid out afresh each time you come in. */
  bombSpots: THREE.Vector3[] = [];
  /** Per-game decoration and state hung on the body by the game. */
  readonly userData: Record<string, unknown> = {};
  private fill: THREE.Object3D | null = null;
  links: Link[] = [];
  /** Been here this game: routes to it stop glowing, and it lights up to full brightness. */
  private _visited = false;
  get visited() { return this._visited; }
  set visited(v: boolean) {
    this._visited = v;
    this.applyDim();
  }

  /**
   * Unvisited planets are drawn duller. Scales every material colour in the planet's group (surface,
   * ceiling dots, rings, structures) from a remembered base. Call again after adding meshes to the group.
   */
  applyDim() {
    // linear: unvisited looks roughly 60% as bright; seen from the hollow inside, the shell recedes further
    const k = (this._visited ? 1 : 0.32) * (this.glass ? 0.22 : 1);
    this.group.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!mat) return;
      for (const m of Array.isArray(mat) ? mat : [mat]) {
        const c = (m as THREE.MeshBasicMaterial).color as THREE.Color | undefined;
        if (!c) continue;
        const base = (m.userData.baseColor ??= c.clone()) as THREE.Color;
        c.copy(base).multiplyScalar(k);
      }
    });
  }
  structures: Structure[] = [];

  constructor(def: BodyDef) {
    this.name = def.name;
    this.center = def.center.clone();
    this.radius = def.radius;
    this.gravity = def.gravity;
    this.roster = def.roster;
    this.features = def.features;
    this.tier = def.tier;
    this.inverted = !!def.inverted;
    this.color = new THREE.Color(def.color);
    this.group.position.copy(this.center);

    const shell = wire(new THREE.IcosahedronGeometry(this.radius, def.detail), def.color, 0.025);
    // An interior's floor is lines only, so the whole system stays in view through it.
    this.fill = shell.children[0];
    if (this.inverted) this.fill.visible = false;
    this.group.add(shell);
    this.group.add(this.ceilingPoints());
    if (def.rings) {
      this.rings = buildRings(this.radius, this.color, def.rings);
      this.group.add(this.rings);
    }
  }

  get altMin() { return CFG.band.min; }
  get altMax() { return CFG.band.base + CFG.band.scale / this.gravity; }

  /**
   * Positions on a body are a unit direction `u` from its centre plus an altitude. On an inverted body
   * `u` still points outward (so all the sphere maths — headings, aiming, distances — is the same), but
   * altitude is measured inward from the shell and "up" is -u. `sign` is that flip.
   */
  get sign() { return this.inverted ? -1 : 1; }

  /** Distance from the centre at altitude `alt`. */
  orbit(alt: number) {
    return this.inverted ? this.radius - alt : this.radius + alt;
  }

  /** Distance along the ground between two surface directions. */
  arc(a: THREE.Vector3, b: THREE.Vector3) {
    return a.angleTo(b) * this.radius;
  }

  worldPos(u: THREE.Vector3, alt: number, out: THREE.Vector3) {
    return out.copy(u).multiplyScalar(this.orbit(alt)).add(this.center);
  }

  /** Local up at surface direction `u`. */
  upAt(u: THREE.Vector3, out: THREE.Vector3) {
    return out.copy(u).multiplyScalar(this.sign);
  }

  /** Altitude of world point `p`; writes its surface direction into `outU` if given. */
  locate(p: THREE.Vector3, outU?: THREE.Vector3) {
    const dx = p.x - this.center.x, dy = p.y - this.center.y, dz = p.z - this.center.z;
    const r = Math.hypot(dx, dy, dz) || 1e-6;
    if (outU) outU.set(dx / r, dy / r, dz / r);
    return this.inverted ? this.radius - r : r - this.radius;
  }

  /** The solid shell hides the hollow inside; it's lifted while you're in there or passing through. */
  setSolid(on: boolean) {
    if (!this.fill || this.inverted || this.fill.visible === on) return;
    this.fill.visible = on;
    this.glass = !on;
    this.applyDim();
  }
  private glass = false;

  /** Faint dots marking the top of the altitude band. */
  private ceilingPoints() {
    const n = Math.round(900 * (this.radius / 40) ** 2);
    const r = this.orbit(this.altMax);
    const pos = new Float32Array(n * 3);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 2;
      const s = Math.sqrt(1 - y * y);
      const t = golden * i;
      pos.set([Math.cos(t) * s * r, y * r, Math.sin(t) * s * r], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.ceiling = new THREE.Points(
      g,
      new THREE.PointsMaterial({ color: this.color.clone().multiplyScalar(0.35), size: 0.12 }),
    );
    return this.ceiling;
  }
  /** The ceiling dots (the band's top), for the system view to light up the world you're on. */
  ceiling: THREE.Points | null = null;

  /** Brighten the ceiling dots: 0 as normal .. 1 lit right up (the system view's "you are here"). */
  glowCeiling(k: number) {
    const m = this.ceiling?.material as THREE.PointsMaterial | undefined;
    if (!m) return;
    const base = (m.userData.baseColor as THREE.Color | undefined) ?? this.color.clone().multiplyScalar(0.35);
    m.color.copy(base).multiplyScalar((this._visited ? 1 : 0.32) * (1 + 4 * k));
    m.size = 0.12 * (1 + 6 * k);
  }
}
