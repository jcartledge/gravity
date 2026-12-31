import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Particles } from './fx';
import { disposeWire, sharedGeo, wire } from './meshes';
import { CARRIES, type Mod, PICKUP_INFO, type PickupKind, pickupToken, poseToken, tokenAxis } from './powerups';
import { damp, moveAlong, orient, orthonormalize, randomUnit, tangentToward } from './sphere';
import { Waves, type WaveDef } from './waves';

// Enemies live on a body's surface, like the player: unit up `u`, tangent heading `f`, altitude.
//
// Bullet rule ("your layer"): enemy bullets leave the enemy at its altitude, then ease to the
// player's altitude *at the moment of firing* and stay there. Patterns read as 2D on your layer,
// and changing altitude after a volley is a legitimate dodge.

export type KindName = 'drone' | 'lancer' | 'spinner' | 'dasher' | 'leech' | 'minelayer' | 'splitter' | 'splitter2' | 'splitter3' | 'raider' | 'sower' | 'lattice' | 'strafer' | 'warden';

export interface PlayerView {
  u: THREE.Vector3;
  /** Heading: waves hold station relative to it. */
  f: THREE.Vector3;
  speed: number;
  alt: number;
  pos: THREE.Vector3;
  /** Hull below full: carriers that would patch you up show (and drop) a repair instead. */
  hurt: boolean;
  /** How much you still want a weapon (1 none of it .. 0 full): carriers of a full one carry nothing. */
  need(m: Mod): number;
  /** How often a carrier here gets to carry its own weapon: 0 if it doesn't reach this world, less than 1 in a hollow if you haven't discovered it. */
  carries(m: Mod): number;
  /** A weapon you want, of those to be had on this world (see weaponsOn). */
  pick(): Mod | null;
  /** No new weapons on offer for now (just after catching a spilt one). */
  dry: boolean;
}

export interface EnemyEvents {
  score(points: number, at: THREE.Vector3): void;
  hurt(): void;
  /** `carry`: the pickup it was showing (and so drops), if any. */
  killed(kind: KindName, at: THREE.Vector3, carry: PickupKind | null): void;
  /** Something fired at you (for sound): where from, whether it's a bursting orb, and the shooter's velocity if it moves. */
  fired?(at: THREE.Vector3, orb: boolean, vel?: THREE.Vector3): void;
  /** An orb burst into its ring. */
  burst?(at: THREE.Vector3): void;
  /** A shot of yours landed without killing. */
  struck?(at: THREE.Vector3, vel: THREE.Vector3): void;
  /** A wave is about to arrive (warn), has arrived (start) or has been wiped out (clear). */
  wave?(event: 'warn' | 'start' | 'clear', n: number, at: THREE.Vector3, color: number, fast: boolean): void;
}

export interface Enemy {
  id: number;
  kind: Kind;
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  pos: THREE.Vector3;
  age: number;
  hp: number;
  flash: number; // hit flash timer
  tele: boolean; // telegraphing an attack
  phase: string;
  t: number; // phase timer
  cd: number; // shot cooldown
  n: number; // counter
  spin: number; // pattern angle
  mesh: THREE.Group;
  edges: THREE.LineBasicMaterial;
  base: THREE.Color;
  /** The weapon this one will drop, rolled at spawn; the pickup rides overhead until then. */
  carry: Mod | null;
  /** A wave member that's been behind you and isn't clear ahead yet: it can't ram you. */
  passing?: boolean;
  /** Rolled at spawn: while you're hurt, this carrier holds a repair instead of its weapon. */
  repair: boolean;
  /** What its badge shows right now (and what it will drop). */
  shown: PickupKind | null;
  badge: THREE.Group | null;
  /** Free velocity (a tangent), for enemies that fly by steering forces rather than heading. */
  vel: THREE.Vector3;
  /** Its velocity through the world, however it flies (measured, for sound). */
  moving: THREE.Vector3;
  /** Formation slot in a wave. */
  slot: number;
}

export interface FireOpts {
  speed: number;
  accel?: number; // units/s²
  curve?: number; // rad/s yaw while flying
  /** Exploding orb: when the fuse runs out (or the player comes within `prox`) it bursts into a ring. */
  burst?: { n: number; speed: number; curve?: number };
  fuse?: number;
  prox?: number;
  /** Seconds in flight (default CFG.enemies.bulletLife). */
  life?: number;
  /** Skip the firing-slot queue (waves). */
  free?: boolean;
  /** Hardened: only a pierce shot knocks it out. */
  hard?: boolean;
}

interface Kind {
  name: KindName;
  color: number;
  hp: number;
  score: number;
  radius: number;
  geo: () => THREE.BufferGeometry;
  tumble?: boolean; // free-spinning mesh instead of facing heading
  /** Keeps its own altitude rather than drifting toward yours. */
  ownAlt?: boolean;
  /** Share of the roster's count this enemy takes up (default 1). Swarmers are cheap. */
  cost?: number;
  /** Spawn this many at once, as a pack. */
  pack?: number;
  /** A wave member: flies in a squadron, all its behaviour in waves.ts. */
  wave?: boolean;
  /** Called when killed by the player (not when it rams you). */
  onDeath?(e: Enemy, F: EnemyField): void;
  init(e: Enemy): void;
  update(e: Enemy, F: EnemyField, dt: number): void;
}

const TAU = Math.PI * 2;
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const leadU = new THREE.Vector3();

// ------------------------------------------------------------------ kinds

