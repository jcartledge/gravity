import * as THREE from 'three';
import type { Body } from './body';
import type { Particles } from './fx';
import { sharedGeo, wire, disposeWire } from './meshes';
import { moveAlong, turn, tangentToward, orient, damp } from './sphere';

/**
 * The Core's boss: the Lattice, an abstract six-fold machine hanging over the core, stripped in three
 * stages. Every big attack is telegraphed, and the wind-up is the only time its weak points are open
 * (and the only time they come down into the band, where your shots fly).
 *
 * 1. Arms. Six jointed arms turn round the body. Furrow: some arms reach down, their tips glow, lanes
 *    are drawn on the ground, then beams plough along them. Each lost arm: the rest turn faster, the
 *    warning is shorter and more arms fire at once.
 * 2. Shell. Two counter-rotating rings of plates. Quake: the body slams down to the band, the shell
 *    parts and four nodes show; a shock ring rolls out across the ground. Fly through its gap. Each lost
 *    node: the shell stays down for less, the ring rolls faster, with fewer and narrower gaps.
 * 3. Core. Lance: the core comes down and charges while a target ring follows you, then a pillar lands
 *    on it. Two ways out: once it locks, the ring stops following, so turn away; or hit the core hard
 *    enough any time before it lands and the charge breaks (its three lens triangles go out one by one as
 *    you do) and it staggers, wide open. Weaker, it fires two.
 */

type V3 = THREE.Vector3;

export interface LatticeHost {
  /** Hurt the player (the host checks invulnerability). */
  hurt(): void;
  shout(text: string): void;
  /** The core's strike: a ring closes on `u` and a pillar from `src` lands there after T. */
  strike(u: V3, src: V3, T: number, r: number): void;
  clearStrikes(): void;
  /** A shot bit into an open part at `at`. `loss` 0..1: how much of the part is gone. */
  struck(at: V3, loss: number, core: boolean): void;
  /** A shot glanced off armour. */
  blocked(at: V3): void;
  /** The lance has locked on `u`: it no longer follows you. */
  locked(u: V3): void;
  /** Lens triangle `n` (0..2) knocked out of the lance's charge. */
  cracked(n: number, at: V3): void;
  /** The charge is broken and the core is wide open. */
  staggered(at: V3): void;
  /** A part breaks (sound, shake, score). */
  broke(at: V3, pts: number, big: boolean): void;
  /** A charge-up sound lasting T. */
  charge(T: number, at: V3): void;
  /** A heavy landing (shake and sound). */
  slam(at: V3): void;
  /** Aimed fire from the boss, as a ground turret would. */
  fire(u: V3, dir: V3, alt: number, speed: number): void;
  /** One stage is gone (the next starts). */
  stageDown(next: number, at: V3): void;
  /** The last of it: the host does the death and the win. */
  dead(at: V3): void;
}

export interface LatticePlayer {
  u: V3;
  f: V3;
  alt: number;
  speed: number;
  pos: V3;
  /** Able to be hit and worth attacking (not dead, not out of body). */
  live: boolean;
}

/** Pale edges over black fills: dark shapes against the Core's bright sky. */
const COOL = new THREE.Color(0xf0e6ff);
const HOT = new THREE.Color(0xff2d6a);
const WHITE = new THREE.Color(0xffffff);
const GOLD = new THREE.Color(0xffcf5a);

/** Local unit, and the hit points of each weak point. */
const S = 1.6;
const HP = { tip: 20, node: 40, core: 340 };
const PTS = { tip: 1500, node: 2000, core: 10000 };
/**
 * Damage a charging core must take to stagger, and how much more each time after. Your bare guns do 25 a
 * second, and the core is down in reach for about the last two seconds of a full charge.
 */
const STAGGER = 26;
const STAGGER_MORE = 6;
/** Seconds between the lance locking and landing: time to see it, turn, and be clear. The second of a pair is quicker. */
const LOCK = 1.15;
const LOCK_AGAIN = 0.95;
/** How far in front of you it holds station. */
const AHEAD = 36;

interface Part {
  g: THREE.Group;
  mat: THREE.LineBasicMaterial;
  fill: THREE.MeshBasicMaterial;
  /** World position and hit radius. */
  pos: V3;
  r: number;
  hp: number;
  max: number;
  alive: boolean;
  /** Takes damage (glowing) or shrugs shots off. */
  open: boolean;
  flash: number;
}

interface Arm {
  base: number;
  segs: Part[];
  knuckles: Part[];
  tip: Part;
  /** 0 idle .. 1 reaching down to its lane. */
  reach: number;
  goal: V3;
}

interface Plate { p: Part; ring: number; a: number }

type Attack =
  | { k: 'furrow'; t: number; warn: number; fire: number; arms: Arm[]; xs: number[]; line: THREE.LineSegments[]; beam: THREE.Mesh[] }
  | { k: 'quake'; t: number; warn: number; down: number; gaps: number[]; gw: number; speed: number; r: number[]; prev: number[] }
  | { k: 'lance'; t: number; warn: number; lock: number; dmg: number; tgt: V3; locked: boolean; again: boolean }
  | { k: 'stagger'; t: number };

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
const q1 = new THREE.Quaternion();
const pF = new THREE.Vector3(), pR = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

const lineMat = (c: THREE.ColorRepresentation, o = 1) =>
  new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false });
const glowMat = (c: THREE.ColorRepresentation, o: number) =>
  new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false });

const GEO = {
  box: () => sharedGeo('lat-box', () => new THREE.BoxGeometry(1, 1, 1)),
  oct: () => sharedGeo('lat-oct', () => new THREE.OctahedronGeometry(1, 0)),
  ico: () => sharedGeo('lat-ico', () => new THREE.IcosahedronGeometry(1, 0)),
  plate: () => sharedGeo('lat-plate', () => new THREE.BoxGeometry(1.9, 0.9, 0.7)),
};

