import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Controls } from './input';
import type { PickupKind } from './powerups';
import { keyShielded, type Link, type Structure, windowAxis } from './structures';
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
  /** tele: winding up an attack (a dasher about to lunge down its heading). */
  enemies: readonly { pos: V3; f: V3; alt: number; tele?: boolean; phase?: string; kind: { radius: number; name: string; wave?: boolean }; carry?: unknown }[];
  /** altTarget: the layer a bullet settles on (your altitude when it was fired). */
  enemyBullets: readonly { pos: V3; f: V3; speed: number; altTarget: number }[];
  speed: number;
  pickups: readonly { pos: V3; alt: number; age: number; life: number; keep: boolean; kind: PickupKind }[];
  /** How quickly the wave has to be cleared to pay out. */
  wavePay: number;
  /** Out of bombs, and a wave is the only way to more: any clear pays them. */
  waveBombs: boolean;
  /** Open warp gates here. Flying through one launches you, wanted or not. */
  gates: readonly { axis: V3; alt: number; r: number; link: Link }[];
  /** Would picking one of these up do any good right now? */
  wants(k: PickupKind): boolean;
  bombs: number;
  /** Powerup levels carried (out of CFG.power.cap). */
  mods: number;
  bombImpact: V3;
  /** On the core: the Lattice's ground point, its open weak point (if any), and the way to fly to be missed by its attack (if it matters yet). */
  boss: null | { u: V3; target: { u: V3; alt: number } | null; evade: V3 | null };
  /** Strikes coming down: ground spots (surface directions) and their radius. */
  hazards: readonly { u: V3; r: number }[];
  launch: { state: 'none' | 'locked' | 'ready'; link: Link | null };
  transit: null | {
    pos: V3;
    tan: V3;
    up: V3;
    right: V3;
    rocks: readonly { pos: V3; radius: number }[];
    rings: readonly { pos: V3; passed: boolean }[];
    /** On the slide: angle round the tube, height off the wall, the next powerup or ring, and the next barrier (gap where it'll be on arrival). */
    wall: null | { th: number; h: number; goal: null | { ahead: number; th: number; h: number; pod: boolean }; barrier: null | { ahead: number; gap: number; gapHalf: number; height: number } };
  };
}

/** How much a route moves the demo forward: new worlds first, then deeper ones. */
function progress(l: Link) {
  return (l.to.visited ? 0 : 10) + (l.to.tier - l.from.tier);
}

const gapE1 = new THREE.Vector3();
const gapE2 = new THREE.Vector3();
const gapT = new THREE.Vector3();
const gapW = new THREE.Vector3();
const gapAx = new THREE.Vector3();
const gapG = new THREE.Vector2();
const gapIn = new THREE.Vector2();
const gapD = new THREE.Vector3();
/** A direction on the fort's flat map (at point p) as a direction in space (near enough, for steering). */
function flatDir(_k: V3, e1: V3, e2: V3, _R: number, _p: THREE.Vector2, d: THREE.Vector2) {
  return gapD.copy(e1).multiplyScalar(d.x).addScaledVector(e2, d.y).normalize();
}
const gapS = new THREE.Vector2();
const gapO = new THREE.Vector2();
/** Distance from p to the segment a-b. */
function segDist(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2) {
  const abx = b.x - a.x, aby = b.y - a.y;
  const t = THREE.MathUtils.clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / (abx * abx + aby * aby || 1), 0, 1);
  return Math.hypot(a.x + abx * t - p.x, a.y + aby * t - p.y);
}

/** Backstop: leave a world after this long getting nowhere, even with work left (it may be beyond the autopilot)... */
const STALL = 120;
/** ...and don't count it as somewhere to go back to for this long, or two such worlds would trade it back and forth. */
const TIRED = 240;
/** Warp gates it doesn't want: how far ahead to look out for one, and how wide of it to fly. */
const GATE_LOOK = 50;
const GATE_CLEAR = 3;
const GATE_SNAP = 16;
/** How far off the autopilot will turn aside to hunt an enemy carrying a powerup. */
const CARRIER_RANGE = 70;
/** It only goes hunting with fewer powerups than this. */
const HUNT_BELOW = 2;
/**
 * With fewer powerups than this, a wave is worth fighting: a quick clear pays out a weapon, and the next one
 * doesn't come until this one's gone. Better armed than that, it gets on with the job.
 */
const WAVE_BELOW = 3;
/** One wave at a time, once it's this close: seen through until it's clear, or it's taken this long. */
const WAVE_NEAR = 80;
const WAVE_GIVEUP = 16;
/** After a wave that didn't pay out, it's back to the job for a while; one that did, on to the next. */
const WAVE_REST = 12;
/** Sweeping a wave across the guns: how hard it banks, the longest one way, and how close the wave has to be. */
const SWEEP = 0.8;
const SWEEP_MAX = 1;
const SWEEP_NEAR = 60;
/** A wave with this few left gets finished off, resting or not. */
const WAVE_FINISH = 2;
/** Pickups: how far off one's worth going for, and the time to spare it wants before it blinks out. */
const PICKUP_RANGE = 130;
const PICKUP_SPARE = 0.3;
/** How long it fights in a hollow (after its powerups) before heading back out. */
const HOLLOW_TIME = 45;
/** Chasing one carrier or pickup longer than this means circling it: give it up for a while. */
const CHASE_GIVE_UP = 4;
const CHASE_IGNORE = 20;
/** Longest spell of powerup hunting before it gets back to work for a while. */
const HUNT_SPELL = 10;
/** Longest stretch of sidestepping in one go, then this long holding course. */
const SIDESTEP_MAX = 1.0;
const SIDESTEP_REST = 1.2;
/** Palisade radius round a key fort (and the master key's, on Crown). */
const PALISADE_R = 24;
const MASTER_PALISADE_R = 21;

/** Somewhere the stage still needs you: a key to crack, or Crown once its ring is armed or cleared. */
function hasWork(o: Body) {
  return o.links.some((l) => !l.open && !!l.key?.alive) || (!!o.ring && (o.ring.armed || o.ring.cleared));
}

/** What's left to do for the keys here: it going down is progress. */
function workLeft(b: Body) {
  let n = b.ring?.master.alive ? b.ring.master.hp + (b.ring.master.guards ?? []).filter((g) => g.alive).length : 0;
  for (const l of b.links) if (!l.open && l.key?.alive) n += l.key.hp + (l.key.guards ?? []).filter((g) => g.alive).length;
  return n;
}

