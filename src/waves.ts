import * as THREE from 'three';
import type { Body } from './body';
import type { Enemy, EnemyField } from './enemies';
import { CFG } from './config';
import { MODS, type Mod } from './powerups';
import { damp, moveAlong, tangentToward } from './sphere';

// Waves: the shoot-'em-up moment inside the open world. Every so often a squadron flies in from
// ahead and takes station in front of you. It keeps pace with you wherever you fly, so it stays on
// your screen until you clear it, while everything else carries on around it.
//
// The squadron is a flock. Each raider has a slot in a formation hung off an anchor point ahead of
// the ship; it seeks its slot, keeps clear of its wingmates, and matches their drift, so the shape
// lags, stretches and re-forms as you turn instead of moving as one rigid piece.
//
// They're dumb but pushy: a lazy sidestep now and then when they're in your sights, plain aim at where
// you are, but a lot of fire. Raiders peel off to ram-dive at you (in pairs, later on), and after
// every whole-wave salvo the formation presses in close before falling back.
//
// Altitude: by default the squadron follows your altitude (lazily, so a quick climb or dive gets you
// clear of its line for a moment), which keeps it easy to hit. With a wing's `layers` on, it flies on a layer of
// its own a little above or below yours, so lining up a shot means climbing or diving to meet it; the
// layer shifts on a slow timer, and sometimes it's yours. Kept for harder worlds.
//
// Wings: every world has a wing of its own (its squadron's look and moves), and wings spread along
// open routes. A world's deck is every wing whose home can reach it through open routes, weighted down
// by the number of hops, so opening a route sends the source's wings on to the destination, and a route
// back to an earlier world brings the harder wings home with you.

export interface WaveDef {
  /** Seconds on the body before the first wave. */
  first: number;
  /** Seconds between a wave being cleared and the next one. */
  every: number;
}

export type WingName = 'raider';

export interface Wing {
  name: WingName;
  /** The world it's native to: it spreads from here along open routes. */
  home: string;
  /** What the radio calls it when it turns up somewhere new. */
  call: string;
  color: number;
  /** Fly on an altitude layer of their own instead of following yours (harder to hit). */
  layers: boolean;
}

export const WINGS: Record<WingName, Wing> = {
  /** Kettle's: the basics. Potshots, ram dives, the whole-wave salvo. */
  raider: { name: 'raider', home: 'Kettle', call: 'Raiders', color: 0xffe040, layers: false },
};

/** Each hop from its home multiplies a wing's weight in the deck by this. */
const FALLOFF = 0.5;

export interface DeckEntry { wing: Wing; hops: number; weight: number }

/** The wings that can turn up on `body`: each one whose home reaches it through open routes, by hops. */
export function deckFor(body: Body, bodies: Body[]): DeckEntry[] {
  const out: DeckEntry[] = [];
  for (const wing of Object.values(WINGS)) {
    const home = bodies.find((b) => b.name === wing.home);
    if (!home) continue;
    const hops = hopsAlongOpen(home, body);
    if (hops < 0) continue;
    out.push({ wing, hops, weight: FALLOFF ** hops });
  }
  return out;
}

/** Fewest open routes from `a` to `b` (0 for itself), or -1 if they don't connect yet. */
function hopsAlongOpen(a: Body, b: Body) {
  const seen = new Map<Body, number>([[a, 0]]);
  const queue = [a];
  while (queue.length) {
    const c = queue.shift()!;
    const d = seen.get(c)!;
    if (c === b) return d;
    for (const l of c.links) {
      if (!l.open || seen.has(l.to)) continue;
      seen.set(l.to, d + 1);
      queue.push(l.to);
    }
  }
  return -1;
}

const WHITE = new THREE.Color(0xffffff);

/** A weapon you're short of, weighted by how short (null if you're full on everything). */
function pickMod(view: { need(m: Mod): number }): Mod | null {
  let total = 0;
  for (const m of MODS) total += view.need(m);
  if (total <= 0) return null;
  let r = Math.random() * total;
  for (const m of MODS) if ((r -= view.need(m)) <= 0 && view.need(m) > 0) return m;
  return null;
}