export const KINDS: Record<KindName, Kind> = {
  /** Slow homer. Occasional single aimed shot. */
  drone: {
    name: 'drone', color: 0xff3cc8, hp: 1, score: 100, radius: 1.6, tumble: true,
    geo: () => new THREE.OctahedronGeometry(1.1),
    init(e) { e.t = 1 + Math.random() * 2; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      F.steer(e, aim, 1.4, dt);
      F.move(e, 12, dt);
      e.t -= dt;
      if (e.t <= 0) {
        e.t = 2.2 + Math.random() * 1.2;
        if (F.inRange(e)) F.fire(e, aim, { speed: 24 });
      }
    },
  },

  /** Keeps a standoff distance, telegraphs, then fires two 5-way fans. */
  lancer: {
    name: 'lancer', color: 0xff5040, hp: 3, score: 250, radius: 1.8,
    geo: () => new THREE.OctahedronGeometry(1).scale(0.7, 0.5, 2.2),
    init(e) { e.phase = 'move'; e.t = 1.5 + Math.random() * 2; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      const d = F.arc(e);
      if (e.phase === 'move') {
        if (d > 55) { F.steer(e, aim, 2, dt); F.move(e, 16, dt); }
        else if (d < 35) { F.steer(e, v2.copy(aim).negate(), 2, dt); F.move(e, 14, dt); }
        else { F.steer(e, v2.crossVectors(aim, e.u), 2, dt); F.move(e, 8, dt); }
        e.t -= dt;
        if (e.t <= 0 && F.inRange(e)) { e.phase = 'aim'; e.t = 0.6; e.tele = true; }
      } else if (e.phase === 'aim') {
        F.steer(e, aim, 8, dt);
        e.t -= dt;
        if (e.t <= 0) { e.phase = 'fire'; e.tele = false; e.n = 2; e.cd = 0; }
      } else {
        F.steer(e, aim, 3, dt);
        e.cd -= dt;
        if (e.cd <= 0) {
          for (let k = -2; k <= 2; k++) F.fire(e, F.rotate(e, aim, k * 0.2, v2), { speed: 28 });
          e.cd = 0.24;
          if (--e.n <= 0) { e.phase = 'move'; e.t = 2 + Math.random() * 1.5; }
        }
      }
    },
  },

  /** Sits back and sprays a rotating 3-arm spiral of slow, curving bullets. */
  spinner: {
    name: 'spinner', color: 0xb070ff, hp: 6, score: 400, radius: 2.2,
    geo: () => new THREE.TorusGeometry(1.6, 0.45, 4, 8).rotateX(Math.PI / 2),
    init(e) { e.phase = 'rest'; e.t = 1 + Math.random() * 2; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      const d = F.arc(e);
      e.mesh.rotateY(dt * (e.phase === 'spin' ? 6 : 1));
      if (e.phase === 'rest') {
        if (d > 70) { F.steer(e, aim, 1, dt); F.move(e, 6, dt); }
        else if (d < 45) { F.steer(e, v2.copy(aim).negate(), 1, dt); F.move(e, 6, dt); }
        e.t -= dt;
        e.tele = e.t < 0.5 && F.inRange(e);
        if (e.t <= 0 && F.inRange(e)) { e.phase = 'spin'; e.t = 2.4; e.cd = 0; e.tele = false; }
      } else {
        e.cd -= dt;
        if (e.cd <= 0) {
          for (let arm = 0; arm < 3; arm++) {
            F.fire(e, F.rotate(e, e.f, e.spin + (arm * TAU) / 3, v2), { speed: 15, curve: 0.35 });
          }
          e.spin += 0.33;
          e.cd = 0.09;
        }
        e.t -= dt;
        if (e.t <= 0) { e.phase = 'rest'; e.t = 1.8; }
      }
    },
  },

  /** Circles you, flashes, then dashes in a straight line. No bullets — pure pressure. */
  dasher: {
    name: 'dasher', color: 0xff2060, hp: 1, score: 150, radius: 1.4,
    geo: () => new THREE.ConeGeometry(0.8, 2.2, 3).rotateX(-Math.PI / 2),
    init(e) { e.phase = 'orbit'; e.t = 2 + Math.random() * 2; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      const d = F.arc(e);
      if (e.phase === 'orbit') {
        // tangential circling plus a radial correction toward a 28-unit orbit
        v2.crossVectors(aim, e.u).addScaledVector(aim, (d - 28) / 15).normalize();
        F.steer(e, v2, 3, dt);
        F.move(e, 22, dt);
        e.t -= dt;
        if (e.t <= 0 && d < 60 && F.canFire) { e.phase = 'tele'; e.t = 0.5; e.tele = true; }
      } else if (e.phase === 'tele') {
        F.steer(e, aim, 10, dt);
        e.t -= dt;
        if (e.t <= 0) { e.phase = 'dash'; e.t = 1.1; e.tele = false; }
      } else if (e.phase === 'dash') {
        F.move(e, 65, dt);
        e.t -= dt;
        if (e.t <= 0) { e.phase = 'orbit'; e.t = 2.5 + Math.random() * 1.5; }
      }
    },
  },

  /** Swarm chaser: packs drift until you're near, then come at you in a weaving rush. Rams, never shoots. */
  leech: {
    name: 'leech', color: 0xff3cc8, hp: 1, score: 60, radius: 1.1, cost: 0.3, pack: 6,
    geo: () => new THREE.TetrahedronGeometry(0.75),
    init(e) { e.phase = 'drift'; e.t = 0.6 + Math.random() * 0.8; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      const d = F.arc(e);
      if (e.phase === 'drift') {
        // Drift your way in a loose meander, then commit.
        F.steer(e, F.rotate(e, aim, Math.sin(e.age * 0.8 + e.spin) * 0.7, v2), 1.2, dt);
        F.move(e, 15, dt);
        e.t -= dt;
        if (e.t <= 0 && d < 105 && F.canFire) e.phase = 'rush';
      } else {
        // Each one weaves on its own phase, so the pack spreads into a net rather than a line.
        F.steer(e, F.rotate(e, aim, Math.sin(e.age * 4 + e.spin) * 0.55, v2), 3.2, dt);
        F.move(e, d < 12 ? 34 : 29, dt);
        if (d > 130) e.phase = 'drift';
      }
    },
  },

  /** Wanders across your path seeding mines, and lobs orbs that burst into rings. */
  minelayer: {
    name: 'minelayer', color: 0xffb030, hp: 4, score: 300, radius: 2.0,
    geo: () => new THREE.CylinderGeometry(1.5, 1.5, 0.7, 6),
    init(e) { e.cd = 1 + Math.random(); e.t = 2 + Math.random() * 2; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      const d = F.arc(e);
      // Cut across in front of the player rather than chasing: steer to a point off to one side.
      const side = Math.sin(e.age * 0.35 + e.spin) > 0 ? 1 : -1;
      if (d > 75) F.steer(e, aim, 1.5, dt);
      else F.steer(e, F.rotate(e, aim, side * 1.35, v2), 1.2, dt);
      F.move(e, d > 75 ? 22 : 15, dt);
      e.mesh.rotateY(dt * 1.5);
      if (!F.canFire) return;
      e.cd -= dt;
      if (e.cd <= 0) {
        e.cd = 1.1 + Math.random() * 0.5;
        if (d < 120) F.fire(e, e.f, { speed: 0, fuse: 5 + Math.random() * 2, prox: 7, burst: { n: 10, speed: 13 } });
      }
      e.t -= dt;
      e.tele = e.t < 0.4 && F.inRange(e);
      if (e.t <= 0) {
        e.t = 3.2 + Math.random() * 1.5;
        if (F.inRange(e)) F.fire(e, aim, { speed: 22, accel: -8, fuse: 1.5, burst: { n: 8, speed: 16 } });
      }
    },
  },

  /** Big slow lump. Breaks into two smaller, faster pieces when killed; they break again. */
  splitter: {
    name: 'splitter', color: 0xd8d8ff, hp: 5, score: 200, radius: 2.8,
    geo: () => new THREE.IcosahedronGeometry(2.2, 0), tumble: true,
    init(e) { e.t = 2 + Math.random() * 2; },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      F.steer(e, aim, 0.8, dt);
      F.move(e, F.arc(e) > 60 ? 16 : 9, dt); // closes the gap, then lumbers
      e.t -= dt;
      e.tele = e.t < 0.4 && F.inRange(e);
      if (e.t <= 0) {
        e.t = 2.6 + Math.random();
        if (F.inRange(e)) for (let k = -1; k <= 1; k++) F.fire(e, F.rotate(e, aim, k * 0.3, v2), { speed: 18 });
      }
    },
    onDeath(e, F) { F.split(e, 'splitter2', 2); },
  },
  splitter2: {
    name: 'splitter2', color: 0xd8d8ff, hp: 2, score: 120, radius: 1.9, cost: 0.4,
    geo: () => new THREE.IcosahedronGeometry(1.4, 0), tumble: true,
    init(e) { e.t = 1.5 + Math.random(); },
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      F.steer(e, F.rotate(e, aim, Math.sin(e.age * 2 + e.spin) * 0.6, v2), 1.6, dt);
      F.move(e, 16, dt);
      e.t -= dt;
      if (e.t <= 0) { e.t = 2 + Math.random(); if (F.inRange(e)) F.fire(e, aim, { speed: 22 }); }
    },
    onDeath(e, F) { F.split(e, 'splitter3', 2); },
  },
  splitter3: {
    name: 'splitter3', color: 0xd8d8ff, hp: 1, score: 80, radius: 1.2, cost: 0.2,
    geo: () => new THREE.IcosahedronGeometry(0.8, 0), tumble: true,
    init() {},
    update(e, F, dt) {
      const aim = F.aim(e, v1);
      F.steer(e, F.rotate(e, aim, Math.sin(e.age * 4 + e.spin) * 0.5, v2), 2.6, dt);
      F.move(e, 26, dt);
    },
  },

  // Wave members: they fly in squadrons ahead of you (see waves.ts), one kind per wing; the wing sets
  // their colour, toughness and moves.
  raider: waveKind('raider', 0xffe040, 150, 1.8, () => new THREE.OctahedronGeometry(1).scale(1.6, 0.4, 1.1)),
  sower: waveKind('sower', 0xff9a30, 180, 1.9, () => new THREE.TorusGeometry(1.1, 0.4, 4, 6).rotateX(Math.PI / 2)),
  lattice: waveKind('lattice', 0x60e0ff, 200, 1.8, () => new THREE.BoxGeometry(1.5, 0.6, 1.5).rotateY(Math.PI / 4)),
  strafer: waveKind('strafer', 0xff4fa0, 90, 1.4, () => new THREE.OctahedronGeometry(1).scale(0.7, 0.35, 1.6)),
  warden: waveKind('warden', 0xff5050, 300, 2.4, () => new THREE.DodecahedronGeometry(1.5).scale(1.3, 0.6, 1.3)),
};

