import * as THREE from 'three';
import type { Body } from './body';
import type { Enemy, EnemyField, KindName } from './enemies';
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

export type WingName = 'raider' | 'sower' | 'lattice' | 'strafer' | 'warden';

type Shape = 'vee' | 'line' | 'arc' | 'ring' | 'cross';

export interface Wing {
  name: WingName;
  /** The world it's native to: it spreads from here along open routes. */
  home: string;
  /** What the radio calls it when it turns up somewhere new. */
  call: string;
  color: number;
  /** The enemy kind its members fly as (their shape). */
  kind: KindName;
  /** Fly on an altitude layer of their own instead of following yours (harder to hit). */
  layers: boolean;
  /** Formations it cycles through. */
  shapes: Shape[];
  /** Members and hits on top of what the wave's level gives. */
  size: number;
  hp: number;
  /** How far ahead of you it holds station. */
  ahead: number;
  /** The formation's side-to-side weave: how far, and how fast. */
  sway: [number, number];
  /** Most members sent diving at once (one more from level 2), and seconds between dives; 0: they never break formation. */
  dives: number;
  diveEvery: number;
  /** Sidestep lazily when one finds itself in your sights. */
  sidestep: boolean;
  /** The whole-wave volley after a telegraph. */
  salvo: 'fan' | 'wide' | 'orbs' | 'spiral' | 'none';
  /** Seconds between each member's potshots (0: none), their speed, and how much they curve (alternating side by member). */
  shot: number;
  shotSpeed: number;
  curve: number;
  /** Seconds between mines dropped by each member while it holds station (0: none). */
  mines: number;
  /** Share of its aimed shots that lead you (aim where you'll be), before rank adds more. */
  lead: number;
}