function drawWing(deck: DeckEntry[]): Wing | null {
  let total = 0;
  for (const d of deck) total += d.weight;
  let r = Math.random() * total;
  for (const d of deck) if ((r -= d.weight) <= 0) return d.wing;
  return deck[deck.length - 1]?.wing ?? null;
}

type Shape = 'vee' | 'line' | 'arc' | 'ring';
const SHAPES: Shape[] = ['vee', 'arc', 'line', 'ring'];

const W = {
  warn: 0.5, // beat between the wave being due and it arriving (unannounced)
  ahead: 26, // how far in front of you the formation holds
  press: 12, // how much closer it comes while pressing in after a salvo
  pressTime: 2.5,
  spawnAhead: 125, // where they appear (over the horizon)
  shapeTime: 7, // seconds per formation shape
  seek: 1.7, // slot spring (per second)
  gain: 3.2, // how hard velocity chases the desired velocity
  sepRadius: 5,
  sepPush: 26,
  alignRadius: 12,
  align: 0.6,
  holdRel: 32, // fastest a raider moves relative to you while holding
  enterRel: 75,
  returnRel: 100,
  lostDist: 18, // further than this from its slot, a holding raider breaks to catch up
  jink: 16, // sideways kick when sidestepping your line of fire
  nerve: [2.5, 3.5], // seconds before a raider will sidestep again
  lineHalfWidth: 2.8, // how close to your nose line counts as "in the line of fire"
  diveSpeed: 60,
  diveHome: 0.9, // seconds a diver keeps turning toward you before it commits
  layerGap: 3.5, // how far off your altitude the squadron's layer sits
  layerYours: 0.35, // chance a new layer is just your altitude
  layerSpread: 0.8, // each raider's own offset within the layer
  layerRate: 1.4, // how quickly raiders change altitude
  aceFrom: 2, // wave level from which a wave flies with an ace
  aceHp: 2, // extra hits an ace takes
  aceTint: 0.55, // how far toward white an ace's colour is
  diveTele: 0.55,
  diveTime: 2.4,
  leaveRel: 70, // how fast a standing-down raider pulls away from you
  leaveDist: 95, // ...and how far ahead it gets before it's gone
  fort: 36, // inside this far of a live key (or Crown's master key), waves stand down
  backIn: 1.5, // seconds after you leave a fort before the next wave comes in
};

// Rank: how hard this world's waves are flying, 0..1 between its floor and ceiling (in "wave levels":
// level 1 is Kettle's first wave). Fast clears push it up, hits knock it back, and each world keeps its own.
// The ceiling lifts with the toughest wing that can reach the world, so wings brought back to an earlier
// world bring their difficulty with them.
const RANK = {
  fast: 10, // clear inside this many seconds for the full rank gain and the shortest gap
  slow: 25, // ...and by this many for the least
  up: [0.25, 0.04], // rank gained for a fast .. slow clear
  hit: 0.2, // rank lost per hit taken
  gapMin: 1.5, // seconds before the next wave after the fastest clear (the slowest waits the world's `every`)
  floor: (tier: number) => 1 + tier * 1.5,
  ceil: (tier: number) => 4 + tier * 2,
};

const TAU = Math.PI * 2;
const tA = new THREE.Vector3();
const tB = new THREE.Vector3();
const tC = new THREE.Vector3();
const tD = new THREE.Vector3();
const tE = new THREE.Vector3();
const slotOut = new THREE.Vector2();