/** Warps along open routes from `start` to the nearest world that `counts` as having work. */
function hops(start: Body, counts: (o: Body) => boolean): number {
  const seen = new Set<Body>([start]);
  let frontier = [start];
  for (let d = 0; frontier.length; d++) {
    if (frontier.some(counts)) return d;
    const next: Body[] = [];
    for (const o of frontier) for (const l of o.links) if (l.open && !seen.has(l.to)) { seen.add(l.to); next.push(l.to); }
    frontier = next;
  }
  return Infinity;
}

/** The open route to take out of `b`: fewest warps to work (somewhere it hasn't just given up on, if there is), then new worlds and deeper ones. */
function pickRoute(b: Body, open: Link[], tired: (o: Body) => boolean): Link {
  let counts = (o: Body) => o !== b && hasWork(o) && !tired(o);
  if (open.every((l) => hops(l.to, counts) === Infinity)) counts = (o) => o !== b && hasWork(o);
  const cost = (l: Link) => Math.min(99, hops(l.to, counts)) * 100 - progress(l);
  const best = Math.min(...open.map(cost));
  const top = open.filter((l) => cost(l) === best);
  return top[Math.floor(Math.random() * top.length)];
}

const right = new THREE.Vector3();
const want = new THREE.Vector3();
const n = new THREE.Vector3();
const rel = new THREE.Vector3();
const ground = new THREE.Vector3();
const rv = new THREE.Vector3();
const miss = new THREE.Vector3();
/** Fastest the autopilot's steering can change, per second (full left to full right in a third of a second). */
const STEER_RATE = 6;
/**
 * Banked one way this long without coming onto what it's after, it's chasing its tail: break off, fly level a
 * moment to open up some room, then come at it again.
 */
const BANK_MAX = 1.3;
const BANK_BREAK = 0.7;
/** Steering round structures the same way this long: orbiting a cluster. */
const ORBIT_MAX = 2.2;
/** Height off a bullet's layer that it passes clear (its hit radius plus the ship). */
const HOP_CLEAR = 1.8;
/** Panic bomb: enemy bullets within PANIC_RANGE that count as heavy fire, and what a drop must be worth. */
const PANIC_RANGE = 25;
const PANIC_PRESSURE = 6;
const PANIC_VALUE = 5;
/** A dasher's lunge speed (see enemies.ts). */
const DASH_SPEED = 65;

export class Autopilot implements Controls {
  steer = 0;
  climb = 0;
  fire = false;
  /** Burning for a launch (not a control: it pulls up into the ceiling, as a player would). */
  private burning = false;
  bomb = false;

  private body: Body | null = null;
  private time = 0;
  private route: Link | null = null;
  /** Time since it last got anywhere here, and what it goes by. */
  private idle = 0;
  private work = Infinity;
  private hadBombs = 0;
  /** Worlds given up on, and until when. */
  private tired = new Map<Body, number>();
  private altTarget = 0;
  /** What it's doing, for the HUD. */
  intent = '';
  private dt = 0;
  /** Steering actually sent last frame (rate-limited). */
  private out = 0;
  /** Side chosen to pass the structure in the way (+1 right, -1 left), held a moment once clear. */
  private avoidDir = 0;
  private avoidHold = 0;

  /** Handed the controls: look at what's here afresh, whatever it had made up its mind to do before. */
  takeOver() {
    this.body = this.guardLock = null;
    this.tired.clear();
  }

  update(dt: number, v: DemoView) {
    this.bomb = this.burning = false;
    this.fire = true;
    this.dt = dt;
    this.clock += dt;
    if (v.mode === 'transit') {
      this.body = null;
      this.flyTransit(v);
    } else {
      if (v.body !== this.body) {
        this.body = v.body;
        this.time = this.idle = 0;
        this.work = Infinity;
        this.route = null;
      }
      this.time += dt;
      this.idle += dt;
      this.flySurface(v);
    }
    // Like a thumb on a stick: steering can't jump from full left to full right in one frame. (Unlimited,
    // any rule that flips sign frame to frame shakes the ship, and the camera with it, side to side.)
    const max = STEER_RATE * dt;
    this.out += THREE.MathUtils.clamp(this.steer - this.out, -max, max);
    this.steer = this.out;
  }

  // ---------------------------------------------------------------- surface