function waveKind(name: KindName, color: number, score: number, radius: number, geo: () => THREE.BufferGeometry): Kind {
  return {
    name, color, hp: 2, score, radius, geo, cost: 0, ownAlt: true, wave: true,
    init() {},
    update(e, F, dt) { F.waves.member(e, dt); },
  };
}

// ------------------------------------------------------------------ bullets

interface EBullet {
  owner: number;
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  altTarget: number;
  speed: number;
  accel: number;
  curve: number;
  life: number;
  pos: THREE.Vector3;
  /** Exploding orb (0 = plain bullet). Unique, so player shots can tell orbs apart. */
  orb: number;
  fuse: number;
  prox: number;
  burst: { n: number; speed: number; curve?: number } | null;
  /** Hardened: only a pierce shot knocks it out. */
  hard: boolean;
}

const ORB_COLOR = new THREE.Color(0xffb030);
const BULLET_COLOR = new THREE.Color(0xff8ad8);
const HARD_COLOR = new THREE.Color(0xff2a1a);

/**
 * Hardened fire: the share of shooters on a world of each tier that fire it. It's decided per shooter
 * (each enemy, turret or flak always fires one kind), so you can tell at a glance which streams your guns can clear.
 */
const HARD_SHARE = [0, 0.3, 0.5, 0.75];
function firesHard(owner: number, tier: number) {
  const h = (Math.imul(owner, 2654435761) >>> 0) / 4294967296;
  return h < (HARD_SHARE[Math.min(tier, HARD_SHARE.length - 1)] ?? 0);
}
const CANCEL_COLOR = new THREE.Color(0xffff66);