export class Waves {
  /** Waves launched on this body so far: drives escalation. */
  n = 0;
  state: 'off' | 'idle' | 'warn' | 'active' = 'off';
  private def: WaveDef | null = null;
  /** The wing flying the current (or last) wave. */
  wing: Wing = WINGS.raider;
  private timer = 0;
  private t = 0; // time since this wave arrived
  private shape = 0;
  private diveCd = 0;
  private salvoCd = 0;
  private salvoTele = 0;
  private size = 0;
  /** Difficulty of the current wave, in wave levels (from rank, between the world's floor and ceiling). */
  private lv = 1;
  /** The marked member of this wave, if it has one: it carries a pickup, and killing it cancels the wave's fire. */
  private ace: Enemy | null = null;
  /** Each world's rank, kept between visits. */
  private ranks = new WeakMap<Body, number>();
  private last = new THREE.Vector3();
  /** The squadron's altitude layer (absolute), and how long you've been sitting on it. */
  private layer = 0;
  private layerCd = 0;
  /** Pressing in after a salvo (seconds left). */
  private press = 0;

  constructor(private F: EnemyField) {}

  reset(def: WaveDef | undefined | null) {
    this.def = def ?? null;
    this.state = this.def ? 'idle' : 'off';
    this.timer = this.def?.first ?? 0;
    this.n = 0;
  }

  get members(): Enemy[] {
    return this.F.enemies.filter((e) => e.kind.name === 'raider' && e.phase !== 'leave');
  }

  get rank() { return this.F.world ? this.ranks.get(this.F.world) ?? 0 : 0; }
  set rank(v: number) { if (this.F.world) this.ranks.set(this.F.world, THREE.MathUtils.clamp(v, 0, 1)); }

  /** A raider shot down. The ace takes the whole wave's fire down with it. */
  died(e: Enemy) {
    if (e !== this.ace) return;
    this.ace = null;
    for (const m of this.F.enemies) if (m.kind.name === 'raider') this.F.cancelBullets(m.id, m.pos);
    this.F.notifyWave('ace', this.n, e.pos, this.wing.color);
  }

  /** You took a hit: this world's waves ease off. */
  hurt() {
    if (this.state !== 'off') this.rank -= RANK.hit;
  }

  /** Inside a fort's perimeter (a live key or master key), where waves leave you to the ground fight. */
  private atFort() {
    const body = this.F.world!;
    const u = this.F.view.u;
    for (const s of body.structures) {
      if (!s.alive || (s.kind !== 'key' && s.kind !== 'master')) continue;
      if (u.angleTo(s.u) * body.radius < W.fort) return true;
    }
    return false;
  }

  /** The wave peels off and flies away over the horizon; the next comes once you're out of the fort. */
  private standDown() {
    for (const e of this.members) {
      e.phase = 'leave';
      e.tele = false;
    }
    this.salvoTele = 0;
    this.state = 'idle';
    this.timer = W.backIn;
  }