  private flySurface(v: DemoView) {
    const b = v.body;
    // Right of the heading, by local up (which is -u inside a hollow).
    right.crossVectors(v.f, b.upAt(v.u, rel)).normalize();
    this.altTarget = (b.altMin + b.altMax) * 0.5;
    const fight = this.takeOnWave(v);
    this.runIn = false;

    const key = this.nearestKey(v);
    const open = b.links.filter((l) => l.open);
    // The stage goal is every route open, so it stays while this world has a key it can crack. It
    // leaves when there's none left or (a backstop) when it's got nowhere for a long time. Out of bombs
    // and depots, it stays and earns some from the waves: anywhere else could be just as bare.
    const work = workLeft(b);
    if (work < this.work || v.bombs > this.hadBombs) this.idle = 0;
    this.work = work;
    this.hadBombs = v.bombs;
    const tired = (o: Body) => (this.tired.get(o) ?? 0) > this.clock;
    // (Given up on this one, but only for another that has work.)
    if (key && this.idle > STALL && !tired(b)) {
      if (open.some((l) => hops(l.to, (o) => o !== b && hasWork(o) && !tired(o)) < Infinity)) this.tired.set(b, this.clock + TIRED);
      else this.idle = 0;
    }
    const leaving = open.length > 0 && (key === null || tired(b));

    let steer = 0;
    let target: V3 | null = null; // ground target being attacked (not avoided)
    const exit = b.inverted ? b.holes.find((h) => h.open) : undefined;
    // A world with a hollow not yet seen: the demo goes and shows it off.
    const hollow = b.inverted ? undefined : b.holes.find((h) => !h.to.visited);
    // Crown's master key, once its dome is down.
    const ringTarget = b.ring?.armed && b.ring.master.alive && !b.ring.master.shield ? b.ring.master : null;
    // In a hollow: whatever's carrying its powerups (nearest first).
    const prize = b.inverted ? this.nearest(v, v.enemies.filter((e) => e.carry), Infinity) : null;
    // Inside Kettle: the anchors on the chamber wall, then the Lattice on the core.
    const fort = this.nearestOf(v, 'anchor');
    const boss = v.boss;
    // In the thick of the boss's attack: nothing else gets a say in the steering.
    const pressed = !!boss && (!!boss.evade || !!boss.target);
    if (boss && pressed) {
      // A weak point's open and down in the band: at its height, nose on it. (Straight at it, no swinging out
      // for a run: it keeps pace in front.) If its attack is about to land, out of the way comes first.
      if (boss.target) this.altTarget = THREE.MathUtils.clamp(boss.target.alt, b.altMin + 0.6, b.altMax - 0.5);
      steer = this.steerToward(v, boss.evade ? want.copy(boss.evade) : this.dirTo(v, boss.target!.u));
      this.extending = false;
      this.intent = boss.evade ? 'lattice · evading' : 'lattice';
    } else if (boss) {
      // Nothing open: keep it in front, a way off, ready for the next wind-up.
      const d = b.arc(v.u, boss.u);
      steer = d > 70 ? this.steerToward(v, this.dirTo(v, boss.u)) : 0;
      this.intent = 'lattice · waiting';
    } else if (fort) {
      // Low, so auto-fire hits it, and a bomb whenever the drop would land on it.
      steer = this.attack(v, fort.u);
      target = fort.u;
      this.altTarget = b.altMin + 0.6;
      b.locate(v.bombImpact, ground);
      this.bomb = v.bombs > 0 && b.arc(ground, fort.u) < CFG.bomb.radius * 0.55;
      this.intent = `attacking ${fort.kind}`;
    } else if (fight.length) {
      // Short of powerups with a wave up: clear it. It holds station in front, so it's the quickest way to a
      // weapon there is, and the job can wait a few seconds.
      steer = this.fightWave(v, fight);
    } else if (exit && (!prize || this.time > HOLLOW_TIME)) {
      // In a hollow with its powerups taken (or time's up): back to the hole, skimming the floor to drop in.
      steer = this.steerToward(v, this.dirTo(v, exit.u));
      target = exit.u;
      if (b.arc(v.u, exit.u) < 35) this.altTarget = b.altMin;
      this.intent = `out → ${exit.to.name}`;
    } else if (prize) {
      b.locate(prize.pos, n);
      steer = this.attack(v, n);
      target = n;
      this.altTarget = THREE.MathUtils.clamp(prize.alt, b.altMin + 0.6, b.altMax - 0.5);
      this.intent = 'hunting carrier';
    } else if (b.ring?.cleared) {
      // Crown's ring is down: up into the final gate on the pole.
      steer = this.steerToward(v, this.dirTo(v, b.ring.axis));
      if (b.arc(v.u, b.ring.axis) < 40) this.altTarget = b.altMax + 4;
      this.burning = true;
      this.intent = 'final gate';
    } else if (b.ring?.armed && b.ring.master.alive && keyShielded(b.ring.master)) {
      // The master key's guard ring holds its dome up: take the guards out, low, like any key's.
      const g = this.nearestGuard(v, b.ring.master);
      steer = this.guardRun(v, b.ring.master, g, MASTER_PALISADE_R);
      target = g.u;
      this.altTarget = this.extending ? Math.min(b.altMax - 0.5, b.altMax * 0.6 + 1.8) : b.altMin + 0.6;
      this.weave = !this.extending;
      this.intent = 'breaking master shield';
    } else if (ringTarget && v.bombs > 0) {
      steer = this.bombRun(v, ringTarget);
      target = ringTarget.u;
      this.intent = 'bombing master key';
    } else if (ringTarget && this.nearestDepot(v)) {
      // Out of bombs with the ring bared: shoot a depot open (or wait on the supply drop if there's none).
      const d = this.nearestDepot(v)!;
      steer = this.attack(v, d.u);
      target = d.u;
      this.altTarget = b.altMin + 0.6;
      this.intent = 'raiding depot';
    } else if (ringTarget) {
      const e = this.nearest(v, v.enemies, 90);
      if (e) { b.locate(e.pos, n); steer = this.attack(v, n); }
      this.intent = 'waiting on bombs';
    } else if (hollow && hollow.open) {
      // The hatch is open and what's under it hasn't been seen: line up and skim the floor over the hole.
      steer = this.attack(v, hollow.u);
      target = hollow.u;
      if (b.arc(v.u, hollow.u) < 35 && !this.extending) this.altTarget = b.altMin;
      this.intent = `diving → ${hollow.to.name}`;
    } else if (hollow?.hatch?.alive && v.bombs > 0) {
      steer = this.bombRun(v, hollow.hatch);
      target = hollow.hatch.u;
      this.intent = 'bombing hatch';
    } else if (leaving) {
      // Pick a route once: the one leading soonest to work (a world with a key still to crack, then
      // Crown once it's armed), new worlds and deeper ones first among equals.
      if (!this.route || !this.route.open) this.route = pickRoute(b, open, tired);
      const axis = windowAxis(b, this.route.to, n);
      steer = this.steerToward(v, tangentToward(v.u, axis, want));
      const here = v.launch.link === this.route;
      this.burning = here && v.launch.state === 'ready';
      this.intent = this.burning ? `burn → ${this.route.to.name}` : `route → ${this.route.to.name}`;
      // Climb to the top of the band on the approach: the gate floats just under the ceiling.
      const win = THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg);
      if (this.burning || v.u.angleTo(axis) < win * 1.8) this.altTarget = b.altMax + 4;
    } else if (key && keyShielded(key)) {
      // Shielded: take out the guard ring first. Fly low so auto-fire hits them.
      const g = this.nearestGuard(v, key);
      steer = this.guardRun(v, key, g, PALISADE_R);
      target = g.u;
      // Low enough for auto-fire to hit only on the final run in; otherwise cruise above the fort's
      // palisade so turning and extending don't plough through it.
      // Stay low and weave between the palisade posts on the way in (climbing over them leaves no room to
      // get back down before the guards); go high only while swinging out to line up the next run.
      this.altTarget = this.extending ? Math.min(b.altMax - 0.5, b.altMax * 0.6 + 1.8) : b.altMin + 0.6;
      this.weave = !this.extending;
      this.intent = `breaking shield → ${key.link?.to.name ?? ''}`;
    } else if (key && v.bombs > 0) {
      steer = this.bombRun(v, key);
      target = key.u;
      this.intent = `bombing key → ${key.link?.to.name ?? ''}`;
    } else if (key && v.bombs === 0 && this.nearestDepot(v)) {
      // Out of bombs with a key to crack: shoot a depot open. Fly low so auto-fire hits it.
      const d = this.nearestDepot(v)!;
      steer = this.attack(v, d.u);
      target = d.u;
      this.altTarget = b.altMin + 0.6;
      this.intent = 'raiding depot';
    } else {
      // Fight: make passes at the nearest enemy, or just patrol forward. Passes, not a chase: turning
      // onto one that's too close only orbits it, circling inside its fire.
      const e = this.nearest(v, v.enemies, 90);
      if (e) { b.locate(e.pos, n); steer = this.attack(v, n); }
      this.intent = e ? 'engaging' : 'patrol';
    }

