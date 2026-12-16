import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import type { Controls } from './input';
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
  enemies: readonly { pos: V3; f: V3; alt: number; tele?: boolean; phase?: string; kind: { radius: number; name: string }; carry?: unknown }[];
  /** altTarget: the layer a bullet settles on (your altitude when it was fired). */
  enemyBullets: readonly { pos: V3; f: V3; speed: number; altTarget: number }[];
  speed: number;
  pickups: readonly { pos: V3 }[];
  bombs: number;
  /** Powerup levels carried (out of CFG.power.cap). */
  mods: number;
  bombImpact: V3;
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
    /** On the slide: angle round the tube, height off the wall, and the next barrier (gap where it'll be on arrival). */
    wall: null | { th: number; h: number; barrier: null | { ahead: number; gap: number; gapHalf: number; height: number } };
  };
}

/** How much a route moves the demo forward: new worlds first, then deeper ones. */
function progress(l: Link) {
  return (l.to.visited ? 0 : 10) + (l.to.tier - l.from.tier);
}

/** Backstop: leave a world after this long even with work left (it may be beyond the autopilot). */
const STALL = 120;
/** How far off the autopilot will turn aside to hunt an enemy carrying a powerup. */
const CARRIER_RANGE = 70;
/** It only goes hunting with fewer powerups than this. */
const HUNT_BELOW = 2;
/** How long it hunts a hollow's wardens before heading back out. */
const HOLLOW_TIME = 45;

/** Somewhere the stage still needs you: a key to crack, or Crown once its ring is armed or cleared. */
function hasWork(o: Body) {
  return o.links.some((l) => !l.open && !!l.key?.alive) || (!!o.ring && (o.ring.armed || o.ring.cleared));
}

/** Warps along open routes from `start` to the nearest world with work (not counting `skip`). */
function hops(start: Body, skip: Body): number {
  const seen = new Set<Body>([start]);
  let frontier = [start];
  for (let d = 0; frontier.length; d++) {
    if (frontier.some((o) => o !== skip && hasWork(o))) return d;
    const next: Body[] = [];
    for (const o of frontier) for (const l of o.links) if (l.open && !seen.has(l.to)) { seen.add(l.to); next.push(l.to); }
    frontier = next;
  }
  return Infinity;
}