  update(dt: number) {
    if (this.state === 'off' || !this.F.world) return;
    if (this.atFort()) {
      // Held off while you take on a fort, and back soon after you leave it.
      if (this.state === 'active') this.standDown();
      else if (this.state === 'warn') this.state = 'idle';
      this.timer = Math.max(this.timer, W.backIn);
      return;
    }
    if (this.state === 'idle') {
      // No waiting out the arrival grace: they take a few seconds to fly in, and hold fire until it's over.
      this.timer -= dt;
      if (this.timer <= 0) {
        this.state = 'warn';
        this.timer = W.warn;
        this.F.notifyWave('warn', this.n + 1, this.F.view.pos, this.wing.color);
      }
      return;
    }
    if (this.state === 'warn') {
      this.timer -= dt;
      if (this.timer <= 0) {
        // Drawn from the deck as it stands now, so a route opened mid-visit counts straight away.
        const wing = drawWing(deckFor(this.F.world!, this.F.system));
        if (wing) {
          this.wing = wing;
          this.launch();
        } else {
          this.state = 'idle';
          this.timer = this.def!.every;
        }
      }
      return;
    }
    // active
    this.t += dt;
    const list = this.members;
    if (list.length === 0) {
      // The quicker the clear, the more rank it earns and the sooner the next wave: keep up and it's a stream.
      const k = THREE.MathUtils.smoothstep(this.t, RANK.fast, RANK.slow);
      this.rank += THREE.MathUtils.lerp(RANK.up[0], RANK.up[1], k);
      this.state = 'idle';
      this.timer = THREE.MathUtils.lerp(RANK.gapMin, Math.max(RANK.gapMin, this.def!.every), k);
      this.F.notifyWave('clear', Math.round(this.lv), this.last, this.wing.color);
      return;
    }
    this.shape = Math.floor(this.t / W.shapeTime) % SHAPES.length;

    // Altitude: a new layer every so often. They don't react to you finding theirs.
    this.layerCd -= dt;
    if (this.layerCd <= 0) this.pickLayer();
    this.press = Math.max(0, this.press - dt);

    const heat = this.heat();
    // Raiders keep breaking formation to dive at you: one at a time, then in pairs from wave 2.
    this.diveCd -= dt;
    if (this.diveCd <= 0) {
      this.diveCd = (2.4 - Math.min(1, this.lv * 0.2)) * (0.8 + Math.random() * 0.4);
      const holding = list.filter((e) => e.phase === 'hold' && e !== this.ace);
      const n = Math.min(this.lv >= 2 ? 2 : 1, holding.length - (this.ace ? 0 : 1));
      for (let k = 0; k < n && this.F.canFire; k++) {
        const e = holding.splice(Math.floor(Math.random() * holding.length), 1)[0];
        e.phase = 'tele';
        e.t = W.diveTele;
        e.tele = true;
      }
    }
    // The whole wave telegraphs, then fires at once: a wall to slip through.
    this.salvoCd -= dt;
    if (this.salvoTele > 0) {
      this.salvoTele -= dt;
      if (this.salvoTele <= 0) {
        for (const e of list) {
          if (e.phase !== 'hold') continue;
          e.tele = false;
          if (!this.F.inRange(e)) continue;
          const aim = this.F.aim(e, tA);
          for (const s of [-1, 0, 1]) this.F.fire(e, this.F.rotate(e, aim, s * 0.24, tB), { speed: 19 + heat * 3, free: true });
        }
        // ...and then they come at you.
        this.press = W.pressTime;
      }
    } else if (this.salvoCd <= 0 && this.t > 3) {
      this.salvoCd = 4.2 - Math.min(1.5, this.lv * 0.3);
      this.salvoTele = 0.5;
      for (const e of list) if (e.phase === 'hold') e.tele = true;
    }
  }

  /** A new layer a gap away from your altitude, on whichever side the band has room. */
  private pickLayer() {
    const body = this.F.world!;
    const p = this.F.view;
    const lo = body.altMin + 1, hi = body.altMax - 1;
    const up = p.alt + W.layerGap, down = p.alt - W.layerGap;
    const canUp = up <= hi, canDown = down >= lo;
    if (Math.random() < W.layerYours) this.layer = THREE.MathUtils.clamp(p.alt, lo, hi);
    else this.layer = canUp && canDown ? (Math.random() < 0.5 ? up : down) : canUp ? up : canDown ? down : (p.alt - lo > hi - p.alt ? lo : hi);
    this.layerCd = 6 + Math.random() * 3;
  }

  /** 0 at level 1, climbing with level. */
  private heat() {
    return Math.min(1.5, (this.lv - 1) * 0.25);
  }

  /** This world's floor and ceiling in wave levels; the ceiling follows the toughest wing that can reach it. */
  private levels(): [number, number] {
    const body = this.F.world!;
    let tier = body.tier;
    for (const d of deckFor(body, this.F.system)) {
      const home = this.F.system.find((b) => b.name === d.wing.home);
      if (home) tier = Math.max(tier, home.tier);
    }
    return [RANK.floor(body.tier), RANK.ceil(tier)];
  }

