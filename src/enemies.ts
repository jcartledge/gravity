import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Particles } from './fx';
import { wire } from './meshes';
import { damp, moveAlong, orient, orthonormalize, randomUnit, tangentToward } from './sphere';

// Enemies live on a body's surface, like the player: unit up `u`, tangent heading `f`, altitude.
//
// Bullet rule ("your layer"): enemy bullets leave the enemy at its altitude, then ease to the
// player's altitude *at the moment of firing* and stay there. Patterns read as 2D on your layer,
// and changing altitude after a volley is a legitimate dodge.

export type KindName = 'drone' | 'lancer' | 'spinner' | 'dasher';

export interface PlayerView {
  u: THREE.Vector3;
  alt: number;
  pos: THREE.Vector3;
}

export interface EnemyEvents {
  score(points: number, at: THREE.Vector3): void;
  hurt(): void;
  killed(kind: KindName, at: THREE.Vector3): void;
}

interface Enemy {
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
}

export interface FireOpts {
  speed: number;
  accel?: number; // units/s²
  curve?: number; // rad/s yaw while flying
}

interface Kind {
  name: KindName;
  color: number;
  hp: number;
  score: number;
  radius: number;
  geo: () => THREE.BufferGeometry;
  tumble?: boolean; // free-spinning mesh instead of facing heading
  init(e: Enemy): void;
  update(e: Enemy, F: EnemyField, dt: number): void;
}

const TAU = Math.PI * 2;
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();

// ------------------------------------------------------------------ kinds

const KINDS: Record<KindName, Kind> = {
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

  /** Keeps a standoff distance, telegraphs, then fires three 5-way fans. */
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
        if (e.t <= 0) { e.phase = 'fire'; e.tele = false; e.n = 3; e.cd = 0; }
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
};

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
}

const BULLET_COLOR = new THREE.Color(0xff8ad8);
const CANCEL_COLOR = new THREE.Color(0xffff66);

class EnemyBullets {
  readonly mesh: THREE.InstancedMesh;
  list: EBullet[] = [];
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
  }

  spawn(owner: number, u: THREE.Vector3, f: THREE.Vector3, alt: number, altTarget: number, o: FireOpts) {
    if (this.list.length >= this.max) return;
    const b = this.pool.pop() ?? { owner: 0, u: new THREE.Vector3(), f: new THREE.Vector3(), alt: 0, altTarget: 0, speed: 0, accel: 0, curve: 0, life: 0, pos: new THREE.Vector3() };
    b.owner = owner;
    b.u.copy(u);
    b.f.copy(f);
    b.alt = alt;
    b.altTarget = altTarget;
    b.speed = o.speed;
    b.accel = o.accel ?? 0;
    b.curve = o.curve ?? 0;
    b.life = CFG.enemies.bulletLife;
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
  }

  update(dt: number, body: Body) {
    const spinAngle = performance.now() * 0.006;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i];
      b.life -= dt;
      if (b.life <= 0) { this.removeAt(i); continue; }
      b.speed += b.accel * dt;
      if (b.curve) {
        this.q.setFromAxisAngle(b.u, b.curve * dt);
        b.f.applyQuaternion(this.q);
      }
      b.alt += (b.altTarget - b.alt) * damp(5, dt);
      moveAlong(b.u, b.f, b.speed * dt, body.radius + b.alt);
      body.worldPos(b.u, b.alt, b.pos);
    }
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i];
      this.dummy.position.copy(b.pos);
      this.dummy.rotation.set(spinAngle, spinAngle * 0.7, 0);
      const fade = Math.min(1, b.life * 2); // shrink out at end of life
      this.dummy.scale.setScalar(fade);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.count = this.list.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ field

export interface Roster {
  count: number;
  weights: Partial<Record<KindName, number>>;
}

/** All enemies and enemy bullets on the current body. */
export class EnemyField {
  enemies: Enemy[] = [];
  readonly bullets = new EnemyBullets(CFG.enemies.maxBullets);
  canFire = false;

  private body: Body | null = null;
  private roster: Roster | null = null;
  private player!: PlayerView;
  private grace = 0;
  private nextId = 1;

  constructor(private scene: THREE.Scene, private particles: Particles, private events: EnemyEvents) {
    scene.add(this.bullets.mesh);
  }

  get count() { return this.enemies.length; }

  enter(body: Body, roster: Roster, player: PlayerView) {
    this.body = body;
    this.roster = roster;
    this.player = player;
    this.grace = CFG.enemies.grace;
    this.fill();
  }

  clear() {
    for (const e of this.enemies) {
      this.particles.burst(e.pos, e.base, 12, 6);
      this.scene.remove(e.mesh);
    }
    this.enemies = [];
    this.bullets.clear();
    this.body = null;
  }