class EnemyBullets {
  readonly mesh: THREE.InstancedMesh;
  readonly orbMesh: THREE.InstancedMesh;
  /** Hardened bullets: bigger, red, solid. */
  readonly hardMesh: THREE.InstancedMesh;
  list: EBullet[] = [];
  private nextOrb = 1;
  private pending: EBullet[] = [];
  onBurst: ((at: THREE.Vector3) => void) | null = null;
  private pool: EBullet[] = [];
  private dummy = new THREE.Object3D();
  private q = new THREE.Quaternion();

  constructor(private max: number) {
    this.mesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.38, 0),
      new THREE.MeshBasicMaterial({ color: BULLET_COLOR }),
      max,
    );
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.orbMesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.75, 0),
      new THREE.MeshBasicMaterial({ color: ORB_COLOR, wireframe: true }),
      200,
    );
    this.orbMesh.count = 0;
    this.orbMesh.frustumCulled = false;
    this.hardMesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.62, 0),
      new THREE.MeshBasicMaterial({ color: HARD_COLOR }),
      max,
    );
    this.hardMesh.count = 0;
    this.hardMesh.frustumCulled = false;
  }

  spawn(owner: number, u: THREE.Vector3, f: THREE.Vector3, alt: number, altTarget: number, o: FireOpts) {
    if (this.list.length >= this.max) return;
    const b = this.pool.pop() ?? { owner: 0, u: new THREE.Vector3(), f: new THREE.Vector3(), alt: 0, altTarget: 0, speed: 0, accel: 0, curve: 0, life: 0, pos: new THREE.Vector3(), orb: 0, fuse: 0, prox: 0, burst: null, hard: false };
    b.owner = owner;
    b.u.copy(u);
    b.f.copy(f);
    b.alt = alt;
    b.altTarget = altTarget;
    b.speed = o.speed;
    b.accel = o.accel ?? 0;
    b.curve = o.curve ?? 0;
    b.life = o.life ?? CFG.enemies.bulletLife;
    b.burst = o.burst ?? null;
    b.orb = b.burst ? this.nextOrb++ : 0;
    b.fuse = o.fuse ?? 0;
    b.prox = o.prox ?? 0;
    b.hard = !!o.hard && !b.burst;
    if (b.burst) b.life = b.fuse;
    this.list.push(b);
  }

  removeAt(i: number) {
    const b = this.list[i];
    this.list[i] = this.list[this.list.length - 1];
    this.list.pop();
    this.pool.push(b);
  }

  clear() {
    while (this.list.length) this.removeAt(this.list.length - 1);
    this.mesh.count = 0;
    this.orbMesh.count = 0;
  }

  update(dt: number, body: Body, player: PlayerView, particles: Particles) {
    const spinAngle = performance.now() * 0.006;
    const pending = this.pending;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i];
      b.life -= dt;
      if (b.burst && (b.life <= 0 || (b.prox && b.pos.distanceTo(player.pos) < b.prox))) {
        // Hand the orb over to burst after this pass (spawning mid-loop would disturb it).
        this.list[i] = this.list[this.list.length - 1];
        this.list.pop();
        pending.push(b);
        continue;
      }
      if (b.life <= 0) { this.removeAt(i); continue; }
      b.speed = Math.max(0, b.speed + b.accel * dt);
      if (b.curve) {
        this.q.setFromAxisAngle(b.u, b.curve * dt);
        b.f.applyQuaternion(this.q);
      }
      b.alt += (b.altTarget - b.alt) * damp(5, dt);
      moveAlong(b.u, b.f, b.speed * dt, body.orbit(b.alt));
      body.worldPos(b.u, b.alt, b.pos);
    }
    for (const b of pending) {
      particles.burst(b.pos, ORB_COLOR, 24, 10, 0.4);
      this.onBurst?.(b.pos);
      const n = b.burst!.n;
      const a0 = Math.random() * TAU;
      for (let k = 0; k < n; k++) {
        v1.copy(b.f).applyAxisAngle(b.u, a0 + (k * TAU) / n);
        this.spawn(b.owner, b.u, v1, b.alt, player.alt, { speed: b.burst!.speed, curve: b.burst!.curve, life: CFG.enemies.burstLife });
      }
      this.pool.push(b);
    }
    pending.length = 0;

    let n = 0;
    let m = 0;
    let h = 0;
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i];
      this.dummy.position.copy(b.pos);
      if (b.burst) {
        // Orbs throb faster as the fuse runs down.
        const urgency = 1 + 6 / Math.max(0.3, b.life);
        this.dummy.rotation.set(spinAngle * 0.5, spinAngle * 0.3, 0);
        this.dummy.scale.setScalar(1 + 0.25 * Math.sin(performance.now() * 0.001 * urgency * 3));
        this.dummy.updateMatrix();
        if (m < 200) this.orbMesh.setMatrixAt(m++, this.dummy.matrix);
        continue;
      }
      this.dummy.rotation.set(spinAngle, spinAngle * 0.7, 0);
      const fade = Math.min(1, b.life * 2); // shrink out at end of life
      this.dummy.scale.setScalar(fade);
      this.dummy.updateMatrix();
      if (b.hard) this.hardMesh.setMatrixAt(h++, this.dummy.matrix);
      else this.mesh.setMatrixAt(n++, this.dummy.matrix);
    }
    this.hardMesh.count = h;
    this.hardMesh.instanceMatrix.needsUpdate = true;
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.orbMesh.count = m;
    this.orbMesh.instanceMatrix.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ field