  private launch() {
    const F = this.F;
    const body = F.world!;
    const p = F.view;
    this.n++;
    const [lo, hi] = this.levels();
    this.lv = THREE.MathUtils.lerp(lo, hi, this.rank);
    this.state = 'active';
    this.pickLayer();
    this.t = 0;
    this.shape = 0;
    this.diveCd = 2.5;
    this.salvoCd = 3;
    this.press = 0;
    this.salvoTele = 0;
    this.size = Math.min(10, 5 + Math.round(this.lv));
    const hp = Math.min(4, 2 + Math.floor((this.lv - 1) / 2));
    const R = body.orbit(p.alt);
    for (let i = 0; i < this.size; i++) {
      // They come in over the horizon in a loose column and sort themselves into formation.
      const s = this.slot(i, 0, slotOut);
      const u = place(p.u, p.f, body, R, s.x * 1.6, W.spawnAhead + i * 7, new THREE.Vector3());
      const f = tangentToward(u, tA.copy(p.u).sub(u), new THREE.Vector3());
      const e = F.spawnKind('raider', u, f, p.alt, this.wing.color);
      e.hp = hp;
      e.slot = i;
      e.phase = 'enter';
      e.vel.copy(f).multiplyScalar(-30); // already sweeping your way
      e.cd = 1 + Math.random() * 1.5;
      e.alt = this.layer;
    }
    // From level 2, one of them is an ace: tougher, paler, carrying a weapon you're short of (or a
    // repair while you're hurt). It doesn't break off to dive, so it's always there to go for.
    this.ace = null;
    if (this.lv >= W.aceFrom) {
      const list = this.members.filter((e) => e.phase === 'enter');
      const ace = list[Math.floor(Math.random() * list.length)];
      if (ace) {
        this.ace = ace;
        ace.hp += W.aceHp;
        ace.base.lerp(WHITE, W.aceTint);
        ace.carry = pickMod(F.view);
        ace.repair = Math.random() < CFG.power.hullChance;
        if (!ace.carry && ace.repair) ace.carry = MODS[Math.floor(Math.random() * MODS.length)]; // shows a repair while you're hurt
      }
    }
    F.notifyWave('start', this.n, p.pos, this.wing.color);
  }

  /** Formation slot `i` of the current shape, relative to the anchor (x right, y ahead). */
  private slot(i: number, t: number, out: THREE.Vector2) {
    const N = Math.max(1, this.size);
    switch (SHAPES[this.shape]) {
      case 'vee': {
        // Point toward you.
        const rank = Math.ceil(i / 2);
        const side = i % 2 ? -1 : 1;
        return out.set(side * rank * 5, rank * 3.5 - 6);
      }
      case 'line': {
        const x = (i - (N - 1) / 2) * 5.5;
        return out.set(x, Math.sin(t * 2 + i * 0.7) * 2.5);
      }
      case 'arc': {
        // A bowl opening toward you.
        const a = N === 1 ? 0 : (i / (N - 1) - 0.5) * 2.4;
        return out.set(Math.sin(a) * 17, (1 - Math.cos(a)) * -9 + 3);
      }
      case 'ring': {
        const a = (i / N) * TAU + t * 0.9;
        return out.set(Math.cos(a) * 10, Math.sin(a) * 7);
      }
    }
  }