    // Opportunistic: running (nearly) empty, an enemy carrying a powerup close by is worth a detour, while
    // nothing more pressing (a bomb run, the way out) is under way. Once armed, more come naturally.
    const busy = pressed || fight.length > 0 || this.runIn || this.burning || this.intent.startsWith('bombing') || this.intent.startsWith('diving') || this.intent.startsWith('out');
    this.huntCool -= this.dt;
    if (!busy && v.mods < HUNT_BELOW && this.huntCool <= 0) {
      const c = this.chase(this.nearest(v, v.enemies.filter((e) => e.carry && !this.ignored(e)), CARRIER_RANGE * (this.hunting ? 1 : 0.8)));
      this.hunting = !!c;
      if (c) {
        b.locate(c.pos, n);
        steer = this.attack(v, n);
        target = n;
        this.altTarget = THREE.MathUtils.clamp(b.locate(c.pos, ground), b.altMin + 0.6, b.altMax - 0.5);
        this.intent = 'hunting powerup';
        // A side hunt, not the job: after a while at it, back to work for a bit.
        this.huntT += this.dt;
        if (this.huntT > HUNT_SPELL) { this.huntT = 0; this.huntCool = CHASE_IGNORE; }
      }
    }

    // Pickups nearby beat everything except burning.
    if (!this.burning && !this.runIn && !pressed) {
      const p = this.bestPickup(v);
      if (p) {
        b.locate(p.pos, n);
        steer = this.collectRun(v, n);
        // At its height too: flying over the top of one doesn't take it.
        this.altTarget = THREE.MathUtils.clamp(p.alt, b.altMin + 0.3, b.altMax - 0.3);
        target = n;
        this.intent = 'pickup';
      } else this.going = null;
    }

    if (!pressed) steer = this.breakBank(steer);

    // Bullets first, then structures: a post is a certain hit, a bullet only a likely one, so structure
    // avoidance gets the last word on steering and sets a height floor that dodging can't undercut.
    // Committed to a run on a guard: no hopping or swerving off the line; low, so auto-fire hits it.
    if (this.runIn) this.altTarget = b.altMin + 0.6;
    else {
      // (Pressed by the boss: hop bullets, but hold the line.)
      const aim = this.altTarget;
      const s = this.dodge(v, steer);
      // (Nearly on a powerup: hop, but don't swerve off it.)
      const taking = this.going && target && !this.wide && b.arc(v.u, target) < 18;
      if (taking && v.alt - aim < 2 && aim - v.alt < 2) this.altTarget = aim;
      if (!pressed && !taking) steer = s;
      // Its weak points are open for a moment only: with a clear shot at one, stay on its level.
      else if (boss?.target && !boss.evade) this.altTarget = aim;
    }
    // Bombs it needs for the key (or the master key) are spoken for; any over that can clear a hot spot.
    const ring = b.ring?.armed && b.ring.master.alive ? b.ring.master : null;
    this.panicBomb(v, (key ?? ring)?.hp ?? 0);
    steer = this.avoidStrikes(v, steer);
    steer = this.avoidStructures(v, steer, target);
    steer = this.avoidGates(v, steer);
    this.weave = false;

