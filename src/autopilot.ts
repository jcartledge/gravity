import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Controls } from './input';
import { type Link, windowAxis } from './structures';
import { tangentToward } from './sphere';

/**
 * Demo-mode pilot. It only produces the same six controls the keyboard does, so everything it
 * does is something a player could do: hunt warp keys with bombs, fight, grab pickups, dodge,
 * then pick an open route, line up in the launch window and burn.
 */

type V3 = THREE.Vector3;

export interface DemoView {
  mode: 'surface' | 'transit';
  body: Body;
  u: V3;
  f: V3;
  alt: number;
  pos: V3;
  enemies: readonly { pos: V3 }[];
  enemyBullets: readonly { pos: V3; f: V3; speed: number }[];
  speed: number;
  pickups: readonly { pos: V3 }[];
  bombs: number;
  bombImpact: V3;
  launch: { state: 'none' | 'locked' | 'face' | 'ready'; link: Link | null };
  transit: null | {
    pos: V3;
    tan: V3;
    up: V3;
    right: V3;
    rocks: readonly { pos: V3; radius: number }[];
    rings: readonly { pos: V3; passed: boolean }[];
  };
}

const DWELL = 22; // seconds of fighting on each planet before heading for a launch window

const right = new THREE.Vector3();
const want = new THREE.Vector3();
const n = new THREE.Vector3();
const rel = new THREE.Vector3();
const ground = new THREE.Vector3();
const rv = new THREE.Vector3();
const miss = new THREE.Vector3();

export class Autopilot implements Controls {
  steer = 0;
  climb = 0;
  fire = false;
  charge = false;
  bomb = false;

  private body: Body | null = null;
  private time = 0;
  private route: Link | null = null;
  private altTarget = 0;
  /** What it's doing, for the HUD. */
  intent = '';

  update(dt: number, v: DemoView) {
    this.bomb = this.charge = false;
    this.fire = true;
    if (v.mode === 'transit') {
      this.body = null;
      this.flyTransit(v);
      return;
    }
    if (v.body !== this.body) {
      this.body = v.body;
      this.time = 0;
      this.route = null;
    }
    this.time += dt;
    this.flySurface(v);
  }

  // ---------------------------------------------------------------- surface

  private flySurface(v: DemoView) {
    const b = v.body;
    right.crossVectors(v.f, v.u).normalize();
    this.altTarget = (b.altMin + b.altMax) * 0.5;

    const key = this.nearestKey(v);
    const open = b.links.filter((l) => l.open);
    const leaving = open.length > 0 && (this.time > DWELL || (!key && this.time > DWELL * 0.5) || (key && v.bombs === 0));

    let steer = 0;
    if (leaving) {
      // Pick a route once, at random, and head for its window.
      if (!this.route || !this.route.open) this.route = open[Math.floor(Math.random() * open.length)];
      const axis = windowAxis(b, this.route.to, n);
      steer = this.steerToward(v, tangentToward(v.u, axis, want));
      const here = v.launch.link === this.route;
      this.charge = here && v.launch.state === 'ready';
      this.intent = this.charge ? `burn → ${this.route.to.name}` : `route → ${this.route.to.name}`;
      if (this.charge) this.fire = false;
    } else if (key && v.bombs > 0) {
      steer = this.steerToward(v, this.dirTo(v, key.u));
      // Fly over keys rather than round them, low enough for a short, accurate drop.
      this.altTarget = Math.min(b.altMax - 0.5, key.height + 2.5);
      // Compare along the surface: the predicted impact may be on the key's top, well above ground.
      ground.copy(v.bombImpact).sub(b.center).normalize();
      this.bomb = ground.angleTo(key.u) * b.radius < CFG.bomb.radius * 0.55;
      this.intent = 'bombing key';
    } else if (key && v.bombs === 0 && this.nearestDepot(v)) {
      // Out of bombs with a key to crack: shoot a depot open. Fly low so auto-fire hits it.
      const d = this.nearestDepot(v)!;
      steer = this.steerToward(v, this.dirTo(v, d.u));
      this.altTarget = b.altMin + 0.6;
      this.intent = 'raiding depot';
    } else {
      // Fight: chase the nearest enemy, or just patrol forward.
      const e = this.nearest(v, v.enemies, 90);
      if (e) steer = this.steerToward(v, this.dirTo(v, n.copy(e.pos).sub(b.center).normalize()));
      this.intent = e ? 'engaging' : 'patrol';
    }

    // Pickups nearby beat everything except burning.
    if (!this.charge) {
      const p = this.nearest(v, v.pickups, 45);
      if (p) {
        steer = this.steerToward(v, this.dirTo(v, n.copy(p.pos).sub(b.center).normalize()));
        this.intent = 'pickup';
      }
    }

    steer = this.avoidStructures(v, steer, key?.u ?? null);
    steer = this.dodge(v, steer);

    this.steer = THREE.MathUtils.clamp(steer, -1, 1);
    this.climb = THREE.MathUtils.clamp((this.altTarget - v.alt) * 0.6, -1, 1);
  }