export interface Roster {
  count: number;
  weights: Partial<Record<KindName, number>>;
  /** Squadrons that take station in front of you (see waves.ts). */
  waves?: WaveDef;
}

/** All enemies and enemy bullets on the current body. */
/** How far ahead of you a wave member has to get, coming from behind, before it can ram you again. */
const PASS_CLEAR = 10;

export class EnemyField {
  enemies: Enemy[] = [];
  readonly bullets = new EnemyBullets(CFG.enemies.maxBullets);
  canFire = false;
  readonly waves = new Waves(this);
  /** Every world in the system, for working out which wings can reach this one. */
  system: Body[] = [];

  private body: Body | null = null;
  private roster: Roster | null = null;
  private player!: PlayerView;
  private grace = 0;
  private nextId = 1;
  private nextCancel = 1;

  constructor(private scene: THREE.Scene, private particles: Particles, private events: EnemyEvents, private camera: THREE.Camera) {
    scene.add(this.bullets.mesh, this.bullets.orbMesh, this.bullets.hardMesh);
  }

  get count() { return this.enemies.length; }
  get world() { return this.body; }
  get view() { return this.player; }
  notifyWave(event: 'warn' | 'start' | 'clear', n: number, at: THREE.Vector3, color: number, fast = false) { this.events.wave?.(event, n, at, color, fast); }

  /** Roster load: swarmers and fragments count for less than a full enemy. */
  private load() {
    let n = 0;
    for (const e of this.enemies) n += e.kind.cost ?? 1;
    return n;
  }

  /**
   * Firing slots: only so many shooters (enemies, turrets, flak) can be firing at once; the rest hold
   * until one goes quiet. The world still looks hostile, but what can reach you at once is capped.
   * A shooter keeps its slot while it keeps firing (a burst, a fan) and gives it up after a pause.
   */
  private shooters = new Map<number, number>();
  private clock = 0;
  private slots = 4;
  mayFire(owner: number): boolean {
    const W = CFG.enemies.shooterHold;
    const last = this.shooters.get(owner);
    if (last !== undefined && this.clock - last < W) { this.shooters.set(owner, this.clock); return true; }
    let active = 0;
    for (const [o, t] of this.shooters) {
      if (this.clock - t < W) active++;
      else this.shooters.delete(o);
    }
    if (active >= this.slots) return false;
    this.shooters.set(owner, this.clock);
    return true;
  }

  /** Powerups this field still holds (a hollow's stock): it keeps that many of its enemies carrying. */
  prizes = 0;

  enter(body: Body, roster: Roster, player: PlayerView, prizes = 0) {
    this.prizes = prizes;
    this.slots = CFG.enemies.shooters + body.tier;
    this.shooters.clear();
    this.body = body;
    this.roster = roster;
    this.player = player;
    this.playerPrev = null;
    this.playerVel.set(0, 0, 0);
    this.grace = CFG.enemies.grace;
    this.waves.reset(roster.waves);
    this.fill();
  }

  clear() {
    for (const e of this.enemies) {
      this.particles.burst(e.pos, e.base, 12, 6);
      this.discard(e);
    }
    this.enemies = [];
    this.bullets.clear();
    this.waves.reset(null);
    this.body = null;
  }

