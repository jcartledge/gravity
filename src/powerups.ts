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

export const PICKUP_INFO: Record<PickupKind, { color: number; letter: string; geo: () => THREE.BufferGeometry }> = {
  spread: { color: 0x66ff88, letter: 'S', geo: () => new THREE.TetrahedronGeometry(0.9) },
  seek: { color: 0x5aa8ff, letter: 'H', geo: () => new THREE.OctahedronGeometry(0.9) },
  blast: { color: 0xffa030, letter: 'B', geo: () => new THREE.IcosahedronGeometry(0.85, 0) },
  pierce: { color: 0xffff66, letter: 'P', geo: () => new THREE.CylinderGeometry(0, 0.6, 1.8, 4) },
  hull: { color: 0xffffff, letter: '+', geo: () => new THREE.BoxGeometry(1.1, 1.1, 1.1) },
  bomb: { color: 0xffe066, letter: '◆', geo: () => new THREE.IcosahedronGeometry(1.4, 1) },
};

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
}

const tmp = new THREE.Vector3();

export class Pickups {
  list: Pickup[] = [];

  constructor(private scene: THREE.Scene, private particles: Particles) {}

  /**
   * Roll a drop at a world point on `body`. `chance` is 0..1; `canHeal` allows hull pickups;
   * `pool` is the weapon types that can turn up here.
   */
  maybeDrop(body: Body, at: THREE.Vector3, chance: number, canHeal: boolean, pool: readonly Mod[]) {
    if (Math.random() >= chance) return;
    const kind: PickupKind = (canHeal && Math.random() < CFG.power.hullChance) || !pool.length
      ? 'hull'
      : pool[Math.floor(Math.random() * pool.length)];
    if (kind === 'hull' && !canHeal) return;
    this.spawn(body, at, kind);
  }

  spawn(body: Body, at: THREE.Vector3, kind: PickupKind, keep = false) {
    const u = tmp;
    const alt = THREE.MathUtils.clamp(body.locate(at, u), body.altMin + 0.5, body.altMax);
    const info = PICKUP_INFO[kind];
    const mesh = wire(sharedGeo(`pickup:${kind}`, info.geo), info.color, 0.2);
    this.scene.add(mesh);
    this.list.push({
      kind, body, u: u.clone(), f: tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3()),
      alt, age: 0, keep, pos: at.clone(), mesh,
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
      p.mesh.rotation.y += dt * 2.5;
      p.mesh.rotation.x += dt * 1.1;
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