  update(dt: number, canHurt: boolean) {
    const body = this.body;
    if (!body) return;
    const E = CFG.enemies;
    const p = this.player;
    this.grace -= dt;
    this.canFire = this.grace <= 0;

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.age += dt;
      e.kind.update(e, this, dt);
      e.alt += (p.alt - e.alt) * damp(0.4, dt);
      e.alt = THREE.MathUtils.clamp(e.alt, body.altMin, body.altMax);
      body.worldPos(e.u, e.alt, e.pos);

      e.mesh.position.copy(e.pos);
      if (e.kind.tumble) {
        e.mesh.rotation.y += dt * 2;
        e.mesh.rotation.x += dt * 1.3;
      } else if (e.kind.name !== 'spinner') {
        orient(e.mesh, e.u, e.f);
      } else if (e.age < dt * 1.5) {
        orient(e.mesh, e.u, e.f);
      }
      e.mesh.scale.setScalar(Math.min(1, e.age * 2));

      e.flash -= dt;
      const blink = e.tele && Math.floor(e.age * 20) % 2 === 0;
      e.edges.color.copy(e.flash > 0 || blink ? WHITE : e.base);

      if (canHurt && e.age > 0.5 && e.pos.distanceTo(p.pos) < e.kind.radius + 0.8) {
        this.events.hurt();
        canHurt = false;
        this.kill(i, false);
      }
    }

    this.bullets.update(dt, body);
    const hitR = E.bulletHitRadius;
    for (let i = this.bullets.list.length - 1; i >= 0; i--) {
      if (canHurt && this.bullets.list[i].pos.distanceTo(p.pos) < hitR) {
        this.bullets.removeAt(i);
        this.events.hurt();
        canHurt = false;
        this.clearBulletsNear(p.pos, E.mercyRadius);
        break;
      }
    }

    if (this.roster && this.enemies.length < this.roster.count && Math.random() < dt * E.respawnRate) this.spawnOne();
  }

  /** Player bullet test. Returns the id of the enemy hit (0 for none), skipping `ignore`. */
  hitTest(pos: THREE.Vector3, ignore?: Set<unknown>) {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.age > 0.3 && !ignore?.has(e.id) && pos.distanceTo(e.pos) < e.kind.radius) {
        this.damage(i, 1, pos);
        return e.id;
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
    else this.particles.burst(at, e.base, 4, 6, 0.3);
  }

  // ---- helpers used by kinds

  aim(e: Enemy, out: THREE.Vector3) {
    return tangentToward(e.u, this.player.u, out);
  }

  /** Arc distance to the player along the surface. */
  arc(e: Enemy) {
    const c = THREE.MathUtils.clamp(e.u.dot(this.player.u), -1, 1);
    return Math.acos(c) * (this.body!.radius + e.alt);
  }

  inRange(e: Enemy) {
    return this.canFire && this.arc(e) < CFG.enemies.fireRange;
  }

  steer(e: Enemy, dir: THREE.Vector3, rate: number, dt: number) {
    e.f.lerp(dir, damp(rate, dt));
    orthonormalize(e.u, e.f);
  }

  move(e: Enemy, speed: number, dt: number) {
    moveAlong(e.u, e.f, speed * dt, this.body!.radius + e.alt);
  }

  /** Rotate a tangent direction at e.u by `angle` (positive = left). */
  rotate(e: Enemy, dir: THREE.Vector3, angle: number, out: THREE.Vector3) {
    return out.copy(dir).applyAxisAngle(e.u, angle);
  }

  fire(e: Enemy, dir: THREE.Vector3, o: FireOpts) {
    this.bullets.spawn(e.id, e.u, dir, e.alt, this.player.alt, o);
  }

  /** Fire on behalf of something that isn't an enemy (ground turrets). Owner ids < 0 by convention. */
  fireFrom(owner: number, u: THREE.Vector3, dir: THREE.Vector3, alt: number, o: FireOpts) {
    this.bullets.spawn(owner, u, dir, alt, this.player.alt, o);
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
    this.scene.remove(e.mesh);
    this.enemies.splice(i, 1);
    if (!scored) return;
    this.events.score(e.kind.score, e.pos);
    this.events.killed(e.kind.name, e.pos);
    this.cancelBullets(e.id, e.pos);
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
    while (this.enemies.length < this.roster.count) this.spawnOne();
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
    const mesh = wire(kind.geo(), kind.color, 0.12);
    mesh.scale.setScalar(0.01);
    this.scene.add(mesh);
    const e: Enemy = {
      id: this.nextId++, kind, u, f, alt, pos: body.worldPos(u, alt, new THREE.Vector3()),
      age: 0, hp: kind.hp, flash: 0, tele: false, phase: '', t: 0, cd: 0, n: 0, spin: Math.random() * TAU,
      mesh, edges: (mesh.children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial,
      base: new THREE.Color(kind.color),
    };
    kind.init(e);
    this.enemies.push(e);
  }
}

const WHITE = new THREE.Color(0xffffff);