  update(dt: number, canHurt: boolean) {
    const body = this.body;
    if (!body) return;
    const E = CFG.enemies;
    const p = this.player;
    this.grace -= dt;
    this.canFire = this.grace <= 0;
    this.clock += dt;
    // The player's drift over the surface (per second), for leading shots.
    if (dt > 0) {
      if (this.playerPrev) this.playerVel.subVectors(p.u, this.playerPrev).divideScalar(dt);
      this.playerPrev = (this.playerPrev ?? new THREE.Vector3()).copy(p.u);
    }

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.age += dt;
      e.kind.update(e, this, dt);
      if (!e.kind.ownAlt) e.alt += (p.alt - e.alt) * damp(0.4, dt);
      e.alt = THREE.MathUtils.clamp(e.alt, body.altMin, body.altMax);
      e.moving.copy(e.pos);
      body.worldPos(e.u, e.alt, e.pos);
      if (dt > 0) e.moving.subVectors(e.pos, e.moving).divideScalar(dt);

      e.mesh.position.copy(e.pos);
      if (e.kind.tumble) {
        e.mesh.rotation.y += dt * 2;
        e.mesh.rotation.x += dt * 1.3;
      } else if (e.kind.name !== 'spinner') {
        orient(e.mesh, body.upAt(e.u, v1), e.f);
      } else if (e.age < dt * 1.5) {
        orient(e.mesh, body.upAt(e.u, v1), e.f);
      }
      e.mesh.scale.setScalar(Math.min(1, e.age * 2));
      if (e.carry) {
        // What it holds follows your hull: a repair while you're hurt (if it rolled one), else its weapon.
        // A weapon you've since filled up is gone from it (it comes back if you lose a level).
        const want: PickupKind | null = e.repair && p.hurt ? 'hull' : p.need(e.carry) > 0 ? e.carry : null;
        if (want !== e.shown) {
          if (e.badge) { this.scene.remove(e.badge); disposeWire(e.badge); }
          e.badge = want ? pickupToken(want) : null;
          e.shown = want;
          if (e.badge) this.scene.add(e.badge);
        }
      }
      if (e.badge) {
        // The pickup itself rides above, along local up (so the enemy's body never hides it), moving as
        // it will once dropped: turning flat, breathing and bobbing. Only the loot frame waits for the drop.
        const up = body.upAt(e.u, v1);
        e.badge.position.copy(e.pos).addScaledVector(up, e.kind.radius + 1.6 + Math.sin(e.age * 3) * 0.3);
        e.badge.scale.setScalar(PICKUP_INFO[e.shown!].size * (1 + 0.08 * Math.sin(e.age * 4)) * Math.min(1, e.age * 2));
        poseToken(e.badge, e.age, tokenAxis(up, e.badge.position, this.camera));
      }

      e.flash -= dt;
      const blink = e.tele && Math.floor(e.age * 20) % 2 === 0;
      e.edges.color.copy(e.flash > 0 || blink ? WHITE : e.base);

      if (canHurt && e.age > 0.5 && !this.fromBehind(e) && e.pos.distanceTo(p.pos) < e.kind.radius + 0.8) {
        this.events.hurt();
        canHurt = false;
        this.kill(i, false);
      }
    }

    this.waves.update(dt);
    this.bullets.update(dt, body, p, this.particles);
    const hitR = E.bulletHitRadius;
    for (let i = this.bullets.list.length - 1; i >= 0; i--) {
      const b = this.bullets.list[i];
      if (canHurt && b.pos.distanceTo(p.pos) < (b.orb ? hitR + 0.5 : hitR)) {
        this.bullets.removeAt(i);
        this.events.hurt();
        canHurt = false;
        this.clearBulletsNear(p.pos, E.mercyRadius);
        break;
      }
    }