  /** Per-raider steering, called from the raider kind's update. */
  member(e: Enemy, dt: number) {
    const F = this.F;
    const body = F.world!;
    const p = F.view;
    const R = body.orbit(p.alt);
    const heat = this.heat();
    this.last.copy(e.pos);

    // Divers come down to your level; everyone else keeps to the squadron's layer.
    const spread = ((e.slot % 3) - 1) * W.layerSpread;
    const tAlt = e.phase === 'dive' || !this.wing.layers ? p.alt + spread * 0.5 : this.layer + spread;
    e.alt = THREE.MathUtils.clamp(e.alt + (tAlt - e.alt) * damp(W.layerRate, dt), body.altMin, body.altMax);

    // Your velocity, as seen from where the raider is: the baseline it has to match to keep station.
    const base = tangentToward(e.u, p.f, tA).multiplyScalar(p.speed);
    const desired = tB.copy(base);
    let maxRel = W.holdRel;

    // Where the raider sits relative to you: x right, y ahead.
    const loc = local(p.u, p.f, body, R, e.u, slotOut);
    const lx = loc.x, ly = loc.y;

    if (e.phase === 'leave') {
      // Standing down: pull away ahead and over the horizon, then gone.
      const ahead = tangentToward(e.u, p.f, tD).multiplyScalar(p.speed + W.leaveRel);
      e.vel.lerp(ahead, damp(2, dt));
      integrate(e, e.vel, body, dt);
      F.steer(e, tD.copy(e.vel).normalize(), 5, dt);
      if (e.u.angleTo(p.u) * R > W.leaveDist) e.phase = 'gone';
      return;
    }
    if (e.phase === 'tele') {
      e.t -= dt;
      this.seekSlot(e, desired, R);
      if (e.t <= 0) {
        e.phase = 'dive';
        e.t = W.diveTime;
        e.tele = false;
        // Straight at you, firing as it goes: a ram you can steer out of once it commits.
        F.aim(e, e.vel).multiplyScalar(W.diveSpeed);
        if (F.inRange(e)) {
          const aim = F.aim(e, tD);
          for (let k = -1; k <= 1; k++) F.fire(e, F.rotate(e, aim, k * 0.25, tE), { speed: 24 + heat * 3, free: true });
        }
      }
    } else if (e.phase === 'dive') {
      e.t -= dt;
      // Homes on you for the first part of the dive, then commits.
      if (e.t > W.diveTime - W.diveHome) {
        const toward = F.aim(e, tD);
        e.vel.lerp(toward.multiplyScalar(W.diveSpeed), damp(3, dt));
      }
      integrate(e, e.vel, body, dt);
      F.steer(e, tD.copy(e.vel).normalize(), 10, dt);
      if (e.t <= 0 || ly < -10) e.phase = 'return';
      return;
    } else {
      const d = this.seekSlot(e, desired, R);
      // Swung out of place by a hard turn: break and race back round rather than trail behind you.
      if (e.phase === 'hold' && d > W.lostDist) e.phase = 'return';
      if (e.phase === 'enter') maxRel = W.enterRel;
      else if (e.phase === 'return') maxRel = W.returnRel;
      else maxRel = W.holdRel + d * 2.5; // the further out of place, the harder it hurries
      if ((e.phase === 'enter' || e.phase === 'return') && d < 8) e.phase = 'hold';
    }

    // Clamp the relative part so raiders don't teleport across the sky.
    tC.copy(desired).sub(base);
    const rel = tC.length();
    if (rel > maxRel) desired.copy(base).addScaledVector(tC, maxRel / rel);

    // Flock: keep clear of wingmates, drift with them.
    const acc = tC.copy(desired).sub(e.vel).multiplyScalar(W.gain);
    let nAlign = 0;
    tE.set(0, 0, 0);
    for (const o of F.enemies) {
      if (o === e || o.kind.name !== 'raider') continue;
      const dist = o.pos.distanceTo(e.pos);
      if (dist < W.sepRadius && dist > 1e-3) {
        tangentToward(e.u, tD.copy(e.pos).sub(o.pos), tD);
        acc.addScaledVector(tD, W.sepPush * (1 - dist / W.sepRadius));
      }
      if (dist < W.alignRadius && o.phase === 'hold') {
        tE.add(o.vel);
        nAlign++;
      }
    }
    if (nAlign) acc.addScaledVector(tE.divideScalar(nAlign).sub(e.vel), W.align);

    // Coming back round, give your ship a wide berth rather than ramming it from behind.
    if (e.phase === 'return' && Math.abs(lx) < 8 && Math.abs(ly) < 10) {
      const right = rightAt(p.u, p.f, body, tD);
      acc.addScaledVector(tangentToward(e.u, right, tD), (lx >= 0 ? 1 : -1) * 40);
    }

    // A lazy sidestep when it finds itself in your sights, and then not again for a while.
    e.n -= dt;
    const inLine = ly > 4 && Math.abs(lx) < W.lineHalfWidth;
    if (e.phase === 'hold' && e.n <= 0 && inLine) {
      e.n = W.nerve[0] + Math.random() * (W.nerve[1] - W.nerve[0]);
      const side = Math.abs(lx) > 0.4 ? Math.sign(lx) : Math.random() < 0.5 ? -1 : 1;
      const right = rightAt(p.u, p.f, body, tD);
      e.vel.addScaledVector(tangentToward(e.u, right, tD), side * W.jink);
    }

    e.vel.addScaledVector(acc, dt);
    const cap = p.speed + W.returnRel;
    if (e.vel.length() > cap) e.vel.setLength(cap);
    integrate(e, e.vel, body, dt);

    // Face you while holding (they're flying backwards to keep station), bank toward travel otherwise.
    if (e.phase === 'hold' || e.phase === 'tele') F.steer(e, F.aim(e, tD), 6, dt);
    else F.steer(e, tD.copy(e.vel).sub(base).normalize(), 5, dt);

    // Potshots from the formation.
    if (e.phase === 'hold' && !e.tele) {
      e.cd -= dt * (1 + heat * 0.4);
      if (e.cd <= 0) {
        e.cd = 1.2 + Math.random() * 0.9;
        // Plain aim at where you are: lots of it, but it doesn't lead you.
        if (F.inRange(e)) F.fire(e, F.aim(e, tD), { speed: 22 + heat * 3, free: true });
      }
    }
  }

