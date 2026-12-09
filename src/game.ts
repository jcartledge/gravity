import * as THREE from 'three';
import { Body } from './body';
import { CFG } from './config';
import { Particles } from './fx';
import { Hud } from './hud';
import { Input } from './input';
import { bulletMesh, enemyMesh, ringMesh, rockMesh, shipMesh } from './meshes';
import { Rail, newFrame } from './rail';
import { damp, moveAlong, orient, orthonormalize, randomUnit, tangentToward, turn } from './sphere';

type Mode = 'surface' | 'transit';

interface SurfaceBullet {
  kind: 'surface';
  body: Body;
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  speed: number;
  life: number;
  mesh: THREE.Mesh;
}
interface FreeBullet {
  kind: 'free';
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mesh: THREE.Mesh;
}
type Bullet = SurfaceBullet | FreeBullet;

interface Enemy {
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  pos: THREE.Vector3;
  age: number;
  mesh: THREE.Group;
}

interface Rock {
  pos: THREE.Vector3;
  radius: number;
  spin: THREE.Vector3;
  mesh: THREE.Group;
}
interface Ring {
  dist: number;
  pos: THREE.Vector3;
  radius: number;
  passed: boolean;
  mesh: THREE.Group;
}

interface Transit {
  rail: Rail;
  target: Body;
  dist: number;
  speed: number;
  startSpeed: number;
  endSpeed: number;
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  rocks: Rock[];
  rings: Ring[];
  railDots: THREE.Points;
}

const COL = {
  ship: new THREE.Color(0x66ffff),
  enemy: new THREE.Color(0xff3cc8),
  rock: new THREE.Color(0xff6a3c),
  ring: new THREE.Color(0xffff66),
  bullet: new THREE.Color(0xfff6a0),
};

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();

export class Game {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private input = new Input();
  private hud = new Hud();
  private particles = new Particles();

  private bodies: Body[];
  private current: Body;
  private mode: Mode = 'surface';
  private transit: Transit | null = null;

  // ship state (surface frame) + render frame
  private shipMesh = shipMesh();
  private u = new THREE.Vector3(0, 1, 0);
  private f = new THREE.Vector3(0, 0, -1);
  private alt: number;
  private vAlt = 0;
  private speed: number = CFG.ship.speed;
  private roll = 0;
  private pos = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private up = new THREE.Vector3();
  private hull: number = CFG.ship.hull;
  private invuln = 0;

  private bullets: Bullet[] = [];
  private enemies: Enemy[] = [];
  private fireCd = 0;
  private charge = 0;
  private score = 0;

  private beacon = new THREE.Group();
  private camOffset = new THREE.Vector3(0, 3, 9);
  private camUp = new THREE.Vector3(0, 1, 0);
  private frame = newFrame();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(CFG.camera.fov, aspect, 0.1, 5000);

    this.bodies = [
      new Body({ name: 'Kettle', center: new THREE.Vector3(0, 0, 0), radius: 120, gravity: 1.0, color: 0x2affc0, detail: 18 }),
      new Body({ name: 'Halo', center: new THREE.Vector3(511, 133, -378), radius: 80, gravity: 2.2, color: 0xffa040, detail: 7 }),
    ];
    for (const b of this.bodies) this.scene.add(b.group);
    this.current = this.bodies[0];
    this.alt = (this.current.altMin + this.current.altMax) / 2;

