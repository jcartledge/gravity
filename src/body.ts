import * as THREE from 'three';
import { CFG } from './config';
import { wire } from './meshes';
import type { Roster } from './enemies';
import type { Mod } from './powerups';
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
  /** Weapon type this world introduces: it joins the drop pool here, and its keys always drop it. */
  gift?: Mod;
  rings?: RingDef;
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
  readonly gift?: Mod;
  readonly rings: THREE.Object3D | null = null;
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
    const k = this._visited ? 1 : 0.32; // linear: looks roughly 60% as bright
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
    this.gift = def.gift;
    this.color = new THREE.Color(def.color);
    this.group.position.copy(this.center);

    this.group.add(wire(new THREE.IcosahedronGeometry(this.radius, def.detail), def.color, 0.025));
    this.group.add(this.ceilingPoints());
    if (def.rings) {
      this.rings = buildRings(this.radius, this.color, def.rings);
      this.group.add(this.rings);
    }
  }

  get altMin() { return CFG.band.min; }
  get altMax() { return CFG.band.base + CFG.band.scale / this.gravity; }

  worldPos(u: THREE.Vector3, alt: number, out: THREE.Vector3) {
    return out.copy(u).multiplyScalar(this.radius + alt).add(this.center);
  }

  /** Faint dots marking the top of the altitude band. */
  private ceilingPoints() {
    const n = Math.round(900 * (this.radius / 40) ** 2);
    const r = this.radius + this.altMax;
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
    return new THREE.Points(
      g,
      new THREE.PointsMaterial({ color: this.color.clone().multiplyScalar(0.35), size: 0.12 }),
    );
  }
}