  /** Add the slot spring to `desired`; returns the distance to the slot. */
  private seekSlot(e: Enemy, desired: THREE.Vector3, R: number) {
    const F = this.F;
    const body = F.world!;
    const p = F.view;
    const s = this.slot(e.slot, this.t, slotOut);
    // The anchor sways side to side, so the squadron weaves as a body.
    const ax = Math.sin(this.t * 0.45) * 10 + s.x;
    const pressing = Math.sin((this.press / W.pressTime) * Math.PI); // in and back out
    const ay = W.ahead - Math.min(6, this.lv) - pressing * W.press + Math.sin(this.t * 0.7) * 3 + s.y;
    const target = place(p.u, p.f, body, R, ax, ay, tC);
    const d = e.u.angleTo(target) * R;
    desired.addScaledVector(tangentToward(e.u, tD.copy(target).sub(e.u), tD), d * W.seek);
    return d;
  }
}

// ---------------------------------------------------------------- frame helpers

/** Ship's right-hand tangent at `pu`. */
function rightAt(pu: THREE.Vector3, pf: THREE.Vector3, body: { upAt(u: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 }, out: THREE.Vector3) {
  const up = body.upAt(pu, tE);
  return out.crossVectors(pf, up).normalize();
}

const pU = new THREE.Vector3();
const pF = new THREE.Vector3();
const pR = new THREE.Vector3();

/** The point `ahead` units along your heading and `right` units to your right. */
function place(pu: THREE.Vector3, pf: THREE.Vector3, body: { upAt(u: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 }, R: number, right: number, ahead: number, out: THREE.Vector3) {
  pU.copy(pu);
  pF.copy(pf);
  moveAlong(pU, pF, ahead, R);
  const up = body.upAt(pU, tE);
  pR.crossVectors(pF, up).normalize();
  moveAlong(pU, pR, right, R);
  return out.copy(pU);
}

/** Where `u` sits relative to the ship: x right, y ahead (arc units). */
function local(pu: THREE.Vector3, pf: THREE.Vector3, body: { upAt(u: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 }, R: number, u: THREE.Vector3, out: THREE.Vector2) {
  const dist = pu.angleTo(u) * R;
  const dir = tangentToward(pu, pU.copy(u).sub(pu), pU);
  const right = rightAt(pu, pf, body, pR);
  return out.set(dir.dot(right) * dist, dir.dot(pf) * dist);
}

/** Move along velocity `vel` (a tangent at e.u), carrying the velocity round with the surface. */
function integrate(e: Enemy, vel: THREE.Vector3, body: { orbit(alt: number): number }, dt: number) {
  const speed = vel.length();
  if (speed < 1e-4) return;
  pF.copy(vel).divideScalar(speed);
  moveAlong(e.u, pF, speed * dt, body.orbit(e.alt));
  vel.copy(pF).multiplyScalar(speed);
}