    this.steer = THREE.MathUtils.clamp(steer, -1, 1);
    // Snappier while hopping off a layer: the last half-unit matters as much as the first.
    this.climb = THREE.MathUtils.clamp((this.altTarget - v.alt) * (this.hopHold > 0 || pressed || fight.length > 0 || this.going ? 1.6 : 0.6), -1, 1);
  }

  /** Under (or, too late for that, round) any open gate but the one it's leaving by. */
  private avoidGates(v: DemoView, steer: number) {
    const b = v.body;
    for (const g of v.gates) {
      if (this.burning && g.link === this.route) continue;
      const d = b.arc(v.u, g.axis);
      if (d > GATE_LOOK) continue;
      const wide = g.r + CFG.transfer.gateReach + GATE_CLEAR;
      const dir = this.dirTo(v, g.axis);
      const side = dir.dot(right) * d;
      if (d > wide && (dir.dot(v.f) < 0 || Math.abs(side) > wide)) continue;
      const under = g.alt - g.r - 0.6;
      this.altTarget = Math.min(this.altTarget, Math.max(b.altMin, under - 0.4));
      if (v.alt > under && d < GATE_LOOK * 0.5) {
        const way = side > 0 ? -1 : 1;
        // Arriving, or with a key just gone, one can be right in front: stick already hard over, no easing into it.
        if (d < GATE_SNAP) this.out = way;
        return way;
      }
    }
    return steer;
  }

  /** Stuck in a bank? Break it (see BANK_MAX). Goes by the stick as flown, so a dodge that's holding it over counts. */
  private breakBank(steer: number) {
    if (this.breakT > 0) {
      this.breakT -= this.dt;
      return 0;
    }
    const way = Math.abs(this.out) > 0.25 ? Math.sign(this.out) : 0;
    this.bankT = way && way === this.bankWay ? this.bankT + this.dt : 0;
    this.bankWay = way;
    // (Coming off it already?)
    if (this.bankT < BANK_MAX || steer * way < 0.25) return steer;
    this.bankT = 0;
    this.breakT = BANK_BREAK;
    return 0;
  }
  /** How long it's been steered round structures one way. */
  private avoidT = 0;
  private avoidWay = 0;
  private bankT = 0;
  private bankWay = 0;
  private breakT = 0;

  private panicCd = 0;

  /**
   * Under heavy fire, a spare bomb as a panic button: it kills the turrets and flak round where it
   * lands, low flyers, and every enemy bullet near the blast. Dropped when the fire's thick and
   * enough of it (or the guns making it) sit where this bomb would land.
   */
  private panicBomb(v: DemoView, reserve: number) {
    this.panicCd -= this.dt;
    if (this.bomb || this.panicCd > 0 || v.bombs <= reserve) return;
    const R = CFG.bomb.radius;
    let pressure = 0;
    let value = 0;
    for (const bl of v.enemyBullets) {
      if (bl.pos.distanceTo(v.pos) < PANIC_RANGE) pressure++;
      if (bl.pos.distanceTo(v.bombImpact) < R) value++;
    }
    if (pressure < PANIC_PRESSURE) return;
    for (const e of v.enemies) if (e.pos.distanceTo(v.bombImpact) < R * 1.4 + e.kind.radius) value += 2;
    const b = v.body;
    b.locate(v.bombImpact, ground);
    for (const s of b.structures) {
      if (!s.alive || (s.kind !== 'turret' && s.kind !== 'flak')) continue;
      if (b.arc(ground, s.u) < R + s.radius) value += 3;
    }
    if (value < PANIC_VALUE) return;
    this.bomb = true;
    this.panicCd = 1.5;
  }

  /** Line up over a structure and drop when the predicted impact is on it. */
  private bombRun(v: DemoView, s: Structure) {
    const b = v.body;
    // Bombs land well ahead (further on light worlds): leave room to line up behind that lead.
    b.locate(v.bombImpact, ground);
    const steer = this.attack(v, s.u, b.arc(ground, v.u));
    // Fly over it rather than round it, low enough for a short, accurate drop.
    this.altTarget = Math.min(b.altMax - 0.5, s.height + 2.5);
    // Compare along the surface: the predicted impact may be on its top, well above ground.
    this.bomb = b.arc(ground, s.u) < CFG.bomb.radius * 0.55;
    return steer;
  }

  private nearestDepot(v: DemoView) {
    return this.nearestOf(v, 'depot');
  }

  private nearestOf(v: DemoView, kind: Structure['kind']) {
    let best: Structure | null = null;
    let bestD = -2;
    for (const s of v.body.structures) {
      if (s.kind !== kind || !s.alive) continue;
      const d = s.u.dot(v.u);
      if (d > bestD) { bestD = d; best = s; }
    }
    return best;
  }

  /** The key to go for: the one opening the most forward route, nearest first among equals. */
  private nearestKey(v: DemoView) {
    let best: Structure | null = null;
    let bestScore = -Infinity;
    let bestD = -2;
    for (const l of v.body.links) {
      const s = l.key;
      if (l.open || !s?.alive) continue;
      const score = progress(l);
      const d = s.u.dot(v.u);
      if (score > bestScore || (score === bestScore && d > bestD)) { bestScore = score; bestD = d; best = s; }
    }
    return best;
  }

  /** Clock for give-ups (never reset). */
  private clock = 0;
  private chased = new WeakMap<object, number>();
  private ignore = new WeakMap<object, number>();
  /** Time spent hunting powerup carriers lately, and a cooldown once it's had its fill. */
  private huntT = 0;
  private huntCool = 0;
  private ignored(o: object) {
    return (this.ignore.get(o) ?? -Infinity) > this.clock;
  }
  /** Something it keeps turning after but never reaches (circling it): drop it for a while. */
  private chase<T extends object>(o: T | null): T | null {
    if (!o) return null;
    const t = (this.chased.get(o) ?? 0) + this.dt;
    this.chased.set(o, t);
    if (t < CHASE_GIVE_UP) return o;
    this.ignore.set(o, this.clock + CHASE_IGNORE);
    this.chased.delete(o);
    return null;
  }

  /**
   * A run on a guard inside a key fort's palisade. Straight in, the posts shove it off line and it circles
   * the fort. So it picks a gap with a clear straight line from the guard out through it, gets onto that
   * line well outside, and rides it in (aiming a little ahead along the line) onto the guard.
   */
  private guardRun(v: DemoView, key: Structure, guard: Structure, palR: number) {
    const b = v.body;
    const R = b.radius;
    const dk = v.u.angleTo(key.u) * R;
    if (this.extending) return this.attack(v, guard.u);
    // Flat map of the fort: the key at the origin, distances along the ground.
    const e1 = tangentToward(key.u, guard.u, gapE1);
    const e2 = gapE2.crossVectors(key.u, e1);
    const flat = (u: V3, out: THREE.Vector2) => {
      const t = tangentToward(key.u, u, gapT);
      const d = u.angleTo(key.u) * R;
      return out.set(t.dot(e1) * d, t.dot(e2) * d);
    };
    const G = flat(guard.u, gapG);
    const S = flat(v.u, gapS);
    const posts: THREE.Vector2[] = [];
    const angs: number[] = [];
    for (const s of b.structures) {
      if (!s.alive || s.kind !== 'pylon') continue;
      const d = s.u.angleTo(key.u) * R;
      if (Math.abs(d - palR) > 3) continue;
      const p = flat(s.u, new THREE.Vector2());
      posts.push(p);
      angs.push(Math.atan2(p.y, p.x));
    }
    if (angs.length < 3) return this.attack(v, guard.u);
    angs.sort((a, c) => a - c);
    const spacing = (Math.PI * 2) / (angs.length + 3);
    // Each gap: the line from the guard out through its middle. Clear of posts and the key, it's a run.
    let best: { P: THREE.Vector2; dir: THREE.Vector2 } | null = null;
    let bestCost = Infinity;
    for (let i = 0; i < angs.length; i++) {
      const a0 = angs[i];
      const a1 = i + 1 < angs.length ? angs[i + 1] : angs[0] + Math.PI * 2;
      if (a1 - a0 < spacing * 1.5) continue;
      const mid = (a0 + a1) / 2;
      const P = new THREE.Vector2(Math.cos(mid), Math.sin(mid)).multiplyScalar(palR);
      const dir = P.clone().sub(G).normalize();
      const far = P.clone().addScaledVector(dir, 30);
      if (segDist(gapO, G, far) < 7) continue; // through the key itself
      if (posts.some((p) => segDist(p, G, far) < 3.6)) continue;
      // Nearest from where we are to the start of the run, out in front of the gap.
      const cost = S.distanceTo(far) + Math.max(0, -S.clone().sub(P).dot(dir)) * 2;
      if (cost < bestCost) { bestCost = cost; best = { P, dir }; }
    }
    if (!best) return this.attack(v, guard.u);
    const { P, dir } = best;
    // Where we are along the line (out from the gap) and off to the side of it.
    const rel2 = S.clone().sub(P);
    const along = rel2.dot(dir);
    const side = Math.abs(rel2.x * dir.y - rel2.y * dir.x);
    const pg = P.distanceTo(G);
    if (dk < palR - 3) {
      // Inside: on the line and short of the guard, keep going straight at it; otherwise the usual pass.
      if (side < 5 && along > -pg + 1) {
        this.runIn = true;
        return this.steerToward(v, this.dirTo(v, guard.u));
      }
     
      return this.attack(v, guard.u);
    }
    let c: THREE.Vector2;
    // Inward along the line, on the sphere: if we're heading well away from it we're not lined up yet,
    // whatever our position (chasing the moving point along the line from there only circles).
    const inward = flatDir(key.u, e1, e2, R, P, gapIn.copy(P).addScaledVector(dir, -1).sub(P));
    const facing = inward.dot(v.f);
    const stage = along < 8 || side > along * 1.2 + 6 || facing < 0.2;
    if (stage) {
      // Not on the approach yet: out to the start of the run, well in front of the gap.
      c = P.clone().addScaledVector(dir, 26);
    } else {
      // On it: chase a point 18 ahead along the line, which pulls us onto it and in through the gap. Close
      // in, committed: straight at the guard until past it (then attack's usual swing out and round).
      if (along < 40) this.runIn = true;
      const t = along - 18;
      if (t <= -pg + 4) return this.steerToward(v, this.dirTo(v, guard.u));
      c = P.clone().addScaledVector(dir, t);
    }
    // Back from the flat map onto the sphere.
    const r = c.length();
    const w = gapT.copy(e1).multiplyScalar(c.x / Math.max(r, 1e-6)).addScaledVector(e2, c.y / Math.max(r, 1e-6));
    gapW.copy(key.u).applyAxisAngle(gapAx.crossVectors(key.u, w).normalize(), r / R);
    // The start point close by but off to the side: fly on and come round (turning for it only circles it).
    if (stage) return this.attack(v, gapW);
    return this.steerToward(v, this.dirTo(v, gapW));
  }

  private nearestGuard(v: DemoView, key: Structure) {
    // Stick with the one we're lining up on: switching mid-approach throws the run away.
    if (this.guardLock?.alive && key.guards!.includes(this.guardLock)) return this.guardLock;
    this.guardLock = this.pickGuard(v, key);
    return this.guardLock;
  }
  private guardLock: Structure | null = null;

  private pickGuard(v: DemoView, key: Structure) {
    let best = key.guards![0];
    let bestD = -2;
    for (const g of key.guards!) {
      if (!g.alive) continue;
      const d = g.u.dot(v.u);
      if (d > bestD) { bestD = d; best = g; }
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

  /**
   * Line up a run on a ground target. The ship can't turn tighter than speed / turnRate, so a
   * target close by and off to the side can't be reached by turning: fly on to open the range,
   * then come round for a straight run (instead of orbiting it forever).
   */
  private attack(v: DemoView, u: V3, lead = 0) {
    const dir = this.dirTo(v, u);
    const bearing = Math.abs(Math.atan2(dir.dot(right), dir.dot(v.f)));
    const dist = v.body.arc(v.u, u);
    const turnR = v.speed / CFG.ship.turnRate;
    if (this.extending) {
      if (dist > turnR * 2.6 + lead) this.extending = false;
      else return 0;
    } else if (dist < turnR * 1.8 + lead * 0.5 && bearing > 0.8) {
      this.extending = true;
      return 0;
    }
    return this.steerToward(v, dir);
  }

  /** The wave to fight, if it's on: empty when there's none up, it's well enough armed, or there's a job to finish. */
  private takeOnWave(v: DemoView) {
    const wave = v.enemies.filter((e) => e.kind.wave);
    this.waveCool -= this.dt;
    if (!wave.length) {
      if (this.onWave && this.waveAge > v.wavePay) this.waveCool = WAVE_REST;
      this.onWave = false;
      this.waveAge = 0;
      return wave;
    }
    this.waveAge += this.dt;
    if (this.onWave) {
      this.waveT += this.dt;
      if (this.waveT > WAVE_GIVEUP) { this.onWave = false; this.waveCool = WAVE_REST; }
    } else if (!v.boss && !this.runIn && !this.burning && !this.intent.startsWith('bombing') && (v.mods < WAVE_BELOW || v.waveBombs)
      && (this.waveCool <= 0 || v.waveBombs || (wave.length <= WAVE_FINISH && this.waveT < WAVE_GIVEUP))
      && wave.some((e) => e.pos.distanceTo(v.pos) < WAVE_NEAR)) {
      this.onWave = true;
      this.waveT = 0;
    }
    return this.onWave ? wave : [];
  }
  private onWave = false;
  private waveAge = 0;
  private waveT = 0;
  private waveCool = 0;

  /**
   * Fight a wave the way you would a Galaga challenge stage: hold the guns still, near enough, and let them
   * sweep across the shots. The squadron holds station off your nose, so banking one way drags all of it
   * across the line of fire the other way. So: bank toward whichever side has raiders left on it, and once
   * they've all gone by, bank back. Never after the one on the edge: that only takes it along with you.
   */
  private fightWave(v: DemoView, wave: DemoView['enemies']) {
    const b = v.body;
    this.extending = false;
    this.intent = 'fighting wave';
    // How far the squadron reaches to either side of the nose, and the raider nearest it.
    let lo = Infinity, hi = -Infinity, near = Infinity;
    let best = null as DemoView['enemies'][number] | null;
    for (const e of wave) {
      // Divers and stragglers coming back round aren't part of the sweep.
      if (e.phase === 'dive' || e.phase === 'return') continue;
      b.locate(e.pos, n);
      const d = this.dirTo(v, n);
      const a = Math.atan2(d.dot(right), d.dot(v.f));
      lo = Math.min(lo, a);
      hi = Math.max(hi, a);
      // Match the height of the next one due across the guns.
      const due = a * this.sweep > -0.03 ? Math.abs(a) : Math.abs(a) + 1;
      if (due < near) { near = due; best = e; }
    }
    if (!best) return 0;
    this.altTarget = THREE.MathUtils.clamp(best.alt, b.altMin + 0.6, b.altMax - 0.5);
    // Still on its way in: head for it.
    b.locate(best.pos, n);
    if (best.pos.distanceTo(v.pos) > SWEEP_NEAR) return this.steerToward(v, this.dirTo(v, n)) * 1.6;
    this.sweepT += this.dt;
    const left = this.sweep > 0 ? hi : -lo; // the furthest still to come
    if (left < -0.05 || (this.sweepT > SWEEP_MAX && (this.sweep > 0 ? -lo : hi) > 0)) {
      this.sweep = -this.sweep;
      this.sweepT = 0;
    }
    return this.sweep * SWEEP;
  }
  private sweep = 1;
  private sweepT = 0;
  private hunting = false;

  /** Bearing (right positive) and distance along the ground to a surface point, and about how long to reach it. */
  private reach(v: DemoView, u: V3) {
    const d = this.dirTo(v, u);
    const bearing = Math.atan2(d.dot(right), d.dot(v.f));
    const dist = v.body.arc(v.u, u);
    const r = v.speed / CFG.ship.turnRate;
    // Inside the circle it turns: it can't be steered onto from here, only by flying on and coming round.
    const x = Math.abs(dist * Math.sin(bearing)), y = dist * Math.cos(bearing);
    const inside = Math.hypot(x - r, y) < r - CFG.power.collectRadius;
    const t = dist / v.speed + (Math.abs(bearing) * 0.6) / CFG.ship.turnRate + (inside ? 2.2 : 0);
    return { bearing, dist, inside, t };
  }

  /** The pickup to go for: soonest reached, of those it can use and can get to before they blink out. */
  private going: object | null = null;
  private bestPickup(v: DemoView) {
    let best: DemoView['pickups'][number] | null = null, bestT = Infinity;
    for (const p of v.pickups) {
      if (this.ignored(p) || !v.wants(p.kind)) continue;
      v.body.locate(p.pos, n);
      const { dist, t } = this.reach(v, n);
      if (dist > PICKUP_RANGE || (!p.keep && t + PICKUP_SPARE > p.life - p.age)) continue;
      const cost = t - (p === this.going ? 0.7 : 0);
      if (cost < bestT) { bestT = cost; best = p; }
    }
    if (best && best !== this.going) this.wide = false;
    this.going = best;
    return best;
  }

  /** Fly through a pickup: straight at it if the turn's there to be made, else out wide first and come round. */
  private wide = false;
  private collectRun(v: DemoView, u: V3) {
    const { bearing, dist, inside } = this.reach(v, u);
    const r = v.speed / CFG.ship.turnRate;
    if (inside) this.wide = true;
    else if (dist > r * 2.1 || Math.abs(bearing) < 0.5) this.wide = false;
    this.extending = false;
    return this.wide ? 0 : this.steerToward(v, this.dirTo(v, u)) * 2;
  }

  private extending = false;
  /** On the last stretch of a run on a guard: no dodging, pickups or side hunts. */
  private runIn = false;
  /** Prefer steering round structures to climbing over them (low attack runs). */
  private weave = false;

  private steerToward(v: DemoView, dir: V3) {
    let a = Math.atan2(dir.dot(right), dir.dot(v.f));
    // Dead behind, the sign flips frame to frame and the stick (rate-limited) averages it to nothing:
    // pick a way round and keep it until the target's ahead again.
    if (Math.abs(a) > 2.4) {
      if (!this.turnSign) this.turnSign = Math.sign(a) || 1;
      a = this.turnSign * Math.abs(a);
    } else if (Math.abs(a) < 1.8) this.turnSign = 0;
    return a * 2.5;
  }
  private turnSign = 0;

  /**
   * Structures ahead: climb over what we can clear in time, steer round what we can't. Looks about
   * 1.3 s ahead; the closer and more head-on a structure is, the harder it steers away.
   */
  private avoidStructures(v: DemoView, steer: number, target: V3 | null) {
    const b = v.body;
    const look = Math.max(30, v.speed * 1.3);
    const climbRate = CFG.ship.maxClimbSpeed * 0.5; // what we can rely on gaining, allowing for accel
    let push = 0;
    let floor = -Infinity;
    // On an attack run, anything beyond the target doesn't matter yet: we pull up after the pass.
    let limit = look;
    if (target) {
      b.worldPos(target, 0, ground);
      const ta = rel.copy(ground).sub(v.pos).dot(v.f);
      if (ta > 0) limit = Math.min(look, ta - 1);
    }
    for (const s of b.structures) {
      if (!s.alive || s.u === target) continue;
      b.worldPos(s.u, 0, ground);
      rel.copy(ground).sub(v.pos);
      const ahead = rel.dot(v.f);
      if (ahead < -s.radius || ahead > limit) continue;
      const side = rel.dot(right);
      const clear = s.radius + 2.4;
      if (Math.abs(side) > clear + 2) continue;
      const over = s.height + 1.8; // altitude that clears it
      if (v.alt > over - 0.6) continue;
      const t = Math.max(0, ahead) / Math.max(v.speed, 1);
      // Weaving: only climb for things too wide to steer round in time (the key fort's own key).
      const climbable = over < b.altMax - 0.3 && (!this.weave || s.radius > 2.2);
      if (climbable) floor = Math.max(floor, over);
      if (climbable && over - v.alt < climbRate * t) continue; // we'll make it over
      // Can't clear it in time (or at all): steer away, harder the closer and more head-on it is.
      const urgency = (1 - Math.max(0, ahead) / look) * (1 - Math.min(1, Math.abs(side) / (clear + 2)));
      // Pass on the side already chosen; otherwise away from it (or, dead ahead, the way we're turning).
      const dir = this.avoidDir || (Math.abs(side) > 0.3 ? -Math.sign(side) : steer >= 0 ? 1 : -1);
      push += dir * (0.8 + 3 * urgency);
    }
    if (floor > -Infinity) this.altTarget = Math.max(this.altTarget, floor);
    if (Math.abs(push) > 0.3) {
      // Commit to that side until well clear, so the next frame doesn't pick the other one.
      const way = Math.sign(push);
      this.avoidT = way === this.avoidWay ? this.avoidT + this.dt : 0;
      this.avoidWay = way;
      this.avoidDir = way;
      this.avoidHold = 0.5;
      // But not for good: among a cluster there's always another coming round, and it'd orbit the lot. Choose afresh.
      if (this.avoidT > ORBIT_MAX) { this.avoidDir = 0; this.avoidT = 0; }
      return steer * 0.25 + push;
    }
    if (this.avoidHold > 0) {
      // Just cleared it: don't swing straight back into it.
      this.avoidHold -= this.dt;
      if (this.avoidHold <= 0) this.avoidDir = 0;
      else if (Math.sign(steer) === -this.avoidDir) return steer * 0.25;
    }
    return steer;
  }

  /** Get out from under a strike that's coming down on the line ahead. */
  private avoidStrikes(v: DemoView, steer: number) {
    const b = v.body;
    let push = 0;
    for (const h of v.hazards) {
      b.worldPos(h.u, 0, ground);
      rel.copy(ground).sub(v.pos);
      const ahead = rel.dot(v.f);
      if (ahead < -h.r || ahead > v.speed * 1.8) continue;
      const side = rel.dot(right);
      if (Math.abs(side) > h.r + 3) continue;
      const dir = Math.abs(side) > 0.5 ? -Math.sign(side) : steer >= 0 ? 1 : -1;
      push += dir * 2.5;
    }
    if (push === 0) return steer;
    this.intent = 'evading strike';
    return steer * 0.2 + push;
  }

  /** Altitude hop in progress (dodging a volley by changing layer), held a moment so it doesn't flip. */
  private hopAlt = 0;
  /** Sidestepping lately, and a rest from it once it's gone on too long. */
  private sideT = 0;
  private sideCool = 0;
  private hopHold = 0;
  /** Enemy positions last frame, to tell how they're moving. */
  private enemyLast = new Map<object, V3>();

  /**
   * Predict each nearby bullet's closest approach over the next moment. Bullets settle on the layer you
   * were at when they were fired, so the first answer is to hop off that layer, just clear of it, and
   * keep the nose on the target. Sidestep only when there's no room or no time to hop.
   */
  private dodge(v: DemoView, steer: number) {
    // Look-ahead: 0.6 s, or 1.2 s for a dasher (its wind-up plus some of its lunge).
    const b = v.body;
    const up = b.upAt(v.u, ground);
    let push = 0;
    let threats = 0;
    let lo = Infinity, hi = -Infinity, soonest = 1.2;
    // One threat: where it is, how it moves, the layer it's on, and how close (in height) still hits.
    const consider = (pos: V3, vel: V3, layer: number, clear: number, reach: number, H = 0.6) => {
      rel.copy(pos).sub(v.pos);
      if (rel.lengthSq() > 40 * 40) return;
      rv.copy(vel).addScaledVector(v.f, -v.speed);
      const t = THREE.MathUtils.clamp(-rel.dot(rv) / Math.max(rv.lengthSq(), 1e-6), 0, H);
      // Where it'll be across the ground (its layer is handled separately: that's the hop).
      miss.copy(rel).addScaledVector(rv, t);
      const lateral = miss.addScaledVector(up, -miss.dot(up)).length();
      if (lateral > reach) return;
      // Already off its layer, and staying off: it'll pass over or under.
      if (Math.abs(layer - v.alt) > clear && (this.hopHold <= 0 || Math.abs(layer - this.hopAlt) > clear)) return;
      threats++;
      lo = Math.min(lo, layer - clear);
      hi = Math.max(hi, layer + clear);
      soonest = Math.min(soonest, t);
      const w = (1 - lateral / reach) * (1.4 - t / H);
      push += (miss.dot(right) > 0 ? -1 : 1) * w * 3;
    };
    for (const bl of v.enemyBullets) consider(bl.pos, n.copy(bl.f).multiplyScalar(bl.speed), bl.altTarget, HOP_CLEAR, 2.4, 0.8);
    // Rammers too (leeches, dashers, anything on a collision course). They follow your height only slowly,
    // so a hop clears them the same way. Their speed is measured frame to frame.
    const seen = new Map<object, V3>();
    for (const e of v.enemies) {
      const last = this.enemyLast.get(e);
      // A dasher winding up, or lunging: take it as coming down its heading at full tilt, and move early.
      const lunge = e.tele || e.phase === 'dash';
      const vel = lunge ? n.copy(e.f).multiplyScalar(DASH_SPEED)
        : last && this.dt > 0 ? n.copy(e.pos).sub(last).divideScalar(this.dt) : n.set(0, 0, 0);
      seen.set(e, (last ?? new THREE.Vector3()).copy(e.pos));
      const touch = e.kind.radius + 0.8;
      consider(e.pos, vel, e.alt, touch + 0.6, touch + 0.8, lunge ? 1.2 : 0.6);
    }
    this.enemyLast = seen;
    this.hopHold -= this.dt;
    if (threats === 0) {
      this.sideT = Math.max(0, this.sideT - this.dt * 2);
      if (this.hopHold > 0) this.altTarget = this.hopAlt;
      return steer;
    }
    this.intent = 'evading';
    // Hop: just above the highest threatening layer or just below the lowest, whichever is nearer and fits.
    const upTo = hi + 0.4, downTo = lo - 0.4;
    const canUp = upTo <= b.altMax, canDown = downTo >= b.altMin;
    let to: number | null = null;
    const keep = this.hopAlt >= hi || this.hopAlt <= lo;
    if (this.hopHold > 0 && keep) to = this.hopAlt;
    else if (canUp && canDown) to = upTo - v.alt < v.alt - downTo ? upTo : downTo;
    else to = canUp ? upTo : canDown ? downTo : null;
    if (to !== null) {
      this.hopAlt = to;
      this.hopHold = 0.6;
      this.altTarget = to;
      // In time? (Allowing for getting the climb going.) Then hold course: that's the point.
      const needT = Math.abs(to - v.alt) / (CFG.ship.maxClimbSpeed * 0.6) + 0.12;
      if (needT < soonest + 0.1) return steer;
    }
    // No room or no time: sidestep too, still leaning on the course. But not for long: something keeping
    // pace alongside keeps pushing the same way, and sidestepping it for good is flying in circles.
    this.sideCool -= this.dt;
    if (Math.abs(push) <= 0.2 || this.sideCool > 0) return steer;
    this.sideT += this.dt;
    if (this.sideT > SIDESTEP_MAX) { this.sideT = 0; this.sideCool = SIDESTEP_REST; }
    return steer * 0.35 + push;
  }

  // ---------------------------------------------------------------- transit

  /** How fast it's going round the slide's wall (rad/s), from the angle last frame. */
  private thRate = 0;
  private lastTh: number | null = null;
  /** Sideways push to swing round the slide from angle `th` to `to`, easing off early so it doesn't overshoot. */
  private swing(th: number, to: number) {
    const at = th + this.thRate * 0.25;
    return THREE.MathUtils.clamp(Math.atan2(Math.sin(to - at), Math.cos(to - at)) * 6, -4, 4);
  }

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

    // In the slide, go by angle round the tube (across it is no guide: the wall curves up and away). Powerups
    // first, then rings. A swing right round takes about a second.
    const bar = t.wall?.barrier;
    const g = t.wall?.goal;
    if (t.wall) {
      const d = t.wall.th - (this.lastTh ?? t.wall.th);
      this.thRate = this.dt > 0 ? d / this.dt : 0;
      this.lastTh = t.wall.th;
    } else this.lastTh = null;
    if (t.wall && g) {
      tx = this.swing(t.wall.th, g.th);
      ty = (g.h - t.wall.h) * 1.5;
      this.intent = g.pod ? 'pickup' : 'gate';
    }

    for (const rock of t.rocks) {
      rel.copy(rock.pos).sub(t.pos);
      const ahead = rel.dot(t.tan);
      if (ahead < 0 || ahead > (t.wall ? 65 : 45)) continue;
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

    // Slide barriers come first: hop a low band, else swing round to where its gap will be.
    // (Unless there's something to pick up well before the barrier, with time to come round for its gap after.)
    if (t.wall && bar && bar.ahead < 200 && !(g && g.ahead < bar.ahead - 110)) {
      const hop = bar.height < CFG.transfer.slideHMax - 0.5;
      if (hop) {
        ty = (bar.height + 1.5 - t.wall.h) * 2;
        if (this.intent !== 'evading' && !g) tx = 0;
      } else {
        tx = this.swing(t.wall.th, bar.gap);
        ty = (2 - t.wall.h) * 0.5;
      }
      this.intent = 'gate';
    }

    this.steer = THREE.MathUtils.clamp(tx * 0.5, -1, 1);
    this.climb = THREE.MathUtils.clamp(ty * 0.5, -1, 1);
  }
}