    this.scene.add(this.shipMesh, this.particles.points, this.beacon);
    this.buildBeacon();
    this.spawnEnemiesToCount();
    this.hud.message(`orbit: ${this.current.name}`);
  }

  // ---------------------------------------------------------------- loop

  update(dt: number) {
    this.fireCd -= dt;
    this.invuln -= dt;

    if (this.mode === 'surface') this.updateSurface(dt);
    else this.updateTransit(dt);

    this.updateBullets(dt);
    if (this.mode === 'surface') this.updateEnemies(dt);
    this.particles.update(dt);
    this.updateShipVisual(dt);
    this.updateCamera(dt);
    this.updateHud(dt);
  }

  // ---------------------------------------------------------------- surface

  private updateSurface(dt: number) {
    const b = this.current;
    const inp = this.input;
    const S = CFG.ship;

    turn(this.u, this.f, -inp.steer * S.turnRate * dt);
    this.speed += ((inp.boost ? S.boostSpeed : S.speed) - this.speed) * damp(S.speedLerp, dt);
    moveAlong(this.u, this.f, this.speed * dt, b.radius + this.alt);

    // Launch window: the cap of the body facing the target.
    const target = this.targetBody();
    const charging = inp.charge && this.launchState() === 'ready';

    // Altitude: thrust vs. gravity, clamped to the band.
    const climb = charging ? 1 : inp.climb;
    this.vAlt += (climb * S.climbAccel - b.gravity * S.gravPull) * dt;
    this.vAlt *= Math.exp(-S.altDamping * dt);
    this.vAlt = THREE.MathUtils.clamp(this.vAlt, -S.maxClimbSpeed, S.maxClimbSpeed);
    this.alt += this.vAlt * dt;
    if (this.alt < b.altMin) { this.alt = b.altMin; this.vAlt = Math.max(0, this.vAlt); }
    if (this.alt > b.altMax) { this.alt = b.altMax; this.vAlt = Math.min(0, this.vAlt); }

    this.up.copy(this.u);
    this.fwd.copy(this.f);
    b.worldPos(this.u, this.alt, this.pos);

    this.charge = charging ? this.charge + dt / CFG.transfer.chargeTime : Math.max(0, this.charge - dt * 2);
    if (charging) {
      // engine flare while charging
      tmp2.copy(this.fwd).multiplyScalar(-20 - Math.random() * 20);
      this.particles.emit(this.pos, tmp2, COL.ring, 0.3, 4);
    }
    if (this.charge >= 1) {
      this.startTransit(target);
      return;
    }

    if (inp.fire && this.fireCd <= 0) {
      this.fireCd = S.fireInterval;
      for (const side of [-1, 1]) {
        const bu = this.u.clone();
        const bf = this.f.clone();
        // sidestep the muzzle by rotating around f
        const offset = (side * 0.7) / (b.radius + this.alt);
        const q = new THREE.Quaternion().setFromAxisAngle(bf, offset);
        bu.applyQuaternion(q);
        orthonormalize(bu, bf);
        this.addBullet({ kind: 'surface', body: b, u: bu, f: bf, alt: this.alt, speed: S.bulletSpeed + this.speed, life: S.bulletLife, mesh: bulletMesh() });
      }
    }

    this.beacon.visible = true;
    const pulse = 1 + Math.sin(performance.now() * 0.006) * 0.02;
    this.beacon.scale.setScalar(pulse);
  }

  /** In the cap facing the target, and heading roughly toward it (so the rail leaves along our heading). */
  private launchState(): 'none' | 'face' | 'ready' {
    const toTarget = tmp.copy(this.targetBody().center).sub(this.current.center).normalize();
    if (this.u.dot(toTarget) < Math.cos(THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg))) return 'none';
    if (this.u.dot(toTarget) > 0.995) return 'ready'; // dead centre: any heading works
    const along = tangentToward(this.u, toTarget, tmp2);
    return this.f.dot(along) > 0.3 ? 'ready' : 'face';
  }

  private targetBody() {
    // Only two bodies in the slice: the other one. Later: pick by aim.
    return this.bodies.find((b) => b !== this.current)!;
  }

  /** Visualise the launch window as a circle on the surface facing the target, plus a beam. */
  private buildBeacon() {
    this.beacon.clear();
    const b = this.current;
    const axis = tmp.copy(this.targetBody().center).sub(b.center).normalize().clone();
    const e1 = tangentToward(axis, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
    const e2 = new THREE.Vector3().crossVectors(axis, e1);
    const ang = THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg);
    const r = b.radius + 0.3;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 96; i++) {
      const t = (i / 96) * Math.PI * 2;
      pts.push(
        axis.clone().multiplyScalar(Math.cos(ang))
          .addScaledVector(e1, Math.sin(ang) * Math.cos(t))
          .addScaledVector(e2, Math.sin(ang) * Math.sin(t))
          .multiplyScalar(r),
      );
    }
    const mat = new THREE.LineBasicMaterial({ color: COL.ring, transparent: true, opacity: 0.6 });
    this.beacon.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat));
    const beam = [axis.clone().multiplyScalar(b.radius), axis.clone().multiplyScalar(b.radius + b.altMax * 3)];
    this.beacon.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(beam), mat));
    this.beacon.position.copy(b.center);
  }

  // ---------------------------------------------------------------- transit

  private startTransit(target: Body) {
    const T = CFG.transfer;
    this.charge = 0;
    this.mode = 'transit';
    this.beacon.visible = false;
    for (const e of this.enemies) {
      this.particles.burst(e.pos, COL.enemy, 12, 6);
      this.scene.remove(e.mesh);
    }
    this.enemies = [];
    this.clearBullets();

    const p0 = this.pos.clone();
    const uA = this.u.clone();
    const f0 = this.f.clone();
    const L = p0.distanceTo(target.center) * 0.35;

    // Arrive on the near side of the target, with some jitter.
    const uB = p0.clone().sub(target.center).normalize();
    const jitterAxis = tangentToward(uB, randomUnit(new THREE.Vector3()), new THREE.Vector3());
    uB.applyAxisAngle(jitterAxis, (Math.random() - 0.5) * 0.7).normalize();
    const p3 = target.worldPos(uB, target.altMax, new THREE.Vector3());
    const fArr = tangentToward(uB, f0, new THREE.Vector3());

    const p1 = p0.clone().addScaledVector(f0, L * 0.6);
    const p2 = p3.clone().addScaledVector(fArr, -L * 0.75);
    const rail = new Rail(p0, p1, p2, p3, uA, target.center);

    const tr: Transit = { rail, target, dist: 0, speed: this.speed, startSpeed: this.speed, endSpeed: CFG.ship.speed, ox: 0, oy: 0, vx: 0, vy: 0, rocks: [], rings: [], railDots: rail.dots(0x335555) };
    this.scene.add(tr.railDots);

    const fr = newFrame();
    const right = new THREE.Vector3();
    const place = (d: number, spread: number) => {
      rail.frameAt(d, fr);
      right.crossVectors(fr.tan, fr.up).normalize();
      const a = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.random()) * spread;
      return fr.pos.clone().addScaledVector(right, Math.cos(a) * rr).addScaledVector(fr.up, Math.sin(a) * rr);
    };

    const open0 = T.rampDist * 0.8;
    const open1 = rail.length - T.rampDist * 1.2;
    const rings = Math.max(1, Math.floor((open1 - open0) / T.ringSpacing));
    for (let i = 0; i < rings; i++) {
      const d = open0 + ((open1 - open0) * (i + 0.5)) / rings;
      const pos = place(d, T.strafeRadius * 0.7);
      const mesh = ringMesh(2.6);
      mesh.position.copy(pos);
      rail.frameAt(d, fr);
      orient(mesh, fr.up, fr.tan);
      this.scene.add(mesh);
      tr.rings.push({ dist: d, pos, radius: 2.6, passed: false, mesh });
    }
    const rocks = Math.floor((open1 - open0) * T.rocksPerUnit);
    for (let i = 0; i < rocks; i++) {
      const d = open0 + Math.random() * (open1 - open0);
      const radius = 0.8 + Math.random() * 1.4;
      const pos = place(d, T.strafeRadius * 1.1);
      const mesh = rockMesh(radius);
      mesh.position.copy(pos);
      this.scene.add(mesh);
      tr.rocks.push({ pos, radius, spin: randomUnit(new THREE.Vector3()).multiplyScalar(1 + Math.random() * 2), mesh });
    }

    this.transit = tr;
    this.particles.burst(this.pos, COL.ring, 60, 18, 0.9);
    this.hud.message(`burn → ${target.name}`);
  }

  private updateTransit(dt: number) {
    const tr = this.transit!;
    const T = CFG.transfer;
    const inp = this.input;

    // Speed eases from launch speed up to cruise, and back down to orbit speed on approach.
    const len = tr.rail.length;
    const inK = THREE.MathUtils.smoothstep(tr.dist, 0, T.rampDist);
    const outK = THREE.MathUtils.smoothstep(tr.dist, len - T.rampDist, len);
    const cruise = T.railSpeed * (inp.boost ? 1.35 : 1);
    const targetSpeed = THREE.MathUtils.lerp(THREE.MathUtils.lerp(tr.startSpeed, cruise, inK), tr.endSpeed, outK);
    tr.speed += (targetSpeed - tr.speed) * damp(4, dt);
    const railSpeed = tr.speed;
    tr.dist += railSpeed * dt;
    const fr = tr.rail.frameAt(tr.dist, this.frame);
    const right = tmp.crossVectors(fr.tan, fr.up).normalize();

    // Star-Fox-style strafing inside a circular corridor around the rail.
    const k = damp(T.strafeAccel, dt);
    tr.vx += (inp.steer * T.strafeSpeed - tr.vx) * k;
    tr.vy += (inp.climb * T.strafeSpeed - tr.vy) * k;
    tr.ox += tr.vx * dt;
    tr.oy += tr.vy * dt;
    // Corridor opens after launch and closes on approach so both ends meet the rail exactly.
    const maxR = T.strafeRadius * Math.min(inK, 1 - outK);
    const r = Math.hypot(tr.ox, tr.oy);
    if (r > maxR) {
      const s = maxR / Math.max(r, 1e-6);
      tr.ox *= s;
      tr.oy *= s;
    }

    this.pos.copy(fr.pos).addScaledVector(right, tr.ox).addScaledVector(fr.up, tr.oy);
    this.fwd.copy(fr.tan);
    this.up.copy(fr.up);
    this.roll += (-inp.steer * CFG.ship.rollMax - this.roll) * damp(8, dt);

    // speed streaks
    for (let i = 0; i < 3; i++) {
      tmp2.copy(randomUnit(new THREE.Vector3())).multiplyScalar(10 + Math.random() * 16).add(this.pos).addScaledVector(fr.tan, 60);
      this.particles.emit(tmp2, fr.tan.clone().multiplyScalar(-railSpeed * 0.6), COL.ship.clone().multiplyScalar(0.35), 0.5, 0);
    }

    if (inp.fire && this.fireCd <= 0) {
      this.fireCd = CFG.ship.fireInterval;
      for (const side of [-1, 1]) {
        const p = this.pos.clone().addScaledVector(right, side * 0.7);
        const v = fr.tan.clone().multiplyScalar(railSpeed + CFG.ship.bulletSpeed);
        this.addBullet({ kind: 'free', pos: p, vel: v, life: CFG.ship.bulletLife * 1.5, mesh: bulletMesh() });
      }
    }

    for (const ring of tr.rings) {
      ring.mesh.rotateZ(dt * 0.8);
      if (!ring.passed && tr.dist >= ring.dist) {
        ring.passed = true;
        if (this.pos.distanceTo(ring.pos) < ring.radius) {
          this.score += 250;
          this.particles.burst(ring.pos, COL.ring, 50, 10);
          this.hud.message('gate +250', 0.6);
        } else {
          ring.mesh.visible = false;
        }
      }
    }

    for (let i = tr.rocks.length - 1; i >= 0; i--) {
      const rock = tr.rocks[i];
      rock.mesh.rotation.x += rock.spin.x * dt;
      rock.mesh.rotation.y += rock.spin.y * dt;
      if (this.invuln <= 0 && this.pos.distanceTo(rock.pos) < rock.radius + 0.8) {
        this.hurt();
        this.destroyRock(i);
      }
    }

    if (tr.dist >= tr.rail.length) this.arrive();
  }

  private destroyRock(i: number) {
    const tr = this.transit!;
    const rock = tr.rocks[i];
    this.particles.burst(rock.pos, COL.rock, 30, 12);
    this.scene.remove(rock.mesh);
    tr.rocks.splice(i, 1);
  }

  private arrive() {
    const tr = this.transit!;
    const b = tr.target;
    for (const r of tr.rocks) this.scene.remove(r.mesh);
    for (const r of tr.rings) this.scene.remove(r.mesh);
    this.scene.remove(tr.railDots);
    this.transit = null;
    this.clearBullets();

    this.current = b;
    this.mode = 'surface';
    this.u.copy(this.pos).sub(b.center);
    this.alt = THREE.MathUtils.clamp(this.u.length() - b.radius, b.altMin, b.altMax);
    this.u.normalize();
    tangentToward(this.u, this.fwd, this.f);
    this.speed = tr.speed;
    // carry this frame's overshoot past the rail end so there's no stutter
    moveAlong(this.u, this.f, Math.max(0, tr.dist - tr.rail.length), b.radius + this.alt);
    this.vAlt = THREE.MathUtils.clamp(this.fwd.dot(this.u) * tr.speed, -CFG.ship.maxClimbSpeed, CFG.ship.maxClimbSpeed);
    b.worldPos(this.u, this.alt, this.pos);

    this.buildBeacon();
    this.spawnEnemiesToCount();
    this.particles.burst(this.pos, b.color, 40, 12);
    this.hud.message(`captured: ${b.name}`);
  }

  // ---------------------------------------------------------------- bullets

  private addBullet(b: Bullet) {
    this.scene.add(b.mesh);
    this.bullets.push(b);
  }

  private clearBullets() {
    for (const b of this.bullets) this.scene.remove(b.mesh);
    this.bullets = [];
  }

  private updateBullets(dt: number) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.life -= dt;
      if (b.kind === 'surface') {
        moveAlong(b.u, b.f, b.speed * dt, b.body.radius + b.alt);
        b.body.worldPos(b.u, b.alt, b.mesh.position);
        orient(b.mesh, b.u, b.f);
      } else {
        b.pos.addScaledVector(b.vel, dt);
        b.mesh.position.copy(b.pos);
        orient(b.mesh, this.up, tmp2.copy(b.vel).normalize());
      }

      let hit = false;
      if (b.kind === 'surface') {
        for (let j = this.enemies.length - 1; j >= 0; j--) {
          const e = this.enemies[j];
          if (e.age > 0.3 && b.mesh.position.distanceTo(e.pos) < CFG.enemies.hitRadius) {
            this.killEnemy(j);
            hit = true;
            break;
          }
        }
      } else if (this.transit) {
        const rocks = this.transit.rocks;
        for (let j = rocks.length - 1; j >= 0; j--) {
          if (b.pos.distanceTo(rocks[j].pos) < rocks[j].radius + 0.5) {
            this.score += 50;
            this.destroyRock(j);
            hit = true;
            break;
          }
        }
      }

      if (hit || b.life <= 0) {
        this.scene.remove(b.mesh);
        this.bullets.splice(i, 1);
      }
    }
  }

  // ---------------------------------------------------------------- enemies

  private spawnEnemiesToCount() {
    const b = this.current;
    const E = CFG.enemies;
    while (this.enemies.length < E.count) {
      // Spawn on a ring around the player, at an arc distance along the surface.
      const dir = tangentToward(this.u, randomUnit(new THREE.Vector3()), new THREE.Vector3());
      const axis = new THREE.Vector3().crossVectors(this.u, dir).normalize();
      const arc = E.spawnMinDist + Math.random() * (E.spawnMaxDist - E.spawnMinDist);
      const u = this.u.clone().applyAxisAngle(axis, arc / b.radius);
      const f = tangentToward(u, randomUnit(new THREE.Vector3()), new THREE.Vector3());
      const alt = b.altMin + Math.random() * (b.altMax - b.altMin);
      const mesh = enemyMesh();
      mesh.scale.setScalar(0.01);
      this.scene.add(mesh);
      this.enemies.push({ u, f, alt, pos: b.worldPos(u, alt, new THREE.Vector3()), age: 0, mesh });
    }
  }

  private updateEnemies(dt: number) {
    const b = this.current;
    const E = CFG.enemies;
    const dir = new THREE.Vector3();
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.age += dt;
      tangentToward(e.u, this.u, dir);
      e.f.lerp(dir, damp(E.turnRate, dt));
      orthonormalize(e.u, e.f);
      moveAlong(e.u, e.f, E.speed * dt, b.radius + e.alt);
      e.alt += (this.alt - e.alt) * damp(0.4, dt);
      b.worldPos(e.u, e.alt, e.pos);
      e.mesh.position.copy(e.pos);
      e.mesh.rotation.y += dt * 2;
      e.mesh.rotation.x += dt * 1.3;
      e.mesh.scale.setScalar(Math.min(1, e.age * 2));

      if (this.invuln <= 0 && e.age > 0.5 && e.pos.distanceTo(this.pos) < E.hitRadius + 0.8) {
        this.hurt();
        this.killEnemy(i);
      }
    }
    if (this.enemies.length < E.count && Math.random() < dt * 0.8) this.spawnEnemiesToCount();
  }

  private killEnemy(i: number) {
    const e = this.enemies[i];
    this.particles.burst(e.pos, COL.enemy, 40, 14);
    this.scene.remove(e.mesh);
    this.enemies.splice(i, 1);
    this.score += 100;
  }

  private hurt() {
    this.hull -= 1;
    this.invuln = CFG.ship.invuln;
    this.particles.burst(this.pos, COL.ship, 40, 10);
    if (this.hull <= 0) {
      this.hud.message('hull breach — reset', 2);
      this.hull = CFG.ship.hull;
      this.score = 0;
    }
  }

  // ---------------------------------------------------------------- view

  private updateShipVisual(dt: number) {
    if (this.mode === 'surface') {
      this.roll += (-this.input.steer * CFG.ship.rollMax - this.roll) * damp(6, dt);
    }
    this.shipMesh.position.copy(this.pos);
    orient(this.shipMesh, this.up, this.fwd);
    this.shipMesh.rotateZ(this.roll);
    this.shipMesh.rotateX(this.mode === 'surface' ? this.vAlt * 0.03 : this.transit!.vy * 0.012);
    this.shipMesh.visible = this.invuln <= 0 || Math.floor(this.invuln * 16) % 2 === 0;

    // engine trail
    tmp2.copy(this.fwd).multiplyScalar(-1.2).add(this.pos);
    if (Math.random() < 0.5) this.particles.emit(tmp2, this.fwd.clone().multiplyScalar(-4), COL.ship.clone().multiplyScalar(0.25), 0.12, 1);
  }

  private updateCamera(dt: number) {
    const C = CFG.camera;
    const desired = tmp.copy(this.fwd).multiplyScalar(-C.back).addScaledVector(this.up, C.up);
    const k = damp(this.mode === 'transit' ? C.lerp * 1.6 : C.lerp, dt);
    // Smooth the offset in a ship-relative way so speed never causes lag.
    this.camOffset.lerp(desired, k);
    this.camUp.lerp(this.up, k).normalize();
    this.camera.position.copy(this.pos).add(this.camOffset);
    this.camera.up.copy(this.camUp);
    this.camera.lookAt(tmp2.copy(this.pos).addScaledVector(this.fwd, C.lookAhead).addScaledVector(this.camUp, -C.lookDown));

    const fov = this.mode === 'transit' ? C.transitFov : C.fov + (this.speed - CFG.ship.speed) * 0.4;
    this.camera.fov += (fov - this.camera.fov) * damp(3, dt);
    this.camera.updateProjectionMatrix();
  }

  private updateHud(dt: number) {
    if (this.mode === 'surface') {
      const b = this.current;
      const target = this.targetBody();
      const ls = this.launchState();
      this.hud.update(dt, {
        bodyName: b.name,
        bodyInfo: `g ${b.gravity.toFixed(1)} · band ${b.altMin.toFixed(0)}–${b.altMax.toFixed(0)}`,
        alt: this.alt, altMin: b.altMin, altMax: b.altMax,
        score: this.score, hull: this.hull, hullMax: CFG.ship.hull,
        charge: this.charge,
        windowText: ls === 'ready' ? `launch window → ${target.name} · hold E` : ls === 'face' ? `launch window · turn toward ${target.name}` : '',
      });
    } else {
      const tr = this.transit!;
      this.hud.update(dt, {
        bodyName: `→ ${tr.target.name}`,
        bodyInfo: `transfer ${Math.round((tr.dist / tr.rail.length) * 100)}%`,
        alt: 0, altMin: 0, altMax: 1,
        score: this.score, hull: this.hull, hullMax: CFG.ship.hull,
        charge: tr.dist / tr.rail.length,
        windowText: '',
      });
    }
  }
}