  private nearestDepot(v: DemoView) {
    let best: { u: V3 } | null = null;
    let bestD = -2;
    for (const s of v.body.structures) {
      if (s.kind !== 'depot' || !s.alive) continue;
      const d = s.u.dot(v.u);
      if (d > bestD) { bestD = d; best = s; }
    }
    return best;
  }

  private nearestKey(v: DemoView) {
    let best: { u: V3; height: number } | null = null;
    let bestD = -2;
    for (const l of v.body.links) {
      const s = l.key;
      if (l.open || !s?.alive) continue;
      const d = s.u.dot(v.u);
      if (d > bestD) { bestD = d; best = s; }
    }
    return best;
  }

  private nearest<T extends { pos: V3 }>(v: DemoView, list: readonly T[], range: number): T | null {
    let best: T | null = null;
    let bestD = range;
    for (const x of list) {
      const d = x.pos.distanceTo(v.pos);
      if (d < bestD) { bestD = d; best = x; }
    }
    return best;
  }

  /** Tangent direction at the ship toward a unit surface direction from the body centre. */
  private dirTo(v: DemoView, target: V3) {
    return tangentToward(v.u, target, want);
  }

  private steerToward(v: DemoView, dir: V3) {
    return Math.atan2(dir.dot(right), dir.dot(v.f)) * 2.5;
  }

  /** Steer round anything tall ahead (or climb over it, if the band allows). */
  private avoidStructures(v: DemoView, steer: number, target: V3 | null) {
    const b = v.body;
    for (const s of b.structures) {
      if (!s.alive || s.u === target) continue;
      b.worldPos(s.u, 0, ground);
      rel.copy(ground).sub(v.pos);
      const ahead = rel.dot(v.f);
      if (ahead < 0 || ahead > 28) continue;
      const side = rel.dot(right);
      if (Math.abs(side) > s.radius + 3) continue;
      if (s.height < v.alt - 1) continue;
      if (s.height + 1.5 < b.altMax) {
        this.altTarget = Math.max(this.altTarget, s.height + 1.5);
      } else {
        steer = side > 0 ? -1 : 1;
      }
    }
    return steer;
  }

  /**
   * Predict each nearby bullet's closest approach over the next moment and sidestep the ones
   * that would pass close — sideways, and vertically too (bullets settle on the altitude you
   * had when they were fired, so changing height shakes them).
   */
  private dodge(v: DemoView, steer: number) {
    const H = 0.6; // look-ahead, seconds
    let push = 0;
    let lift = 0;
    for (const bl of v.enemyBullets) {
      rel.copy(bl.pos).sub(v.pos);
      if (rel.lengthSq() > 30 * 30) continue;
      rv.copy(bl.f).multiplyScalar(bl.speed).addScaledVector(v.f, -v.speed);
      const t = THREE.MathUtils.clamp(-rel.dot(rv) / Math.max(rv.lengthSq(), 1e-6), 0, H);
      miss.copy(rel).addScaledVector(rv, t);
      const d = miss.length();
      if (d > 2.4) continue;
      const w = (1 - d / 2.4) * (1.4 - t / H);
      const side = miss.dot(right);
      push += (side > 0 ? -1 : 1) * w * 3;
      lift += 1;
    }
    if (lift > 0) {
      this.intent = 'evading';
      const b = v.body;
      // Move away from wherever there's more room in the band.
      const mid = (b.altMin + b.altMax) * 0.5;
      this.altTarget = v.alt > mid ? b.altMax : b.altMin;
    }
    // Blend with the current course so dodging doesn't abandon the goal entirely.
    return Math.abs(push) > 0.2 ? steer * 0.35 + push : steer;
  }

  // ---------------------------------------------------------------- transit

  /** Strafe: dodge rocks that are about to hit, otherwise thread the gates. */
  private flyTransit(v: DemoView) {
    const t = v.transit!;
    let tx = 0;
    let ty = 0;
    let goal = false;

    let nextRing = Infinity;
    for (const r of t.rings) {
      if (r.passed) continue;
      rel.copy(r.pos).sub(t.pos);
      const ahead = rel.dot(t.tan);
      if (ahead < 0 || ahead > nextRing) continue;
      nextRing = ahead;
      tx = rel.dot(t.right);
      ty = rel.dot(t.up);
      goal = true;
    }
    this.intent = goal ? 'gate' : 'cruise';

    for (const rock of t.rocks) {
      rel.copy(rock.pos).sub(t.pos);
      const ahead = rel.dot(t.tan);
      if (ahead < 0 || ahead > 45) continue;
      const x = rel.dot(t.right);
      const y = rel.dot(t.up);
      const miss = Math.hypot(x, y);
      if (miss > rock.radius + 2.2) continue;
      // Too close to shoot clear: sidestep away from the rock's offset.
      const k = miss > 1e-3 ? 1 / miss : 1;
      tx = -x * k * 6;
      ty = -y * k * 6;
      this.intent = 'evading';
      break;
    }

    this.steer = THREE.MathUtils.clamp(tx * 0.5, -1, 1);
    this.climb = THREE.MathUtils.clamp(ty * 0.5, -1, 1);
  }
}