/** The open route to take out of `b`: fewest warps to work, then new worlds and deeper ones. */
function pickRoute(b: Body, open: Link[]): Link {
  const cost = (l: Link) => hops(l.to, b) * 100 - progress(l);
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
  private altTarget = 0;
  /** What it's doing, for the HUD. */
  intent = '';
  private dt = 0;
  /** Steering actually sent last frame (rate-limited). */
  private out = 0;
  /** Side chosen to pass the structure in the way (+1 right, -1 left), held a moment once clear. */
  private avoidDir = 0;
  private avoidHold = 0;

  update(dt: number, v: DemoView) {
    this.bomb = this.burning = false;
    this.fire = true;
    this.dt = dt;
    if (v.mode === 'transit') {
      this.body = null;
      this.flyTransit(v);
    } else {
      if (v.body !== this.body) {
        this.body = v.body;
        this.time = 0;
        this.route = null;
      }
      this.time += dt;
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

    const key = this.nearestKey(v);
    const open = b.links.filter((l) => l.open);
    // The stage goal is every route open, so it stays while this world has a key it can crack. It
    // leaves when there's none left, when it has no way to get bombs for the one that's left, or
    // (a backstop) when it's been here a long time.
    const stuck = key !== null && !keyShielded(key) && v.bombs === 0 && !this.nearestDepot(v);
    const leaving = open.length > 0 && (key === null || stuck || this.time > STALL);

    let steer = 0;
    let target: V3 | null = null; // ground target being attacked (not avoided)
    const exit = b.inverted ? b.holes.find((h) => h.open) : undefined;
    // A world with a hollow not yet seen: the demo goes and shows it off.
    const hollow = b.inverted ? undefined : b.holes.find((h) => !h.to.visited);
    // Crown's master key, once its dome is down.
    const ringTarget = b.ring?.armed && b.ring.master.alive && !b.ring.master.shield ? b.ring.master : null;
    // In a hollow: its wardens, each with a powerup (nearest first).
    const warden = b.inverted ? this.nearest(v, v.enemies.filter((e) => e.kind.name === 'warden'), Infinity) : null;
    // Inside Kettle: the anchors on the chamber wall, then the vents on the core.
    const fort = this.nearestOf(v, 'anchor') ?? this.nearestOf(v, 'vent');
    if (fort) {
      // Low, so auto-fire hits it, and a bomb whenever the drop would land on it.
      steer = this.attack(v, fort.u);
      target = fort.u;
      this.altTarget = b.altMin + 0.6;
      b.locate(v.bombImpact, ground);
      this.bomb = v.bombs > 0 && ground.angleTo(fort.u) * b.radius < CFG.bomb.radius * 0.55;
      this.intent = `attacking ${fort.kind}`;
    } else if (exit && (!warden || this.time > HOLLOW_TIME)) {
      // In a hollow with the wardens down (or time's up): back to the hole, skimming the floor to drop in.
      steer = this.steerToward(v, this.dirTo(v, exit.u));
      target = exit.u;
      if (v.u.angleTo(exit.u) * b.radius < 35) this.altTarget = b.altMin;
      this.intent = `out → ${exit.to.name}`;
    } else if (warden) {
      b.locate(warden.pos, n);
      steer = this.attack(v, n);
      target = n;
      this.altTarget = THREE.MathUtils.clamp(warden.alt, b.altMin + 0.6, b.altMax - 0.5);
      this.intent = 'hunting warden';
    } else if (b.ring?.cleared) {
      // Crown's ring is down: up into the final gate on the pole.
      steer = this.steerToward(v, this.dirTo(v, b.ring.axis));
      if (v.u.angleTo(b.ring.axis) * b.radius < 40) this.altTarget = b.altMax + 4;
      this.burning = true;
      this.intent = 'final gate';
    } else if (b.ring?.armed && b.ring.master.alive && keyShielded(b.ring.master)) {
      // The master key's guard ring holds its dome up: take the guards out, low, like any key's.
      const g = this.nearestGuard(v, b.ring.master);
      steer = this.attack(v, g.u);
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
      if (v.u.angleTo(hollow.u) * b.radius < 35 && !this.extending) this.altTarget = b.altMin;
      this.intent = `diving → ${hollow.to.name}`;
    } else if (hollow?.hatch?.alive && v.bombs > 0) {
      steer = this.bombRun(v, hollow.hatch);
      target = hollow.hatch.u;
      this.intent = 'bombing hatch';
    } else if (leaving) {
      // Pick a route once: the one leading soonest to work (a world with a key still to crack, then
      // Crown once it's armed), new worlds and deeper ones first among equals.
      if (!this.route || !this.route.open) this.route = pickRoute(b, open);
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
      steer = this.attack(v, g.u);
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
    const busy = this.burning || this.intent.startsWith('bombing') || this.intent.startsWith('diving') || this.intent.startsWith('out');
    if (!busy && v.mods < HUNT_BELOW) {
      const c = this.nearest(v, v.enemies.filter((e) => e.carry), CARRIER_RANGE);
      if (c) {
        b.locate(c.pos, n);
        steer = this.attack(v, n);
        target = n;
        this.altTarget = THREE.MathUtils.clamp(b.locate(c.pos, ground), b.altMin + 0.6, b.altMax - 0.5);
        this.intent = 'hunting powerup';
      }
    }

    // Pickups nearby beat everything except burning.
    if (!this.burning) {
      const p = this.nearest(v, v.pickups, 45);
      if (p) {
        b.locate(p.pos, n);
        steer = this.steerToward(v, this.dirTo(v, n));
        this.intent = 'pickup';
      }
    }

    // Bullets first, then structures: a post is a certain hit, a bullet only a likely one, so structure
    // avoidance gets the last word on steering and sets a height floor that dodging can't undercut.
    steer = this.dodge(v, steer);
    // Bombs it needs for the key (or the master key) are spoken for; any over that can clear a hot spot.
    const ring = b.ring?.armed && b.ring.master.alive ? b.ring.master : null;
    this.panicBomb(v, (key ?? ring)?.hp ?? 0);
    steer = this.avoidStrikes(v, steer);
    steer = this.avoidStructures(v, steer, target);
    this.weave = false;

    this.steer = THREE.MathUtils.clamp(steer, -1, 1);
    // Snappier while hopping off a layer: the last half-unit matters as much as the first.
    this.climb = THREE.MathUtils.clamp((this.altTarget - v.alt) * (this.hopHold > 0 ? 1.6 : 0.6), -1, 1);
  }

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
      if (ground.angleTo(s.u) * b.radius < R + s.radius) value += 3;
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
    const steer = this.attack(v, s.u, ground.angleTo(v.u) * b.radius);
    // Fly over it rather than round it, low enough for a short, accurate drop.
    this.altTarget = Math.min(b.altMax - 0.5, s.height + 2.5);
    // Compare along the surface: the predicted impact may be on its top, well above ground.
    this.bomb = ground.angleTo(s.u) * b.radius < CFG.bomb.radius * 0.55;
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

  private nearestGuard(v: DemoView, key: Structure) {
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
    const dist = v.u.angleTo(u) * v.body.radius;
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

  private extending = false;
  /** Prefer steering round structures to climbing over them (low attack runs). */
  private weave = false;

  private steerToward(v: DemoView, dir: V3) {
    return Math.atan2(dir.dot(right), dir.dot(v.f)) * 2.5;
  }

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
      this.avoidDir = Math.sign(push);
      this.avoidHold = 0.5;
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
    // No room or no time: sidestep too, still leaning on the course.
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

    // Slide barriers come first: hop a low band, else swing round to where its gap will be.
    const bar = t.wall?.barrier;
    if (t.wall && bar && bar.ahead < 420) {
      const hop = bar.height < CFG.transfer.slideHMax - 0.5;
      const miss = Math.atan2(Math.sin(bar.gap - t.wall.th), Math.cos(bar.gap - t.wall.th));
      if (hop) {
        ty = (bar.height + 1.5 - t.wall.h) * 2;
        if (this.intent !== 'evading') tx = 0;
      } else {
        tx = THREE.MathUtils.clamp(miss * 6, -2, 2) * 2;
        ty = (2 - t.wall.h) * 0.5;
      }
      this.intent = 'gate';
    }

    this.steer = THREE.MathUtils.clamp(tx * 0.5, -1, 1);
    this.climb = THREE.MathUtils.clamp(ty * 0.5, -1, 1);
  }
}