export const WINGS: Record<WingName, Wing> = {
  /** Kettle's: the basics. Potshots, ram dives, the whole-wave salvo. */
  raider: {
    name: 'raider', home: 'Kettle', call: 'Raiders', color: 0xffe040, kind: 'raider', layers: false,
    shapes: ['vee', 'arc', 'line', 'ring'], size: 0, hp: 0, ahead: 26, sway: [10, 0.45],
    dives: 1, diveEvery: 2.4, sidestep: true, salvo: 'fan', shot: 1.2, shotSpeed: 22, curve: 0, mines: 0, lead: 0,
  },
  /**
   * Mire's: they sow mines as they hold station. They keep pace ahead of you, so the mines they leave
   * come back at you and you fly into the field they're laying, weaving wide to spread it across your
   * path. No dives; the salvo is bursting orbs.
   */
  sower: {
    name: 'sower', home: 'Mire', call: 'Sowers', color: 0xff9a30, kind: 'sower', layers: false,
    shapes: ['line', 'arc'], size: -1, hp: 1, ahead: 34, sway: [16, 0.35],
    dives: 0, diveEvery: 0, sidestep: true, salvo: 'orbs', shot: 2.4, shotSpeed: 20, curve: 0, mines: 2.6, lead: 0.25,
  },
  /**
   * Vane's: a rigid pinwheel on an altitude layer of its own, turning as one and firing streams that
   * curve. They don't dodge and don't dive: the work is meeting their layer and threading the curves.
   */
  lattice: {
    name: 'lattice', home: 'Vane', call: 'Lattice', color: 0x60e0ff, kind: 'lattice', layers: true,
    shapes: ['cross', 'ring'], size: 0, hp: 1, ahead: 28, sway: [6, 0.3],
    dives: 0, diveEvery: 0, sidestep: false, salvo: 'spiral', shot: 1.6, shotSpeed: 18, curve: 0.8, mines: 0, lead: 0.2,
  },
  /**
   * Halo's: a big, flimsy squadron that holds close and sweeps hard across your line, peeling off to
   * dive in threes. Quick fast potshots, no salvo.
   */
  strafer: {
    name: 'strafer', home: 'Halo', call: 'Strafers', color: 0xff4fa0, kind: 'strafer', layers: false,
    shapes: ['line', 'vee'], size: 4, hp: -2, ahead: 21, sway: [22, 0.9],
    dives: 3, diveEvery: 1.7, sidestep: false, salvo: 'none', shot: 1.1, shotSpeed: 28, curve: 0, mines: 0, lead: 0.5,
  },
  /** Crown's: few and heavy, on a layer of their own, with wide slow fans and paired dives. */
  warden: {
    name: 'warden', home: 'Crown', call: 'Wardens', color: 0xff5050, kind: 'warden', layers: true,
    shapes: ['vee', 'arc', 'ring'], size: -2, hp: 2, ahead: 30, sway: [8, 0.4],
    dives: 1, diveEvery: 2.8, sidestep: true, salvo: 'wide', shot: 1.5, shotSpeed: 18, curve: 0, mines: 0, lead: 0.6,
  },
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

function drawWing(deck: DeckEntry[]): Wing | null {
  let total = 0;
  for (const d of deck) total += d.weight;
  let r = Math.random() * total;
  for (const d of deck) if ((r -= d.weight) <= 0) return d.wing;
  return deck[deck.length - 1]?.wing ?? null;
}

const W = {
  warn: 0.5, // beat between the wave being due and it arriving (unannounced)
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
  passWide: 13, // how wide of you it swings when it comes back round from behind
  passAhead: 12, // ...until it's this far in front
  passSpeed: 85, // ...and how fast it overtakes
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
  diveTele: 0.55,
  diveTime: 2.4,
};

// Rank: how hard this world's waves are flying, 0..1 between its floor and ceiling (in "wave levels":
// level 1 is Kettle's first wave). Fast clears push it up, losing a ship knocks it back, and each world keeps its own.
// The ceiling lifts with the toughest wing that can reach the world, so wings brought back to an earlier
// world bring their difficulty with them.
const RANK = {
  fast: 10, // clear inside this many seconds for the full rank gain and the shortest gap
  // ...and inside this many for a pickup: a base, plus so much per member and per hit it takes to clear the wave,
  // so the basic gun can earn one on any world if you fly it well (Kettle's first wave: 7 s; Crown's: 13).
  pay: (members: number, hits: number) => 4 + 0.25 * members + 0.125 * hits,
  payStart: 7, // ...but never longer than this on the first world, where weapons are plentiful: its waves get harder to cash in
  slow: 25, // ...and by this many for the least
  up: [0.25, 0.04], // rank gained for a fast .. slow clear
  lost: 0.35, // rank lost when a ship goes (hits alone don't ease it)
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
    return this.F.enemies.filter((e) => e.kind.wave);
  }

  /** How much of the wave that's here is left, 1 (all of it) .. 0; 0 with none here. */
  get left() { return this.state === 'active' ? this.members.length / Math.max(1, this.size) : 0; }

  /** The middle of the wave that's here. */
  centre(out: THREE.Vector3) {
    const list = this.members;
    out.set(0, 0, 0);
    for (const e of list) out.add(e.pos);
    return out.divideScalar(Math.max(1, list.length));
  }

  get rank() { return this.F.world ? this.ranks.get(this.F.world) ?? 0 : 0; }
  set rank(v: number) { if (this.F.world) this.ranks.set(this.F.world, THREE.MathUtils.clamp(v, 0, 1)); }

  /** You lost a ship: this world's waves ease off. (Plain hits don't: rank is there to keep up with you.) */
  shipLost() {
    if (this.state !== 'off') this.rank -= RANK.lost;
  }

  update(dt: number) {
    if (this.state === 'off' || !this.F.world) return;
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
      this.F.notifyWave('clear', Math.round(this.lv), this.last, this.wing.color, this.t <= this.pay);
      return;
    }
    const wing = this.wing;
    this.shape = Math.floor(this.t / W.shapeTime) % wing.shapes.length;

    // Altitude: a new layer every so often. They don't react to you finding theirs.
    this.layerCd -= dt;
    if (this.layerCd <= 0) this.pickLayer();
    this.press = Math.max(0, this.press - dt);

    const heat = this.heat();
    // Raiders keep breaking formation to dive at you: one at a time, then in pairs from wave 2.
    this.diveCd -= dt;
    if (wing.dives > 0 && this.diveCd <= 0) {
      this.diveCd = (wing.diveEvery - Math.min(1, this.lv * 0.2)) * (0.8 + Math.random() * 0.4);
      const holding = list.filter((e) => e.phase === 'hold');
      const n = Math.min(wing.dives + (this.lv >= 2 ? 1 : 0), holding.length - 1);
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
          if (this.F.inRange(e)) this.salvo(e, heat);
        }
        // ...and then they come at you.
        this.press = W.pressTime;
      }
    } else if (wing.salvo !== 'none' && this.salvoCd <= 0 && this.t > 3) {
      this.salvoCd = 4.2 - Math.min(1.5, this.lv * 0.3);
      this.salvoTele = 0.5;
      for (const e of list) if (e.phase === 'hold') e.tele = true;
    }
  }

  /**
   * Where a member aims a shot at `speed`: at you, or (some of the time) where you'll be when it gets
   * there. Deeper wings lead more, and any wing leads more as rank climbs past halfway, so flying a
   * straight line stops being safe.
   */
  private aimAt(e: Enemy, speed: number, out: THREE.Vector3) {
    const share = this.wing.lead + Math.max(0, this.rank - 0.5) * 0.8;
    return Math.random() < share ? this.F.leadAim(e, speed, out) : this.F.aim(e, out);
  }

  /** One member's part in the whole-wave volley. */
  private salvo(e: Enemy, heat: number) {
    const F = this.F;
    const aim = this.aimAt(e, 18, tA);
    switch (this.wing.salvo) {
      case 'fan':
        for (let k = -1; k <= 1; k++) F.fire(e, F.rotate(e, aim, k * 0.24, tB), { speed: 19 + heat * 3, free: true });
        break;
      case 'wide':
        // Heavier and slower: five abreast, a wall with gaps to slip through.
        for (let k = -2; k <= 2; k++) F.fire(e, F.rotate(e, aim, k * 0.2, tB), { speed: 15 + heat * 2, free: true });
        break;
      case 'orbs':
        // Every other member lobs an orb that bursts into a ring short of you.
        if (e.slot % 2 === 0) F.fire(e, aim, { speed: 20, accel: -7, fuse: 1.5, burst: { n: 7 + Math.floor(heat * 2), speed: 14 }, free: true });
        break;
      case 'spiral': {
        // Curving streams, half the wing swirling one way and half the other.
        const side = e.slot % 2 ? 1 : -1;
        for (let k = 0; k < 4; k++) F.fire(e, F.rotate(e, aim, (k - 1.5) * 0.35, tB), { speed: 14 + heat * 2, curve: side * 0.9, free: true });
        break;
      }
      case 'none':
        break;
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

  /** Clear this wave inside this many seconds and it pays out a pickup. */
  pay = 0;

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
    const wing = this.wing;
    this.size = THREE.MathUtils.clamp(5 + Math.round(this.lv) + wing.size, 3, 14);
    const hp = Math.max(1, Math.min(4, 2 + Math.floor((this.lv - 1) / 2)) + wing.hp);
    this.pay = RANK.pay(this.size, this.size * hp);
    if (body.tier === 0) this.pay = Math.min(this.pay, RANK.payStart);
    const R = body.orbit(p.alt);
    for (let i = 0; i < this.size; i++) {
      // They come in over the horizon in a loose column and sort themselves into formation.
      const s = this.slot(i, 0, slotOut);
      const u = place(p.u, p.f, body, R, s.x * 1.6, W.spawnAhead + i * 7, new THREE.Vector3());
      const f = tangentToward(u, tA.copy(p.u).sub(u), new THREE.Vector3());
      const e = F.spawnKind(wing.kind, u, f, p.alt, wing.color);
      e.hp = hp;
      e.slot = i;
      e.phase = 'enter';
      e.vel.copy(f).multiplyScalar(-30); // already sweeping your way
      e.cd = 1 + Math.random() * 1.5;
      e.t = 1 + Math.random() * wing.mines; // first mine
      e.alt = this.layer;
    }
    F.notifyWave('start', this.n, p.pos, this.wing.color);
  }

  /** Formation slot `i` of the current shape, relative to the anchor (x right, y ahead). */
  private slot(i: number, t: number, out: THREE.Vector2) {
    const N = Math.max(1, this.size);
    switch (this.wing.shapes[this.shape % this.wing.shapes.length]) {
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
      case 'cross': {
        // A pinwheel: four arms turning together.
        const a = (i % 4) * (TAU / 4) + t * 0.7;
        const r = 4 + Math.floor(i / 4) * 4.5;
        return out.set(Math.cos(a) * r, Math.sin(a) * r * 0.75);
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
      // Coming back round from behind: out to one side and past you first, then in to its slot.
      // (Level with you and already wide, it's clear to cut in.)
      const passing = e.phase === 'return' && ly < W.passAhead && (ly < -2 || Math.abs(lx) < W.passWide * 0.8);
      const d = passing ? this.passBy(e, desired, R, lx, ly) : this.seekSlot(e, desired, R);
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
      if (o === e || !o.kind.wave) continue;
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

    // A lazy sidestep when it finds itself in your sights, and then not again for a while.
    e.n -= dt;
    const inLine = ly > 4 && Math.abs(lx) < W.lineHalfWidth;
    if (this.wing.sidestep && e.phase === 'hold' && e.n <= 0 && inLine) {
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
    const wing = this.wing;
    if (wing.shot > 0 && e.phase === 'hold' && !e.tele) {
      e.cd -= dt * (1 + heat * 0.4);
      if (e.cd <= 0) {
        e.cd = wing.shot + Math.random() * 0.9;
        // Mostly plain aim at where you are; deeper wings and higher rank lead some of it.
        const speed = wing.shotSpeed + heat * 3;
        if (F.inRange(e)) F.fire(e, this.aimAt(e, speed, tD), { speed, curve: wing.curve * (e.slot % 2 ? 1 : -1), free: true });
      }
    }
    // Mines, left where they are: you're flying on toward them.
    if (wing.mines > 0 && e.phase === 'hold') {
      e.t -= dt * (1 + heat * 0.3);
      if (e.t <= 0) {
        e.t = wing.mines * (0.8 + Math.random() * 0.4);
        // An orb that sits where it's dropped and bursts into a small ring if you come close (or when it times out).
        if (F.inRange(e)) F.fire(e, e.f, { speed: 0, fuse: 6, prox: 4.5, burst: { n: 5, speed: 10 }, free: true });
      }
    }
  }

  /** Head past the ship, wide on the side it's already on. Catching up from well back is at full speed; close behind, it's out sideways before it draws level. */
  private passBy(e: Enemy, desired: THREE.Vector3, R: number, lx: number, ly: number) {
    const p = this.F.view;
    const wide = Math.max(W.passWide, Math.abs(lx));
    const out = ly < -W.passWide * 1.3 ? 1 : THREE.MathUtils.clamp(Math.abs(lx) / (W.passWide * 0.85), 0.15, 1);
    const right = rightAt(p.u, p.f, this.F.world!, tC);
    desired.addScaledVector(tangentToward(e.u, right, tD), Math.sign(lx || 1) * (wide - Math.abs(lx)) * 6);
    desired.addScaledVector(tangentToward(e.u, p.f, tD), W.passSpeed * out);
    return R; // nowhere near its slot yet
  }

  /** Add the slot spring to `desired`; returns the distance to the slot. */
  private seekSlot(e: Enemy, desired: THREE.Vector3, R: number) {
    const F = this.F;
    const body = F.world!;
    const p = F.view;
    const s = this.slot(e.slot, this.t, slotOut);
    // The anchor sways side to side, so the squadron weaves as a body.
    const [sway, rate] = this.wing.sway;
    const ax = Math.sin(this.t * rate) * sway + s.x;
    const pressing = Math.sin((this.press / W.pressTime) * Math.PI); // in and back out
    const ay = this.wing.ahead - Math.min(6, this.lv) - pressing * W.press + Math.sin(this.t * 0.7) * 3 + s.y;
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