    if (this.roster && this.load() < this.roster.count && Math.random() < dt * E.respawnRate) this.spawnOne();
  }

  /** Player bullet test. Returns the id of the enemy hit (0 for none), skipping `ignore`. `pierce`: the shot can knock out hardened bullets. */
  hitTest(pos: THREE.Vector3, ignore?: Set<unknown>, pierce = false) {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.age > 0.3 && !ignore?.has(e.id) && pos.distanceTo(e.pos) < e.kind.radius) {
        this.damage(i, 1, pos);
        return e.id;
      }
    }
    // Orbs and mines can be shot out before they go off. Their ids are negative to keep them apart.
    // Plain bullets too: a shot that meets one knocks it out (and is spent), so firing ahead clears a way in.
    const list = this.bullets.list;
    for (let j = list.length - 1; j >= 0; j--) {
      const b = list[j];
      if (!b.orb && (!b.hard || pierce) && pos.distanceTo(b.pos) < CFG.enemies.shotCancelRadius) {
        this.particles.burst(b.pos, CANCEL_COLOR, 6, 5, 0.3);
        this.events.score(10, b.pos);
        this.bullets.removeAt(j);
        return -1e6 - this.nextCancel++;
      }
      if (b.orb && !ignore?.has(-b.orb) && pos.distanceTo(b.pos) < 1.4) {
        const id = -b.orb;
        this.particles.burst(b.pos, CANCEL_COLOR, 16, 8, 0.4);
        this.events.score(50, b.pos);
        this.bullets.removeAt(j);
        return id;
      }
    }
    return 0;
  }

  /** Shot splash: 1 damage to enemies in range, and cancels bullets inside it. */
  splash(pos: THREE.Vector3, r: number, skip = 0) {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.id !== skip && e.age > 0.3 && e.pos.distanceTo(pos) < r + e.kind.radius) this.damage(i, 1, e.pos);
    }
    const list = this.bullets.list;
    let cancelled = 0;
    for (let j = list.length - 1; j >= 0; j--) {
      if (list[j].pos.distanceTo(pos) < r) {
        this.particles.burst(list[j].pos, CANCEL_COLOR, 2, 4, 0.4);
        this.bullets.removeAt(j);
        cancelled++;
      }
    }
    if (cancelled) this.events.score(cancelled * 10, pos);
  }

  private damage(i: number, n: number, at: THREE.Vector3) {
    const e = this.enemies[i];
    e.hp -= n;
    e.flash = 0.06;
    if (e.hp <= 0) this.kill(i, true);
    else {
      this.particles.burst(at, e.base, 4, 6, 0.3);
      this.events.struck?.(at, e.moving);
    }
  }

  // ---- helpers used by kinds

  aim(e: Enemy, out: THREE.Vector3) {
    return tangentToward(e.u, this.player.u, out);
  }

  /** Aim where the player will be when a shot at `speed` gets there (near enough). */
  leadAim(e: Enemy, speed: number, out: THREE.Vector3) {
    const t = this.arc(e) / speed;
    leadU.copy(this.player.u).addScaledVector(this.playerVel, t).normalize();
    return tangentToward(e.u, leadU, out);
  }
  private playerPrev: THREE.Vector3 | null = null;
  private playerVel = new THREE.Vector3();

  /**
   * A wave member coming up from behind you (swinging back round to its slot ahead): it passes by rather
   * than rams you, since you can't see it coming. That holds until it's well out in front again: one that's
   * just overtaken is still on top of you.
   */
  private fromBehind(e: Enemy) {
    if (!e.kind.wave) return false;
    const p = this.player;
    const ahead = tangentToward(p.u, v1.copy(e.u).sub(p.u), v1).dot(p.f) * this.arc(e);
    if (ahead < 0 || e.phase === 'return') e.passing = true;
    else if (ahead > PASS_CLEAR) e.passing = false;
    return !!e.passing;
  }

  /** Arc distance to the player along the surface. */
  arc(e: Enemy) {
    const c = THREE.MathUtils.clamp(e.u.dot(this.player.u), -1, 1);
    return Math.acos(c) * this.body!.orbit(e.alt);
  }

  /** Arc distance from e to a surface direction u, at e's altitude. */
  arcTo(e: Enemy, u: THREE.Vector3) {
    return Math.acos(THREE.MathUtils.clamp(e.u.dot(u), -1, 1)) * this.body!.orbit(e.alt);
  }

  inRange(e: Enemy) {
    return this.canFire && this.arc(e) < CFG.enemies.fireRange;
  }

  steer(e: Enemy, dir: THREE.Vector3, rate: number, dt: number) {
    e.f.lerp(dir, damp(rate, dt));
    orthonormalize(e.u, e.f);
  }

  move(e: Enemy, speed: number, dt: number) {
    moveAlong(e.u, e.f, speed * dt, this.body!.orbit(e.alt));
  }

  /** Rotate a tangent direction at e.u by `angle` (positive = left). */
  rotate(e: Enemy, dir: THREE.Vector3, angle: number, out: THREE.Vector3) {
    return out.copy(dir).applyAxisAngle(e.u, angle);
  }

  /** Break `e` into `n` pieces of `kind`, scattering sideways from its heading. */
  split(e: Enemy, kind: KindName, n: number) {
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n - 0.5) * 2.2 + (Math.random() - 0.5) * 0.4;
      const f = e.f.clone().applyAxisAngle(e.u, a + Math.PI / 2 * (k % 2 ? 1 : -1) * 0.5);
      const u = e.u.clone();
      moveAlong(u, f.clone(), KINDS[kind].radius * 1.2, this.body!.orbit(e.alt));
      this.spawnAt(KINDS[kind], u, tangentToward(u, f, new THREE.Vector3()), e.alt, 0.35);
    }
  }

  fire(e: Enemy, dir: THREE.Vector3, o: FireOpts) {
    // Mines (dropped, not fired) don't need a slot.
    // Waves are the set-piece: they don't queue for a firing slot.
    if (o.speed > 0 && !o.free && !this.mayFire(e.id)) return;
    this.bullets.spawn(e.id, e.u, dir, e.alt, this.player.alt, this.harden(e.id, o));
    this.events.fired?.(e.pos, !!o.burst, e.moving);
  }

  /** Fire on behalf of something that isn't an enemy (ground turrets). Owner ids < 0 by convention. */
  fireFrom(owner: number, u: THREE.Vector3, dir: THREE.Vector3, alt: number, o: FireOpts) {
    if (!this.mayFire(owner)) return;
    this.bullets.spawn(owner, u, dir, alt, this.player.alt, this.harden(owner, o));
    if (this.body) this.events.fired?.(this.body.worldPos(u, alt, v1), !!o.burst);
  }

  /** Moving shots from a shooter that fires hardened bullets come out hardened (mines and orbs never do). */
  private harden(owner: number, o: FireOpts): FireOpts {
    if (o.speed <= 0 || o.burst || !this.body || !firesHard(owner, this.body.tier)) return o;
    return { ...o, hard: true };
  }

  /** Bullet cancel: an owner's bullets in flight turn into points. */
  cancelBullets(owner: number, at: THREE.Vector3) {
    let cancelled = 0;
    const list = this.bullets.list;
    for (let j = list.length - 1; j >= 0; j--) {
      if (list[j].owner !== owner) continue;
      this.particles.burst(list[j].pos, CANCEL_COLOR, 3, 4, 0.5);
      this.bullets.removeAt(j);
      cancelled++;
    }
    if (cancelled) this.events.score(cancelled * 10, at);
  }

  /** Bomb blast: kills enemies and cancels any bullets inside the radius. */
  blast(pos: THREE.Vector3, r: number) {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      if (this.enemies[i].pos.distanceTo(pos) < r + this.enemies[i].kind.radius) this.kill(i, true);
    }
    let cancelled = 0;
    const list = this.bullets.list;
    for (let j = list.length - 1; j >= 0; j--) {
      if (list[j].pos.distanceTo(pos) < r) {
        this.particles.burst(list[j].pos, CANCEL_COLOR, 3, 4, 0.5);
        this.bullets.removeAt(j);
        cancelled++;
      }
    }
    if (cancelled) this.events.score(cancelled * 10, pos);
  }

  // ---- internals

  private kill(i: number, scored: boolean) {
    const e = this.enemies[i];
    this.particles.burst(e.pos, e.base, 40, 14);
    this.discard(e);
    this.enemies.splice(i, 1);
    if (!scored) return;
    this.events.score(e.kind.score, e.pos);
    this.events.killed(e.kind.name, e.pos, e.shown);
    this.cancelBullets(e.id, e.pos);
    e.kind.onDeath?.(e, this);
  }

  private discard(e: Enemy) {
    this.scene.remove(e.mesh);
    disposeWire(e.mesh);
    if (e.badge) {
      this.scene.remove(e.badge);
      disposeWire(e.badge);
    }
  }

  private clearBulletsNear(pos: THREE.Vector3, r: number) {
    const list = this.bullets.list;
    for (let j = list.length - 1; j >= 0; j--) {
      if (list[j].pos.distanceTo(pos) < r) {
        this.particles.burst(list[j].pos, BULLET_COLOR, 2, 3, 0.3);
        this.bullets.removeAt(j);
      }
    }
  }

  private fill() {
    if (!this.roster) return;
    while (this.load() < this.roster.count) this.spawnOne();
  }

  private pickKind(): Kind {
    const w = this.roster!.weights;
    const entries = Object.entries(w) as [KindName, number][];
    let r = Math.random() * entries.reduce((s, [, x]) => s + x, 0);
    for (const [name, x] of entries) {
      r -= x;
      if (r <= 0) return KINDS[name];
    }
    return KINDS[entries[0][0]];
  }

  /** A wave of `n` from this world's roster, spread round `u` between `minArc` and `maxArc` along the surface. */
  spawnNear(u: THREE.Vector3, n: number, minArc: number, maxArc: number) {
    const body = this.body;
    if (!body) return;
    for (let i = 0; i < n; i++) {
      const kind = this.pickKind();
      const dir = tangentToward(u, randomUnit(new THREE.Vector3()), new THREE.Vector3());
      const axis = new THREE.Vector3().crossVectors(u, dir).normalize();
      const at = u.clone().applyAxisAngle(axis, (minArc + Math.random() * (maxArc - minArc)) / body.radius);
      const alt = body.altMin + Math.random() * (body.altMax - body.altMin);
      this.spawnAt(kind, at, tangentToward(at, randomUnit(new THREE.Vector3()), new THREE.Vector3()), alt);
    }
  }

  private spawnOne() {
    const body = this.body!;
    const E = CFG.enemies;
    const p = this.player;
    const kind = this.pickKind();
    // Spawn on a ring around the player, at an arc distance along the surface.
    const dir = tangentToward(p.u, randomUnit(new THREE.Vector3()), new THREE.Vector3());
    const axis = new THREE.Vector3().crossVectors(p.u, dir).normalize();
    const arc = E.spawnMinDist + Math.random() * (E.spawnMaxDist - E.spawnMinDist);
    const u = p.u.clone().applyAxisAngle(axis, arc / body.radius);
    const f = tangentToward(u, randomUnit(new THREE.Vector3()), new THREE.Vector3());
    const alt = body.altMin + Math.random() * (body.altMax - body.altMin);
    const pack = kind.pack ?? 1;
    for (let k = 0; k < pack; k++) {
      // Pack members bunch up around the spawn point, all heading roughly the same way.
      const pu = u.clone();
      if (k > 0) moveAlong(pu, tangentToward(pu, randomUnit(new THREE.Vector3()), new THREE.Vector3()), 2 + Math.random() * 6, body.orbit(alt));
      this.spawnAt(kind, pu, tangentToward(pu, f, new THREE.Vector3()), alt);
    }
  }

  /** `color` tints this one away from its kind's own (a wave's wing colour). */
  spawnKind(name: KindName, u: THREE.Vector3, f: THREE.Vector3, alt: number, color?: number) {
    return this.spawnAt(KINDS[name], u, f, alt, 0, color);
  }

  private spawnAt(kind: Kind, u: THREE.Vector3, f: THREE.Vector3, alt: number, age = 0, color?: number) {
    const body = this.body!;
    const col = color ?? kind.color;
    const mesh = wire(sharedGeo(`enemy:${kind.name}`, kind.geo), col, 0.12);
    mesh.scale.setScalar(0.01);
    this.scene.add(mesh);
    // Carriers roll for their drop now, so the ones that will pay out can show it.
    let m = CARRIES[kind.name] ?? null;
    // A field with prizes (a hollow) keeps that many carriers about: any kind that can carry, while short.
    const short = this.prizes > this.enemies.filter((x) => x.carry).length;
    // Its own weapon isn't to be had here (or, in a hollow, not this time): nothing, or for a prize, another.
    const own = m ? this.player.carries(m) : 0;
    if (own < 1 && m && Math.random() >= own) m = short ? this.player.pick() : null;
    const need = m ? this.player.need(m) : 0;
    // Deeper worlds' carriers carry less often (a hollow's prize stock aside).
    const depth = CFG.power.dropByTier[Math.min(body.tier, CFG.power.dropByTier.length - 1)];
    const carry = m && Math.random() < (short ? need : this.player.dry ? 0 : (CFG.power.drop[kind.name] ?? 0) * need * depth) ? m : null;
    const repair = !!carry && Math.random() < CFG.power.hullChance;
    const shown: PickupKind | null = carry && (repair && this.player.hurt ? 'hull' : carry);
    const badge = shown ? pickupToken(shown) : null;
    if (badge) {
      badge.scale.setScalar(0.01);
      this.scene.add(badge);
    }
    const e: Enemy = {
      id: this.nextId++, kind, u, f, alt, pos: body.worldPos(u, alt, new THREE.Vector3()),
      age, hp: kind.hp, flash: 0, tele: false, phase: '', t: 0, cd: 0, n: 0, spin: Math.random() * TAU,
      mesh, edges: (mesh.children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial,
      base: new THREE.Color(col),
      carry, repair, shown, badge, vel: new THREE.Vector3(), moving: new THREE.Vector3(), slot: 0,
    };
    kind.init(e);
    this.enemies.push(e);
    return e;
  }
}

const WHITE = new THREE.Color(0xffffff);