function makePart(geo: THREE.BufferGeometry, r: number, hp = 0): Part {
  const g = wire(geo, COOL, 0);
  const mat = (g.children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial;
  const fill = (g.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
  return { g, mat, fill, pos: new THREE.Vector3(), r, hp, max: hp, alive: true, open: false, flash: 0 };
}

export class Lattice {
  /** 0 arms, 1 shell, 2 core, 3 dying. */
  stage = 0;
  /** 0..1: how much of it is gone, and how hard it's pushing. */
  danger = 0;
  /** Ground point under it. */
  readonly u = new THREE.Vector3();
  /** Where its body is. */
  get pos(): Readonly<V3> { return this.center; }

  private root = new THREE.Group();
  private frame = new THREE.Group();
  private center = new THREE.Vector3();
  private face = new THREE.Vector3();
  private alt: number;
  private arms: Arm[] = [];
  private spin = 0;
  private plates: Plate[] = [];
  private shellSpin = [0, 0];
  private shellOpen = 0;
  private nodes: Part[] = [];
  private core: Part;
  private coreGlow: THREE.Mesh;
  private tris: THREE.LineLoop[] = [];
  private triHolders: THREE.Group[] = [];
  private ringLines: THREE.LineSegments[] = [];
  private target: THREE.LineLoop;
  private attack: Attack | null = null;
  private cool = 3;
  private fireCd = 2;
  private t = 0;
  /** Times it's been staggered: each takes more than the last. */
  private staggers = 0;
  private debris: { o: THREE.Object3D; v: V3; spin: V3; life: number }[] = [];
  private beams: THREE.Mesh[] = [];
  private lanes: THREE.LineSegments[] = [];

  constructor(private scene: THREE.Scene, private body: Body, private particles: Particles, private host: LatticeHost, at: V3) {
    this.u.copy(at).normalize();
    this.alt = this.hover;
    scene.add(this.root);
    this.root.add(this.frame);
    this.frame.scale.setScalar(S);

    // The core and its three orbiting triangles.
    this.core = makePart(GEO.ico(), 2 * S, HP.core);
    this.core.g.scale.setScalar(1.5);
    this.frame.add(this.core.g);
    this.coreGlow = new THREE.Mesh(new THREE.SphereGeometry(1.1, 20, 14), glowMat(COOL, 0.3));
    this.frame.add(this.coreGlow);
    [2.6, 3.1, 3.6].forEach((r) => {
      const pts = [0, 1, 2].map((k) => new THREE.Vector3(Math.cos((k / 3) * Math.PI * 2 + Math.PI / 2) * r, Math.sin((k / 3) * Math.PI * 2 + Math.PI / 2) * r, 0));
      const l = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), lineMat(COOL, 0.9));
      const h = new THREE.Group();
      h.add(l);
      this.frame.add(h);
      this.tris.push(l);
      this.triHolders.push(h);
    });

    // The shell: two rings of eight plates, and the four nodes under them.
    for (let ring = 0; ring < 2; ring++) {
      for (let i = 0; i < 8; i++) {
        const p = makePart(GEO.plate(), 1.6 * S);
        this.frame.add(p.g);
        this.plates.push({ p, ring, a: (i / 8) * Math.PI * 2 + ring * 0.2 });
      }
    }
    for (let i = 0; i < 4; i++) {
      const n = makePart(GEO.oct(), 1.6 * S, HP.node);
      n.g.scale.setScalar(0.55);
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      n.g.position.set(Math.cos(a) * 2.3, Math.sin(a) * 2.3, -0.4);
      this.frame.add(n.g);
      this.nodes.push(n);
    }

    // Six arms, drawn in world space (they reach down out of the frame).
    for (let i = 0; i < 6; i++) {
      const segs = [0, 1, 2].map(() => makePart(GEO.box(), 0));
      const knuckles = [0, 1, 2].map((k) => {
        const p = makePart(GEO.oct(), 0);
        p.g.scale.setScalar((k ? 0.32 : 0.7) * S);
        return p;
      });
      const tip = makePart(GEO.oct(), 2.2 * S, HP.tip);
      tip.g.scale.setScalar(0.6 * S);
      for (const p of [...segs, ...knuckles, tip]) this.root.add(p.g);
      this.arms.push({ base: (i / 6) * Math.PI * 2 + Math.PI / 6, segs, knuckles, tip, reach: 0, goal: new THREE.Vector3() });
    }

    for (let i = 0; i < 2; i++) {
      const l = new THREE.LineSegments(new THREE.BufferGeometry(), lineMat(COOL, 1));
      l.frustumCulled = false;
      this.root.add(l);
      this.ringLines.push(l);
    }
    this.target = new THREE.LineLoop(sharedGeo('lat-circle', () => new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 48 }, (_, i) => new THREE.Vector3(Math.cos((i / 48) * Math.PI * 2), 0, Math.sin((i / 48) * Math.PI * 2))))), lineMat(HOT, 0));
    this.root.add(this.target);
    for (let i = 0; i < 6; i++) {
      const lane = new THREE.LineSegments(new THREE.BufferGeometry(), lineMat(HOT, 0));
      lane.frustumCulled = false;
      lane.visible = false;
      this.root.add(lane);
      this.lanes.push(lane);
      const beam = new THREE.Mesh(sharedGeo('lat-beam', () => new THREE.CylinderGeometry(1, 1, 1, 10, 1, true)), glowMat(HOT, 0.7));
      (beam.material as THREE.MeshBasicMaterial).side = THREE.DoubleSide;
      beam.visible = false;
      this.root.add(beam);
      this.beams.push(beam);
    }
    this.cool = 3;
  }

  private get hover() { return this.body.altMax + 8; }
  private get low() { return this.body.altMax * 0.55; }

  dispose() {
    this.scene.remove(this.root);
    for (const d of this.debris) this.scene.remove(d.o);
    disposeWire(this.root);
  }

  // ------------------------------------------------------------------ the frame

  /** Surface point `x` across and `z` along the lane frame (from u, heading `d`). */
  private laneU(d: V3, x: number, z: number, out: V3) {
    const R = this.body.radius;
    out.copy(this.u);
    v4.copy(d);
    turn(out, v4, -Math.PI / 2);
    moveAlong(out, v4, x, R);
    turn(out, v4, Math.PI / 2);
    moveAlong(out, v4, z, R);
    return out;
  }

  /** The player's position in the lane frame: across (x) and along (z). */
  private local(d: V3, p: V3) {
    const R = this.body.radius;
    const side = v3.crossVectors(d, this.u).normalize().negate();
    const rel = v2.copy(p).sub(this.u);
    return { x: rel.dot(side) * R, z: rel.dot(d) * R };
  }

  private placeSeg(p: Part, a: V3, b: V3, th: number) {
    const d = v1.copy(b).sub(a);
    const len = d.length();
    p.g.position.copy(a).addScaledVector(d, 0.5);
    p.g.quaternion.copy(q1.setFromUnitVectors(Z, d.divideScalar(len || 1)));
    p.g.scale.set(th, th, len);
  }

  // ------------------------------------------------------------------ update

  update(dt: number, P: LatticePlayer) {
    this.t += dt;
    const b = this.body;
    const A = this.attack;
    const lostArms = this.arms.filter((a) => !a.tip.alive).length;
    const lostNodes = this.nodes.filter((n) => !n.alive).length;
    const coreLost = 1 - this.core.hp / HP.core;
    this.danger = this.stage === 0 ? 0.15 + lostArms * 0.05 : this.stage === 1 ? 0.45 + lostNodes * 0.06 : 0.75 + coreLost * 0.25;

    this.keepStation(dt, P);
    // Turn to face you, tipped down toward the ground. Through an attack it holds its facing, so its lanes
    // and gaps stay put in front of you and turning hard is how you slip across them.
    const toP = tangentToward(this.u, P.u, v1);
    const dist = this.u.angleTo(P.u) * b.radius;
    if (this.face.lengthSq() < 0.5) this.face.copy(toP);
    else if (!A && dist > 2) this.face.lerp(toP, damp(1.5, dt)).normalize();
    tangentToward(this.u, this.face, this.face);

    // Height: high, unless an attack brings it down.
    let want = this.hover;
    if (A?.k === 'quake') want = A.t < A.warn ? THREE.MathUtils.lerp(this.hover, this.low, (A.t / A.warn) ** 2) : A.t < A.warn + A.down ? this.low : this.hover;
    if (A?.k === 'lance') want = THREE.MathUtils.lerp(this.hover, this.low + 2, Math.min(1, A.t / (A.warn * 0.4)));
    if (A?.k === 'stagger') want = A.t < 2.2 ? b.altMin + 3 : this.hover;
    const k = A?.k === 'quake' && A.t < A.warn ? 1 : damp(A ? 3 : 1, dt);
    this.alt += (want - this.alt) * k;
    b.worldPos(this.u, this.alt + Math.sin(this.t * 0.6) * 0.8, this.center);
    this.frame.position.copy(this.center);
    const up = b.upAt(this.u, v2);
    const fwd = v3.copy(this.face).multiplyScalar(Math.cos(0.6)).addScaledVector(up, -Math.sin(0.6));
    orient(this.frame, up, fwd);
    this.frame.updateMatrixWorld(true);

    this.updateAttack(dt, P, lostArms, lostNodes, coreLost);
    this.animate(dt, lostArms, lostNodes, coreLost);
    this.updateDebris(dt);

    // Light fire between the big attacks: a spread from under the body.
    this.fireCd -= dt;
    if (P.live && this.stage < 3 && !this.attack && this.fireCd <= 0 && dist < 120) {
      this.fireCd = 2.6 - this.danger * 1.3;
      const dir = tangentToward(this.u, P.u, new THREE.Vector3());
      const n = this.stage === 2 ? 5 : 3;
      for (let i = 0; i < n; i++) this.host.fire(this.u, dir.clone().applyAxisAngle(this.u, (i - (n - 1) / 2) * 0.18), b.altMax - 1, 20 + this.danger * 10);
    }

    // Flying into it: the body when it's down in the band, and any reaching tip.
    if (P.live) {
      const hitR = this.stage < 2 ? 4.6 * S : 2.6 * S;
      if (this.stage < 3 && P.pos.distanceTo(this.center) < hitR) this.host.hurt();
      for (const a of this.arms) if (a.tip.alive && a.reach > 0.5 && P.pos.distanceTo(a.tip.pos) < a.tip.r) this.host.hurt();
    }
  }

  /**
   * Hold station in front of you, as a wave does: match your velocity, plus a spring toward a point
   * `AHEAD` along your heading (swaying side to side between attacks). The spring's pull is capped, so
   * a hard turn swings it out of place and it races back round; during an attack the cap is lower,
   * which is what lets you turn across its lanes and into its gaps.
   */
  private keepStation(dt: number, P: LatticePlayer) {
    const b = this.body;
    const R = b.radius;
    const A = this.attack;
    const sway = A ? 0 : Math.sin(this.t * 0.35) * 10;
    const st = this.place(P.u, P.f, sway, AHEAD, v1);
    const d = this.u.angleTo(st) * R;
    // Your velocity at ground level, carried to where it is.
    const base = tangentToward(this.u, P.f, v2).multiplyScalar((P.speed * R) / b.orbit(P.alt));
    const pull = tangentToward(this.u, v3.copy(st).sub(this.u), v3).multiplyScalar(d * 1.7);
    const cap = A ? 12 : 30 + d * 1.5;
    if (pull.length() > cap) pull.setLength(cap);
    const vel = base.add(pull);
    const sp = vel.length();
    if (sp < 1e-4) return;
    const from = v4.copy(this.u);
    moveAlong(this.u, vel.divideScalar(sp), sp * dt, R);
    // Carry the facing round with it.
    this.face.applyQuaternion(q1.setFromUnitVectors(from, this.u));
  }

  /** The surface point `ahead` along heading f from u, and `right` to its right. */
  private place(u: V3, f: V3, right: number, ahead: number, out: V3) {
    const R = this.body.radius;
    const pu = out.copy(u), pf = pF.copy(f);
    moveAlong(pu, pf, ahead, R);
    pR.crossVectors(pf, pu).normalize();
    moveAlong(pu, pR, right, R);
    return pu;
  }

  private startAttack(P: LatticePlayer, lostArms: number, lostNodes: number, coreLost: number) {
    const d = this.face;
    if (this.stage === 0) {
      const alive = this.arms.filter((a) => a.tip.alive);
      const n = Math.min(alive.length, lostArms < 2 ? 2 : lostArms < 4 ? 3 : 6);
      const me = this.local(d, P.u);
      const sp = 10;
      const jit = (Math.random() - 0.5) * 3;
      const xs = n === 2
        ? [me.x + jit, me.x + jit + (Math.random() < 0.5 ? -sp : sp)]
        : Array.from({ length: n }, (_, i) => me.x + jit + sp * (i - (n - 1) / 2));
      xs.sort((p, q) => p - q);
      // Arms take lanes left to right in the order they hang.
      const side = v1.crossVectors(d, this.u).normalize().negate();
      const arms = alive
        .map((a) => ({ a, x: a.tip.pos.clone().sub(this.center).dot(side) }))
        .sort((p, q) => p.x - q.x);
      const pick = Array.from({ length: n }, (_, i) => arms[Math.round((i * (arms.length - 1)) / Math.max(1, n - 1))].a);
      const warn = Math.max(1, 2.4 - lostArms * 0.3);
      this.attack = { k: 'furrow', t: 0, warn, fire: 1.6, arms: [...new Set(pick)], xs, line: this.lanes, beam: this.beams };
      this.host.charge(warn, this.center);
    } else if (this.stage === 1) {
      const gaps = lostNodes < 2 ? 2 : 1;
      const me = this.local(d, P.u);
      const bearing = Math.atan2(me.x, me.z);
      const g0 = bearing + (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random() * 0.5);
      const warn = Math.max(1.1, 1.9 - lostNodes * 0.2);
      this.attack = {
        k: 'quake', t: 0, warn, down: 2.4 - lostNodes * 0.3,
        gaps: Array.from({ length: gaps }, (_, i) => g0 + i * Math.PI), gw: lostNodes < 2 ? 0.7 : 0.5,
        speed: 24 + lostNodes * 5, r: lostNodes >= 3 ? [0, -14] : [0], prev: lostNodes >= 3 ? [0, -14] : [0],
      };
      this.host.charge(warn, this.center);
    } else {
      const warn = Math.max(2.1, 3.1 - coreLost * 1.2);
      this.attack = { k: 'lance', t: 0, warn, lock: warn - LOCK, dmg: 0, tgt: P.u.clone(), locked: false, again: coreLost > 0.5 };
      this.host.charge(warn, this.center);
    }
  }

  private updateAttack(dt: number, P: LatticePlayer, lostArms: number, lostNodes: number, coreLost: number) {
    const b = this.body;
    const A = this.attack;
    if (this.stage >= 3) return;
    if (!A) {
      if (!P.live) return;
      this.cool -= dt;
      // Wind up only once it's on station in front of you, where you can see it.
      const dist = this.u.angleTo(P.u) * b.radius;
      const facing = tangentToward(P.u, this.u, v1).dot(P.f) > 0.6;
      if (this.cool <= 0 && dist < AHEAD + 15 && (facing || this.cool < -4)) this.startAttack(P, lostArms, lostNodes, coreLost);
      return;
    }
    A.t += dt;
    if (A.k === 'furrow') {
      const d = this.face;
      const z0 = 10, L = 140;
      A.arms.forEach((arm, i) => {
        const x = A.xs[i];
        arm.reach = Math.min(1, A.t / (A.warn * 0.6));
        b.worldPos(this.laneU(d, x, z0, v1), this.low, arm.goal);
        const lane = A.line[i];
        lane.visible = true;
        const pts: V3[] = [];
        // Both edges of the lane (the width the beam hurts) and its centre, as segments.
        for (const off of [-3, 0, 3]) {
          for (let k = 0; k < 24; k++) {
            if (off === 0 && k % 2) continue;
            pts.push(b.worldPos(this.laneU(d, x + off, z0 + (L * k) / 24, v1), 0.3, new THREE.Vector3()));
            pts.push(b.worldPos(this.laneU(d, x + off, z0 + (L * (k + 1)) / 24, v1), 0.3, new THREE.Vector3()));
          }
        }
        lane.geometry.dispose();
        lane.geometry = new THREE.BufferGeometry().setFromPoints(pts);
        const m = lane.material as THREE.LineBasicMaterial;
        m.opacity = A.t < A.warn ? (Math.sin(A.t * (10 + 20 * (A.t / A.warn))) > 0 ? 1 : 0.35) : 0.25;
        const beam = A.beam[i];
        if (A.t > A.warn && arm.tip.alive) {
          const u = Math.min(1, (A.t - A.warn) / A.fire);
          const head = this.laneU(d, x, z0 + L * u, new THREE.Vector3());
          const g = b.worldPos(head, 0, v2);
          const from = arm.tip.pos;
          const dd = v3.copy(g).sub(from);
          beam.position.copy(from).addScaledVector(dd, 0.5);
          beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dd.clone().normalize());
          const w = 0.6 + 0.15 * Math.sin(this.t * 50);
          beam.scale.set(w, dd.length(), w);
          beam.visible = true;
          if (Math.random() < 0.6) this.particles.burst(b.worldPos(head, 0.4, v3), HOT, 3, 10, 0.4);
          if (P.u.angleTo(head) * b.radius < 3) this.host.hurt();
        } else beam.visible = false;
      });
      if (A.t > A.warn + A.fire + 0.3) this.endAttack(Math.max(1, 3 - lostArms * 0.35));
    } else if (A.k === 'quake') {
      this.shellOpen = A.t < A.warn ? Math.min(1, A.t / A.warn) : A.t < A.warn + A.down ? 1 : Math.max(0, 1 - (A.t - A.warn - A.down) * 1.5);
      if (A.t >= A.warn && A.r[0] === 0 && A.prev[0] === 0) {
        // The slam.
        const g = b.worldPos(this.u, 0.2, v1);
        this.host.slam(g);
        this.particles.burst(g, COOL, 160, 30, 1);
        A.r[0] = 0.01;
      }
      if (A.t >= A.warn) {
        for (let j = 0; j < A.r.length; j++) {
          A.prev[j] = A.r[j];
          A.r[j] += A.speed * dt;
        }
        const dist = this.u.angleTo(P.u) * b.radius;
        const me = this.local(this.face, P.u);
        const bearing = Math.atan2(me.x, me.z);
        const inGap = A.gaps.some((g) => Math.abs(Math.atan2(Math.sin(bearing - g), Math.cos(bearing - g))) < A.gw / 2);
        for (let j = 0; j < A.r.length; j++) {
          if (A.r[j] <= 0) continue;
          if (!inGap && A.prev[j] < dist + 1.2 && A.r[j] >= dist - 1.2) this.host.hurt();
        }
      }
      // Through the wind-up, a faint ring where you are shows where its gaps will be.
      this.drawRings(A, A.t < A.warn ? this.u.angleTo(P.u) * b.radius : 0);
      if (A.r[A.r.length - 1] > 120) this.endAttack(Math.max(1.2, 2.6 - lostNodes * 0.3));
    } else if (A.k === 'lance') {
      if (!A.locked) {
        // Follow where you'll be when it lands: you fly on, so it leads you down your heading.
        const lead = this.place(P.u, P.f, 0, P.speed * (A.warn - A.t) * 0.9, new THREE.Vector3());
        A.tgt.lerp(lead, damp(4, dt)).normalize();
      }
      if (A.t < A.warn && A.dmg >= this.staggerAt) {
        this.attack = { k: 'stagger', t: 0 };
        this.staggers++;
        this.target.visible = false;
        this.host.clearStrikes(); // locked or not, it doesn't land
        this.host.shout('STAGGER');
        this.host.staggered(this.core.pos);
        this.particles.burst(this.core.pos, WHITE, 120, 24, 0.8);
        return;
      }
      if (!A.locked && A.t >= A.lock) {
        A.locked = true;
        this.host.strike(A.tgt, this.core.pos.clone(), A.warn - A.lock, 6);
        this.host.locked(A.tgt);
      }
      this.target.visible = !A.locked;
      if (!A.locked) {
        b.worldPos(A.tgt, 0.3, this.target.position);
        this.target.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.upAt(A.tgt, v1));
        this.target.scale.setScalar(9 - 3 * (A.t / A.lock));
        (this.target.material as THREE.LineBasicMaterial).opacity = 0.5 + 0.5 * Math.sin(A.t * 12);
      }
      if (A.t > A.warn + 0.6) {
        if (A.again) {
          this.attack = { ...A, t: A.warn * 0.35, lock: A.warn - LOCK_AGAIN, again: false, locked: false, dmg: 0, tgt: P.u.clone() };
          this.host.charge(A.warn * 0.65, this.center);
        } else this.endAttack(Math.max(1.2, 2.6 - coreLost * 1.2));
      }
    } else if (A.k === 'stagger') {
      if (A.t > 3) this.endAttack(1.5);
    }
  }

  private endAttack(cool: number) {
    this.attack = null;
    this.cool = cool;
    for (const l of this.lanes) l.visible = false;
    for (const m of this.beams) m.visible = false;
    for (const l of this.ringLines) l.visible = false;
    this.target.visible = false;
  }

  private drawRings(A: Extract<Attack, { k: 'quake' }>, preview: number) {
    const b = this.body;
    const side = v1.crossVectors(this.face, this.u).normalize().negate();
    const fwd = this.face;
    for (let j = 0; j < this.ringLines.length; j++) {
      const L = this.ringLines[j];
      const r = preview ? (j ? undefined : preview) : A.r[j];
      if (r === undefined || r <= 0) { L.visible = false; continue; }
      const pts: number[] = [];
      const N = 128;
      const th = r / b.radius;
      const at = (a: number, alt: number) => {
        // bearing a from the facing direction (positive = across to your right)
        const dir = v2.copy(fwd).multiplyScalar(Math.cos(a)).addScaledVector(side, Math.sin(a));
        const u = v3.copy(this.u).multiplyScalar(Math.cos(th)).addScaledVector(dir, Math.sin(th)).normalize();
        return b.worldPos(u, alt, v4);
      };
      const gap = (a: number) => A.gaps.some((g) => Math.abs(Math.atan2(Math.sin(a - g), Math.cos(a - g))) < A.gw / 2);
      for (let i = 0; i < N; i++) {
        const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
        if (gap(a0) || gap(a1)) continue;
        for (const alt of [0.3, b.altMax]) {
          const p = at(a0, alt); pts.push(p.x, p.y, p.z);
          const q = at(a1, alt); pts.push(q.x, q.y, q.z);
        }
        if (i % 4 === 0) {
          const p = at(a0, 0.3); pts.push(p.x, p.y, p.z);
          const q = at(a0, b.altMax); pts.push(q.x, q.y, q.z);
        }
      }
      L.geometry.dispose();
      L.geometry = new THREE.BufferGeometry();
      L.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      L.visible = true;
      (L.material as THREE.LineBasicMaterial).opacity = preview ? (Math.sin(this.t * 14) > 0 ? 0.45 : 0.15) : Math.max(0.3, 1 - r / 140);
    }
  }

  // ------------------------------------------------------------------ the look

  private animate(dt: number, lostArms: number, lostNodes: number, coreLost: number) {
    const A = this.attack;
    const t = this.t;
    // Parts flash white when hit, glow hot while open.
    const tint = (p: Part, base: THREE.Color) => {
      p.flash = Math.max(0, p.flash - dt * 6);
      p.mat.color.copy(p.open ? HOT : base).lerp(WHITE, p.flash);
      // The faces light up too, strobing under steady fire: edges alone hardly show a hit.
      p.fill.color.copy(HOT).lerp(WHITE, 0.4).multiplyScalar(p.flash * (Math.sin(t * 70) > 0 ? 0.9 : 0.25));
    };

    // Arms: a curve from the body out to the tip, idle in the face plane or reaching down to a lane.
    this.spin += dt * (0.12 + lostArms * 0.09);
    for (let i = 0; i < this.arms.length; i++) {
      const a = this.arms[i];
      if (!a.tip.alive) continue;
      const ang = a.base + this.spin;
      const sw = Math.sin(t * (1 + lostArms * 0.3) + i) * 0.12;
      const base = this.frame.localToWorld(v1.set(Math.cos(ang) * 5, Math.sin(ang) * 5, 0));
      const idleTip = this.frame.localToWorld(v2.set(Math.cos(ang + sw) * 11.7, Math.sin(ang + sw) * 11.7, -1.5));
      const idleCtl = this.frame.localToWorld(v3.set(Math.cos(ang - sw) * 8.6, Math.sin(ang - sw) * 8.6, 0.8));
      if (!(A?.k === 'furrow' && A.arms.includes(a))) a.reach = Math.max(0, a.reach - dt * 1.2);
      const e = a.reach * a.reach * (3 - 2 * a.reach);
      const tip = idleTip.clone().lerp(a.goal, e);
      const ctl = idleCtl.clone().lerp(v4.copy(base).lerp(a.goal, 0.4).addScaledVector(this.body.upAt(this.u, new THREE.Vector3()), 6), e);
      const pts = [0, 1 / 3, 2 / 3, 1].map((s) => {
        const p = new THREE.Vector3();
        p.copy(base).multiplyScalar((1 - s) ** 2).addScaledVector(ctl, 2 * s * (1 - s)).addScaledVector(tip, s * s);
        return p;
      });
      for (let k = 0; k < 3; k++) {
        this.placeSeg(a.segs[k], pts[k], pts[k + 1], (0.5 - k * 0.08) * S);
        a.knuckles[k].g.position.copy(pts[k]);
        a.knuckles[k].g.rotation.y += dt * 2;
        tint(a.segs[k], COOL);
        tint(a.knuckles[k], COOL);
      }
      a.tip.g.position.copy(pts[3]);
      a.tip.pos.copy(pts[3]);
      a.tip.g.rotation.y += dt * 3;
      a.tip.open = A?.k === 'furrow' && A.arms.includes(a);
      a.tip.g.scale.setScalar(0.6 * S * (a.tip.open ? 1.3 + 0.2 * Math.sin(t * 20) : 1));
      tint(a.tip, COOL);
    }

    // Shell: two rings turning against each other, parting down the seam for a quake.
    const quake = A?.k === 'quake';
    if (!quake) this.shellOpen = Math.max(0, this.shellOpen - dt * 1.5);
    for (let r = 0; r < 2; r++) if (!quake) this.shellSpin[r] += dt * (r ? -1 : 1) * (0.3 + lostNodes * 0.25);
    for (const pl of this.plates) {
      if (!pl.p.alive) continue;
      const wa = pl.a + this.shellSpin[pl.ring];
      const R = (pl.ring ? 4.3 : 3.5) + this.shellOpen * (1.6 + lostNodes * 0.3) * Math.abs(Math.cos(wa));
      pl.p.g.position.set(Math.cos(wa) * R, Math.sin(wa) * R, 0);
      pl.p.g.rotation.set(0, 0, wa);
      this.frame.localToWorld(pl.p.pos.copy(pl.p.g.position));
      tint(pl.p, COOL);
    }
    for (const n of this.nodes) {
      if (!n.alive) continue;
      n.g.rotation.y += dt * 2;
      n.open = quake && A.t > A.warn * 0.5 && A.t < A.warn + A.down;
      this.frame.localToWorld(n.pos.copy(n.g.position));
      tint(n, COOL);
    }

    // Core: the triangles lock into a lens while a lance charges.
    const lance = A?.k === 'lance' && A.t < A.warn;
    const stag = A?.k === 'stagger';
    const charge = A?.k === 'lance' ? Math.min(1, A.t / A.warn) : 0;
    this.triHolders.forEach((h, i) => {
      if (lance || stag) {
        h.rotation.x *= 1 - Math.min(1, dt * 4);
        h.rotation.y *= 1 - Math.min(1, dt * 4);
        h.rotation.z += dt * (4 + charge * 12) * (i % 2 ? -1 : 1);
      } else {
        h.rotation.x += dt * (0.3 + i * 0.2) * (1 + coreLost);
        h.rotation.y += dt * (0.5 - i * 0.15) * (1 + coreLost);
        h.rotation.z += dt * 0.4;
      }
      const m = this.tris[i].material as THREE.LineBasicMaterial;
      m.color.copy(lance || stag ? HOT : this.stage === 2 ? GOLD : COOL);
      // Triangles knocked out of the lens go dark (outermost first): how close the charge is to breaking.
      m.opacity = stag || (A?.k === 'lance' && this.cracks(A.dmg) > 2 - i) ? 0.12 : 0.9;
    });
    this.core.g.rotation.x += dt * 0.6;
    this.core.g.rotation.y += dt * 0.9;
    this.core.open = this.stage === 2 && (lance || stag);
    this.core.pos.copy(this.center);
    tint(this.core, this.stage === 2 ? GOLD : COOL);
    this.core.g.scale.setScalar(1.5 * (1 + 0.18 * this.core.flash));
    const gm = this.coreGlow.material as THREE.MeshBasicMaterial;
    this.coreGlow.scale.setScalar((1 + charge * 1.2 + 0.06 * Math.sin(t * 6)) * (stag ? 1.8 : 1));
    gm.opacity = 0.25 + charge * 0.5 + (stag ? 0.4 : 0);
    gm.color.copy(lance || stag ? HOT : COOL).lerp(WHITE, this.core.flash * 0.6);
  }

  private updateDebris(dt: number) {
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.scene.remove(d.o);
        disposeWire(d.o);
        this.debris.splice(i, 1);
        continue;
      }
      d.o.position.addScaledVector(d.v, dt);
      d.v.addScaledVector(this.body.upAt(this.u, v1), -14 * dt);
      d.o.rotation.x += d.spin.x * dt;
      d.o.rotation.y += d.spin.y * dt;
    }
  }

  private fling(p: Part, from: V3, speed = 14) {
    p.alive = false;
    this.scene.attach(p.g);
    const v = p.g.position.clone().sub(from).normalize().multiplyScalar(speed).addScaledVector(this.body.upAt(this.u, v1), 6);
    this.debris.push({ o: p.g, v, spin: new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, 0), life: 2.5 });
  }

  // ------------------------------------------------------------------ taking hits

  /** Every part a shot can strike, open or armoured. */
  private *parts(): Generator<Part> {
    if (this.stage >= 3) return;
    for (const a of this.arms) if (a.tip.alive) yield a.tip;
    if (this.stage <= 1) {
      for (const n of this.nodes) if (n.alive) yield n;
      for (const p of this.plates) if (p.p.alive && this.alt < this.body.altMax + 6) yield { ...p.p, r: 1.4 * S, open: false };
    }
    yield this.core;
  }

  /** A shot at `p`: 'hit' (it took damage), 'block' (armour), or null (missed). */
  bulletHit(p: V3, dmg = 1): 'hit' | 'block' | null {
    for (const part of this.parts()) {
      if (p.distanceTo(part.pos) > part.r) continue;
      if (!part.open) {
        if (Math.random() < 0.3) this.particles.burst(p, COOL, 3, 6, 0.25);
        this.host.blocked(p);
        return 'block';
      }
      this.damage(part, dmg, p);
      return 'hit';
    }
    return null;
  }

  /** A blast (bomb, blast shot): open parts in reach take `dmg`. */
  splash(p: V3, r: number, dmg: number) {
    for (const part of this.parts()) if (part.open && p.distanceTo(part.pos) < r + part.r) this.damage(part, dmg);
  }

  private get staggerAt() { return STAGGER + STAGGER_MORE * this.staggers; }

  /** Lens triangles out (0..3) for `dmg` done to this charge. */
  private cracks(dmg: number) { return Math.min(3, Math.floor((dmg / this.staggerAt) * 3)); }

  /** `at`: where the shot landed, if it was a shot. */
  private damage(part: Part, dmg: number, at: V3 = part.pos) {
    const A = this.attack;
    if (part === this.core) {
      if (A?.k === 'stagger') dmg *= 2;
      if (A?.k === 'lance') {
        const was = this.cracks(A.dmg);
        A.dmg += dmg;
        // (The third is the stagger itself.)
        for (let n = was; n < Math.min(2, this.cracks(A.dmg)); n++) this.host.cracked(n, part.pos);
      }
    }
    part.hp -= dmg;
    part.flash = 1;
    if (Math.random() < 0.5) this.particles.burst(at, HOT, 5, 12, 0.3);
    if (part.hp > 0) {
      this.host.struck(at, 1 - part.hp / part.max, part === this.core);
      return;
    }
    if (this.arms.some((a) => a.tip === part)) this.armDown(this.arms.find((a) => a.tip === part)!);
    else if (this.nodes.includes(part)) this.nodeDown(part);
    else if (part === this.core) this.coreDown();
  }

  private armDown(a: Arm) {
    a.tip.alive = false;
    const at = a.tip.pos.clone();
    this.particles.burst(at, HOT, 120, 22, 0.9);
    for (const p of [a.tip, ...a.segs, ...a.knuckles]) this.fling(p, this.center);
    this.host.broke(at, PTS.tip, false);
    if (this.attack?.k === 'furrow') {
      const A = this.attack;
      const i = A.arms.indexOf(a);
      if (i >= 0) { A.line[i].visible = false; A.beam[i].visible = false; }
    }
    const left = this.arms.filter((x) => x.tip.alive).length;
    if (left > 0) { this.host.shout(`ARM ${6 - left}/6`); return; }
    this.endAttack(2.5);
    this.stage = 1;
    this.host.stageDown(1, this.center.clone());
  }

  private nodeDown(n: Part) {
    n.alive = false;
    n.g.visible = false;
    this.particles.burst(n.pos, HOT, 120, 22, 0.9);
    this.host.broke(n.pos.clone(), PTS.node, false);
    const left = this.nodes.filter((x) => x.alive).length;
    if (left > 0) { this.host.shout(`NODE ${4 - left}/4`); return; }
    // The shell comes apart.
    for (const p of this.plates) if (p.p.alive) this.fling(p.p, this.center, 18);
    this.endAttack(2.5);
    this.stage = 2;
    this.host.stageDown(2, this.center.clone());
  }

  private coreDown() {
    this.core.alive = false;
    this.stage = 3;
    this.endAttack(99);
    this.host.clearStrikes();
    const at = this.center.clone();
    this.host.broke(at, PTS.core, true);
    for (const h of this.triHolders) h.visible = false;
    this.core.g.visible = false;
    this.coreGlow.visible = false;
    this.host.dead(at);
  }

  /** Test jump: break whatever this stage is made of. */
  skipStage() {
    if (this.stage === 0) for (const a of this.arms) { if (a.tip.alive) this.damage(a.tip, 1e6); }
    else if (this.stage === 1) for (const n of this.nodes) { if (n.alive) this.damage(n, 1e6); }
    else if (this.stage === 2) this.damage(this.core, 1e6);
  }

  // ------------------------------------------------------------------ for the autopilot and HUD

  /** Where its open weak points are, for homing missiles. */
  *openPoints(): Generator<V3> {
    for (const part of this.parts()) if (part.open) yield part.pos;
  }

  /**
   * The open part to shoot at from `from`, heading `f`: the one on the near side (its armour hides the
   * far ones) and nearest the line of fire, leaning to one already worn down, and kept until it closes or breaks (hopping between them, shots land on neither).
   * Null if nothing's open.
   */
  private aimAt: Part | null = null;
  openTarget(from: V3, f: V3): { u: V3; alt: number } | null {
    const kept = this.aimAt?.alive && this.aimAt.open ? this.aimAt : null;
    let best = kept, bd = Infinity;
    if (!kept) for (const part of this.parts()) {
      if (!part.open) continue;
      const away = v1.copy(part.pos).sub(from);
      const d = away.length() * 0.1 + away.normalize().angleTo(f) + 0.3 * (part.hp / part.max);
      if (d < bd) { bd = d; best = part; }
    }
    this.aimAt = best;
    if (!best) return null;
    const u = new THREE.Vector3();
    const alt = this.body.locate(best.pos, u);
    return { u, alt };
  }

  /**
   * For the autopilot: the way to fly right now to be missed by the attack under way, or null when you're
   * already clear (or there's time yet, better spent shooting).
   *
   * Furrow and quake ride along with the boss, and the boss keeps pace with you, swinging round to stay in
   * front of your nose. So turning one way slides you the *other* way across its lanes and gaps: to get to a
   * gap on the right, fly left. Once there, pointing back at the boss holds you there.
   */
  evade(P: { u: V3; f: V3 }): V3 | null {
    const A = this.attack;
    if (!A) return null;
    const b = this.body;
    if (A.k === 'lance') {
      // The strike stays where it locked. It takes well under a second to clear, so keep shooting till then:
      // that may yet break it.
      const left = A.warn - A.t;
      if (!A.locked || left > 0.65 || left < 0) return null;
      const across = v1.crossVectors(P.f, P.u).normalize();
      const off = v2.copy(P.u).sub(A.tgt).dot(across);
      return across.clone().multiplyScalar(off < 0 ? -1 : 1);
    }
    if (A.k === 'stagger') return null;
    const side = new THREE.Vector3().crossVectors(this.face, this.u).normalize().negate();
    const me = this.local(this.face, P.u);
    if (A.k === 'furrow') {
      // The beams set off from the boss and pass you a moment after they fire.
      const left = A.warn + (A.fire * (me.z - 10)) / 140 - A.t;
      if (left < -0.15) return null;
      const lanes = A.xs.filter((_, i) => A.arms[i]?.tip.alive);
      const CLEAR = 4;
      if (lanes.every((x) => Math.abs(me.x - x) > CLEAR)) return null;
      // Nearest strip of ground between or outside the lanes.
      let to = Infinity;
      for (const x of lanes) for (const c of [x - CLEAR - 0.5, x + CLEAR + 0.5]) {
        if (lanes.every((o) => Math.abs(c - o) > CLEAR) && Math.abs(c - me.x) < Math.abs(to - me.x)) to = c;
      }
      const need = to - me.x;
      if (!isFinite(need) || left > 0.75 + Math.abs(need) / 6) return null;
      return side.multiplyScalar(-Math.sign(need));
    }
    const dist = this.u.angleTo(P.u) * b.radius;
    if (A.t >= A.warn && A.r.every((r) => r > dist + 1.5)) return null; // it's gone by
    const bearing = Math.atan2(me.x, me.z);
    const off = A.gaps.map((g) => Math.atan2(Math.sin(g - bearing), Math.cos(g - bearing))).reduce((p, q) => (Math.abs(q) < Math.abs(p) ? q : p));
    if (Math.abs(off) < A.gw * 0.25) return null;
    return side.multiplyScalar(Math.cos(bearing)).addScaledVector(this.face, -Math.sin(bearing)).multiplyScalar(-Math.sign(off));
  }
}
