import * as THREE from 'three';
import { CFG } from './config';
import { wire } from './meshes';
import type { Roster } from './enemies';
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
  links: Link[] = [];
  structures: Structure[] = [];

  constructor(def: BodyDef) {
    this.name = def.name;
    this.center = def.center.clone();
    this.radius = def.radius;
    this.gravity = def.gravity;
    this.roster = def.roster;
    this.features = def.features;
    this.color = new THREE.Color(def.color);
    this.group.position.copy(this.center);

    this.group.add(wire(new THREE.IcosahedronGeometry(this.radius, def.detail), def.color, 0.025));
    this.group.add(this.ceilingPoints());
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
